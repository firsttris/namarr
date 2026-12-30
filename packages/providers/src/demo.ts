import type {
  AlbumQuery,
  DetailsOptions,
  EpisodeInfo,
  ExternalIds,
  FilmCollection,
  MediaCandidate,
  MetadataProvider,
  MusicProvider,
  TitleDetails,
} from "@namarr/core";
import { msg } from "@namarr/core/i18n";

type Entry = MediaCandidate & { episodes?: EpisodeInfo[] };

const series = (id: string, title: string, year: number, runtime: number, seasons: Record<number, string[]>): Entry => {
  let abs = 0;
  const episodes = Object.entries(seasons).flatMap(([s, titles]) =>
    titles.map((t, i) => ({ season: Number(s), episode: i + 1, title: t, absolute: ++abs, runtime })),
  );
  return { provider: "tmdb", id, kind: "series", title, year, episodes, episodeCount: episodes.length };
};

/**
 * Small offline catalog: lets the UI, the Playwright tests and a first look work without a
 * TMDB key. Enabled with `NAMARR_DEMO=1`.
 */
const CATALOG: Entry[] = [
  series("95396", "Severance", 2022, 50, {
    1: [
      "Gute Neuigkeiten über die Hölle",
      "Halb-Lokal",
      "In Perpetuity",
      "Der Du-Du",
      "Die Falle der Gänsehaut",
      "Versteckte Spiele",
      "Abwehr",
      "Was ist für das Frühstück",
      "Wir sind wir",
    ],
    2: [
      "Hallo, Frau Cobel",
      "Goodbye, Mrs. Selvig",
      "Wer ist lebendig?",
      "Woe's Hollow",
      "Trojan's Horse",
      "Attila",
      "Chikhai Bardo",
      "Sweet Vitriol",
      "The After Hours",
      "Cold Harbor",
    ],
  }),
  series("2316", "The Office", 2005, 22, {
    3: ["Gay Witch Hunt", "The Convention", "The Coup", "Grief Counseling", "Initiation", "Diwali"],
  }),
  series("2996", "The Office", 2001, 30, { 1: ["Downsize", "Work Experience", "The Quiz", "Training", "New Girl", "Judgement"] }),
  series("209867", "Frieren", 2023, 24, { 1: Array.from({ length: 28 }, (_, i) => `Episode ${i + 1}`) }),
  series("70523", "Dark", 2017, 50, {
    1: ["Geheimnisse", "Lügen", "Vergangenheit und Gegenwart", "Doppelleben", "Wahrheiten", "Sic Mundus Creatus Est"],
  }),
  { provider: "tmdb", id: "387", kind: "movie", title: "Das Boot", year: 1981 },
  { provider: "tmdb", id: "693134", kind: "movie", title: "Dune: Part Two", year: 2024 },
  { provider: "tmdb", id: "438631", kind: "movie", title: "Dune", year: 2021 },
  { provider: "tmdb", id: "603", kind: "movie", title: "The Matrix", year: 1999 },
];

const IMDB: Record<string, string> = {
  "95396": "tt11280740",
  "2316": "tt0386676",
  "2996": "tt0290978",
  "70523": "tt5753856",
  "387": "tt0082096",
  "693134": "tt15239678",
  "438631": "tt1160419",
  "603": "tt0133093",
};

const DUNE = {
  collection: "Dune Filmreihe",
  collectionId: "726871",
  genres: ["Science Fiction", "Abenteuer"],
  directors: ["Denis Villeneuve"],
  certification: "12",
};
const DETAILS: Record<string, TitleDetails> = {
  "95396": { genres: ["Drama", "Mystery", "Sci-Fi & Fantasy"], network: "Apple TV+" },
  "70523": { genres: ["Krimi", "Drama", "Mystery"], network: "Netflix" },
  "387": { genres: ["Drama", "Geschichte", "Kriegsfilm"], directors: ["Wolfgang Petersen"] },
  "693134": DUNE,
  "438631": {
    ...DUNE,
    rating: 7.8,
    tagline: "Es beginnt.",
    overview:
      "Paul Atreides muss auf den gefährlichsten Planeten des Universums reisen, um die Zukunft seiner Familie zu sichern. Dort wächst auf der ganzen Welt nur ein Stoff, um den sich alle streiten.",
  },
  "603": {
    collection: "Matrix Filmreihe",
    collectionId: "2344",
    genres: ["Action", "Science Fiction"],
    directors: ["Lana Wachowski", "Lilly Wachowski"],
    certification: "16",
  },
};

const COLLECTIONS: FilmCollection[] = [
  {
    id: "726871",
    name: "Dune Filmreihe",
    parts: [
      { id: "438631", title: "Dune", year: 2021, releaseDate: "2021-09-15" },
      { id: "693134", title: "Dune: Part Two", year: 2024, releaseDate: "2024-02-27" },
      { id: "1170608", title: "Dune: Part Three", year: 2099, releaseDate: "2099-12-18" },
    ],
  },
  {
    id: "2344",
    name: "Matrix Filmreihe",
    parts: [
      { id: "603", title: "The Matrix", year: 1999, releaseDate: "1999-03-31" },
      { id: "604", title: "The Matrix Reloaded", year: 2003, releaseDate: "2003-05-15" },
      { id: "605", title: "The Matrix Revolutions", year: 2003, releaseDate: "2003-11-05" },
    ],
  },
];

const words = (s: string) =>
  s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9 ]/g, " ")
    .split(/\s+/)
    .filter((w) => w.length > 2 && !["the", "der", "die", "das", "part"].includes(w));

