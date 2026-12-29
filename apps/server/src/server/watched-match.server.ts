/**
 * Which files of the library are which items of the media servers, and what that says about each film. Where it is
 * not sure, it says so; a title is never guessed.
 */
import { isParked } from "@namarr/core";
import type { LibraryFileRow, LibraryTitleRow } from "@namarr/db";
import { episodesOf, isExtra } from "~/lib/library-copies";
import type { WatchedMode } from "~/lib/watched";
import { mapPath } from "./hook.server.ts";
import type { ServerItem, Target } from "./media-state.server.ts";

/** What the media servers say about a season. */
export type SeasonWatch = {
  /** They do not say enough about it. What they do say still protects. */
  unsure: boolean;
  /** An episode, the season or its series. */
  favorite: boolean;
  /** An episode has a position to resume from. */
  started: boolean;
  touched: boolean;
  /** Every episode, also one only the server has: by one or all as chosen. */
  seen: boolean;
  /** Somebody saw every episode. */
  seenByAnyone: boolean;
  /** The newest season of a series that is still going, or of one nobody can tell that about. */
  running: boolean;
  /** A server has lost part of its history: that it names no one does not mean that no one watched. */
  lostHistory: boolean;
  /** Played at a time nobody noted. */
  undated: boolean;
  dateless: boolean;
  lastPlayed?: number;
  added?: number;
  since?: number;
};

/** What the media servers say about a film. */
export type Watch = {
  /** They do not say enough: nothing about watching is a reason. What they do say still protects. */
  unsure: boolean;
  favorite: boolean;
  /** A position to resume from. */
  started: boolean;
  /** Any sign that somebody played it. */
  touched: boolean;
  /** Seen, by one or all as chosen. */
  seen: boolean;
  seenByAnyone: boolean;
  /** Played at a time nobody noted. */
  undated: boolean;
  /** The most one of them played it; unset: nobody says. */
  plays?: number;
  /** A server's critics' rating; it says nothing about watching, and no tick rests on it. */
  critic?: { percent: number; server: Target["kind"] };
  /** A file of it has no date on a server. */
  dateless: boolean;
  lastPlayed?: number;
  added?: number;
  /** From when on "never watched" can be told. */
  since?: number;
};

/** One server with the users on it whose state counts. */
export type ServerData = { kind: Target["kind"]; items: Map<string, ServerItem>; users: string[]; since?: number; lostHistory?: boolean };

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

