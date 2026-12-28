/**
 * Random libraries and media servers against a plain reference written from the model alone: nothing is listed or
 * moved that the reference does not agree to, exactly the previewed files move, and undo brings everything back,
 * whatever fails on the way.
 */
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  listLibraryFiles,
  listLibraryTitles,
  listOperations,
  openDatabase,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { describe, expect, it, vi } from "vitest";
import { isListed } from "~/lib/watched";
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
const YEAR = 365.25 * 86_400_000;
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

/** What the model knows of one item: the truth the reference goes by. */
type Item = { added?: string; watch: Record<string, Watch> };
type Unit = {
  name: string;
  season: number | null;
  items: Item[];
  /** Marks of the series: only favourites count. */
  show?: Record<string, Watch>;
  running: boolean;
  videos: string[];
  /** Everything that may go with it. */
  own: string[];
};

function watchOf(r: Random): Watch | undefined {
  const at = r.chance(0.08) ? undefined : r.pick(DATES.slice(0, r.chance(0.8) ? 2 : 4));
  const roll = r.int(1, 100);
  if (roll <= 62) return { seen: true, at };
  if (roll <= 66) return { position: 500, at };
  if (roll <= 70) return { plays: 1, at };
  if (roll <= 73) return { seen: true, at, favorite: true };
  return undefined;
}

const itemOf = (r: Random, people: string[], quiet: boolean): Item => ({
  added: r.chance(0.05) ? "" : r.chance(0.9) ? DATES[0] : DATES[3],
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
  const jellyfin = new FakeJellyfin();
  jellyfin.users = people.map((p) => ({ id: p, name: p }));
  const units: Unit[] = [];
  const write = async (file: string) => {
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, path.basename(file));
    return file;
  };
  const serve = (item: Item, extra: Omit<FakeItem, "watch" | "added">) =>
    jellyfin.items.push({ ...extra, added: item.added, watch: item.watch });

  /** Folder art: it goes with a film only when the folder is that film's alone. */
  const art = new Set<string>();
  for (let n = r.int(1, 3); n > 0; n--) {
    const name = `Film ${n}`;
    const flat = r.chance(0.2);
    const dir = flat ? movies : path.join(movies, r.chance(0.15) ? "Shared" : name);
    const video = await write(path.join(dir, `${name}.mkv`));
    const own = [video];
    if (r.chance(0.5)) own.push(await write(path.join(dir, `${name}.de.srt`)));
    if (r.chance(0.5)) art.add(await write(path.join(dir, r.pick(["poster.jpg", "folder.jpg"]))));
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: `${n}`, kind: "movie", title: name, rootFolder: movies });
    upsertLibraryFile(db, { titleId: title.id, path: video, size: 10 });
    const item = itemOf(r, people, r.chance(0.3));
    serve(item, { id: `m${n}`, type: "Movie", path: video, ids: { Tmdb: `${n}` } });
    units.push({ name, season: null, items: [item], running: false, videos: [video], own });
  }
  for (const file of art) {
    const here = units.filter((u) => path.dirname(u.videos[0]!) === path.dirname(file));
    if (path.dirname(file) !== movies && here.length === 1) here[0]!.own.push(file);
  }
  for (let n = r.int(0, 2); n > 0; n--) {
    const name = `Serie ${n}`;
    const ended = r.chance(0.6);
    const seasons = r.int(1, 2);
    const show: Item = { watch: r.chance(0.1) ? { [r.pick(people)]: { favorite: true } } : {} };
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: `s${n}`, kind: "series", title: name, rootFolder: tv });
    jellyfin.items.push({ id: `s${n}`, type: "Series", ids: { Tmdb: `s${n}` }, status: ended ? "Ended" : "Continuing", watch: show.watch });
    const poster = r.chance(0.5) ? await write(path.join(tv, name, "poster.jpg")) : undefined;
    for (let season = 1; season <= seasons; season++) {
      const quiet = r.chance(0.25);
      const unit: Unit = {
        name,
        season,
        items: [],
        show: show.watch,
        running: !ended && season === seasons,
        videos: [],
        own: [],
      };
      // Without season folders: art there belongs to the whole series
      const dir = poster && r.chance(0.3) ? path.join(tv, name) : path.join(tv, name, `Season ${season}`);
      for (let e = 1, count = r.int(1, 3); e <= count; e++) {
        const video = await write(path.join(dir, `${name} S0${season}E0${e}.mkv`));
        upsertLibraryFile(db, { titleId: title.id, path: video, size: 10, season, episode: e });
        const item = itemOf(r, people, quiet);
        serve(item, { id: `e${n}-${season}-${e}`, type: "Episode", path: video, seriesId: `s${n}`, season, episode: e });
        unit.items.push(item);
        unit.videos.push(video);
        unit.own.push(video);
        if (r.chance(0.3)) unit.own.push(await write(video.replace(".mkv", ".de.srt")));
      }
      if (r.chance(0.15)) {
        const item = itemOf(r, people, quiet);
        serve(item, { id: `x${n}-${season}`, type: "Episode", path: "/elsewhere/x.mkv", seriesId: `s${n}`, season, episode: 9 });
        unit.items.push(item);
      }
      units.push(unit);
    }
  }

  setSettings(db, {
    folders: [
      { path: movies, name: "Movies", kind: "movies" },
      { path: tv, name: "TV", kind: "series" },
    ],
    libraryRefresh: [{ kind: "jellyfin", url: "http://media:8096", token: "t" }],
  });
  const chosen = r.chance(0.7) ? people : r.shuffle([...people]).slice(0, r.int(1, people.length));
  const mode = r.chance(0.6) ? ("all" as const) : ("any" as const);
  setSettings(db, { watched: { users: chosen.map((p) => `jellyfin:media:8096:${p}`), mode } });

  // Sometimes a person is not in the answer any more, or the server says less about one
  const gone = r.chance(0.1) ? r.pick(people) : undefined;
  if (gone) jellyfin.users = jellyfin.users.filter((u) => u.id !== gone);
  const mute = r.chance(0.1) ? { person: r.pick(people), field: r.pick(["Played", "PlayCount", "IsFavorite"]) } : undefined;
  const real = jellyfin.fetch;
  jellyfin.fetch = async (url, init) => {
    const res = await real(url, init);
    if (!mute || new URL(url).searchParams.get("userId") !== mute.person) return res;
    const body = (await res.json()) as { Items: { UserData: Record<string, unknown> }[] };
    for (const i of body.Items) delete i.UserData[mute.field];
    return new Response(JSON.stringify(body));
  };
  const silent = Boolean(mute && chosen.includes(mute.person));
  const missing = Boolean(gone && chosen.includes(gone));

  /** The reference: every condition spelled out on the model. */
  const firstSign = Math.min(
    ...units.flatMap((u) => u.items.flatMap((i) => chosen.flatMap((p) => (i.watch[p]?.at ? [Date.parse(i.watch[p]!.at!)] : [])))),
    ...[Number.POSITIVE_INFINITY],
  );
  const allowed = (u: Unit, category: "seen" | "never", years: number): boolean => {
    if (missing || silent || u.running) return false;
    const before = NOW - years * YEAR;
    const states = u.items.flatMap((i) => chosen.map((p) => i.watch[p] ?? {}));
    if (chosen.some((p) => u.show?.[p]?.favorite) || states.some((s) => s.favorite || s.position)) return false;
    if (u.items.some((i) => !i.added)) return false;
    const touched = states.filter((s) => s.seen || s.plays || s.position || s.at);
    const sawAll = (p: string) => u.items.every((i) => i.watch[p]?.seen);
    const seen = mode === "all" ? chosen.every(sawAll) : chosen.some(sawAll);
    if (category === "seen")
      return seen && touched.every((s) => s.at && Date.parse(s.at) < before) && u.items.every((i) => Date.parse(i.added!) < before);
    return !seen && !touched.length && u.items.every((i) => Math.max(Date.parse(i.added!), firstSign) < before);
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
      fetch: (url, init) => jellyfin.fetch(url, init),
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
  return { r, tmp, db, jellyfin, units, allowed, service, jobs, disk, shelf, missing };
}

