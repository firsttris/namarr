/**
 * Random libraries and one or two media servers against a plain reference written from the model alone: listed is
 * exactly what the reference allows, exactly the previewed files move, undo brings everything back whatever fails on
 * the way, and cleaning up backups never takes a last copy of something nobody deleted.
 */
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  createJob,
  insertItems,
  insertOperation,
  listLibraryFiles,
  listLibraryTitles,
  listOperations,
  openDatabase,
  setSettings,
  syncLibraryEpisodes,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { describe, expect, it, vi } from "vitest";
import { isListed } from "~/lib/watched";
import { deleteBackups } from "~/server/backups.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";
import { WatchedService } from "~/server/watched.server";
import { type FakeItem, FakeJellyfin, type Watch } from "./fake-media";

type Fault = "error" | "arrived" | "crash";
const inject = vi.hoisted(() => ({
  /** Before each rename of a deletion; says what goes wrong with it. */
  rename: undefined as ((from: string, to: string) => "error" | "arrived" | "crash" | undefined) | undefined,
  crashed: undefined as (() => void) | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const mocked = {
    ...real,
    rename: async (from: string, to: string) => {
      const fault = inject.rename?.(String(from), String(to));
      if (fault === "crash") {
        inject.crashed?.();
        await new Promise(() => {});
      }
      if (fault === "error") throw Object.assign(new Error("EIO"), { code: "EIO" });
      await real.rename(from, to);
      if (fault === "arrived") throw Object.assign(new Error("ENOENT"), { code: "ENOENT" });
    },
  };
  return { ...mocked, default: mocked };
});

/** `WATCHED_SEEDS=20000` for a long run. */
const SEEDS = Number(process.env.WATCHED_SEEDS) || 600;
const NOW = Date.parse("2026-12-01T00:00:00Z");
const DAY = 86_400_000;
const YEAR = 365.25 * DAY;
const DATES = ["2022-02-01T00:00:00Z", "2023-06-01T00:00:00Z", "2025-03-01T00:00:00Z", "2026-11-01T00:00:00Z"];
const PEOPLE = ["anna", "ben", "cleo"];

/** mulberry32 */
const random = (seed: number) => {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return {
    chance: (p: number) => next() < p,
    int: (from: number, to: number) => from + Math.floor(next() * (to - from + 1)),
    pick: <T>(list: readonly T[]) => list[Math.floor(next() * list.length)]!,
    shuffle: <T>(list: T[]) =>
      list
        .map((v) => [next(), v] as const)
        .sort((a, b) => a[0] - b[0])
        .map((v) => v[1]),
  };
};
type Random = ReturnType<typeof random>;

/** One server's knowledge of an episode or film: the truth the reference goes by. */
type Item = { server: number; at: string; added: string; watch: Record<string, Watch> };
type Unit = {
  name: string;
  season: number | null;
  items: Item[];
  /** Per server the marks of the series: only favourites count. */
  show: Record<string, Watch>[];
  running: boolean;
  videos: string[];
  /** Everything that may go with it. */
  own: string[];
  /** Per server: it has no item for one of the files, so nothing can be said. */
  lacking: Set<number>;
};
type Chosen = { server: number; id: string };
/** An older version a video once replaced. `same`: the video is the very file that replaced it. */
type Backup = { video: string; path: string; same: boolean };

function watchOf(r: Random): Watch | undefined {
  const at = r.chance(0.08) ? undefined : r.pick(DATES.slice(0, r.chance(0.8) ? 2 : 4));
  const roll = r.int(1, 100);
  if (roll <= 62) return { seen: true, at };
  if (roll <= 66) return { position: 500, at };
  if (roll <= 70) return { plays: 1, at };
  if (roll <= 73) return { seen: true, at, favorite: true };
  return undefined;
}

const itemOf = (r: Random, people: string[], quiet: boolean, server: number, at: string): Item => ({
  server,
  at,
  added: r.chance(0.05) ? "" : r.chance(0.9) ? DATES[0]! : DATES[3]!,
  watch: quiet ? {} : Object.fromEntries(people.flatMap((p) => ((w) => (w ? [[p, w]] : []))(watchOf(r)))),
});

async function world(seed: number) {
  const r = random(seed);
  const tmp = fsSync.realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-random-")));
  const [movies, tv] = [path.join(tmp, "movies"), path.join(tmp, "tv")];
  await fs.mkdir(movies);
  await fs.mkdir(tv);
  const db = openDatabase(":memory:");
  const people = PEOPLE.slice(0, r.int(1, 3));
  const count = r.chance(0.3) ? 2 : 1;
  const hosts = ["media", "zwei"].slice(0, count);
  const servers = hosts.map(() => new FakeJellyfin());
  for (const s of servers) s.users = people.map((p) => ({ id: p, name: p }));
  const units: Unit[] = [];
  const write = async (file: string) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, path.basename(file));
    return file;
  };
  const everywhere = (item: Omit<FakeItem, "watch">, watch?: (server: number) => Record<string, Watch>) => {
    for (const [n, s] of servers.entries()) s.items.push({ ...item, watch: watch?.(n) });
  };
  /** Puts a film or episode on every server, now and then not on the second one. */
  const serve = (unit: Unit, at: string, quiet: boolean, extra: Omit<FakeItem, "watch" | "added">, inLibrary = true) =>
    servers.forEach((s, n) => {
      if (n > 0 && r.chance(0.04)) {
        if (inLibrary) unit.lacking.add(n);
        return;
      }
      const item = itemOf(r, people, quiet, n, at);
      s.items.push({ ...extra, added: item.added, watch: item.watch });
      unit.items.push(item);
    });
  const unitOf = (name: string, season: number | null, running = false, show: Record<string, Watch>[] = []): Unit => ({
    name,
    season,
    items: [],
    show,
    running,
    videos: [],
    own: [],
    lacking: new Set(),
  });
  /** A path only the server knows: the file has to be found by its IDs. */
  const elsewhere = (video: string) => `/elsewhere/mnt/${path.basename(video)}`;

  /** Folder art: it goes with a film only when the folder is that film's alone. */
  const art = new Set<string>();
  for (let n = r.int(1, 3); n > 0; n--) {
    const name = `Film ${n}`;
    const flat = r.chance(0.2);
    const dir = flat ? movies : path.join(movies, r.chance(0.15) ? "Shared" : name);
    const video = await write(path.join(dir, `${name}.mkv`));
    const unit = unitOf(name, null);
    unit.videos.push(video);
    unit.own.push(video);
    if (r.chance(0.5)) unit.own.push(await write(path.join(dir, `${name}.de.srt`)));
    if (r.chance(0.5)) art.add(await write(path.join(dir, r.pick(["poster.jpg", "folder.jpg"]))));
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: `${n}`, kind: "movie", title: name, rootFolder: movies });
    upsertLibraryFile(db, { titleId: title.id, path: video, size: 10 });
    const file = r.chance(0.15) ? elsewhere(video) : video;
    serve(unit, "film", r.chance(0.3), { id: `m${n}`, type: "Movie", path: file, ids: { Tmdb: `${n}` } });
    units.push(unit);
  }
  for (const file of art) {
    const here = units.filter((u) => path.dirname(u.videos[0]!) === path.dirname(file));
    if (path.dirname(file) !== movies && here.length === 1) here[0]!.own.push(file);
  }
  for (let n = r.int(0, 2); n > 0; n--) {
    const name = `Serie ${n}`;
    const ended = r.chance(0.6);
    const seasons = r.int(1, 2);
    const upcoming = r.chance(0.1);
    const byIds = r.chance(0.15);
    const show = servers.map((): Record<string, Watch> => (r.chance(0.07) ? { [r.pick(people)]: { favorite: true } } : {}));
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: `s${n}`, kind: "series", title: name, rootFolder: tv });
    everywhere({ id: `s${n}`, type: "Series", ids: { Tmdb: `s${n}` }, status: ended ? "Ended" : "Continuing" }, (server) => show[server]!);
    if (upcoming) syncLibraryEpisodes(db, title.id, [{ season: seasons, episode: 9, airDate: "2027-03-01" }]);
    const poster = r.chance(0.5) ? await write(path.join(tv, name, "poster.jpg")) : undefined;
    for (let season = 1; season <= seasons; season++) {
      const quiet = r.chance(0.25);
      const unit = unitOf(name, season, season === seasons && (!ended || upcoming), show);
      // Without season folders: art there belongs to the whole series
      const dir = poster && r.chance(0.3) ? path.join(tv, name) : path.join(tv, name, `Season ${season}`);
      let e = 1;
      for (let left = r.int(1, 3); left > 0; left--) {
        // Now and then two episodes in one file
        const end = r.chance(0.15) ? e + 1 : undefined;
        const video = await write(path.join(dir, `${name} S0${season}E0${e}${end ? `-E0${end}` : ""}.mkv`));
        upsertLibraryFile(db, { titleId: title.id, path: video, size: 10, season, episode: e, episodeEnd: end });
        serve(unit, `${season}x${e}`, quiet, {
          id: `e${n}-${season}-${e}`,
          type: "Episode",
          path: byIds ? elsewhere(video) : video,
          seriesId: `s${n}`,
          season,
          episode: e,
          episodeEnd: end,
        });
        unit.videos.push(video);
        unit.own.push(video);
        if (r.chance(0.3)) unit.own.push(await write(video.replace(".mkv", ".de.srt")));
        e = (end ?? e) + 1;
      }
      if (r.chance(0.15)) {
        const extra = { id: `x${n}-${season}`, type: "Episode" as const, path: "/elsewhere/x.mkv", seriesId: `s${n}`, season, episode: 9 };
        serve(unit, `${season}x9`, quiet, extra, false);
      }
      units.push(unit);
    }
  }
  // A season of an anime that is an entry of its own: the server counts it as season k of one series
  if (r.chance(0.3)) {
    const name = "Anime";
    const ended = r.chance(0.5);
    const k = r.int(1, 3);
    const later = r.chance(0.3);
    const show = servers.map((): Record<string, Watch> => (r.chance(0.07) ? { [r.pick(people)]: { favorite: true } } : {}));
    const title = upsertLibraryTitle(db, {
      provider: "anidb",
      externalId: "a",
      kind: "series",
      title: name,
      rootFolder: tv,
      seasonsAsEntries: true,
    });
    everywhere({ id: "a", type: "Series", status: ended ? "Ended" : "Continuing" }, (server) => show[server]!);
    const unit = unitOf(name, 1, !ended && !later, show);
    const quiet = r.chance(0.25);
    const byIds = r.chance(0.1);
    for (let e = 1, total = r.int(1, 2); e <= total; e++) {
      const video = await write(path.join(tv, name, `${name} - 0${e}.mkv`));
      upsertLibraryFile(db, { titleId: title.id, path: video, size: 10, season: 1, episode: e });
      serve(unit, `${k}x${e}`, quiet, {
        id: `a${e}`,
        type: "Episode",
        path: byIds ? elsewhere(video) : video,
        seriesId: "a",
        season: k,
        episode: e,
      });
      unit.videos.push(video);
      unit.own.push(video);
    }
    // By its number alone it is not found
    if (byIds) for (const n of servers.keys()) unit.lacking.add(n);
    if (later) everywhere({ id: "a-next", type: "Episode", path: "/elsewhere/next.mkv", seriesId: "a", season: k + 1, episode: 1 });
    units.push(unit);
  }

  // Older versions some videos replaced, noted as a job does it
  const backups: Backup[] = [];
  const jobId = createJob(db, {
    kind: "manual",
    sourcePaths: [movies],
    config: { mode: "media", action: "test", conflictPolicy: "skip" },
  }).id;
  for (const video of units.flatMap((u) => u.videos)) {
    if (!r.chance(0.3)) continue;
    const kind = r.pick(["same", "same", "another file", "another title"] as const);
    const file = await write(`${video}.namarr-bak-${backups.length}`);
    const st = await fs.stat(video);
    const best = { provider: "tmdb", id: "other", kind: "movie" };
    const jobItemId =
      kind === "another title" ? insertItems(db, [{ jobId, sourcePath: file, state: "done", matchJson: { best } as never }])[0]!.id : null;
    insertOperation(db, {
      jobId: null,
      jobItemId,
      action: "move",
      fromPath: "/downloads/x.mkv",
      toPath: video,
      size: st.size,
      inode: kind === "another file" ? st.ino + 1_000_000 : st.ino,
      backupPath: file,
      createdDirs: [],
      executedAt: new Date(NOW - 100 * DAY),
    });
    backups.push({ video, path: file, same: kind === "same" });
  }

  setSettings(db, {
    folders: [
      { path: movies, name: "Movies", kind: "movies" },
      { path: tv, name: "TV", kind: "series" },
    ],
    libraryRefresh: hosts.map((host) => ({ kind: "jellyfin" as const, url: `http://${host}:8096`, token: "t" })),
    backupDays: 30,
  });
  const everyone: Chosen[] = hosts.flatMap((_, server) => people.map((id) => ({ server, id })));
  const chosen = r.chance(0.7) ? everyone : r.shuffle([...everyone]).slice(0, r.int(1, everyone.length));
  const mode = r.chance(0.6) ? ("all" as const) : ("any" as const);
  setSettings(db, { watched: { users: chosen.map((c) => `jellyfin:${hosts[c.server]}:8096:${c.id}`), mode } });

  // Sometimes a person is not in the answer any more, or a server says less about one
  const lost = r.chance(0.1) ? r.pick(everyone) : undefined;
  if (lost) servers[lost.server]!.users = servers[lost.server]!.users.filter((u) => u.id !== lost.id);
  const mute = r.chance(0.1) ? { ...r.pick(everyone), field: r.pick(["Played", "PlayCount", "IsFavorite"]) } : undefined;
  const answers = servers.map((s) => s.fetch);
  const fetch = async (url: string, init: RequestInit) => {
    const server = hosts.indexOf(new URL(url).hostname);
    const res = await answers[server]!(url, init);
    if (!mute || mute.server !== server || new URL(url).searchParams.get("userId") !== mute.id) return res;
    const body = (await res.json()) as { Items: { UserData: Record<string, unknown> }[] };
    for (const i of body.Items) delete i.UserData[mute.field];
    return new Response(JSON.stringify(body));
  };
  const is = (c?: Chosen) => Boolean(c && chosen.some((x) => x.server === c.server && x.id === c.id));
  const silent = is(mute);
  const missing = is(lost);

  /** The reference: every condition spelled out on the model. */
  const used = [...new Set(chosen.map((c) => c.server))];
  const firstSign = used.map((server) =>
    Math.min(
      Number.POSITIVE_INFINITY,
      ...units.flatMap((u) =>
        u.items
          .filter((i) => i.server === server)
          .flatMap((i) => chosen.flatMap((c) => (c.server === server && i.watch[c.id]?.at ? [Date.parse(i.watch[c.id]!.at!)] : []))),
      ),
    ),
  );
  const allowed = (u: Unit, category: "seen" | "never", years: number): boolean => {
    if (missing || silent || u.running || used.some((s) => u.lacking.has(s))) return false;
    const before = NOW - years * YEAR;
    const items = u.items.filter((i) => used.includes(i.server));
    const states = items.flatMap((i) => chosen.flatMap((c) => (c.server === i.server ? [i.watch[c.id] ?? {}] : [])));
    if (chosen.some((c) => u.show[c.server]?.[c.id]?.favorite) || states.some((s) => s.favorite || s.position)) return false;
    if (items.some((i) => !i.added)) return false;
    const touched = states.filter((s) => s.seen || s.plays || s.position || s.at);
    const episodes = [...new Set(items.map((i) => i.at))];
    const sawAll = (c: Chosen) =>
      episodes.every((at) => {
        const own = items.filter((i) => i.at === at && i.server === c.server);
        return own.length > 0 && own.every((i) => i.watch[c.id]?.seen);
      });
    const seen = mode === "all" ? chosen.every(sawAll) : chosen.some(sawAll);
    if (category === "seen")
      return seen && touched.every((s) => s.at && Date.parse(s.at) < before) && items.every((i) => Date.parse(i.added) < before);
    return !seen && !touched.length && items.every((i) => Math.max(Date.parse(i.added), firstSign[used.indexOf(i.server)]!) < before);
  };

  const bus = new EventBus();
  let library!: LibraryService;
  const jobs = new JobService({
    db,
    bus,
    provider: () => new DemoProvider(),
    log: { info: () => {}, error: () => {} },
    notify: async () => {},
    notifyInbox: async () => {},
    onUndone: (ops) => library.syncUndoneOperations(ops),
  });
  library = new LibraryService({
    db,
    bus,
    jobs,
    provider: () => undefined,
    log: { info: () => {}, error: () => {}, warn: () => {} } as never,
  });
  const service = () =>
    new WatchedService({
      db,
      bus: new EventBus(),
      log: { info: () => {}, error: () => {} },
      pathMap: [],
      inFileQueue: (work) => work(),
      refresh: async () => {},
      fetch,
      now: () => NOW,
    });

  const disk = async () =>
    (await fs.readdir(tmp, { recursive: true, withFileTypes: true }))
      .filter((e) => !e.isDirectory())
      .map((e) => path.join(e.parentPath, e.name))
      .sort();
  const shelf = () => ({
    files: listLibraryFiles(db)
      .map((f) => `${f.path} ${f.season} ${f.episode}`)
      .sort(),
    titles: listLibraryTitles(db)
      .map((t) => `${t.kind} ${t.externalId} ${t.title}`)
      .sort(),
  });
  return { r, tmp, db, servers, units, backups, allowed, service, jobs, disk, shelf, missing };
}