export type MatchInput = {
  titles: LibraryTitleRow[];
  files: LibraryFileRow[];
  servers: ServerData[];
  mode: WatchedMode;
  pathMap: [string, string][];
};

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
  const wanted = file.episodes ? episodesOf(file) : rangeOf(file);
  const items: ServerItem[] = [];
  const series = byTitle(index, "series", title);
  for (const n of wanted) {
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

/** The seasons a file holds. */
export const seasonsOf = (file: Pick<LibraryFileRow, "season" | "episodes">): number[] => [
  ...new Set(file.episodes?.map((e) => Number(e.split("x")[0])) ?? (file.season === null ? [] : [file.season])),
];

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

const usableFiles = (files: LibraryFileRow[], titleById: Map<number, LibraryTitleRow>, kind: LibraryTitleRow["kind"]) =>
  files.filter((f) => titleById.get(f.titleId)?.kind === kind && !isParked(f.path) && !(kind === "movie" && isExtra(f.path)));

const indexed = (input: Pick<MatchInput, "servers" | "pathMap">): Server[] =>
  input.servers.filter((s) => s.users.length).map((s) => ({ ...s, index: indexOf(s, input.pathMap) }));

/** What the servers say about each film of the library, by title. */
export function filmWatches(input: MatchInput): Map<number, Watch> {
  const servers = indexed(input);
  const out = new Map<number, Watch>();
  if (!servers.length) return out;
  const titleById = new Map(input.titles.map((t) => [t.id, t]));
  const usable = usableFiles(input.files, titleById, "movie");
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
      dateless: false,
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

/** What the servers say about each season of the library, by `titleId:season`. */
export function seasonWatches(input: MatchInput & { upcoming: Set<number> }): Map<string, SeasonWatch> {
  const servers = indexed(input);
  const out = new Map<string, SeasonWatch>();
  if (!servers.length) return out;
  const titleById = new Map(input.titles.map((t) => [t.id, t]));
  const usable = usableFiles(input.files, titleById, "series");
  const { found, items } = claim(usable, titleById, servers);
  const bySeason = new Map<string, { title: LibraryTitleRow; season: number; files: LibraryFileRow[] }>();
  const latest = new Map<number, number>();
  for (const file of usable) {
    for (const season of seasonsOf(file)) {
      const key = `${file.titleId}:${season}`;
      const group = bySeason.get(key);
      if (group) group.files.push(file);
      else bySeason.set(key, { title: titleById.get(file.titleId)!, season, files: [file] });
      latest.set(file.titleId, Math.max(latest.get(file.titleId) ?? 0, season));
    }
  }
  for (const [key, { title, season, files }] of bySeason)
    out.set(
      key,
      judge(files, servers, {
        title,
        season,
        found,
        items,
        mode: input.mode,
        latest: latest.get(title.id) ?? 0,
        upcoming: input.upcoming.has(title.id),
      }),
    );
  return out;
}

/** `items`: all that may be a file's, for what protects; `found`: what is surely it, for what was seen. */
function judge(
  files: LibraryFileRow[],
  servers: Server[],
  about: {
    title: LibraryTitleRow;
    season: number;
    found: Map<number, Found>;
    items: Map<number, ServerItem[][]>;
    mode: WatchedMode;
    latest: number;
    upcoming: boolean;
  },
): SeasonWatch {
  const { title, season, found, items, upcoming } = about;
  const numbered = numberedAsServer(title);
  const sure = files.flatMap((f) => found.get(f.id) ?? []);
  const watch: SeasonWatch = {
    unsure: sure.length < files.length || merged(sure) || files.some((f) => seasonsOf(f).length > 1),
    favorite: false,
    started: false,
    touched: false,
    seen: false,
    seenByAnyone: false,
    running: false,
    lostHistory: servers.some((s) => s.lostHistory),
    undated: false,
    dateless: false,
  };
  let since: number | undefined;
  let noSince = false;
  /** Per episode: its items on the servers. The same episode on two servers is one, told by its number. */
  const parts = new Map<string, { server: number; item: ServerItem }[]>();

  for (const [n, server] of servers.entries()) {
    const own = new Set(files.flatMap((f) => items.get(f.id)![n]!));
    // The server's numbering counts, not the one of a title that is a season of its own or in DVD order
    const numbers = new Set([...own].map((i) => i.season));
    const [there] = numbers;
    if (numbers.size !== 1 || there === undefined || (numbered && there !== season)) watch.unsure = true;
    /** The series as its episodes name it, and as the title's IDs do: a favourite stays also where a file is unsure. */
    const series = new Map<string, number[]>();
    for (const item of own) {
      if (!item.seriesId || item.season === undefined) watch.unsure = true;
      else series.set(item.seriesId, [...(series.get(item.seriesId) ?? []), item.season]);
    }
    for (const show of byTitle(server.index, "series", title)) series.set(show.id, series.get(show.id) ?? (numbered ? [season] : []));
    /** Series and season: only their favourite mark counts. */
    const marks: ServerItem[] = [];
    let ongoing = false;
    for (const [id, seasons] of series) {
      const show = server.items.get(id);
      if (!show) watch.unsure = true;
      else marks.push(show);
      // Where the server numbers otherwise and has none of the files, nobody can say which of its seasons this is
      if (!seasons.length) ongoing ||= season > 0 && season >= about.latest && (!show?.ended || upcoming);
      for (const at of new Set(seasons)) {
        marks.push(...(server.index.seasons.get(`${id}:${at}`) ?? []));
        // Episodes of this season that the server has and the library does not count too
        for (const e of server.index.episodes.get(`${id}:${at}`) ?? []) own.add(e);
        const newest = Math.max(server.index.newest.get(id) ?? 0, numbered ? about.latest : 0);
        ongoing ||= at > 0 && at >= newest && (!show?.ended || upcoming);
      }
    }
    // A server that does not know the series cannot say that it has ended
    if (!series.size) ongoing = season > 0 && season >= about.latest;
    watch.running ||= ongoing;
    for (const item of marks)
      for (const user of server.users) {
        const state = item.users.get(user);
        if (!state) watch.unsure = true;
        else watch.favorite ||= state.favorite;
      }
    for (const item of own) {
      for (const user of server.users) {
        const state = item.users.get(user);
        if (!state) {
          watch.unsure = true;
          continue;
        }
        watch.favorite ||= state.favorite;
        watch.started ||= state.started;
        watch.touched ||= state.touched || state.started;
        if (state.lastSeen !== undefined) watch.lastPlayed = Math.max(watch.lastPlayed ?? 0, state.lastSeen);
        else if (state.touched || state.started) watch.undated = true;
      }
      if (item.added === undefined) watch.dateless = true;
      else watch.added = Math.max(watch.added ?? 0, item.added);
      if (item.added === undefined || server.since === undefined) noSince = true;
      else since = Math.max(since ?? 0, item.added, server.since);
      const at = `${item.season}x${item.episode}`;
      const slot = parts.get(at);
      if (slot) slot.push({ server: n, item });
      else parts.set(at, [{ server: n, item }]);
    }
  }

  // One person saw the whole of it, or every person did
  const sawAll = (server: number, user: string) =>
    parts.size > 0 &&
    [...parts.values()].every((slot) => {
      const own = slot.filter((p) => p.server === server);
      return own.length > 0 && own.every((p) => p.item.users.get(user)?.seen);
    });
  const people = servers.flatMap((s, server) => s.users.map((user) => sawAll(server, user)));
  watch.seen = about.mode === "all" ? people.every(Boolean) : people.some(Boolean);
  watch.seenByAnyone = people.some(Boolean);
  if (!noSince) watch.since = since;
  return watch;
}
