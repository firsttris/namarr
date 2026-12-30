/** A value the parser guessed, with how sure it is (0 to 1). */
export type Guess<T> = { value: T; confidence: number };

export type ReleaseInfo = {
  resolution?: string; // 2160p, 1080p, 720p, 480p
  source?: string; // BluRay, WEB-DL, WEBRip, HDTV, DVD, Remux
  videoCodec?: string; // H.264, H.265, AV1, XviD
  audioCodec?: string; // DTS-HD, TrueHD, DD+, AC3, AAC
  audioChannels?: string; // 5.1, 7.1
  hdr?: string; // HDR, HDR10, DV
  group?: string;
  languages: string[]; // ISO 639-1: de, en, ja
  dubbed?: boolean;
  proper?: boolean;
  repack?: boolean;
};

/** `track`: a music file; the folder it lies in is the album, see `MusicHints`. */
export type MediaKind = "movie" | "episode" | "track" | "unknown";

/**
 * IDs written into folder names by Sonarr, Radarr, Jellyfin & co.: `[tvdbid-72073]`, `{imdb-tt0106145}`.
 * `musicbrainz` is a release (`[mbid-…]`).
 */
export type ExternalIds = Partial<Record<"tmdb" | "tvdb" | "imdb" | "anidb" | "musicbrainz", string>>;

/** What a music file says about itself: its tags, its name and the folders above it. All optional. */
export type MusicHints = {
  /** The folder that holds the album: disc folders (`CD 2`) are looked through. Files of one folder are one album. */
  folder: string;
  /** A file passed in on its own, not inside an album folder: a release with one track. */
  loose?: boolean;
  /** Seconds, from ffprobe. */
  duration?: number;
  tags: {
    album?: string;
    artist?: string;
    albumArtist?: string;
    title?: string;
    track?: number;
    trackTotal?: number;
    disc?: number;
    discTotal?: number;
    year?: number;
    compilation?: boolean;
  };
  /** From the names: `Pink Floyd - The Wall (1979)/01 - In the Flesh.flac`. */
  names: {
    album?: string;
    artist?: string;
    year?: number;
    title?: string;
    track?: number;
    disc?: number;
    /** The folder above the album: most likely the artist, so only used when nothing else names one. */
    artistFolder?: string;
  };
};

/** One track of a release as the music database lists it. */
export type AlbumTrack = {
  disc: number;
  /** Position on its disc, from 1. */
  position: number;
  title: string;
  artist?: string;
  lengthMs?: number;
  recordingId?: string;
  /** MusicBrainz: the track on this release, and the artists of its credit. */
  trackId?: string;
  artistIds?: string[];
};

export type Parsed = {
  kind: Guess<MediaKind>;
  title?: string;
  year?: number;
  season?: number;
  episodes: number[]; // Doppelfolgen: S01E01E02
  absolute?: number; // Anime
  date?: string; // Talkshows: 2026-09-28
  edition?: string; // Director's Cut, Extended
  release: ReleaseInfo;
  part?: number; // CD1, Part 2, S08E20a
  /**
   * "S01E02.Titel.Teil.2": half of an episode, or just its title. `assignParts` decides with the other files.
   */
  partHint?: number;
  /** The hint stands behind a word (Teil, Part, CD), not alone before the language: "Apollo.2.German". */
  partNamed?: boolean;
  sample?: boolean;
  /** A trailer, making-of or the like: belongs to a movie or show, but is not it. */
  extra?: boolean;
  /**
   * The title with words that were read as something else: "The Good German" (language), "Oshi no Ko 2nd
   * Season" (season). They count when the plain title finds nothing better.
   */
  altTitles?: string[];
  /** The folder says what this is, and the file's own name neither confirms nor denies it. */
  folderGuess?: boolean;
  /** A year right behind the episode number: the show's or the episode's title. Decides only between shows of one name. */
  yearGuess?: number;
  extension?: string; // without dot, lower case
  ids?: ExternalIds;
  /** The file is called after its folder: its own name says nothing, or only a short form. */
  fromFolder?: boolean;
  /** What the release folder says, for files whose own name leads nowhere ("grp-abbrev-301.mkv"). */
  folder?: FolderHint;
  /** Music files: what they say about their album. */
  music?: MusicHints;
  /** Seconds a video runs, where the file was read; 0: nobody could tell. */
  duration?: number;
};

