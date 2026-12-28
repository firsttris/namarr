/**
 * Random days in the life of a library: films are chosen, watched again, made favourites, matched anew, leave and come
 * back, get a second copy, and the media server is taken out and entered again. Against a reference that only knows the
 * rule: nothing protected, and nothing the user did not choose in its present state, is ever ticked or deleted.
 */
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  openDatabase,
  reassignLibraryTitle,
  removeLibraryFileByPath,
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

type Film = { name: string; tmdb: string; titleId: number; file: string; arrivals: number; copies: string[] };

async function run(seed: number, tally: { ticked: number; deleted: number }) {
  const r = random(seed);
  const tmp = fsSync.realpathSync(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-days-")));
  const root = path.join(tmp, "movies");
  const db = openDatabase(":memory:");
  const server = [{ kind: "jellyfin" as const, url: "http://media:8096", token: "t" }];
  setSettings(db, { folders: [{ path: root, name: "Movies", kind: "movies" }], libraryRefresh: server });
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
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: tmdb, kind: "movie", title: name, rootFolder: root });
    upsertLibraryFile(db, { titleId: title.id, path: file, size: name.length });
    jellyfin.items.push({ id: `m${tmdb}`, type: "Movie", path: file, ids: { Tmdb: tmdb } });
    films.push({ name, tmdb, titleId: title.id, file, arrivals: 1, copies: [`m${tmdb}`] });
  }
  const itemsOf = (f: Film) => jellyfin.items.filter((i) => f.copies.includes(i.id));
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
        ? itemsOf(f)
            // "No favourite" and no entry at all are the same state
            .map((i) => i.watch?.anna)
            .filter((w) => w?.favorite || w?.at !== undefined)
        : "unknown",
    ]);
  const protectedNow = async (f: Film) =>
    (await known()) &&
    itemsOf(f).some((i) => {
      const w = i.watch?.anna;
      return w?.favorite || (w?.at !== undefined && clock - Date.parse(w.at) < HALF_YEAR);
    });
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
    const item = r.pick(itemsOf(f));
    item.watch = { anna: w };
  };
  for (let step = 0; step < 25 && films.length; step++) {
    const at = `seed ${seed} step ${step}`;
    const f = r.pick(films);
    switch (r.pick(["choose", "choose", "choose", "page", "watch", "favorite", "time", "rematch", "gone", "copy", "server", "delete"])) {
      case "choose": {
        // Sometimes on the page as it was a while ago
        const seen = r.chance(0.6) ? await look() : page;
        const item = seen.items.find((i) => i.title === f.name);
        if (!item) break;
        // A title that left since the page was loaded is refused
        const taken = await sortOut.choose(item.key, "go", item.mark).then(
          () => true,
          () => false,
        );
        if (taken) chosen.set(f.name, seen.states.get(f.name)!);
        break;
      }
      case "page":
        page = await look();
        break;
      case "watch":
        clock += 86_400_000;
        watch(f, { seen: true, at: new Date(clock).toISOString() });
        break;
      case "favorite":
        watch(f, { favorite: r.chance(0.7) });
        break;
      case "time":
        clock += r.int(1, 2) * HALF_YEAR + 86_400_000;
        break;
      case "rematch": {
        const tmdb = `${++ids}`;
        reassignLibraryTitle(db, f.titleId, { provider: "tmdb", externalId: tmdb, title: f.name });
        for (const i of itemsOf(f)) i.ids = { Tmdb: tmdb };
        f.tmdb = tmdb;
        chosen.delete(f.name);
        break;
      }
      case "gone": {
        removeLibraryFileByPath(db, f.file);
        if (r.chance(0.5)) await sortOut.overview(true);
        const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: f.tmdb, kind: "movie", title: f.name, rootFolder: root });
        f.titleId = title.id;
        upsertLibraryFile(db, { titleId: title.id, path: f.file, size: f.name.length });
        f.arrivals++;
        break;
      }
      case "copy": {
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
          tally.deleted++;
        }
        break;
      }
    }

    const o = await sortOut.overview(true);
    if (waiting) expect(o.items, `${at}: the server is gone`).toEqual([]);
    for (const film of films) {
      // What was protected once when looked at is chosen no longer
      if (await protectedNow(film)) chosen.delete(film.name);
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
    const tally = { ticked: 0, deleted: 0 };
    for (let seed = 1; seed <= SEEDS; seed++) await run(seed, tally);
    // Otherwise it tests nothing
    expect(tally.ticked).toBeGreaterThan(SEEDS);
    expect(tally.deleted).toBeGreaterThan(SEEDS / 6);
  }, 600_000);
});
