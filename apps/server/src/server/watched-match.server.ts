/**
 * Which files of the library are which items of the media servers, and what that says about each film. Where it is
 * not sure, it says so; a title is never guessed.
 */
import { isParked } from "@namarr/core";
import type { LibraryFileRow, LibraryTitleRow } from "@namarr/db";
import { isExtra } from "~/lib/library-copies";
import type { WatchedMode } from "~/lib/watched";
import { mapPath } from "./hook.server.ts";
import type { ServerItem, Target } from "./media-state.server.ts";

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
export type ServerData = { kind: Target["kind"]; items: Map<string, ServerItem>; users: string[]; since?: number };

const normal = (p: string) => p.normalize("NFC");

/** An index of the films of one server: by path and by IDs. */
function indexOf(data: ServerData, pathMap: [string, string][]) {
  const byPath = new Map<string, ServerItem[]>();
  const byId = new Map<string, ServerItem[]>();
  const push = <K, V>(map: Map<K, V[]>, key: K, value: V) => {
    const list = map.get(key);
    if (list) list.push(value);
    else map.set(key, [value]);
  };
  for (const item of data.items.values()) {
    if (item.kind !== "movie") continue;
    for (const p of item.paths) for (const spelled of new Set([normal(p), normal(mapPath(p, pathMap))])) push(byPath, spelled, item);
    for (const [source, id] of Object.entries(item.ids)) if (id) push(byId, `${source}:${id}`, item);
  }
  return { byPath, byId };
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

/** Films that carry one of the title's IDs and none that says otherwise. */
function byTitle(index: Index, title: LibraryTitleRow): ServerItem[] {
  const ids = titleIds(title);
  const found = new Set<ServerItem>();
  for (const [source, id] of Object.entries(ids)) if (id) for (const i of index.byId.get(`${source}:${id}`) ?? []) found.add(i);
  return [...found].filter((i) =>
    Object.entries(ids).every(([source, id]) => !id || !i.ids[source as "tmdb"] || i.ids[source as "tmdb"] === id),
  );
}

/** The server's items of one file; none: not found for sure. */
function itemsOfFile(index: Index, title: LibraryTitleRow, file: LibraryFileRow): { items: ServerItem[]; byIds: boolean } {
  const byPath = index.byPath.get(normal(file.path)) ?? [];
  if (byPath.length) return { items: byPath, byIds: false };
  const found = byTitle(index, title);
  return found.length === 1 ? { items: found, byIds: true } : { items: [], byIds: true };
}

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
      each.map((e, n) => [...new Set([...e.items, ...byTitle(servers[n]!.index, title)])]),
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
  files.filter((f) => titleById.get(f.titleId)?.kind === "movie" && !isParked(f.path) && !isExtra(f.path));

const indexed = (input: Pick<MatchInput, "servers" | "pathMap">): Server[] =>
  input.servers.filter((s) => s.users.length).map((s) => ({ ...s, index: indexOf(s, input.pathMap) }));

/** What the servers say about each film of the library, by title. */
export function filmWatches(input: MatchInput): Map<number, Watch> {
  const servers = indexed(input);
  const out = new Map<number, Watch>();
  if (!servers.length) return out;
  const titleById = new Map(input.titles.map((t) => [t.id, t]));
  const usable = usableFiles(input.files, titleById);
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
