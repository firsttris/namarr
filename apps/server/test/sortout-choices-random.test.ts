/**
 * Random days in the life of a library: films and seasons are chosen (also from a page left open) or kept, watched
 * again, made favourites, matched anew, leave and come back, get a second copy, are sorted in anew from the download
 * folder, the server loses and finds them, and it is taken out of the settings and entered again. Against a reference
 * that only knows the rule: nothing protected, and nothing the user did not choose in its present state, is ever ticked
 * or deleted; and a "keep" is only undone by a choice that holds.
 */
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  insertOperation,
  listKeeps,
  openDatabase,
  reassignLibraryTitle,
  removeLibraryFileByPath,
  replaceImdbRatings,
  saveOmdbRating,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { SortOutService } from "~/server/sortout.server";
import { WatchedService } from "~/server/watched.server";
import { FakeJellyfin, type Watch } from "./fake-media";

/** `SORTOUT_DAYS=500` for a long run. */
const SEEDS = Number(process.env.SORTOUT_DAYS) || 60;
const HALF_YEAR = 0.5 * 365.25 * 86_400_000;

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
  };
};

/** A film, or the only season of a series. */
type Film = {
  name: string;
  series: boolean;
  tmdb: string;
  titleId: number;
  file: string;
  arrivals: number;
  copies: string[];
  /** When namarr last brought it from the download folder. */
  arrived?: number;
};

