/**
 * Reads what was watched from the media servers of the library refresh (`libraryRefresh`). Only GET requests.
 * What an answer does not say stays unknown: a person without a state for an item has not been told about.
 *
 * Jellyfin: `/Users` and `/Items?userId=` (ItemsController, UserItemDataDto of Jellyfin 10.11).
 * Emby: `/Users/Query` and `/Users/{id}/Items`, not checked against Emby's documentation; `UserDataLastPlayedDate`
 * and `UserDataPlayCount` are asked for by name, as Emby's item fields list them as far as known.
 * Critics' rating: Jellyfin's and Emby's `CriticRating` is a number in percent. Jellyfin's OMDb plugin fills it from
 * Rotten Tomatoes, an NFO file may fill it with anything, so the server does not say where it is from. Plex: `rating`
 * (0 to 10) with `ratingImage` `rottentomatoes://image.rating.ripe` or `.rotten`, as python-plexapi reads them.
 * Plex: `/accounts`, `/library/sections/{id}/all` and `/status/sessions/history/all` (as python-plexapi uses them);
 * only the token of the owner may read the history.
 */
import { mapLimit } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import type { Settings } from "@namarr/db";
import { apiUrl, errorCode, mediaServerAuth } from "./notify.server.ts";

export type Target = Settings["libraryRefresh"][number];
export type FetchLike = (url: string, init: RequestInit) => Promise<Response>;

/** What one person did with one item. */
export type UserState = {
  seen: boolean;
  lastSeen?: number;
  /** A position to resume from. */
  started: boolean;
  /** How often it was played; unset: the server does not say. */
  plays?: number;
  /** `plays` counts every start, finished or not (Jellyfin and Emby). */
  starts?: boolean;
  /** Started and for sure never watched to the end. */
  unfinished?: boolean;
  favorite: boolean;
  /** Any sign of it: seen, played, started. */
  touched: boolean;
};

/** The critics' rating the server has stored, in percent. `tomatoes`: the server says it is from Rotten Tomatoes. */
export type Critic = { percent: number; tomatoes?: boolean };

export type ServerItem = {
  id: string;
  kind: "movie" | "episode" | "series" | "season";
  paths: string[];
  ids: { tmdb?: string; imdb?: string; tvdb?: string };
  seriesId?: string;
  /** Of an episode, or the number of a season. */
  season?: number;
  episode?: number;
  episodeEnd?: number;
  added?: number;
  /** Series: the server says no more will come. */
  ended?: boolean;
  critic?: Critic;
  /** By user id. No entry: the server did not say what this person did with it. */
  users: Map<string, UserState>;
};

export type MediaUser = { key: string; id: string; name: string; disabled: boolean };
export type MediaServer = { target: Target; name: string; users: MediaUser[] };

export type ServerState = {
  items: Map<string, ServerItem>;
  /** The oldest sign that somebody watched something there; before it nothing is known about "never". */
  since?: number;
  /** Plex: the history names items that are not there any more, so "never watched" cannot be told. */
  lostHistory?: boolean;
};

const PAGE = 500;
const TIMEOUT_MS = 30_000;

/** A key that stays when the list of servers is reordered. */
export const userKey = (target: Target, id: string) => `${target.kind}:${new URL(target.url).host}:${id}`;

export class MediaServerError extends Error {
  override name = "MediaServerError";
}

export const serverName = (t: Target) => `${t.kind === "plex" ? "Plex" : t.kind === "emby" ? "Emby" : "Jellyfin"} (${host(t.url)})`;
const host = (url: string) => {
  try {
    return new URL(url).host;
  } catch {
    return url;
  }
};

function client(target: Target, fetchImpl: FetchLike) {
  const fail = (reason: string): never => {
    throw new MediaServerError(msg("gone_error_server", { server: serverName(target), reason }));
  };
  return async <T>(api: string, query: Record<string, string | number> = {}, optional = false): Promise<T> => {
    let url: URL;
    try {
      url = apiUrl(target.url, api);
    } catch {
      return fail(msg("settings_refreshCheck_badUrl"));
    }
    for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v));
    const auth: Record<string, string> = target.kind === "plex" ? { "X-Plex-Token": target.token } : mediaServerAuth(target);
    let res: Response;
    try {
      res = await fetchImpl(String(url), {
        method: "GET",
        headers: { ...auth, accept: "application/json" },
        signal: AbortSignal.timeout(TIMEOUT_MS),
      });
    } catch (e) {
      return fail(msg("settings_refreshCheck_unreachable", { host: url.host, detail: errorCode(e) }));
    }
    if (optional && res.status === 404) return undefined as T;
    if (res.status === 401 || res.status === 403) return fail(msg("settings_refreshCheck_token", { status: res.status }));
    if (!res.ok) return fail(msg("settings_refreshCheck_http", { status: res.status }));
    const body = await res.json().catch(() => undefined);
    if (body === undefined || body === null) return fail(msg("gone_error_answer"));
    return body as T;
  };
}

