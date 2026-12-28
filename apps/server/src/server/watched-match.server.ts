/**
 * Which files of the library are which items of the media servers, and what that says about each film and season.
 * Where it is not sure, a film or season is left out and counted; a title is never guessed.
 */
import { isParked } from "@namarr/core";
import type { LibraryFileRow, LibraryTitleRow } from "@namarr/db";
import { episodesOf, isExtra } from "~/lib/library-copies";
import type { Watch } from "~/lib/sortout";
import type { Unit, WatchedMode } from "~/lib/watched";
import { mapPath } from "./hook.server.ts";
import type { ServerItem, Target } from "./media-state.server.ts";

/** One server with the users on it whose state counts. */
export type ServerData = { kind: Target["kind"]; items: Map<string, ServerItem>; users: string[]; since?: number };

export type UnitFiles = Unit & { fileRows: LibraryFileRow[]; row: LibraryTitleRow };

export type Matched = { units: UnitFiles[]; unmatched: number };

const normal = (p: string) => p.normalize("NFC");

/** An index of one server: by path, by IDs, and the episodes of every series. */
function indexOf(data: ServerData, pathMap: [string, string][]) {
  const byPath = new Map<string, ServerItem[]>();
  const byId = new Map<string, ServerItem[]>();
  const episodes = new Map<string, ServerItem[]>();
  const seasons = new Map<string, ServerItem[]>();
  /** The highest season of each series. */
  const newest = new Map<string, number>();
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  for (const item of data.items.values()) {
    for (const p of item.paths) for (const spelled of new Set([normal(p), normal(mapPath(p, pathMap))])) push(byPath, spelled, item);
    if (item.kind === "movie" || item.kind === "series")
      for (const [source, id] of Object.entries(item.ids)) if (id) push(byId, `${item.kind}:${source}:${id}`, item);
    if (item.kind === "episode" && item.seriesId) {
      push(episodes, `${item.seriesId}:${item.season}`, item);
      newest.set(item.seriesId, Math.max(newest.get(item.seriesId) ?? 0, item.season ?? 0));
    }
    if (item.kind === "season" && item.seriesId) push(seasons, `${item.seriesId}:${item.season}`, item);
  }
  return { byPath, byId, episodes, seasons, newest };
}
type Index = ReturnType<typeof indexOf>;

const titleIds = (t: LibraryTitleRow) => ({
  tmdb: t.tmdbId ?? (t.provider === "tmdb" ? t.externalId : null),
  imdb: t.imdbId,
  tvdb: t.tvdbId ?? (t.provider === "tvdb" ? t.externalId : null),
});

/** Items of this kind that carry one of the title's IDs and none that says otherwise. */
function byTitle(index: Index, kind: "movie" | "series", title: LibraryTitleRow): ServerItem[] {
  const ids = titleIds(title);
  const found = new Set<ServerItem>();
  for (const [source, id] of Object.entries(ids)) if (id) for (const i of index.byId.get(`${kind}:${source}:${id}`) ?? []) found.add(i);
  return [...found].filter((i) =>
    Object.entries(ids).every(([source, id]) => !id || !i.ids[source as "tmdb"] || i.ids[source as "tmdb"] === id),
  );
}

/** DVD and absolute order, and seasons that are entries of their own, number episodes otherwise than a media server. */
const numberedAsServer = (t: LibraryTitleRow) => t.order === "aired" && !t.seasonsAsEntries && t.provider !== "anidb";

/** The server's items of one file; none: not found for sure. */
function itemsOfFile(index: Index, title: LibraryTitleRow, file: LibraryFileRow): { items: ServerItem[]; byIds: boolean } {
  const kind = title.kind === "movie" ? "movie" : "episode";
  const byPath = (index.byPath.get(normal(file.path)) ?? []).filter((i) => i.kind === kind);
  if (byPath.length) return { items: byPath, byIds: false };
  const none = { items: [], byIds: true };
  if (kind === "movie") {
    const found = byTitle(index, "movie", title);
    return found.length === 1 ? { items: found, byIds: true } : none;
  }
  if (!numberedAsServer(title) || file.season === null || file.episode === null) return none;
  const wanted = episodesOf(file).map(String);
  const items: ServerItem[] = [];
  const series = byTitle(index, "series", title);
  for (const n of file.episodes ? wanted : rangeOf(file)) {
    const [season, episode] = n.split("x").map(Number) as [number, number];
    const found = series.flatMap((s) => (index.episodes.get(`${s.id}:${season}`) ?? []).filter((e) => covers(e, episode)));
    if (found.length !== 1) return none;
    if (!items.includes(found[0]!)) items.push(found[0]!);
  }
  return { items, byIds: true };
}