export class DemoProvider implements MetadataProvider {
  readonly name = "tmdb";

  private search(kind: "movie" | "series", query: string) {
    const q = words(query);
    return CATALOG.filter((e) => e.kind === kind && words(e.title).some((w) => q.includes(w))).map(({ episodes: _, ...c }) => c);
  }

  async searchMovie(query: string) {
    return this.search("movie", query);
  }

  async searchSeries(query: string) {
    return this.search("series", query);
  }

  async episodes(seriesId: string, opts?: { season?: number }) {
    const all = CATALOG.find((e) => e.id === seriesId)?.episodes ?? [];
    return opts?.season === undefined ? all : all.filter((e) => e.season === opts.season);
  }

  async collection(id: string) {
    const found = COLLECTIONS.find((c) => c.id === id);
    if (!found) throw new Error(msg("providers_demo_unknownId", { id }));
    return found;
  }

  async findById(kind: "movie" | "series", ids: ExternalIds) {
    const found = CATALOG.find((e) => e.kind === kind && e.id === ids.tmdb);
    return found ? this.details(kind, found.id) : undefined;
  }

  /** With the IMDb ID, like TMDB's details (search results come without). */
  async details(_kind: "movie" | "series", id: string, opts?: DetailsOptions): Promise<MediaCandidate> {
    const found = CATALOG.find((e) => e.id === id);
    if (!found) throw new Error(msg("providers_demo_unknownId", { id }));
    const { episodes: _, ...c } = found;
    const ids = { tmdb: c.id, ...(IMDB[c.id] ? { imdb: IMDB[c.id] } : {}) };
    return { ...c, ids, ...(opts?.full ? { details: DETAILS[c.id] ?? {} } : {}) };
  }
}

const mb = (n: number, title: string, lengthMs: number, disc = 1) => ({
  disc,
  position: n,
  title,
  lengthMs,
  recordingId: `5f3a6d0c-1b52-4e0f-9a4e-00000000000${n}`,
});

/** Albums of an invented band, for the demo and the Playwright tests: no network, no real recordings. */
const ALBUMS: MediaCandidate[] = [
  {
    provider: "musicbrainz",
    id: "5f3a6d0c-1b52-4e0f-9a4e-0d6e8f4b1c01",
    kind: "album",
    title: "First Light",
    artist: "The Sample Band",
    year: 2019,
    date: "2019-05-03",
    trackCount: 4,
    discCount: 1,
    ids: { musicbrainz: "5f3a6d0c-1b52-4e0f-9a4e-0d6e8f4b1c01" },
    tracks: [mb(1, "Opening", 201000), mb(2, "Morning Run", 187500), mb(3, "Long Way Home", 243200), mb(4, "Last Light", 312800)],
  },
];

export class DemoMusicProvider implements MusicProvider {
  readonly name = "musicbrainz";

  private plain = ({ tracks: _, ...c }: MediaCandidate) => c;

  async searchAlbum(query: AlbumQuery) {
    const q = words(query.album ?? "");
    return ALBUMS.filter((a) => words(a.title).some((w) => q.includes(w))).map(this.plain);
  }

  async searchTrack(title: string) {
    const q = words(title);
    return ALBUMS.filter((a) => a.tracks?.some((t) => words(t.title).some((w) => q.includes(w)))).map(this.plain);
  }

  async album(id: string) {
    const found = ALBUMS.find((a) => a.id === id);
    if (!found) throw new Error(msg("providers_demo_unknownId", { id }));
    return found;
  }

  async findById(ids: ExternalIds) {
    return ALBUMS.find((a) => a.id === ids.musicbrainz);
  }
}

/**
 * OpenSubtitles offline, answering as documented: German subtitles for everything, no other language. The password
 * "wrong" is refused, and the daily limit is reached after two downloads.
 */
export const demoOpenSubtitles = (async (input: string, init?: RequestInit) => {
  const url = new URL(String(input));
  const answer = (body: unknown, status = 200) => Response.json(body, { status });
  switch (url.pathname) {
    case "/api/v1/login":
      return JSON.parse(String(init?.body)).password === "wrong"
        ? answer({ message: "Error, invalid username/password" }, 401)
        : answer({ token: "demo", base_url: "api.opensubtitles.com", user: { allowed_downloads: 2 } });
    case "/api/v1/subtitles": {
      const languages = url.searchParams.get("languages")?.split(",") ?? [];
      const attributes = { language: "de", files: [{ file_id: 1 }], moviehash_match: false };
      return answer({ data: languages.includes("de") ? [{ attributes }] : [] });
    }
    case "/api/v1/download": {
      demoDownloads++;
      const reset_time_utc = new Date(Date.now() + 6 * 3_600_000).toISOString();
      if (demoDownloads > 2) return answer({ remaining: -1, reset_time_utc }, 406);
      return answer({ link: "https://www.opensubtitles.com/download/demo", remaining: 2 - demoDownloads, reset_time_utc });
    }
    default:
      return new Response("1\n00:00:01,000 --> 00:00:04,000\nUntertitel aus der Demo\n");
  }
}) as typeof fetch;
let demoDownloads = 0;

/** AcoustID for the demo: takes every key but "wrong" and knows no recording. */
export const demoAcoustId = (async (_input: string, init?: RequestInit) =>
  new URLSearchParams(String(init?.body)).get("client") === "wrong"
    ? Response.json({ status: "error", error: { code: 4, message: "invalid API key" } }, { status: 400 })
    : Response.json({ status: "ok", results: [] })) as unknown as typeof fetch;