const unitName = (u: { title: string; season: number | null }) => `${u.title}/${u.season}`;

async function run(seed: number, tally: { listed: number; moved: number; faults: Record<string, number> }) {
  const w = await world(seed);
  const { r, db } = w;
  const at = `seed ${seed}`;
  const initial = { disk: await w.disk(), shelf: w.shelf() };
  try {
    let watched = w.service();
    const category = r.chance(0.7) ? "seen" : "never";
    const years = r.pick([1, 2]);
    const overview = await watched.overview(true);
    for (const c of ["seen", "never"] as const)
      for (const unit of overview.units.filter((u) => isListed(u, c, years, NOW))) {
        const truth = w.units.find((u) => u.name === unit.title && u.season === unit.season)!;
        expect(w.allowed(truth, c, years), `${at}: ${unitName(unit)} listed as ${c}`).toBe(true);
        tally.listed++;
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
    if (rewatched) for (const i of truthOf(rewatched).items) for (const u of w.jellyfin.users) i.watch[u.id] = { seen: true, at: DATES[3] };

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
    if (chosen.length) await Promise.race([watched.remove(chosen, category, years).then((x) => (results = x)), crash]);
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
    const ops = listOperations(db);
    expect(ops.map((o) => o.fromPath).sort(), `${at}: history`).toEqual(gone);
    for (const o of ops) expect(after, at).toContain(o.toPath);
    expect(
      listLibraryFiles(db)
        .map((f) => f.path)
        .sort(),
      `${at}: library`,
    ).toEqual(initial.disk.filter((f) => f.endsWith(".mkv") && !gone.includes(f)));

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
  it("nennt und verschiebt nie mehr, als eine einfache Gegenrechnung erlaubt, und Rückgängig stellt alles her", async () => {
    const tally = { listed: 0, moved: 0, faults: {} as Record<string, number> };
    for (let seed = 1; seed <= SEEDS; seed++) await run(seed, tally);
    // Otherwise it tests nothing
    expect(tally.listed).toBeGreaterThan(SEEDS / 3);
    expect(tally.moved).toBeGreaterThan(SEEDS / 4);
    expect(Object.keys(tally.faults).sort()).toEqual(["arrived", "crash", "error"]);
    console.info(tally);
  }, 600_000);
});