const covers = (e: ServerItem, episode: number) =>
  e.episode !== undefined && e.episode <= episode && (e.episodeEnd ?? e.episode) >= episode;

const rangeOf = (file: LibraryFileRow): string[] => {
  const all: string[] = [];
  for (let e = file.episode!; e <= (file.episodeEnd ?? file.episode!); e++) all.push(`${file.season}x${e}`);
  return all;
};

/** The seasons a file holds; a file of two seasons belongs to neither. */
const seasonsOf = (file: LibraryFileRow): number[] => [
  ...new Set(file.episodes?.map((e) => Number(e.split("x")[0])) ?? (file.season === null ? [] : [file.season])),
];

export type MatchInput = {
  titles: LibraryTitleRow[];
  files: LibraryFileRow[];
  servers: ServerData[];
  mode: WatchedMode;
  pathMap: [string, string][];
  /** Series with an episode that has not aired yet. */
  upcoming: Set<number>;
  kept: Set<string>;
};

export const keepKey = (t: Pick<LibraryTitleRow, "provider" | "kind" | "externalId">, season: number) =>
  `${t.provider}:${t.kind}:${t.externalId}:${season}`;

export const unitKey = (titleId: number, season: number | null) => `${titleId}:${season ?? "m"}`;

type Found = { items: ServerItem[][]; byIds: boolean };

/**
 * Two files of one film or season on the same item, one of them only by its IDs: the server holds them as versions of
 * one, and may note on the other what was watched.
 */
function merged(files: Found[]): boolean {
  const byItem = new Map<ServerItem, boolean>();
  for (const f of files)
    for (const item of new Set(f.items.flat())) {
      const before = byItem.get(item);
      if (before !== undefined && (before || f.byIds)) return true;
      byItem.set(item, f.byIds);
    }
  return false;
}

type Server = ServerData & { index: Index };
type Judged = Pick<Unit, "state" | "lastSeen" | "added" | "since">;

/**
 * What the servers say about one film or season. "no": not on a list. "unsure": they do not say enough to know.
 * `matched` holds per file the items of every server.
 */
function judge(
  matched: ServerItem[][][],
  servers: Server[],
  about: { mode: WatchedMode; season: number | null; numbered: boolean; latest: number; upcoming: boolean },
): Judged | "no" | "unsure" {
  const { season } = about;
  let started = false;
  let favorite = false;
  let touched = false;
  let running = false;
  let lastSeen: number | undefined;
  let undated = false;
  let added: number | undefined;
  let since: number | undefined;
  let noDate = false;
  let noSince = false;
  /** Per episode of the unit, or the film: its items on the servers. */
  const parts = new Map<string, { server: number; item: ServerItem }[]>();

  for (const [n, server] of servers.entries()) {
    const own = new Set(matched.flatMap((items) => items[n]!));
    /** Series and season: only their favourite mark counts. */
    const marks: ServerItem[] = [];
    if (season !== null) {
      // The server's numbering counts, not the one of a title that is a season of its own or in DVD order
      const numbers = new Set([...own].map((i) => i.season));
      const [there] = numbers;
      if (numbers.size !== 1 || there === undefined || (about.numbered && there !== season)) return "unsure";
      const series = new Set<string>();
      for (const item of own) {
        if (!item.seriesId) return "unsure";
        series.add(item.seriesId);
      }
      for (const id of series) {
        const show = server.items.get(id);
        if (!show) return "unsure";
        marks.push(show, ...(server.index.seasons.get(`${id}:${there}`) ?? []));
        // Episodes of this season that the server has and the library does not count too
        for (const e of server.index.episodes.get(`${id}:${there}`) ?? []) own.add(e);
        const newest = Math.max(server.index.newest.get(id) ?? 0, about.numbered ? about.latest : 0);
        running ||= there > 0 && there >= newest && (!show.ended || about.upcoming);
      }
    }
    for (const item of marks)
      for (const user of server.users) {
        const state = item.users.get(user);
        if (!state) return "unsure";
        favorite ||= state.favorite;
      }
    for (const item of own) {
      for (const user of server.users) {
        const state = item.users.get(user);
        if (!state) return "unsure";
        touched ||= state.touched;
        started ||= state.started;
        favorite ||= state.favorite;
        if (state.lastSeen !== undefined) lastSeen = Math.max(lastSeen ?? 0, state.lastSeen);
        else if (state.touched) undated = true;
      }
      if (item.added === undefined) noDate = true;
      else added = Math.max(added ?? 0, item.added);
      if (item.added === undefined || server.since === undefined) noSince = true;
      else since = Math.max(since ?? 0, item.added, server.since);
      // The same episode on two servers is one, told by its number; a film by the title
      const at = item.kind === "episode" ? `${item.season}x${item.episode}` : "film";
      const slot = parts.get(at);
      if (slot) slot.push({ server: n, item });
      else parts.set(at, [{ server: n, item }]);
    }
  }

  // One person saw the whole of it, or every person did
  const sawAll = (server: number, user: string) =>
    [...parts.values()].every((slot) => {
      const own = slot.filter((p) => p.server === server);
      return own.length > 0 && own.every((p) => p.item.users.get(user)?.seen);
    });
  const people = servers.flatMap((s, server) => s.users.map((user) => sawAll(server, user)));
  const seen = about.mode === "all" ? people.every(Boolean) : people.some(Boolean);

  if (started || favorite || running || (!seen && touched)) return "no";
  return {
    state: seen ? "seen" : "never",
    // One that was seen at an unknown time may have been seen yesterday
    lastSeen: seen && !undated ? lastSeen : undefined,
    added: noDate ? undefined : added,
    since: seen || noSince ? undefined : since,
  };
}

