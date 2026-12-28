/**
 * Stand-ins for the media servers: Jellyfin as in the sources of 10.11 (`ItemsController`, `UserItemDataDto`), Plex
 * as python-plexapi reads it, Emby assumed to answer like Jellyfin. No real server was tried.
 */

export type Watch = { seen?: boolean; at?: string; position?: number; favorite?: boolean; plays?: number };

export type FakeItem = {
  id: string;
  type: "Movie" | "Episode" | "Series" | "Season";
  path?: string;
  ids?: Record<string, string>;
  seriesId?: string;
  season?: number;
  episode?: number;
  episodeEnd?: number;
  added?: string;
  status?: "Ended" | "Continuing";
  /** The server's critics' rating, in percent. */
  critic?: number;
  /** By user id; a user without an entry has not watched it. */
  watch?: Record<string, Watch>;
};

export type Call = { url: URL; method: string; headers: Record<string, string> };

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });

export class FakeJellyfin {
  calls: Call[] = [];
  down = false;
  users = [
    { id: "anna", name: "Anna" },
    { id: "ben", name: "Ben" },
  ];
  constructor(public items: FakeItem[] = []) {}

  fetch = async (address: string, init: RequestInit): Promise<Response> => {
    const url = new URL(address);
    this.calls.push({ url, method: init.method ?? "GET", headers: init.headers as Record<string, string> });
    if (this.down) throw Object.assign(new Error("refused"), { code: "ConnectionRefused" });
    if (url.pathname === "/Users") return json(this.users.map((u) => ({ Id: u.id, Name: u.name, Policy: { IsDisabled: false } })));
    if (url.pathname === "/Users/Query") return new Response("", { status: 404 });
    const emby = /^\/Users\/([^/]+)\/Items$/.exec(url.pathname);
    if (url.pathname === "/Items" || emby) {
      const user = emby ? emby[1]! : url.searchParams.get("userId")!;
      const start = Number(url.searchParams.get("StartIndex"));
      const limit = Number(url.searchParams.get("Limit"));
      return json({
        TotalRecordCount: this.items.length,
        Items: this.items.slice(start, start + limit).map((i) => this.dto(i, user)),
      });
    }
    return new Response("", { status: 404 });
  };

  private dto(i: FakeItem, user: string) {
    const w = i.watch?.[user] ?? {};
    return {
      Id: i.id,
      Type: i.type,
      Path: i.path,
      ProviderIds: i.ids ?? {},
      SeriesId: i.seriesId,
      ParentIndexNumber: i.type === "Episode" ? i.season : undefined,
      IndexNumber: i.type === "Season" ? i.season : i.episode,
      IndexNumberEnd: i.episodeEnd,
      DateCreated: i.added ?? "2015-01-01T00:00:00.0000000Z",
      Status: i.status,
      CriticRating: i.critic,
      UserData: {
        Played: Boolean(w.seen),
        PlayCount: w.plays ?? (w.seen ? 1 : 0),
        LastPlayedDate: w.at,
        PlaybackPositionTicks: w.position ?? 0,
        IsFavorite: Boolean(w.favorite),
      },
    };
  }
}

export type PlexEntry = {
  ratingKey: string;
  type: "movie" | "show" | "episode";
  file?: string;
  guids?: string[];
  grandparentRatingKey?: string;
  parentIndex?: number;
  index?: number;
  addedAt?: number;
  viewCount?: number;
  lastViewedAt?: number;
  viewOffset?: number;
  /** The critics' rating as Plex has it: 0 to 10, and the image says from where. */
  rating?: number;
  ratingImage?: string;
};

export class FakePlex {
  calls: Call[] = [];
  /** A token of someone else than the owner may not read the history. */
  owner = true;
  accounts = [
    { id: 0, name: "" },
    { id: 1, name: "Anna" },
    { id: 7, name: "Ben" },
  ];
  history: { ratingKey: string; accountID: number; viewedAt: number }[] = [];
  constructor(public items: PlexEntry[] = []) {}

  fetch = async (address: string, init: RequestInit): Promise<Response> => {
    const url = new URL(address);
    this.calls.push({ url, method: init.method ?? "GET", headers: init.headers as Record<string, string> });
    const start = Number(url.searchParams.get("X-Plex-Container-Start") ?? 0);
    const size = Number(url.searchParams.get("X-Plex-Container-Size") ?? 50);
    const page = (all: unknown[]) =>
      json({
        MediaContainer: { totalSize: all.length, size: all.slice(start, start + size).length, Metadata: all.slice(start, start + size) },
      });
    if (url.pathname === "/accounts") return json({ MediaContainer: { Account: this.accounts } });
    if (url.pathname === "/library/sections")
      return json({
        MediaContainer: {
          Directory: [
            { key: "1", type: "movie" },
            { key: "2", type: "show" },
            { key: "3", type: "artist" },
          ],
        },
      });
    const all = /^\/library\/sections\/(\d)\/all$/.exec(url.pathname);
    if (all) {
      const type = { "1": "movie", "2": "show", "4": "episode" }[url.searchParams.get("type")!];
      return page(
        this.items
          .filter((i) => i.type === type && (all[1] === "1") === (i.type === "movie"))
          .map(({ file, guids, ...i }) => ({ ...i, Guid: guids?.map((id) => ({ id })), Media: file ? [{ Part: [{ file }] }] : undefined })),
      );
    }
    if (url.pathname === "/status/sessions/history/all") return this.owner ? page(this.history) : new Response("", { status: 401 });
    return new Response("", { status: 404 });
  };
}