const unreadable = (target: Target): never => {
  throw new MediaServerError(msg("gone_error_server", { server: serverName(target), reason: msg("gone_error_answer") }));
};

type EmbyUser = { Id: string; Name: string; Policy?: { IsDisabled?: boolean } };

export async function readUsers(target: Target, fetchImpl: FetchLike = fetch): Promise<MediaUser[]> {
  const get = client(target, fetchImpl);
  const user = (id: string, name: string, disabled = false): MediaUser => ({ key: userKey(target, id), id, name, disabled });
  if (target.kind === "plex") {
    const body = await get<{ MediaContainer?: { Account?: { id: number; name?: string }[] } }>("/accounts");
    const accounts = body.MediaContainer?.Account ?? unreadable(target);
    // Account 0 is nobody
    return accounts.filter((a) => a.id > 0).map((a) => user(String(a.id), a.name || String(a.id)));
  }
  let list: EmbyUser[] | undefined;
  if (target.kind === "emby") list = (await get<{ Items?: EmbyUser[] } | undefined>("/Users/Query", {}, true))?.Items;
  list ??= await get<EmbyUser[]>("/Users");
  if (!Array.isArray(list)) unreadable(target);
  return list!.map((u) => user(u.Id, u.Name, Boolean(u.Policy?.IsDisabled)));
}

type EmbyItem = {
  Id: string;
  Type: string;
  Path?: string;
  ProviderIds?: Record<string, string>;
  SeriesId?: string;
  ParentIndexNumber?: number;
  IndexNumber?: number;
  IndexNumberEnd?: number;
  DateCreated?: string;
  Status?: string;
  CriticRating?: number;
  LocationType?: string;
  UserData?: { Played?: boolean; PlayCount?: number; LastPlayedDate?: string; PlaybackPositionTicks?: number; IsFavorite?: boolean };
};

const time = (iso: string | undefined) => {
  const t = iso ? Date.parse(iso) : Number.NaN;
  return Number.isFinite(t) && t > 0 ? t : undefined;
};

const idsOf = (ids: Record<string, string> = {}) => {
  const get = (name: string) => Object.entries(ids).find(([k]) => k.toLowerCase() === name)?.[1] || undefined;
  return { tmdb: get("tmdb"), imdb: get("imdb"), tvdb: get("tvdb") };
};

const inPercent = (value: unknown): value is number => typeof value === "number" && value >= 0 && value <= 100;

/**
 * Jellyfin and Emby: the number stands as an NFO file had it, which may count to 10. So only whole numbers above 10
 * are taken as out of 100; a real 0 to 10 is lost with that.
 */
const storedCritic = (value: unknown): Critic | undefined =>
  inPercent(value) && Number.isInteger(value) && value > 10 ? { percent: value } : undefined;

const KINDS: Record<string, ServerItem["kind"]> = { Movie: "movie", Episode: "episode", Series: "series", Season: "season" };

const older = (a: number | undefined, b: number | undefined) => (a === undefined ? b : b === undefined ? a : Math.min(a, b));

/** Users read at the same time. */
const USERS_AT_ONCE = 3;