/** The folder a file is in (`name`: with the folders above it), read like a release name. */
export type FolderHint = Pick<Parsed, "kind" | "year" | "season" | "episodes" | "absolute" | "date"> & {
  name: string;
  title: string;
  /** What the file itself is called, before the folder was asked ("grp-tdwp"). */
  ownTitle?: string;
  group?: string;
};

export type MediaCandidate = {
  provider: string;
  id: string;
  kind: "movie" | "series" | "album";
  title: string;
  originalTitle?: string;
  /** Further known titles (synonyms, other languages); they count for matching, not for naming. */
  aliases?: string[];
  /** Albums: the release date, its release group and the artists of its credit. */
  date?: string;
  releaseGroupId?: string;
  artistIds?: string[];
  year?: number;
  /** ISO 3166 countries of origin: tells "The Office US" from the British one. */
  countries?: string[];
  poster?: string;
  /** Total episodes, used as a matcher signal for anime and season packs. */
  episodeCount?: number;
  /** Every season is an entry of its own (AniDB): S02E05 is episode 5 of the season-2 entry. */
  seasonsAsEntries?: boolean;
  /** Average user rating, 0–10. */
  rating?: number;
  /** How many people rated it: tells a known title from an obscure namesake. */
  votes?: number;
  /**
   * IDs in other databases, for `{imdb}`, `{tmdb}`, `{tvdb}`. Set by `details()`; search results
   * leave it out, so a missing object means "not looked up yet".
   */
  ids?: ExternalIds;
  /** For `{collection}`, `{genre}` and the like; set by `details()` with `full`, missing means "not looked up yet" too. */
  details?: TitleDetails;
  /** The source was asked for the details and answered: what `ids` lacks, it does not have. */
  detailsLoaded?: boolean;
  /** Albums: the album artist as credited (`Various Artists` for compilations). */
  artist?: string;
  compilation?: boolean;
  /** Albums: how the edition differs (MusicBrainz' disambiguation), for telling editions apart. */
  edition?: string;
  trackCount?: number;
  discCount?: number;
  /** Albums: the tracklist with lengths. Search results leave it out until `album()` loaded it. */
  tracks?: AlbumTrack[];
};

/** What only the details of a title tell, as the source writes it. Empty where it has nothing. */
export type TitleDetails = {
  /** Movies: the series of films it belongs to ("Matrix Filmreihe"). */
  collection?: string;
  /** The ID of that series, for `MetadataProvider.collection`. */
  collectionId?: string;
  genres?: string[];
  /** Movies. */
  directors?: string[];
  /** The age rating in the country of the title language: `16`, `PG-13`, `TV-MA`. */
  certification?: string;
  /** Series: the station or streaming service. */
  network?: string;
  /** Short synopsis from the metadata source. */
  overview?: string;
  /** Short marketing tagline, if provided by the metadata source. */
  tagline?: string;
  /** Runtime in minutes (movie runtime or typical episode length). */
  runtime?: number;
  /** Average user rating, 0–10. */
  rating?: number;
  /** Widescreen backdrop artwork URL. */
  backdrop?: string;
  /** External trailer URL (e.g. YouTube watch link). */
  trailerUrl?: string;
};

/** A series of films with every film the source knows, also those that are only announced. */
export type FilmCollection = {
  id: string;
  name: string;
  poster?: string;
  parts: { id: string; title: string; year?: number /** `YYYY-MM-DD` */; releaseDate?: string; poster?: string }[];
};

/** `full`: with {@link TitleDetails}, where the source has them. */
export type DetailsOptions = { language?: string; full?: boolean };

