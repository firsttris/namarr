import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ProbeVerdict } from "@namarr/core";
import {
  allItems,
  type Db,
  failInterruptedJobs,
  getJob,
  getSettings,
  listOperations,
  listQuasarrDownloads,
  openDatabase,
  removeLibraryFileByPath,
  resolveTargets,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
  upsertQuasarrDownload,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { expect, it } from "vitest";
import { automaticConfig } from "../src/server/automation.server.ts";
import { EventBus } from "../src/server/events.server.ts";
import { JobService } from "../src/server/jobs.server.ts";
import { LibraryService } from "../src/server/library.server.ts";
import { QuasarrService } from "../src/server/quasarr.server.ts";
import { UpgradeService } from "../src/server/upgrade.server.ts";

/**
 * The whole life of a wish in random order: ask, load, fail, arrive, put away, remove from the list, compare, replace, undo, another match in
 * the workbench, a second download, the title leaving the library, a file changed by hand, a restart before the files
 * moved, the download client's hook, and ordinary downloads at the places of finished wishes.
 * Never may a file of the library be set aside unless the user agreed to it for exactly that new file, only a click
 * moves a file of a wished download, a hook leaves no ordinary file out, and undoing everything brings back where it
 * began. `SEEDS=2000` runs longer.
 */
const SEEDS = Number(process.env.SEEDS ?? 200);
const FIRST = Number(process.env.SEED ?? 1);
const log = { info: () => {}, warn: () => {}, error: () => {} };

const probe = async (file: string): Promise<ProbeVerdict> => {
  const [resolution = "", language = ""] = (await fs.readFile(file, "utf8")).split(" ");
  const audio = [{ codec: "ac3", channels: 6, language }];
  return { info: { resolution, videoCodec: "H.264", videoBitRate: 5_000_000, duration: 3600, audio, subtitles: [] } };
};

async function contents(dir: string): Promise<Record<string, string>> {
  const out: Record<string, string> = {};
  const names = await fs.readdir(dir, { recursive: true, withFileTypes: true });
  for (const n of names)
    if (n.isFile()) out[path.relative(dir, path.join(n.parentPath, n.name))] = await fs.readFile(path.join(n.parentPath, n.name), "utf8");
  return out;
}

async function life(seed: number) {
  let state = seed;
  const random = (n: number) => {
    state = (Math.imul(state, 1103515245) + 12345) >>> 0;
    return (state >>> 8) % n;
  };
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-life-")));
  const at = (...p: string[]) => path.join(tmp, ...p);
  for (const dir of ["dl", "mv"]) await fs.mkdir(at(dir));
  const db: Db = openDatabase(":memory:");
  setSettings(db, {
    language: "de-DE",
    folders: [
      { path: at("dl"), name: "dl", kind: "folder" },
      { path: at("mv"), name: "mv", kind: "movies", default: true },
    ],
    quasarr: { url: "http://quasarr.test", apiKey: "k" },
  });
  const bus = new EventBus();
  const provider = () => new DemoProvider();
  let library: LibraryService;
  const start = () =>
    new JobService({
      db,
      bus,
      provider,
      log: log as never,
      notify: async () => {},
      renamed: (ids) => void library.syncRenamedItems(ids),
      onUndone: (ops) => library.syncUndoneOperations(ops),
    });
  let jobs = start();
  library = new LibraryService({ db, bus, jobs, provider, log });
  let quasarr = new QuasarrService({ db, bus, jobs, envPathMap: [], log });
  let upgrade = new UpgradeService({ db, jobs, quasarr, probe });

  const old = at("mv", "Dune (2021)", `Dune (2021).${random(2) ? "mkv" : "avi"}`);
  await fs.mkdir(path.dirname(old));
  await fs.writeFile(old, "720p de the-old-one");
  if (random(2)) await fs.writeFile(at("mv", "Dune (2021)", "Dune (2021).de.srt"), "my own subtitles");
  const scan = async () => {
    const found = await fs.stat(old).catch(() => undefined);
    if (!found) return;
    const movie = { provider: "tmdb" as const, externalId: "438631", kind: "movie" as const, title: "Dune", year: 2021 };
    const title = upsertLibraryTitle(db, { ...movie, imdbId: "tt1160419", rootFolder: at("mv") });
    upsertLibraryFile(db, { titleId: title.id, path: old, size: found.size });
  };
  await scan();
  const initial = await contents(at("mv"));

  /** What the user agreed to: this new file for that old one. */
  const agreed = new Set<string>();
  const downloads: string[] = [];
  const jobIds: number[] = [];
  const trail: string[] = [];
  /** Asked for and still on their way. */
  const loading: { row: { id: string; releaseId: string; title: string; category: string }; n: number }[] = [];
  /** What each file of `dl` was made as: `new-1` of a wish, `plain-1` not. */
  const made: string[] = [];
  const settled = async () => {
    await jobs.idle();
    await new Promise((r) => setImmediate(r));
  };

  const titleId = () => (db.$client.query("SELECT id FROM library_titles WHERE external_id = '438631'").get() as { id: number } | null)?.id;
  /** Asks for the next release; it loads until it arrives or fails. */
  const ask = () => {
    const n = downloads.length + 1;
    const id = titleId();
    if (n > 4 || !id) return;
    const title = `Dune.2021.German.DL.1080p.BluRay.h264-G${n}`;
    const row = { id: `d${n}`, releaseId: `r${n}`, title, category: "movies" };
    upsertQuasarrDownload(db, { ...row, titleId: id, wish: true, state: "downloading" });
    downloads.push(row.id);
    loading.push({ row, n });
    return loading.at(-1)!;
  };
  const files = async ({ row, n }: (typeof loading)[number]) => {
    const resolution = random(5) ? "1080p" : "480p";
    await fs.mkdir(at("dl", row.title), { recursive: true });
    await fs.writeFile(at("dl", row.title, `${row.title}.mkv`), `${resolution} de new-${n}`);
    made.push(`new-${n}`);
  };
  const complete = async (one: (typeof loading)[number]) => {
    loading.splice(loading.indexOf(one), 1);
    await files(one);
    const done = { ...one.row, state: "completed", importReady: true, outputPath: at("dl", one.row.title) };
    const jobId = await quasarr.importDownload(upsertQuasarrDownload(db, done));
    if (jobId) jobIds.push(jobId);
    await settled();
  };
  /** The download client reports a folder. */
  const report = async (folder: string) => {
    const inside = Object.entries(await contents(folder));
    const job = await jobs.create({
      paths: [folder],
      kind: "hook",
      config: automaticConfig(getSettings(db), undefined, { targets: resolveTargets(getSettings(db)), autoThreshold: 0.9 }),
    });
    await expect.poll(() => getJob(db, job.id)?.status, { timeout: 10_000 }).toMatch(/ready|done|failed/);
    await settled();
    const items = allItems(db, job.id).map((i) => i.sourcePath);
    for (const [name, text] of inside)
      if (text.includes("plain-")) expect(items, `left out by the hook: ${name}`).toContain(path.join(folder, name));
    // Where every wish is done with, nothing holds a download back
    const finished = (dl: { wish: unknown; importedJobId: number | null }) => {
      const states = dl.importedJobId ? allItems(db, dl.importedJobId).map((i) => i.state) : [];
      return states.includes("done") && states.every((s) => s === "done" || s === "skipped");
    };
    if (listQuasarrDownloads(db, { all: true }).every(finished)) expect(getJob(db, job.id)!.config.alwaysReview, "held back").toBeFalsy();
    // A failed one joins the comparison
    jobIds.push(job.id);
  };

  const steps: Record<string, () => Promise<unknown>> = {
    async arrive() {
      const one = ask();
      if (one) await complete(one);
    },
    async load() {
      ask();
    },
    async complete() {
      if (loading.length) await complete(loading[random(loading.length)]!);
    },
    async fail() {
      if (!loading.length) return;
      const [one] = loading.splice(random(loading.length), 1);
      await files(one!);
      upsertQuasarrDownload(db, { ...one!.row, state: "failed" });
    },
    async dismiss() {
      if (downloads.length) upgrade.dismiss(downloads[random(downloads.length)]!);
    },
    async unlist() {
      if (downloads.length) await quasarr.removeTracked(downloads[random(downloads.length)]!);
    },
    async hook() {
      const folders = (await fs.readdir(at("dl"))).sort();
      if (folders.length) await report(at("dl", folders[random(folders.length)]!));
    },
    async ordinary() {
      const n = made.length + 1;
      // Its own folder, or the one of a release asked for before
      const asked = (await fs.readdir(at("dl"))).filter((f) => f.startsWith("Dune.")).sort();
      const folder = asked.length && random(2) ? asked[random(asked.length)]! : `plain-${n}`;
      await fs.mkdir(at("dl", folder), { recursive: true });
      await fs.writeFile(at("dl", folder, `The.Matrix.1999.German.1080p.BluRay.h264-P${n}.mkv`), `1080p de plain-${n}`);
      made.push(`plain-${n}`);
      await report(at("dl", folder));
    },
    async replace() {
      const arrivals = await upgrade.arrivals("de");
      const arrived = arrivals.flatMap((a) => (a.state === "arrived" ? [a] : []));
      const arrival = arrived[random(arrived.length || 1)];
      const c = arrival?.files.find((f) => f.seen && (f.judgement === "new" || f.judgement?.verdict !== "notBetter"));
      if (!arrival || !c?.seen) return;
      if (c.seen.old) {
        const item = allItems(db, arrival.jobId!).find((i) => i.id === c.itemId)!;
        agreed.add(`${await fs.readFile(c.seen.old.file, "utf8")} <- ${await fs.readFile(item.sourcePath, "utf8")}`);
      }
      const mode = random(4);
      let release = () => {};
      if (mode >= 2) void jobs.inFileQueue(() => new Promise<void>((done) => (release = done)));
      await upgrade.replace(arrival.downloadId, "de", [{ itemId: c.itemId, seen: c.seen }], true);
      if (mode === 2) {
        // Changed between the click and the move: nothing may happen to it
        trail.push("(old changes)");
        if (c.seen.old) await fs.appendFile(c.seen.old.file, "!");
        release();
        await settled();
        if (c.seen.old) await fs.truncate(c.seen.old.file, c.seen.old.size);
      } else if (mode === 3) {
        // The server stops while the run waits its turn, and starts again
        trail.push("(restart)");
        jobs.stop();
        jobs = start();
        library = new LibraryService({ db, bus, jobs, provider, log });
        quasarr = new QuasarrService({ db, bus, jobs, envPathMap: [], log });
        upgrade = new UpgradeService({ db, jobs, quasarr, probe });
        await jobs.resume(failInterruptedJobs(db));
      }
      await settled();
    },
    async undo() {
      const done = jobIds.filter((id) => listOperations(db, { jobId: id }).some((o) => !o.undoneAt));
      if (done.length) await jobs.undo({ jobId: done[random(done.length)]! });
      await settled();
    },
    async otherMatch() {
      const jobId = jobIds[random(jobIds.length || 1)];
      const item = jobId ? allItems(db, jobId).find((i) => i.state !== "done") : undefined;
      if (!item || !getJob(db, item.jobId)) return;
      const other = (await new DemoProvider().searchMovie(random(2) ? "Matrix" : "Dune"))[0]!;
      await jobs.updateItem(item.id, { match: { id: other.id, kind: "movie" }, targetPath: null, approve: true });
      await jobs.executeNow(item.jobId, { action: "move" });
      await settled();
    },
    async runAll() {
      const jobId = jobIds[random(jobIds.length || 1)];
      if (jobId && allItems(db, jobId).some((i) => i.state === "ready")) await jobs.executeNow(jobId, { action: "move" });
      await settled();
    },
    async leaves() {
      removeLibraryFileByPath(db, old);
    },
    async rescan() {
      await scan();
    },
  };
  const weighted = [
    "arrive",
    "arrive",
    "load",
    "complete",
    "complete",
    "fail",
    "dismiss",
    "dismiss",
    "unlist",
    "hook",
    "hook",
    "ordinary",
    "replace",
    "replace",
    "replace",
    "replace",
    "undo",
    "undo",
    "otherMatch",
    "runAll",
    "leaves",
    "rescan",
    "rescan",
  ];

  const check = async () => {
    for (const op of listOperations(db, { limit: 100 })) {
      if (op.undoneAt || !op.backupPath) continue;
      const pair = `${await fs.readFile(op.backupPath, "utf8")} <- ${await fs.readFile(op.toPath, "utf8")}`;
      expect(agreed, `set aside without consent: ${pair}`).toContain(pair);
      // The new one stands where the old one stood: under another film's name nobody agreed to it
      expect(op.toPath.replace(/\.\w+$/, ""), `set aside for another target: ${pair}`).toBe(old.replace(/\.\w+$/, ""));
    }
    // And nothing is set aside that no history knows of
    const backups = Object.keys(await contents(at("mv"))).filter((n) => n.includes(".namarr-bak-"));
    const known = listOperations(db, { limit: 100 }).filter((o) => !o.undoneAt && o.backupPath);
    expect(backups.length).toBeLessThanOrEqual(known.length);
  };

  /** Only these are the user's word; what else happens leaves every file of a wished download where it is. */
  const clicks = ["replace", "undo", "otherMatch", "runAll"];
  const wishedInDl = async () =>
    Object.entries(await contents(at("dl")))
      .filter(([, text]) => text.includes("new-"))
      .sort();

  try {
    await steps.arrive!();
    for (let i = 0; i < 12; i++) {
      const step = weighted[random(weighted.length)]!;
      trail.push(step);
      const before = await wishedInDl();
      await steps[step]!().catch((err: Error) => {
        // Refusals are fine, anything else is not
        if (!/upgrade_error|jobs_error/.test(err.message)) throw err;
        trail.push(`(refused)`);
      });
      await settled();
      if (!clicks.includes(step))
        expect(await wishedInDl(), "a wished download was moved by itself").toEqual(expect.arrayContaining(before));
      await check();
    }
    // Everything back, the newest first
    for (let round = 0; round < 3; round++)
      for (const jobId of [...jobIds].reverse()) if (listOperations(db, { jobId }).some((o) => !o.undoneAt)) await jobs.undo({ jobId });
    await settled();
    expect(await contents(at("mv"))).toEqual(initial);
    const loaded = Object.values(await contents(at("dl"))).map((c) => c.split(" ")[2]);
    expect(loaded.sort()).toEqual(made.sort());
  } catch (err) {
    throw new Error(`seed ${seed}: ${trail.join(", ")}\n${(err as Error).message}`, { cause: err });
  } finally {
    await jobs.idle();
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

it("Zufall: ohne Klick bewegt sich nichts Gewünschtes, nichts Gewöhnliches geht unter, und Rückgängig stellt alles wieder her", {
  timeout: 600_000,
}, async () => {
  for (let seed = FIRST; seed < FIRST + SEEDS; seed++) await life(seed);
});