async function readEmby(target: Target, userIds: string[], get: ReturnType<typeof client>): Promise<ServerState> {
  const items = new Map<string, ServerItem>();
  let since: number | undefined;
  await mapLimit(userIds, USERS_AT_ONCE, async (userId) => {
    const api = target.kind === "emby" ? `/Users/${encodeURIComponent(userId)}/Items` : "/Items";
    const seen = new Set<string>();
    let total: number | undefined;
    for (let start = 0; ; ) {
      const body = await get<{ Items?: EmbyItem[]; TotalRecordCount?: number }>(api, {
        ...(target.kind === "emby" ? {} : { userId }),
        Recursive: "true",
        IncludeItemTypes: "Movie,Episode,Series,Season",
        Fields:
          target.kind === "emby"
            ? "Path,ProviderIds,DateCreated,UserDataLastPlayedDate,UserDataPlayCount,CriticRating"
            : "Path,ProviderIds,DateCreated",
        // Otherwise a film may hide inside its box set
        CollapseBoxSetItems: "false",
        EnableUserData: "true",
        EnableImages: "false",
        SortBy: "DateCreated,SortName",
        StartIndex: start,
        Limit: PAGE,
      });
      const page = body.Items ?? unreadable(target);
      total = body.TotalRecordCount ?? total;
      const known = seen.size;
      for (const i of page) {
        seen.add(i.Id);
        const kind = KINDS[i.Type];
        // An episode the server only knows about has no file
        if (!kind || i.LocationType === "Virtual") continue;
        const data = i.UserData ?? unreadable(target);
        let item = items.get(i.Id);
        if (!item) {
          item = {
            id: i.Id,
            kind,
            paths: i.Path && (kind === "movie" || kind === "episode") ? [i.Path] : [],
            ids: idsOf(i.ProviderIds),
            seriesId: i.SeriesId,
            season: kind === "season" ? i.IndexNumber : i.ParentIndexNumber,
            episode: kind === "episode" ? i.IndexNumber : undefined,
            episodeEnd: i.IndexNumberEnd,
            added: time(i.DateCreated),
            ended: kind === "series" ? i.Status === "Ended" : undefined,
            critic: storedCritic(i.CriticRating),
            users: new Map(),
          };
          items.set(i.Id, item);
        }
        // A field that is not there is not "no"
        if (
          data.Played === undefined ||
          data.PlayCount === undefined ||
          data.IsFavorite === undefined ||
          data.PlaybackPositionTicks === undefined
        )
          continue;
        const lastSeen = time(data.LastPlayedDate);
        since = older(since, lastSeen);
        const started = data.PlaybackPositionTicks > 0;
        item.users.set(userId, {
          seen: data.Played,
          lastSeen,
          started,
          plays: data.PlayCount > 0 ? data.PlayCount : undefined,
          starts: true,
          // Every start takes "played" back (SessionManager.OnPlaybackStart), so after a second one nobody knows
          unfinished: !data.Played && (data.PlayCount === 1 || (data.PlayCount === 0 && started)),
          favorite: data.IsFavorite,
          touched: data.Played || started || data.PlayCount > 0 || lastSeen !== undefined,
        });
      }
      start += page.length;
      // Without a total only an empty page is the end
      if (!page.length || (total !== undefined && start >= total)) break;
      // A server that ignores the start would be read for ever
      if (seen.size === known) unreadable(target);
    }
    // A list that changed while it was read could miss what was not watched
    if (total !== undefined && seen.size < total) unreadable(target);
  });
  return { items, since };
}

type PlexItem = {
  ratingKey: string;
  grandparentRatingKey?: string;
  parentIndex?: number;
  index?: number;
  addedAt?: number;
  viewCount?: number;
  lastViewedAt?: number;
  viewOffset?: number;
  rating?: number;
  ratingImage?: string;
  Guid?: { id: string }[];
  Media?: { Part?: { file?: string }[] }[];
};
type PlexHistory = { ratingKey?: string; accountID?: number; viewedAt?: number; type?: string };
type Container<T> = { MediaContainer?: { totalSize?: number; Metadata?: T[]; Directory?: { key: string; type: string }[] } };

/** The one account whose state the items themselves carry. */
const PLEX_OWNER = "1";

async function plexPages<T>(get: ReturnType<typeof client>, target: Target, api: string, query: Record<string, string | number>) {
  const all: T[] = [];
  let total: number | undefined;
  let last = "";
  for (;;) {
    const body = await get<Container<T>>(api, { ...query, "X-Plex-Container-Start": all.length, "X-Plex-Container-Size": PAGE });
    const container = body.MediaContainer ?? unreadable(target);
    const page = container.Metadata ?? [];
    total = container.totalSize ?? total;
    all.push(...page);
    // Without a total only an empty page is the end
    if (!page.length || (total !== undefined && all.length >= total)) break;
    // A server that ignores the start would be read for ever
    const text = JSON.stringify(page);
    if (text === last) unreadable(target);
    last = text;
  }
  if (total !== undefined && all.length < total) unreadable(target);
  return all;
}

