import type { AlbumQuery, AlbumTrack, ExternalIds, MediaCandidate, MusicProvider } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import type { ProviderCache } from "./cache.ts";
import { ProviderError, ProviderHttp, yearOf } from "./http.ts";

export type MusicBrainzOptions = {
  cache?: ProviderCache;
  fetch?: typeof fetch;
  baseUrl?: string;
  /** namarr's version for the User-Agent, which MusicBrainz asks every application to send. */
  version?: string;
  /** Pause between two requests; MusicBrainz allows one per second. Only tests lower it. */
  minTimeMs?: number;
  ttlSeconds?: { search: number; details: number };
};

export const REPO_URL = "https://github.com/firsttris/namarr";
/** The artist MusicBrainz credits compilations to. */
export const VARIOUS_ARTISTS_ID = "89ad4ac3-39f7-470e-963a-56509c546377";
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type Credit = { name?: string; joinphrase?: string; artist?: { id?: string; name?: string } }[];

const artistIds = (credit?: Credit) => {
  const ids = credit?.flatMap((c) => c.artist?.id ?? []);
  return ids?.length ? ids : undefined;
};
type MbMedium = {
  position?: number;
  format?: string;
  "track-count"?: number;
  tracks?: {
    id?: string;
    position?: number;
    title?: string;
    length?: number | null;
    "artist-credit"?: Credit;
    recording?: { id?: string; title?: string; length?: number | null };
  }[];
};
type MbRelease = {
  id: string;
  title: string;
  date?: string;
  country?: string;
  status?: string | null;
  disambiguation?: string;
  "artist-credit"?: Credit;
  "release-group"?: { id?: string; "primary-type"?: string; "secondary-types"?: string[] };
  "track-count"?: number;
  media?: MbMedium[];
};

/** "Simon" + " & " + "Garfunkel": the credit as MusicBrainz displays it. */
const creditName = (credit?: Credit) =>
  credit
    ?.map((c) => `${c.name ?? c.artist?.name ?? ""}${c.joinphrase ?? ""}`)
    .join("")
    .trim() || undefined;

/** A Lucene phrase: quotes and backslashes in the value must not end it. */
const phrase = (value: string) => `"${value.replace(/[\\"]/g, " ").replace(/\s+/g, " ").trim()}"`;

/**
 * MusicBrainz: albums by title and artist, tracklists with lengths. No key; the terms of use ask for
 * a User-Agent naming the application and at most one request per second per client, so the
 * limiter is set to a little more than that.
 */
export class MusicBrainzProvider implements MusicProvider {
  readonly name = "musicbrainz";
  private readonly http: ProviderHttp;
  private readonly baseUrl: string;
  private readonly ttl: { search: number; details: number };
  readonly userAgent: string;

  constructor(options: MusicBrainzOptions = {}) {
    this.http = new ProviderHttp(this.name, {
      cache: options.cache,
      fetch: options.fetch,
      minTime: options.minTimeMs ?? 1100,
      maxConcurrent: 1,
      // Over the limit MusicBrainz answers 503 ("busy") instead of 429.
      retryStatuses: [429, 503],
    });
    this.baseUrl = options.baseUrl ?? "https://musicbrainz.org/ws/2";
    this.ttl = options.ttlSeconds ?? { search: 24 * 3600, details: 7 * 24 * 3600 };
    this.userAgent = `namarr/${options.version ?? "dev"} ( ${REPO_URL} )`;
  }

  private async get<T>(path: string, ttl: number): Promise<T | undefined> {
    return this.http.cached(path, ttl, async () => {
      const res = await this.http.request(`${this.baseUrl}${path}`, {
        headers: { accept: "application/json", "user-agent": this.userAgent },
      });
      if (res.status === 404) return undefined as T;
      if (res.status === 400) return undefined as T; // an ID that is no MBID
      if (!res.ok) throw new ProviderError(msg("providers_musicbrainz_http", { status: res.status }), res.status);
      return (await res.json()) as T;
    });
  }

  private toCandidate(r: MbRelease, fallbackArtist?: string): MediaCandidate {
    const artist = creditName(r["artist-credit"]) ?? fallbackArtist;
    const variousId = r["artist-credit"]?.some((c) => c.artist?.id === VARIOUS_ARTISTS_ID);
    const discs = r.media?.length || undefined;
    const tracks = r.media?.some((m) => m.tracks) ? this.tracksOf(r) : undefined;
    const trackCount = r["track-count"] ?? r.media?.reduce((n, m) => n + (m["track-count"] ?? 0), 0) ?? tracks?.length;
    return {
      provider: this.name,
      id: r.id,
      kind: "album",
      title: r.title,
      year: yearOf(r.date),
      date: r.date || undefined,
      releaseGroupId: r["release-group"]?.id,
      artistIds: artistIds(r["artist-credit"]),
      artist,
      compilation: variousId || r["release-group"]?.["secondary-types"]?.includes("Compilation") || undefined,
      edition: r.disambiguation || undefined,
      trackCount: trackCount || undefined,
      discCount: discs,
      ...(tracks ? { tracks } : {}),
      // The release is its own MusicBrainz ID; nothing else needs a second lookup.
      ids: { musicbrainz: r.id },
    };
  }