async function run(seed: number, tally: { ticked: number; deleted: number; seasons: number; critics: number }) {
  const r = random(seed);
  const tmp = fsSync.realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-days-")));
  const root = path.join(tmp, "movies");
  const db = openDatabase(":memory:");
  const server = [{ kind: "jellyfin" as const, url: "http://media:8096", token: "t" }];
  const shows = path.join(tmp, "tv");
  // The downloads are a folder of namarr's too, as the installation guide sets them up
  const downloads = path.join(tmp, "downloads");
  const folders = [
    { path: root, name: "Movies", kind: "movies" as const },
    { path: shows, name: "TV", kind: "series" as const },
    { path: downloads, name: "Downloads", kind: "folder" as const },
  ];
  setSettings(db, { folders, libraryRefresh: server, imdb: { enabled: true } });
  const jellyfin = new FakeJellyfin();
  jellyfin.users = [{ id: "anna", name: "Anna" }];
  // So that "never watched" can be told
  jellyfin.items.push({ id: "sign", type: "Movie", path: "/x", watch: { anna: { seen: true, at: "2019-01-01T00:00:00Z" } } });
  let clock = Date.parse("2026-12-01T00:00:00Z");
  const watched = new WatchedService({
    db,
    bus: new EventBus(),
    log: { info: () => {}, error: () => {} },
    pathMap: [],
    inFileQueue: (work) => work(),
    refresh: async () => {},
    fetch: (url, init) => jellyfin.fetch(url, init),
    now: () => clock,
  });
  const sortOut = new SortOutService({ db, watched, now: () => clock });
  const confirm = () => watched.choose(["jellyfin:media:8096:anna"], "all");
  await confirm();

  const films: Film[] = [];
  let ids = 0;
  for (let n = r.int(2, 4); n > 0; n--) {
    const name = `Film ${n}`;
    const file = path.join(root, name, `${name}.mkv`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, name);
    const tmdb = `${++ids}`;
    const title = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: tmdb,
      kind: "movie",
      title: name,
      imdbId: `tt${tmdb}`,
      rootFolder: root,
    });
    upsertLibraryFile(db, { titleId: title.id, path: file, size: name.length });
    jellyfin.items.push({ id: `m${tmdb}`, type: "Movie", path: file, ids: { Tmdb: tmdb } });
    films.push({ name, series: false, tmdb, titleId: title.id, file, arrivals: 1, copies: [`m${tmdb}`] });
  }
  /** The title and file of an entry, as a scan of the library adds them. */
  const shelve = (f: Pick<Film, "name" | "series" | "tmdb" | "file">) => {
    const title = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: f.tmdb,
      kind: f.series ? "series" : "movie",
      title: f.name,
      rootFolder: f.series ? shows : root,
    });
    const at = f.series ? { season: 1, episode: 1 } : {};
    upsertLibraryFile(db, { titleId: title.id, path: f.file, size: f.name.length, ...at });
    return title.id;
  };
  const marks = new Map<string, FakeJellyfin["items"][number]>();
  for (let n = r.int(0, 2); n > 0; n--) {
    const name = `Serie ${n}`;
    const file = path.join(shows, name, "Season 1", `${name} S01E01.mkv`);
    await fs.mkdir(path.dirname(file), { recursive: true });
    await fs.writeFile(file, name);
    const tmdb = `${++ids}`;
    const entry = { name, series: true, tmdb, file };
    const show: FakeJellyfin["items"][number] = { id: `s${tmdb}`, type: "Series", ids: { Tmdb: tmdb }, status: "Ended" };
    marks.set(name, show);
    jellyfin.items.push(show, { id: `e${tmdb}`, type: "Episode", path: file, seriesId: `s${tmdb}`, season: 1, episode: 1 });
    films.push({ ...entry, titleId: shelve(entry), arrivals: 1, copies: [`e${tmdb}`] });
  }
  const itemsOf = (f: Film) => jellyfin.items.filter((i) => f.copies.includes(i.id));
  /** Items the server does not have for now. */
  const lost = new Map<string, FakeJellyfin["items"]>();
  /** New critics' ratings from either source, or the feature turned on or off, and users' ratings that move. */
  const criticsChange = (f: Film) => {
    const what = r.int(0, 3);
    if (what === 0) setSettings(db, { critics: { enabled: r.chance(0.7) } });
    else if (what === 1) {
      const critic = r.chance(0.8) ? r.pick([15, 30, 90]) : undefined;
      for (const i of jellyfin.items) if (f.copies.includes(i.id)) i.critic = critic;
    } else if (what === 2) {
      const [tomatoes, metascore] = [r.pick([null, 5, 95]), r.pick([null, 20, 80])];
      saveOmdbRating(db, { imdbId: `tt${f.tmdb}`, tomatoes, metascore, fetchedAt: clock });
    } else replaceImdbRatings(db, [{ imdbId: `tt${f.tmdb}`, rating: r.pick([3, 6, 8]), votes: 5000 }]);
  };
  const known = () => watched.read(false).then((s) => s.data.length > 0);
  let configured = true;
  /** Whether the server is gone and nobody said to go on without it. */
  let waiting = false;

  /** What the reference knows of a film now; a choice holds only while this stays. */
  const stateOf = async (f: Film) =>
    JSON.stringify([
      f.tmdb,
      f.arrivals,
      (await known())
        ? [
            itemsOf(f).length > 0,
            ...[...itemsOf(f), ...(f.series ? [marks.get(f.name)!] : [])]
              // "No favourite" and no entry at all are the same state
              .map((i) => i.watch?.anna)
              .filter((w) => w?.favorite || w?.at !== undefined),
          ]
        : "unknown",
    ]);
  const protectedNow = async (f: Film) =>
    (f.arrived !== undefined && clock - f.arrived < HALF_YEAR) ||
    ((await known()) &&
      [...itemsOf(f), ...(f.series ? [marks.get(f.name)!] : [])].some((i) => {
        const w = i.watch?.anna;
        return w?.favorite || (w?.at !== undefined && clock - Date.parse(w.at) < HALF_YEAR);
      }));
  const kept = new Set<string>();
  /** The choices to go, with the state they were made in. */
  const chosen = new Map<string, string>();
  /** What the page shows, and what the reference knows of each film at that moment. */
  const look = async () => {
    const items = (await sortOut.overview(true)).items;
    return { items, states: new Map(await Promise.all(films.map(async (f) => [f.name, await stateOf(f)] as const))) };
  };
  /** As a page left open shows it. */
  let page = await look();

  const watch = (f: Film, w: Watch) => {
    const items = itemsOf(f);
    if (items.length) r.pick(items).watch = { anna: w };
  };
  for (let step = 0; step < 25 && films.length; step++) {
    const at = `seed ${seed} step ${step}`;
    const f = r.pick(films);
    switch (
      r.pick([
        "choose",
        "choose",
        "choose",
        "page",
        "watch",
        "favorite",
        "time",
        "rematch",
        "gone",
        "copy",
        "lose",
        "arrive",
        "keep",
        "server",
        "delete",
        "critics",
        "critics",
      ])
    ) {
      case "critics": {
        const before = (await sortOut.overview(true)).items.filter((i) => i.choice === "go").map((i) => i.title);
        criticsChange(f);
        const after = (await sortOut.overview(true)).items.filter((i) => i.choice === "go").map((i) => i.title);
        expect(after, `${at}: a critics' rating ended a choice`).toEqual(expect.arrayContaining(before));
        tally.critics += before.length;
        break;
      }
      case "choose": {
        // Sometimes on the page as it was a while ago
        const seen = r.chance(0.6) ? await look() : page;
        const item = seen.items.find((i) => i.title === f.name);
        // While the server is gone nothing is judged: what was kept is left alone then
        if (!item || (waiting && kept.has(f.name))) break;
        // A title that left since the page was loaded is refused
        const taken = await sortOut.choose(item.key, "go", item.mark).then(
          () => true,
          () => false,
        );
        if (!taken) break;
        chosen.set(f.name, seen.states.get(f.name)!);
        if (seen.states.get(f.name) === (await stateOf(f)) && !(await protectedNow(f))) kept.delete(f.name);
        break;
      }
      case "page":
        page = await look();
        break;
      case "watch":
        clock += 86_400_000;
        watch(f, { seen: true, at: new Date(clock).toISOString() });
        break;
      case "favorite": {
        const favorite = r.chance(0.7);
        if (f.series && r.chance(0.5)) marks.get(f.name)!.watch = { anna: { favorite } };
        else watch(f, { favorite });
        break;
      }
      case "keep": {
        const item = (await sortOut.overview(true)).items.find((i) => i.title === f.name);
        if (!item) break;
        await sortOut.choose(item.key, "keep");
        kept.add(f.name);
        chosen.delete(f.name);
        break;
      }
      case "arrive":
        insertOperation(db, {
          jobId: null,
          jobItemId: null,
          action: "move",
          fromPath: path.join(downloads, `${f.name}.mkv`),
          toPath: f.file,
          size: f.name.length,
          inode: 1,
          createdDirs: [],
          executedAt: new Date(clock),
        } as never);
        f.arrived = clock;
        break;
      case "lose": {
        const gone = lost.get(f.name);
        if (gone) {
          jellyfin.items.push(...gone);
          lost.delete(f.name);
        } else {
          lost.set(f.name, itemsOf(f));
          jellyfin.items = jellyfin.items.filter((i) => !f.copies.includes(i.id));
        }
        break;
      }
      case "time":
        clock += r.int(1, 2) * HALF_YEAR + 86_400_000;
        break;
      case "rematch": {
        const tmdb = `${++ids}`;
        reassignLibraryTitle(db, f.titleId, { provider: "tmdb", externalId: tmdb, title: f.name });
        const all = [...itemsOf(f), ...(lost.get(f.name) ?? [])];
        for (const i of f.series ? [marks.get(f.name)!] : all) i.ids = { Tmdb: tmdb };
        f.tmdb = tmdb;
        chosen.delete(f.name);
        break;
      }
      case "gone": {
        removeLibraryFileByPath(db, f.file);
        if (r.chance(0.5)) await sortOut.overview(true);
        f.titleId = shelve(f);
        f.arrivals++;
        break;
      }
      case "copy": {
        if (f.series) break;
        const id = `c${++ids}`;
        const w: Watch | undefined = r.chance(0.4)
          ? { favorite: true }
          : r.chance(0.5)
            ? { seen: true, at: new Date(clock).toISOString() }
            : undefined;
        jellyfin.items.push({ id, type: "Movie", path: `/server/${id}.mkv`, ids: { Tmdb: f.tmdb }, watch: w && { anna: w } });
        f.copies.push(id);
        break;
      }
      case "server":
        if (configured) {
          setSettings(db, { libraryRefresh: [] });
          configured = false;
          waiting = true;
          if (r.chance(0.5)) {
            watched.forgetPeople();
            waiting = false;
          }
        } else {
          setSettings(db, { libraryRefresh: server });
          configured = true;
          waiting = false;
          await confirm();
        }
        break;
      case "delete": {
        const ticked = (await sortOut.overview(true)).items.filter((i) => i.choice === "go");
        if (!ticked.length) break;
        const previews = await sortOut.preview(ticked.map((i) => i.key));
        const results = await sortOut.remove(previews.flatMap((p) => ("signature" in p ? [{ key: p.key, signature: p.signature }] : [])));
        for (const result of results) {
          if (result.status !== "deleted") continue;
          const film = films.find((x) => x.name === result.title)!;
          expect(chosen.get(film.name), `${at}: ${film.name} deleted without being chosen so`).toBe(await stateOf(film));
          expect(await protectedNow(film), `${at}: ${film.name} deleted though protected`).toBe(false);
          films.splice(films.indexOf(film), 1);
          chosen.delete(film.name);
          kept.delete(film.name);
          tally.deleted++;
          if (film.series) tally.seasons++;
        }
        break;
      }
    }

    const o = await sortOut.overview(true);
    if (waiting) expect(o.items, `${at}: the server is gone`).toEqual([]);
    for (const film of films) {
      // What was protected once when looked at is chosen no longer
      if (!waiting && (await protectedNow(film))) chosen.delete(film.name);
      if (!waiting && kept.has(film.name))
        expect(
          listKeeps(db).map((k) => k.title),
          `${at}: ${film.name} is kept`,
        ).toContain(film.name);
      const item = o.items.find((i) => i.title === film.name);
      if (item) expect(await protectedNow(film), `${at}: ${film.name} listed though protected`).toBe(false);
      if (item?.choice !== "go") continue;
      tally.ticked++;
      expect(chosen.get(film.name), `${at}: ${film.name} ticked`).toBe(await stateOf(film));
    }
  }
  db.$client.close();
  await fs.rm(tmp, { recursive: true, force: true });
}

describe("Aussortieren über viele Tage", () => {
  it("hakt und löscht nie etwas Geschütztes oder etwas, das so nicht gewählt wurde", async () => {
    const tally = { ticked: 0, deleted: 0, seasons: 0, critics: 0 };
    for (let seed = 1; seed <= SEEDS; seed++) await run(seed, tally);
    // Otherwise it tests nothing
    expect(tally.ticked).toBeGreaterThan(SEEDS);
    expect(tally.deleted).toBeGreaterThan(SEEDS / 10);
    expect(tally.seasons).toBeGreaterThan(0);
    expect(tally.critics).toBeGreaterThan(0);
  }, 600_000);
});