const plexIds = (guids: PlexItem["Guid"] = []) => {
  const get = (scheme: string) =>
    guids
      .find((g) => g.id.startsWith(`${scheme}://`))
      ?.id.slice(scheme.length + 3)
      .split("?")[0] || undefined;
  return { tmdb: get("tmdb"), imdb: get("imdb"), tvdb: get("tvdb") };
};

function plexCritic({ rating, ratingImage }: PlexItem): Critic | undefined {
  // "upright" and "spilled" are the audience's
  if (typeof rating !== "number" || !/^rottentomatoes:\/\/image\.rating\.(ripe|rotten)$/.test(ratingImage ?? "")) return undefined;
  const percent = rating * 10;
  return inPercent(percent) ? { percent: Math.round(percent), tomatoes: true } : undefined;
}

const seconds = (s: number | undefined) => (s ? s * 1000 : undefined);

async function readPlex(target: Target, userIds: string[], get: ReturnType<typeof client>): Promise<ServerState> {
  const sections = await get<Container<never>>("/library/sections");
  const items = new Map<string, ServerItem>();
  const add = (raw: PlexItem, kind: ServerItem["kind"]) => {
    const users = new Map<string, UserState>();
    for (const id of userIds) {
      const own = id === PLEX_OWNER;
      const seen = own && (raw.viewCount ?? 0) > 0;
      const lastSeen = own ? seconds(raw.lastViewedAt) : undefined;
      const started = own && (raw.viewOffset ?? 0) > 0;
      // Of others than the owner only the history says how often
      const plays = own && raw.viewCount ? raw.viewCount : undefined;
      // A position to resume from and nothing in the history (looked at below): never finished
      const unfinished = own && started && !seen;
      users.set(id, { seen, lastSeen, started, plays, unfinished, favorite: false, touched: seen || started || lastSeen !== undefined });
    }
    items.set(raw.ratingKey, {
      id: raw.ratingKey,
      kind,
      paths: (raw.Media ?? []).flatMap((m) => (m.Part ?? []).flatMap((p) => p.file ?? [])),
      ids: plexIds(raw.Guid),
      seriesId: raw.grandparentRatingKey,
      season: raw.parentIndex,
      episode: kind === "episode" ? raw.index : undefined,
      added: seconds(raw.addedAt),
      critic: plexCritic(raw),
      users,
    });
  };
  for (const s of sections.MediaContainer?.Directory ?? unreadable(target)) {
    // Types: 1 movie, 2 show, 4 episode
    const types: [number, ServerItem["kind"]][] =
      s.type === "movie"
        ? [[1, "movie"]]
        : s.type === "show"
          ? [
              [2, "series"],
              [4, "episode"],
            ]
          : [];
    for (const [type, kind] of types) {
      const list = await plexPages<PlexItem>(get, target, `/library/sections/${encodeURIComponent(s.key)}/all`, { type, includeGuids: 1 });
      for (const raw of list) add(raw, kind);
    }
  }
  const history = await plexPages<PlexHistory>(get, target, "/status/sessions/history/all", { sort: "viewedAt:desc" });
  const chosen = new Set(userIds);
  let since: number | undefined;
  let lostHistory = false;
  for (const raw of items.values()) for (const state of raw.users.values()) since = older(since, state.lastSeen);
  for (const h of history) {
    since = older(since, seconds(h.viewedAt));
    // A new key (the file was matched again) leaves what was watched under the old one
    const video = h.type === undefined || h.type === "movie" || h.type === "episode";
    if (video && (h.ratingKey === undefined || !items.has(h.ratingKey))) lostHistory = true;
    const id = String(h.accountID);
    const state = chosen.has(id) && h.ratingKey !== undefined ? items.get(h.ratingKey)?.users.get(id) : undefined;
    if (!state) continue;
    const at = seconds(h.viewedAt);
    // The owner can mark it as not watched again: then only the sign that it was played stays
    if (id !== PLEX_OWNER) {
      state.seen = true;
      state.plays = (state.plays ?? 0) + 1;
    }
    state.touched = true;
    state.unfinished = false;
    if (at !== undefined) state.lastSeen = Math.max(state.lastSeen ?? 0, at);
  }
  return { items, since, lostHistory };
}

/** Every film, series and episode of the server with what these users did with it. */
export function readItems(target: Target, userIds: string[], fetchImpl: FetchLike = fetch): Promise<ServerState> {
  const get = client(target, fetchImpl);
  return target.kind === "plex" ? readPlex(target, userIds, get) : readEmby(target, userIds, get);
}