  private tracksOf(r: MbRelease): AlbumTrack[] {
    return (r.media ?? []).flatMap((m, i) =>
      (m.tracks ?? []).map((t, k) => ({
        disc: m.position ?? i + 1,
        position: t.position ?? k + 1,
        title: t.title ?? t.recording?.title ?? "",
        artist: creditName(t["artist-credit"]),
        lengthMs: t.length ?? t.recording?.length ?? undefined,
        recordingId: t.recording?.id,
        trackId: t.id,
        artistIds: artistIds(t["artist-credit"]),
      })),
    );
  }

  async searchAlbum(query: AlbumQuery): Promise<MediaCandidate[]> {
    const { album, artist } = query;
    if (!album && !artist) return [];
    const terms = [album && `release:${phrase(album)}`, artist && `artist:${phrase(artist)}`].filter(Boolean).join(" AND ");
    let found = await this.searchReleases(terms);
    // Tags rarely match MusicBrainz to the letter ("Abbey Road (Remastered)"): then single words.
    if (!found.length && album) {
      const words = (s: string) =>
        s
          .split(/[^\p{L}\p{N}]+/u)
          .filter((w) => w.length > 1)
          .join(" ");
      const loose = [`release:(${words(album)})`, artist && `artist:(${words(artist)})`].filter(Boolean).join(" AND ");
      found = await this.searchReleases(loose);
    }
    return found;
  }

  private async searchReleases(lucene: string): Promise<MediaCandidate[]> {
    const res = await this.get<{ releases?: MbRelease[] }>(
      `/release?query=${encodeURIComponent(lucene)}&fmt=json&limit=25`,
      this.ttl.search,
    );
    return (res?.releases ?? []).map((r) => this.toCandidate(r));
  }

  async searchTrack(title: string, artist?: string): Promise<MediaCandidate[]> {
    const lucene = [`recording:${phrase(title)}`, artist && `artist:${phrase(artist)}`].filter(Boolean).join(" AND ");
    const res = await this.get<{ recordings?: { "artist-credit"?: Credit; releases?: MbRelease[] }[] }>(
      `/recording?query=${encodeURIComponent(lucene)}&fmt=json&limit=10`,
      this.ttl.search,
    );
    const seen = new Set<string>();
    const out: MediaCandidate[] = [];
    for (const rec of res?.recordings ?? []) {
      for (const r of rec.releases ?? []) {
        if (seen.has(r.id)) continue;
        seen.add(r.id);
        out.push(this.toCandidate(r, creditName(rec["artist-credit"])));
      }
    }
    return out;
  }

  /**
   * Browses the releases of a recording (https://musicbrainz.org/doc/MusicBrainz_API#Browse). A hit is on dozens of
   * samplers: official ones first, then those of the artist, then the oldest.
   */
  async releasesOf(recordingId: string): Promise<MediaCandidate[]> {
    if (!MBID.test(recordingId)) return [];
    const res = await this.get<{ releases?: MbRelease[] }>(
      `/release?recording=${recordingId}&inc=artist-credits+release-groups+media&fmt=json&limit=100`,
      this.ttl.search,
    );
    const rank = (r: MbRelease, c: MediaCandidate) => (r.status && r.status !== "Official" ? 2 : 0) + (c.compilation ? 1 : 0);
    return (res?.releases ?? [])
      .map((r) => {
        const candidate = this.toCandidate(r);
        return { candidate, rank: rank(r, candidate) };
      })
      .sort((a, b) => a.rank - b.rank || (a.candidate.date ?? "9").localeCompare(b.candidate.date ?? "9"))
      .map((r) => r.candidate);
  }

  async album(id: string): Promise<MediaCandidate> {
    if (!MBID.test(id)) throw new ProviderError(msg("providers_musicbrainz_idNotFound", { id }), 404);
    const release = await this.get<MbRelease>(`/release/${id}?inc=artist-credits+recordings+release-groups&fmt=json`, this.ttl.details);
    if (!release) throw new ProviderError(msg("providers_musicbrainz_idNotFound", { id }), 404);
    return this.toCandidate(release);
  }

  /** `[mbid-…]` from a folder name: the release, or undefined when MusicBrainz does not know it. */
  async findById(ids: ExternalIds): Promise<MediaCandidate | undefined> {
    if (!ids.musicbrainz || !MBID.test(ids.musicbrainz)) return undefined;
    return this.album(ids.musicbrainz).catch((e) => (e instanceof ProviderError && e.status === 404 ? undefined : Promise.reject(e)));
  }
}