export type EpisodeInfo = {
  season: number;
  episode: number;
  absolute?: number;
  title?: string;
  airDate?: string;
  /** What happens, in the language asked for. */
  overview?: string;
  /** The source's ID of this episode (not of the series). */
  id?: string;
  /** Minutes this episode runs; TVmaze counts the time slot, with its ads. */
  runtime?: number;
  /** A picture of the episode (URL). */
  still?: string;
};

export type EpisodeOrder = "aired" | "dvd" | "absolute";

/** What a search for an album may know; every part is optional. */
export type AlbumQuery = { album?: string; artist?: string; year?: number; trackCount?: number };

/** A source of albums (MusicBrainz): not tied to movies and series, so a provider carries it on the side. */
export interface MusicProvider {
  readonly name: string;
  /** Releases for an album and artist; without tracklists (`album()` loads one). */
  searchAlbum(query: AlbumQuery): Promise<MediaCandidate[]>;
  /** Releases that contain a track of this title, for single files without an album tag. */
  searchTrack(title: string, artist?: string): Promise<MediaCandidate[]>;
  /** A release with its tracklist. */
  album(id: string): Promise<MediaCandidate>;
  /** Looks a release up by the ID from the folder name (`[mbid-…]`); undefined when it is unknown. */
  findById?(ids: ExternalIds): Promise<MediaCandidate | undefined>;
  /** Releases that hold this recording, the most likely original first; without tracklists. */
  releasesOf?(recordingId: string): Promise<MediaCandidate[]>;
}

export type SearchOptions = {
  year?: number;
  language?: string;
  /** Look the results up under their other names too when none is called like the query. Costs up to two requests. */
  aliases?: boolean;
};

export type AnswerListener = (waitMs: number) => void;

export interface TitleImage {
  url: string;
  preview: string;
  language: string | null;
  width: number;
  height: number;
}

/** What the artwork picker offers for a title. */
export interface TitleImages {
  posters: TitleImage[];
  backdrops: TitleImage[];
}

/** `episodes`: how many the source counts in the season, to tell whether another source's season is the same. */
export type SeasonPoster = { poster: string; episodes: number };

export interface MetadataProvider {
  readonly name: string;
  /** Albums; absent when the provider has no music source. */
  readonly music?: MusicProvider;
  /**
   * Tells of every answer the source gives, to whoever wonders whether it is still there; `waitMs` when it asked for a
   * pause. Returns how to stop that.
   */
  onAnswer?(listener: AnswerListener): () => void;
  searchMovie(query: string, opts?: SearchOptions): Promise<MediaCandidate[]>;
  searchSeries(query: string, opts?: SearchOptions): Promise<MediaCandidate[]>;
  /** `fresh`: ask the source even if the answer is still in the cache (not every source allows it). */
  episodes(seriesId: string, opts?: { season?: number; language?: string; order?: EpisodeOrder; fresh?: boolean }): Promise<EpisodeInfo[]>;
  /** The seasons of a series that have a poster, by number in aired order; absent where the source has none. */
  seasonPosters?(seriesId: string, opts?: { language?: string; fresh?: boolean }): Promise<Record<number, SeasonPoster>>;
  details(kind: "movie" | "series", id: string, opts?: DetailsOptions): Promise<MediaCandidate>;
  /** Looks a title up by an ID from the folder name; undefined when none of the IDs fits. */
  findById?(kind: "movie" | "series", ids: ExternalIds, opts?: { language?: string }): Promise<MediaCandidate | undefined>;
  /** A series of films (`TitleDetails.collectionId`); absent where the source has none. */
  collection?(id: string, opts?: { language?: string }): Promise<FilmCollection>;
  /** Posters and backdrops to choose from; absent where the source has none. */
  images?(kind: "movie" | "series", id: string, opts?: { language?: string }): Promise<TitleImages>;
  /** The source per kind, for providers that route movies and series to different ones. */
  nameFor?(kind: "movie" | "series"): string;
}

/** What the library reads from a video file; raise it when that is more, and rows of an earlier one are read once more. */
export const MEDIA_VERSION = 1;