/** Which items of the servers each file is, per server. A file that is not surely found on all of them is left out. */
function claim(usable: LibraryFileRow[], titleById: Map<number, LibraryTitleRow>, servers: Server[]) {
  const found = new Map<number, Found>();
  const claimed = new Map<ServerItem, Set<number>>();
  /** Also what is not sure: a favourite or a film just started stays, whichever file or copy it is. */
  const items = new Map<number, ServerItem[][]>();
  for (const file of usable) {
    const title = titleById.get(file.titleId)!;
    const each = servers.map((s) => itemsOfFile(s.index, title, file));
    items.set(
      file.id,
      each.map((e, n) => (title.kind === "movie" ? [...new Set([...e.items, ...byTitle(servers[n]!.index, "movie", title)])] : e.items)),
    );
    if (each.some((e) => !e.items.length)) continue;
    found.set(file.id, { items: each.map((e) => e.items), byIds: each.some((e) => e.byIds) });
    for (const e of each) for (const item of e.items) claimed.set(item, (claimed.get(item) ?? new Set()).add(title.id));
  }
  // One item for two titles: nobody knows whose it is, unless the path said it
  for (const [id, match] of found) if (match.byIds && match.items.flat().some((i) => claimed.get(i)!.size > 1)) found.delete(id);
  return { found, items };
}

const usableFiles = (files: LibraryFileRow[], titleById: Map<number, LibraryTitleRow>) =>
  files.filter((f) => titleById.has(f.titleId) && !isParked(f.path) && !(titleById.get(f.titleId)!.kind === "movie" && isExtra(f.path)));

const indexed = (input: Pick<MatchInput, "servers" | "pathMap">): Server[] =>
  input.servers.filter((s) => s.users.length).map((s) => ({ ...s, index: indexOf(s, input.pathMap) }));