const unitName = (u: { title: string; season: number | null }) => `${u.title}/${u.season}`;

type Tally = { listed: number; moved: number; cleaned: number; kept: number; faults: Record<string, number> };

async function run(seed: number, tally: Tally) {
  const w = await world(seed);
  const { r, db } = w;
  const at = `seed ${seed}`;
  const initial = { disk: await w.disk(), shelf: w.shelf() };
  try {
    let watched = w.service();
    const category = r.chance(0.7) ? "seen" : "never";
    const years = r.pick([1, 2]);
    const overview = await watched.overview(true);
    for (const c of ["seen", "never"] as const) {
      const got = overview.units.filter((u) => isListed(u, c, years, NOW)).map(unitName);
      const want = w.units.filter((u) => w.allowed(u, c, years)).map((u) => unitName({ title: u.name, season: u.season }));
      // Never more than allowed, and nothing held back that is
      expect(got.sort(), `${at}: listed as ${c}`).toEqual(want.sort());
      tally.listed += got.length;
    }
    const listed = overview.units.filter((u) => isListed(u, category, years, NOW));
    if (!listed.length) return;

    const picked = r.shuffle(listed).slice(0, r.int(1, listed.length));
    const previews = (
      await watched.preview(
        picked.map((u) => u.key),
        category,
        years,
      )
    ).flatMap((p) => ("signature" in p ? [p] : []));
    const truthOf = (p: { title: string; season: number | null }) => w.units.find((u) => u.name === p.title && u.season === p.season)!;
    for (const p of previews) {
      const files = p.files.map((f) => f.path);
      for (const f of files) expect(truthOf(p).own, `${at}: ${f} shown for ${unitName(p)}`).toContain(f);
      for (const v of truthOf(p).videos) expect(files, at).toContain(v);
    }

    // Somebody watches one again in between
    const rewatched = previews.length && r.chance(0.15) ? r.pick(previews) : undefined;
    if (rewatched)
      for (const i of truthOf(rewatched).items) for (const u of w.servers[i.server]!.users) i.watch[u.id] = { seen: true, at: DATES[3] };

    const fault = r.chance(0.55) ? r.pick<Fault>(["error", "arrived", "crash"]) : undefined;
    const when = r.int(1, 5);
    const second = r.chance(0.2) ? when + r.int(1, 3) : 0;
    let count = 0;
    inject.rename = () => {
      count++;
      if (count === when) return fault;
      return fault === "error" && count === second ? "error" : undefined;
    };
    const chosen = previews.map((p) => ({ key: p.key, signature: p.signature }));
    let results: Awaited<ReturnType<typeof watched.remove>> | undefined;
    const crash = new Promise<void>((resolve) => (inject.crashed = resolve));
    if (chosen.length) await Promise.race([watched.remove(chosen, category, years, 30).then((x) => (results = x)), crash]);
    inject.rename = undefined;
    if (fault && count >= when) tally.faults[fault] = (tally.faults[fault] ?? 0) + 1;
    watched = w.service();
    await watched.recover();

    const after = await w.disk();
    const gone = initial.disk.filter((f) => !after.includes(f));
    const previewed = new Set(previews.flatMap((p) => p.files.map((f) => f.path)));
    tally.moved += gone.length;
    for (const f of gone) expect(previewed, `${at}: ${f} moved`).toContain(f);
    if (rewatched)
      expect(
        gone.filter((f) => truthOf(rewatched).videos.includes(f)),
        `${at}: watched again`,
      ).toEqual([]);
    for (const res of results ?? []) {
      const files = previews.find((p) => p.key === res.key)!.files.map((f) => f.path);
      const left = files.filter((f) => gone.includes(f));
      if (res.status === "deleted") expect(left, `${at}: all of it`).toEqual(files);
      else if (!res.reason?.includes("gone_error_half")) expect(left, `${at}: none of it after ${res.reason}`).toEqual([]);
    }
    // History and library tell what the disk says
    const ops = listOperations(db).filter((o) => o.action === "delete");
    expect(ops.map((o) => o.fromPath).sort(), `${at}: history`).toEqual(gone);
    for (const o of ops) expect(after, at).toContain(o.toPath);
    expect(
      listLibraryFiles(db)
        .map((f) => f.path)
        .sort(),
      `${at}: library`,
    ).toEqual(initial.disk.filter((f) => f.endsWith(".mkv") && !gone.includes(f)));

    if (r.chance(0.3)) {
      // The backups are cleaned up: a last copy goes only if exactly its file was deleted and the time is over
      const stays = async () => (await w.disk()).filter((f) => w.backups.some((b) => b.path === f));
      const deleted = w.backups.filter((b) => gone.includes(b.video));
      await deleteBackups(db, { olderThanDays: 30 }, NOW + 29 * DAY);
      expect(await stays(), `${at}: before the time`).toEqual(deleted.map((b) => b.path).sort());
      for (const o of ops) expect(await w.disk(), `${at}: before the time`).toContain(o.toPath);
      await deleteBackups(db, { olderThanDays: 30 }, NOW + 31 * DAY);
      await deleteBackups(db, {}, NOW + 31 * DAY);
      const last = deleted.filter((b) => !b.same);
      expect(await stays(), `${at}: after the time`).toEqual(last.map((b) => b.path).sort());
      tally.kept += last.length;
      tally.cleaned += deleted.length - last.length;
      return;
    }

    for (const o of r.shuffle([...ops])) {
      const undone = await w.jobs.undo({ operationIds: [o.id] });
      expect(undone.failed, at).toEqual([]);
    }
    expect(await w.disk(), `${at}: disk after undo`).toEqual(initial.disk);
    expect(w.shelf(), `${at}: library after undo`).toEqual(initial.shelf);
  } finally {
    inject.rename = undefined;
    db.$client.close();
    await fs.rm(w.tmp, { recursive: true, force: true });
  }
}

describe("Kann weg mit zufälligen Bibliotheken", () => {
  it("nennt genau, was eine einfache Gegenrechnung erlaubt, Rückgängig stellt alles her, und keine letzte Kopie geht", async () => {
    const tally: Tally = { listed: 0, moved: 0, cleaned: 0, kept: 0, faults: {} };
    for (let seed = 1; seed <= SEEDS; seed++) await run(seed, tally);
    // Otherwise it tests nothing
    expect(tally.listed).toBeGreaterThan(SEEDS / 3);
    expect(tally.moved).toBeGreaterThan(SEEDS / 4);
    expect(tally.cleaned).toBeGreaterThan(SEEDS / 100);
    expect(tally.kept).toBeGreaterThan(SEEDS / 100);
    expect(Object.keys(tally.faults).sort()).toEqual(["arrived", "crash", "error"]);
    console.info(tally);
  }, 600_000);
});