/** What the servers say about each film of the library, by title. */
export function filmWatches(input: Pick<MatchInput, "titles" | "files" | "servers" | "pathMap" | "mode">): Map<number, Watch> {
  const servers = indexed(input);
  const out = new Map<number, Watch>();
  if (!servers.length) return out;
  const titleById = new Map(input.titles.map((t) => [t.id, t]));
  const usable = usableFiles(input.files, titleById).filter((f) => titleById.get(f.titleId)!.kind === "movie");
  const { found, items } = claim(usable, titleById, servers);
  const byTitleId = new Map<number, LibraryFileRow[]>();
  for (const f of usable) byTitleId.set(f.titleId, [...(byTitleId.get(f.titleId) ?? []), f]);
  for (const [titleId, files] of byTitleId) {
    const sure = files.flatMap((f) => found.get(f.id) ?? []);
    const watch: Watch = {
      unsure: sure.length < files.length || merged(sure),
      favorite: false,
      started: false,
      touched: false,
      seen: false,
      seenByAnyone: false,
      undated: false,
      once: true,
      dateless: false,
      unfinished: true,
    };
    const people: boolean[] = [];
    let since: number | undefined;
    let noSince = false;
    for (const [n, server] of servers.entries()) {
      const own = [...new Set(files.flatMap((f) => items.get(f.id)![n]!))];
      for (const item of own) {
        if (item.added !== undefined) watch.added = Math.max(watch.added ?? 0, item.added);
        else watch.dateless = true;
        if (item.added === undefined || server.since === undefined) noSince = true;
        else since = Math.max(since ?? 0, item.added, server.since);
        for (const user of server.users) {
          const state = item.users.get(user);
          if (!state) {
            watch.unsure = true;
            continue;
          }
          watch.favorite ||= state.favorite;
          watch.started ||= state.started;
          watch.touched ||= state.touched || state.started;
          watch.seenByAnyone ||= state.seen;
          if ((state.touched || state.started) && !state.unfinished) watch.unfinished = false;
          if (state.seen && state.plays !== 1) watch.once = false;
          if (state.plays !== undefined && state.starts) watch.starts = true;
          if (state.plays !== undefined) watch.plays = Math.max(watch.plays ?? 0, state.plays);
          if (state.lastSeen !== undefined) watch.lastPlayed = Math.max(watch.lastPlayed ?? 0, state.lastSeen);
          else if (state.touched || state.started) watch.undated = true;
        }
      }
      // Whether it was seen is told by the items that are surely these files; other copies only protect
      const sureOwn = new Set(files.flatMap((f) => found.get(f.id)?.items[n] ?? []));
      // Of several copies the kindest
      for (const item of sureOwn)
        if (item.critic && item.critic.percent > (watch.critic?.percent ?? -1))
          watch.critic = { percent: item.critic.percent, server: server.kind };
      for (const user of server.users) people.push(sureOwn.size > 0 && [...sureOwn].every((i) => i.users.get(user)?.seen));
    }
    watch.seen = input.mode === "all" ? people.every(Boolean) : people.some(Boolean);
    if (!noSince) watch.since = since;
    out.set(titleId, watch);
  }
  return out;
}

export function matchLibrary(input: MatchInput): Matched {
  const { titles, files, mode, pathMap, upcoming, kept } = input;
  const servers = indexed({ servers: input.servers, pathMap });
  // Nobody chosen: there is nothing to say
  if (!servers.length) return { units: [], unmatched: 0 };
  const titleById = new Map(titles.map((t) => [t.id, t]));

  // Every file of every title, per server
  const usable = usableFiles(files, titleById);
  const { found } = claim(usable, titleById, servers);

  const byUnit = new Map<string, { title: LibraryTitleRow; season: number | null; files: LibraryFileRow[]; unsure: boolean }>();
  const latest = new Map<number, number>();
  for (const file of usable) {
    const title = titleById.get(file.titleId)!;
    const seasons = title.kind === "movie" ? [null] : seasonsOf(file);
    for (const season of seasons) {
      const key = unitKey(title.id, season);
      let unit = byUnit.get(key);
      if (!unit) {
        unit = { title, season, files: [], unsure: false };
        byUnit.set(key, unit);
      }
      unit.files.push(file);
      unit.unsure ||= !found.has(file.id) || seasons.length > 1;
      if (season !== null) latest.set(title.id, Math.max(latest.get(title.id) ?? 0, season));
    }
  }

  const units: UnitFiles[] = [];
  let unmatched = 0;
  for (const [key, unit] of byUnit) {
    const { title, season } = unit;
    if (unit.unsure || merged(unit.files.map((f) => found.get(f.id)!))) {
      unmatched++;
      continue;
    }
    if (kept.has(keepKey(title, season ?? -1))) continue;

    const judged = judge(
      unit.files.map((f) => found.get(f.id)!.items),
      servers,
      {
        mode,
        season,
        numbered: numberedAsServer(title),
        latest: latest.get(title.id) ?? 0,
        upcoming: upcoming.has(title.id),
      },
    );
    if (judged === "unsure") unmatched++;
    if (typeof judged === "string") continue;

    units.push({
      key,
      titleId: title.id,
      kind: title.kind,
      title: title.title,
      year: title.year,
      season,
      files: unit.files.length,
      size: unit.files.reduce((n, f) => n + f.size, 0),
      ...judged,
      fileRows: unit.files,
      row: title,
    });
  }
  units.sort((a, b) => b.size - a.size || a.title.localeCompare(b.title));
  return { units, unmatched };
}
