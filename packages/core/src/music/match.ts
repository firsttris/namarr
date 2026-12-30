import { msg } from "../i18n.ts";
import { normalizeTitle, titleForms, titleSimilarity } from "../matcher/similarity.ts";
import type { AlbumTrack, ExternalIds, MediaCandidate, MusicHints, MusicProvider } from "../types.ts";

/** Candidates whose tracklist is loaded and compared with the files: one request each. */
export const DETAIL_CANDIDATES = 5;

/** `heard`: the recordings the file sounds like, with how sure that is (0 to 1). */
export type AlbumFile = { key: string; music: MusicHints; heard?: ReadonlyMap<string, number> };

/** The recordings a file sounds like, why nobody could tell, or undefined when nobody was asked. */
export type HeardAnswer = { recordingId: string; score: number }[] | { problem: string } | undefined;

/** Asks what a file sounds like, for those that would wait otherwise. `auto`: from which confidence a match runs by itself. */
export type Listen = { auto: number; file: (key: string) => Promise<HeardAnswer> };

/** What the files of one album folder say about the album they belong to. */
export type AlbumFacts = {
  album?: string;
  artist?: string;
  /** The artist is only the folder above the album: a guess. */
  artistGuessed?: boolean;
  year?: number;
  compilation: boolean;
  trackTotal?: number;
  discTotal?: number;
  files: number;
};

export type TrackAssignment = {
  file: AlbumFile;
  /** The track of the release this file is, or the file's own numbering when it is an extra. */
  track: AlbumTrack;
  /** How well file and track fit, 0 to 1. */
  fit: number;
  extra: boolean;
};

export type AlbumScore = {
  candidate: MediaCandidate;
  score: number;
  /** The tracklist match without text and counts: the signal that decides between editions. */
  fit: number | undefined;
  assignments: TrackAssignment[];
  reasons: string[];
};

const VARIOUS = /^various(?: artists)?$|^va$|^verschiedene(?: interpreten)?$/i;

export const isVariousArtists = (name: string | undefined) => Boolean(name && VARIOUS.test(name.trim()));

function mostCommon(values: (string | undefined)[]): string | undefined {
  const counts = new Map<string, { value: string; n: number }>();
  for (const v of values) {
    if (!v) continue;
    const key = normalizeTitle(v);
    if (!key) continue;
    const entry = counts.get(key) ?? { value: v, n: 0 };
    entry.n++;
    counts.set(key, entry);
  }
  return [...counts.values()].sort((a, b) => b.n - a.n)[0]?.value;
}

/** Album, artist and year as the files agree on them: tags first, then the folder name. */
export function albumFacts(files: AlbumFile[]): AlbumFacts {
  const artists = new Set(files.map((f) => normalizeTitle(f.music.tags.artist ?? "")).filter(Boolean));
  const albumArtist = mostCommon(files.map((f) => f.music.tags.albumArtist));
  const compilation =
    files.some((f) => f.music.tags.compilation) ||
    isVariousArtists(albumArtist) ||
    isVariousArtists(mostCommon(files.map((f) => f.music.names.artist))) ||
    // Different artists on every other file and no album artist: a sampler without the flag.
    (!albumArtist && files.length >= 4 && artists.size >= Math.ceil(files.length / 2));
  const named = compilation
    ? undefined
    : (albumArtist ?? mostCommon(files.map((f) => f.music.tags.artist)) ?? mostCommon(files.map((f) => f.music.names.artist)));
  const folder = compilation || named ? undefined : mostCommon(files.map((f) => f.music.names.artistFolder));
  const years = files.map((f) => f.music.tags.year ?? f.music.names.year).filter((y): y is number => y !== undefined);
  return {
    album: mostCommon(files.map((f) => f.music.tags.album)) ?? mostCommon(files.map((f) => f.music.names.album)),
    artist: named ?? (isVariousArtists(folder) ? undefined : folder),
    ...(folder && !isVariousArtists(folder) ? { artistGuessed: true } : {}),
    year: years.sort((a, b) => a - b)[0],
    compilation: compilation || isVariousArtists(folder),
    trackTotal: Math.max(0, ...files.map((f) => f.music.tags.trackTotal ?? 0)) || undefined,
    discTotal: Math.max(0, ...files.map((f) => f.music.tags.discTotal ?? 0)) || undefined,
    files: files.length,
  };
}

/** `Nevermind (Remastered)`, `The Wall [Disc 1]`: the title without what editions add. */
export function plainAlbumTitle(title: string): string {
  return title
    .replace(/\s*[[(][^\])]*(?:remaster|deluxe|edition|disc|cd\s*\d|bonus|expanded|anniversary|version|mono|stereo)[^\])]*[\])]/gi, "")
    .replace(/\s+-\s+(?:remaster(?:ed)?|deluxe).*$/i, "")
    .trim();
}

const words = (s: string) => new Set(normalizeTitle(s).split(" ").filter(Boolean));

/** Soundtracks and series carry a longer title at the source (`Guardians of the Galaxy: Awesome Mix, Vol. 1`): all words of the shorter one inside the longer. */
function containment(a: string, b: string): number {
  const [small, large] = [words(a), words(b)].sort((x, y) => x.size - y.size) as [Set<string>, Set<string>];
  if (small.size < 2 || ![...small].every((w) => large.has(w))) return 0;
  return 0.8 + 0.15 * (small.size / large.size);
}

const albumSimilarity = (hint: string, candidate: string) =>
  Math.max(
    titleSimilarity(hint, candidate),
    titleSimilarity(plainAlbumTitle(hint), plainAlbumTitle(candidate)),
    containment(hint, candidate),
  );

/** 1 when the lengths agree to within what rips differ by, falling to 0 over the next two such margins. */
export function durationScore(seconds: number, lengthMs: number): number {
  const diff = Math.abs(seconds * 1000 - lengthMs);
  const tolerance = 1500 + 0.001 * lengthMs;
  return diff <= tolerance ? 1 : Math.max(0, 1 - (diff - tolerance) / (2 * tolerance));
}

const SIGNAL_WEIGHT = { duration: 0.5, title: 0.35, number: 0.15, heard: 0.5 };

/** How well one file fits one track, from what is known of both; undefined when nothing can be compared. */
export function pairScore(music: MusicHints, track: AlbumTrack, heard?: AlbumFile["heard"]): number | undefined {
  const parts: [number, number][] = [];
  if (music.duration !== undefined && track.lengthMs !== undefined)
    parts.push([SIGNAL_WEIGHT.duration, durationScore(music.duration, track.lengthMs)]);
  const title = music.tags.title ?? music.names.title;
  if (title) parts.push([SIGNAL_WEIGHT.title, titleSimilarity(title, track.title)]);
  const number = music.tags.track ?? music.names.track;
  if (number !== undefined) {
    const disc = music.tags.disc ?? music.names.disc;
    parts.push([SIGNAL_WEIGHT.number, number === track.position && (disc === undefined || disc === track.disc) ? 1 : 0]);
  }
  const average = () => parts.reduce((sum, [w, s]) => sum + w * s, 0) / parts.reduce((sum, [w]) => sum + w, 0);
  const score = parts.length ? average() : undefined;
  const sound = track.recordingId && heard?.get(track.recordingId);
  if (!sound) return score;
  // It only ever speaks for a track: AcoustID does not know every recording of a song
  parts.push([SIGNAL_WEIGHT.heard, sound]);
  return Math.max(score ?? 0, average());
}

/**
 * `Lil Wayne - A Milli` as the title of a track by Lil Wayne: the title without the artist. Only a
 * whole leading part that is the artist, set off by a dash with spaces, and only when more than the
 * artist is left.
 */
function withoutArtist(title: string, artist: string | undefined): string {
  if (!artist) return title;
  const wanted = normalizeTitle(artist);
  // Every dash is tried: the artist may carry one itself.
  for (const dash of title.matchAll(/\s+[-\u2010-\u2015\u2212]\s+/g)) {
    if (normalizeTitle(title.slice(0, dash.index)) !== wanted) continue;
    const rest = title.slice(dash.index + dash[0].length).trim();
    return rest && normalizeTitle(rest) !== wanted ? rest : title;
  }
  return title;
}

/** The hints of a file on its own, with the artist taken off the title tag. */
function ownHints(music: MusicHints): MusicHints {
  const { title, artist } = music.tags;
  return title ? { ...music, tags: { ...music.tags, title: withoutArtist(title, artist) } } : music;
}

/** The same title to the letter, apart from what `normalizeTitle` levels. */
function sameTitle(a: string, b: string): boolean {
  const forms = titleForms(b);
  return titleForms(a).some((form) => forms.includes(form));
}

const hasTitle = (music: MusicHints, track: AlbumTrack) => {
  const title = music.tags.title ?? music.names.title;
  return Boolean(title && sameTitle(title, track.title));
};

/** The same title but for its spelling; undefined when the file has none. */
function isSimilarTitle(music: MusicHints, track: AlbumTrack): boolean | undefined {
  const title = music.tags.title ?? music.names.title;
  return title ? titleSimilarity(title, track.title) >= SIMILAR_TITLE : undefined;
}

const isHeard = (file: AlbumFile, track: AlbumTrack) => Boolean(track.recordingId && file.heard?.has(track.recordingId));

/**
 * Optimal assignment of rows to columns for the lowest total cost (Hungarian method), rows ≤
 * columns. Returns the column of each row.
 */
export function assignRows(cost: number[][]): number[] {
  const n = cost.length;
  const m = cost[0]?.length ?? 0;
  const u = new Array<number>(n + 1).fill(0);
  const v = new Array<number>(m + 1).fill(0);
  const p = new Array<number>(m + 1).fill(0);
  const way = new Array<number>(m + 1).fill(0);
  for (let i = 1; i <= n; i++) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array<number>(m + 1).fill(Number.POSITIVE_INFINITY);
    const used = new Array<boolean>(m + 1).fill(false);
    do {
      used[j0] = true;
      const i0 = p[j0]!;
      let delta = Number.POSITIVE_INFINITY;
      let j1 = 0;
      for (let j = 1; j <= m; j++) {
        if (used[j]) continue;
        const cur = cost[i0 - 1]![j - 1]! - u[i0]! - v[j]!;
        if (cur < minv[j]!) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j]! < delta) {
          delta = minv[j]!;
          j1 = j;
        }
      }
      for (let j = 0; j <= m; j++) {
        if (used[j]) {
          u[p[j]!] = u[p[j]!]! + delta;
          v[j] = v[j]! - delta;
        } else minv[j] = minv[j]! - delta;
      }
      j0 = j1;
    } while (p[j0] !== 0);
    do {
      const j1 = way[j0]!;
      p[j0] = p[j1]!;
      j0 = j1;
    } while (j0);
  }
  const result = new Array<number>(n).fill(-1);
  for (let j = 1; j <= m; j++) if (p[j]) result[p[j]! - 1] = j - 1;
  return result;
}

/** Files below this fit their track so badly that it is probably another track. */
const WEAK_FIT = 0.4;

/** Assigns every file to a track of the release; files that find none are extras (hidden tracks, bonus files). */
export function assignTracks(files: AlbumFile[], tracks: AlbumTrack[]): { assignments: TrackAssignment[]; fit: number | undefined } {
  // A file on its own has no neighbours that take the other tracks: its length alone must not move it
  // away from the track it names.
  const single = files.length === 1;
  const hints = files.map((f) => (single ? ownHints(f.music) : f.music));
  // With a sound to weigh against it, a title that is nearly the same counts as well: the score decides
  const isNamed = (t: AlbumTrack) =>
    hasTitle(hints[0]!, t) || isHeard(files[0]!, t) || Boolean(files[0]!.heard?.size && isSimilarTitle(hints[0]!, t));
  const named = single && tracks.some(isNamed);
  const scores = hints.map((h, f) => tracks.map((t) => pairScore(h, t, files[f]!.heard)));
  const comparable = scores.some((row) => row.some((s) => s !== undefined));
  // Rows are the smaller side; the Hungarian method wants rows ≤ columns.
  const filesAreRows = files.length <= tracks.length;
  const cost = filesAreRows
    ? scores.map((row) => row.map((s, t) => (named && !isNamed(tracks[t]!) ? 2 : 1 - (s ?? 0.3))))
    : tracks.map((_, t) => files.map((_, f) => 1 - (scores[f]![t] ?? 0.3)));
  const chosen = assignRows(cost);
  const trackOfFile = new Array<number>(files.length).fill(-1);
  chosen.forEach((other, row) => {
    if (filesAreRows) trackOfFile[row] = other;
    else if (other >= 0) trackOfFile[other] = row;
  });

  const last = tracks.at(-1);
  let extras = 0;
  const assignments = files.map((file, f) => {
    const t = trackOfFile[f]!;
    const score = t >= 0 ? scores[f]![t] : undefined;
    // A file whose own numbering and title say nothing is fitted by position only: no evidence it is extra.
    const extra = t < 0 || (score !== undefined && score < WEAK_FIT && !filesAreRows && comparable);
    if (!extra) return { file, track: tracks[t]!, fit: score ?? 0.3, extra: false };
    const number = file.music.tags.track ?? file.music.names.track ?? (last ? last.position + ++extras : ++extras);
    return {
      file,
      track: {
        disc: file.music.tags.disc ?? file.music.names.disc ?? last?.disc ?? 1,
        position: number,
        title: file.music.tags.title ?? file.music.names.title ?? "",
        artist: file.music.tags.artist,
      },
      fit: 0,
      extra: true,
    };
  });
  if (!comparable) return { assignments, fit: undefined };
  const fit =
    assignments.reduce((sum, a) => sum + (a.extra ? 0 : (scores[files.indexOf(a.file)]!.at(tracks.indexOf(a.track)) ?? 0.3)), 0) /
    files.length;
  return { assignments, fit };
}

/** How well the number of files (and the totals in their tags) fits the release. */
export function countScore(facts: AlbumFacts, candidate: MediaCandidate): number | undefined {
  const tracks = candidate.tracks?.length ?? candidate.trackCount;
  if (!tracks) return undefined;
  let score: number;
  if (facts.trackTotal !== undefined) {
    const diff = Math.abs(facts.trackTotal - tracks);
    score = diff === 0 ? 1 : diff === 1 ? 0.6 : 0.2;
  } else if (facts.files === 1) {
    return undefined; // one file says nothing about the size of its album
  } else if (facts.files === tracks) score = 1;
  else if (facts.files > tracks)
    score = facts.files <= tracks + 2 ? 0.85 : 0.3; // hidden or bonus tracks
  else score = 0.5 + 0.5 * (facts.files / tracks); // an album that is not complete
  if (facts.discTotal !== undefined && candidate.discCount !== undefined && facts.discTotal !== candidate.discCount) score *= 0.7;
  return score;
}

/** Text signals of the search: album title, artist, year. Used to pick whose tracklist is worth loading. */
export function textScore(facts: AlbumFacts, candidate: MediaCandidate): { score: number | undefined; parts: number } {
  const parts: [number, number][] = [];
  if (facts.album) parts.push([0.5, albumSimilarity(facts.album, candidate.title)]);
  if (facts.artist && candidate.artist) parts.push([0.3, titleSimilarity(facts.artist, candidate.artist)]);
  else if (facts.compilation) parts.push([0.3, candidate.compilation ? 1 : 0.6]);
  if (facts.year !== undefined && candidate.year !== undefined) {
    const diff = Math.abs(facts.year - candidate.year);
    parts.push([0.2, diff === 0 ? 1 : diff <= 1 ? 0.7 : diff <= 3 ? 0.4 : 0.2]);
  }
  if (!parts.length) return { score: undefined, parts: 0 };
  const weight = parts.reduce((sum, [w]) => sum + w, 0);
  return { score: parts.reduce((sum, [w, s]) => sum + w * s, 0) / weight, parts: parts.length };
}

const WEIGHT = { text: 0.35, count: 0.15, fit: 0.5 };

/** Scores one release with a tracklist against the files: text, count and, strongest, the tracks' fit. */
export function scoreAlbum(facts: AlbumFacts, files: AlbumFile[], candidate: MediaCandidate): AlbumScore {
  const reasons: string[] = [];
  const { assignments, fit } = candidate.tracks?.length ? assignTracks(files, candidate.tracks) : { assignments: [], fit: undefined };
  const text = textScore(facts, candidate).score;
  const count = countScore(facts, candidate);
  const parts: [number, number | undefined][] = [
    [WEIGHT.text, text],
    [WEIGHT.count, count],
    [WEIGHT.fit, fit],
  ];
  const known = parts.filter((p): p is [number, number] => p[1] !== undefined);
  const weight = known.reduce((sum, [w]) => sum + w, 0);
  let score = weight ? known.reduce((sum, [w, s]) => sum + w * s, 0) / weight : 0;
  // Texts alone, never checked against the tracks, are no proof.
  if (fit === undefined) score = Math.min(score, 0.85);
  if (text !== undefined && text < 0.5) score *= 0.6;
  return { candidate, score, fit, assignments, reasons };
}

/** The same tracks in the same lengths: pressings of one release, which differ in year and label only. */
export function sameTracklist(a: MediaCandidate, b: MediaCandidate): boolean {
  if (!a.tracks?.length || a.tracks.length !== b.tracks?.length) return false;
  return a.tracks.every((t, i) => {
    const o = b.tracks![i]!;
    const close = t.lengthMs === undefined || o.lengthMs === undefined || Math.abs(t.lengthMs - o.lengthMs) <= 1000;
    return close && normalizeTitle(t.title) === normalizeTitle(o.title);
  });
}

export type AlbumMatch = {
  best?: MediaCandidate;
  alternatives: { candidate: MediaCandidate; score: number }[];
  assignments: TrackAssignment[];
  confidence: number;
  reasons: string[];
  byId?: boolean;
  /** No album search led to the release: the title of one file did. */
  byTrackTitle?: boolean;
  /** By file: the recordings it sounds like. */
  heard?: ReadonlyMap<string, ReadonlyMap<string, number>>;
  /** What AcoustID has to say about a match it did not change; no reason to wait. */
  note?: string;
};

export type AlbumMatchOptions = {
  /** Remembered decision for this album: the release to take without searching. */
  overrideId?: string;
  /** IDs from the folder name (`[mbid-…]`). */
  ids?: ExternalIds;
  /** The folder is no album: only the track's title is searched for. A release that fails to load then counts as a failed source. */
  byTitle?: boolean;
  listen?: Listen;
};

/** A folder with more files than this is not looked up file by file: each costs several requests, one a second. */
export const SINGLES_LIMIT = 30;

/** Files that nothing but their folder holds together: no album tag and no track number anywhere. */
export function isPileOfSingles(files: AlbumFile[]): boolean {
  return (
    files.length > 1 &&
    files.length <= SINGLES_LIMIT &&
    files.every(({ music: { tags, names } }) => !tags.album && tags.track === undefined && names.track === undefined)
  );
}

/** Neither tags nor names say what a file is called: `Track 01.mp3`. */
export const hasNoTitle = ({ music: { tags, names } }: AlbumFile) => !tags.title && !names.title;

/** A file without a title has only its fit; with one, the track must be called much the same: a length alone says nothing. */
function fitsTrack({ file, track, fit, extra }: TrackAssignment): boolean {
  if (!extra && isHeard(file, track)) return true;
  return !extra && fit >= WEAK_FIT && isSimilarTitle(ownHints(file.music), track) !== false;
}

const SIMILAR_TITLE = 0.85;

const fitsFewOfThem = ({ assignments }: AlbumMatch) => assignments.filter(fitsTrack).length * 2 < assignments.length;

/**
 * Whether what was found for a whole folder is no album of it: nothing at all, or a release that only one file's
 * title led to and that fewer than half of the files fit.
 */
export const isNoAlbumOfThem = (match: AlbumMatch) => !match.best || Boolean(match.byTrackTitle && fitsFewOfThem(match));

const GAP_PENALTY_BELOW = 0.03;

/**
 * Finds the release for the files of one album folder: by the ID in the folder name, by a remembered
 * decision, or by searching and comparing the tracklists of the best few results with the files.
 */
export async function matchAlbum(files: AlbumFile[], music: MusicProvider, options: AlbumMatchOptions = {}): Promise<AlbumMatch> {
  const facts = albumFacts(files);
  if (options.byTitle) {
    facts.album = undefined;
    if (facts.artistGuessed) facts.artist = undefined;
  }
  let failed: unknown;
  const withTracks = async (c: MediaCandidate) =>
    c.tracks?.length
      ? c
      : await music.album(c.id).catch((e) => {
          failed = e;
          return undefined;
        });

  if (options.ids?.musicbrainz && music.findById && !options.overrideId) {
    const best = await music.findById(options.ids);
    if (best) {
      const { assignments } = assignTracks(files, best.tracks ?? []);
      return { best, alternatives: [], assignments, confidence: 1, reasons: [msg("matcher_reason_idFromFolder")], byId: true };
    }
  }
  if (options.overrideId) {
    const best = await withTracks({ provider: music.name, id: options.overrideId, kind: "album", title: "" });
    if (best) {
      const { assignments } = assignTracks(files, best.tracks ?? []);
      return { best, alternatives: [], assignments, confidence: 1, reasons: [msg("matcher_reason_savedDecision")] };
    }
  }

  let found: MediaCandidate[] = [];
  let byTrackTitle = false;
  /** The title search only worked with another title than the tags give: the match stays a suggestion. */
  let repaired = false;
  const search = () =>
    music.searchAlbum({ album: facts.album, artist: facts.artist, year: facts.year, trackCount: facts.trackTotal ?? facts.files });
  if (!options.byTitle && (facts.album || (facts.artist && !facts.artistGuessed))) found = await search();
  if (!found.length && facts.artistGuessed) {
    // The folder above was no artist: by the album alone.
    facts.artist = undefined;
    if (facts.album) found = await search();
  }
  if (!found.length) {
    // No album anywhere: the releases that hold the track's title; its lengths and the others tell which one.
    byTrackTitle = true;
    const index = files.findIndex((f) => f.music.tags.title ?? f.music.names.title);
    const titled = files[index]?.music;
    if (titled) {
      const { tags, names } = titled;
      const raw = tags.title ?? names.title!;
      const title = withoutArtist(raw, tags.artist);
      const artist = tags.artist ?? names.artist ?? facts.artist;
      found = await music.searchTrack(title, artist);
      repaired = found.length > 0 && title !== raw;
      // Once more with what the file name says, when that is something else.
      const second = names.title && withoutArtist(names.title, tags.artist);
      const by = names.artist ?? tags.artist;
      if (!found.length && second && !(sameTitle(second, title) && normalizeTitle(by ?? "") === normalizeTitle(artist ?? ""))) {
        found = await music.searchTrack(second, by);
        if (found.length) {
          repaired = true;
          facts.artist = by;
          files = files.with(index, { ...files[index]!, music: { ...titled, tags: { ...tags, title: second, artist: by } } });
        }
      }
    }
  }

  // Whose tracklist to load: the best by the search's own text, those with the right size first.
  const pre = found
    .map((candidate) => {
      const text = textScore(facts, candidate).score ?? 0.5;
      const count = countScore(facts, candidate) ?? 0.5;
      return { candidate, pre: 0.7 * text + 0.3 * count };
    })
    .sort((a, b) => b.pre - a.pre);
  const load = async (candidates: MediaCandidate[]) =>
    (await Promise.all(candidates.map(withTracks))).filter((c): c is MediaCandidate => Boolean(c));
  const loaded = await load(pre.slice(0, DETAIL_CANDIDATES).map((p) => p.candidate));
  if (options.byTitle && found.length && !loaded.length && failed) throw failed;
  const rest = pre.slice(DETAIL_CANDIDATES).map((p) => ({ candidate: p.candidate, score: p.pre * 0.6 }));
  const match: AlbumMatch = { ...chooseAlbum(facts, files, loaded, rest, repaired), byTrackTitle };
  const { listen } = options;
  // Editions of a whole album hold the same recordings: there the sound only helps to find any at all
  const isOpen = files.length === 1 ? match.confidence < (listen?.auto ?? 0) : !match.best;
  if (!listen || !music.releasesOf || !isOpen) return match;

  const { heard, problem } = await hear(files.slice(0, LISTEN_FILES), listen);
  if (!heard.size) {
    if (!problem) return match;
    return match.best ? { ...match, note: problem } : { ...match, reasons: [problem, ...match.reasons] };
  }
  try {
    failed = undefined;
    const releases = await releasesHolding(heard, music);
    const known = new Set(loaded.map((c) => c.id));
    const candidates = [...loaded, ...releases.map((r) => r.candidate)];
    const told = tellingFacts(facts, candidates);
    const more = await load(
      releases
        .filter((r) => !known.has(r.candidate.id))
        .map((r) => ({ ...r, text: textScore(told, r.candidate).score ?? 0 }))
        .sort((a, b) => b.files - a.files || b.text - a.text || a.rank - b.rank)
        .slice(0, DETAIL_CANDIDATES)
        .map((r) => r.candidate),
    );
    if (failed && !more.length) throw failed;
    const listened = files.map((f) => ({ ...f, heard: heard.get(f.key) }));
    const unread = rest.filter((r) => !more.some((c) => c.id === r.candidate.id));
    const next = chooseAlbum(told, listened, [...loaded, ...more], unread, false);
    if (!next.best || !next.assignments.some((a) => isHeard(a.file, a.track)) || fitsFewOfThem(next)) return { ...match, heard };
    const [before] = match.assignments;
    const [now] = next.assignments;
    if (match.best?.id === next.best.id && before?.track.disc === now?.track.disc && before?.track.position === now?.track.position)
      return { ...match, heard, note: msg("matcher_reason_heardToo") };
    return {
      ...next,
      heard,
      // Nobody but the sound led there: it waits, whatever may run by itself
      confidence: Math.min(Math.max(next.confidence, 0.6), 0.85, listen.auto - 0.01),
      reasons: [msg("matcher_reason_heard"), ...next.reasons],
    };
  } catch (e) {
    if (!match.best) throw e;
    return match;
  }
}

/** Of a whole album this many files are listened to: their common release is enough to find it. */
const LISTEN_FILES = 3;
/** Recordings of one file whose releases are asked for: one request each, one a second. */
const LISTEN_RECORDINGS = 3;
/** AcoustID's score below which the sound is another one; beets draws the same line (SCORE_THRESH in beetsplug/chroma.py). */
const LISTEN_SCORE = 0.5;
/** How many of the files a release has to hold to be their album, as in beets (COMMON_REL_THRESH). */
const COMMON_RELEASE = 0.6;

async function hear(files: AlbumFile[], listen: Listen) {
  const heard = new Map<string, Map<string, number>>();
  let problem: string | undefined;
  for (const { key } of files) {
    const answer = await listen.file(key);
    if (!answer) continue;
    if ("problem" in answer) {
      problem ??= answer.problem;
      continue;
    }
    const sure = answer.filter((a) => a.score >= LISTEN_SCORE).sort((a, b) => b.score - a.score);
    if (sure.length) heard.set(key, new Map(sure.map((a) => [a.recordingId, a.score])));
  }
  return { heard, problem };
}

type Holding = { candidate: MediaCandidate /** How many of the files are on it. */; files: number; rank: number };

async function releasesHolding(heard: Map<string, Map<string, number>>, music: MusicProvider): Promise<Holding[]> {
  const found = new Map<string, Holding>();
  for (const recordings of heard.values()) {
    const ofFile = new Set<string>();
    for (const id of [...recordings.keys()].slice(0, LISTEN_RECORDINGS))
      for (const [rank, candidate] of (await music.releasesOf!(id)).entries()) {
        const known = found.get(candidate.id) ?? { candidate, files: 0, rank };
        if (!ofFile.has(candidate.id)) known.files++;
        ofFile.add(candidate.id);
        found.set(candidate.id, { ...known, rank: Math.min(known.rank, rank) });
      }
  }
  return [...found.values()].filter((r) => r.files / heard.size > COMMON_RELEASE);
}

/** "Unknown Artist", "New Folder": an artist or album that none of the candidates has says nothing about which one it is. */
function tellingFacts(facts: AlbumFacts, candidates: MediaCandidate[]): AlbumFacts {
  const { album, artist, year } = facts;
  const hasArtist = artist && candidates.some((c) => c.artist && titleSimilarity(artist, c.artist) >= SIMILAR_TITLE);
  const hasAlbum = album && candidates.some((c) => albumSimilarity(album, c.title) >= SIMILAR_TITLE);
  return {
    ...facts,
    artist: hasArtist ? artist : undefined,
    album: hasAlbum ? album : undefined,
    year: hasArtist || hasAlbum ? year : undefined,
  };
}

/** The best of the releases for these files. `repaired`: they were found by another title than the tags give. */
function chooseAlbum(
  facts: AlbumFacts,
  files: AlbumFile[],
  loaded: MediaCandidate[],
  rest: { candidate: MediaCandidate; score: number }[],
  repaired: boolean,
): AlbumMatch {
  const byScore = loaded.map((c) => scoreAlbum(facts, files, c));
  const single = files.length === 1;
  const holdsHeard = (s: AlbumScore) => single && s.assignments.some((a) => isHeard(a.file, a.track));
  const isListened = byScore.some(holdsHeard);
  // Silence at the end or a useless title must not hide a recording known by its sound, where nothing else is found
  const isLast = !byScore.some((s) => s.score >= 0.5);
  // For a file on its own a release that holds its title goes before one where only a length fits. So does one that
  // holds the recording heard, but not before one whose title is nearly the same: between those the score decides.
  const holdsTitle = (s: AlbumScore) =>
    single &&
    (s.score >= 0.5 || (isLast && holdsHeard(s))) &&
    s.assignments.some((a) => hasTitle(ownHints(a.file.music), a.track) || isHeard(a.file, a.track) || (isListened && fitsTrack(a)));
  // Where title and length cannot tell two releases apart, the sound does; not for a track of another title
  const isPreferred = (s: AlbumScore) =>
    single && s.assignments.some((a) => isHeard(a.file, a.track) && isSimilarTitle(ownHints(a.file.music), a.track) !== false);
  const rank = (s: AlbumScore) => s.score + (isPreferred(s) ? GAP_PENALTY_BELOW : 0);
  const scored = byScore.sort((a, b) => Number(holdsTitle(b)) - Number(holdsTitle(a)) || rank(b) - rank(a) || (b.fit ?? 0) - (a.fit ?? 0));
  const [first] = scored;
  const second = scored.slice(1).find((s) => first && holdsTitle(s) === holdsTitle(first));
  if (!first || (first.score < 0.5 && !holdsHeard(first))) {
    return {
      alternatives: [...scored.map((s) => ({ candidate: s.candidate, score: s.score })), ...rest].slice(0, 6),
      assignments: [],
      confidence: 0,
      reasons: [msg("matcher_reason_noMatch")],
    };
  }
  let confidence = first.score;
  const reasons = [...first.reasons];
  if (second && !sameTracklist(first.candidate, second.candidate)) {
    const gap = Math.max(0, first.score - second.score);
    if (gap < GAP_PENALTY_BELOW) {
      confidence *= 0.75 + 8 * gap;
      reasons.push(msg("matcher_reason_otherEdition", { edition: second.candidate.edition ?? second.candidate.year ?? "" }));
    }
  }
  // Without lengths the editions of an album cannot be told apart: a suggestion, never automatic.
  if (!files.some((f) => f.music.duration !== undefined)) {
    reasons.push(msg("matcher_reason_noDurations"));
    confidence = Math.min(confidence, 0.85);
  }
  if (repaired) {
    reasons.push(msg("matcher_reason_titleRepaired"));
    confidence = Math.min(confidence, 0.85);
  }
  const extras = first.assignments.filter((a) => a.extra).length;
  if (extras) reasons.push(msg("matcher_reason_extraTracks", { count: extras }));
  const missing = (first.candidate.tracks?.length ?? 0) - (files.length - extras);
  if (missing > 0 && files.length > 1) reasons.push(msg("matcher_reason_missingTracks", { count: missing }));
  return {
    best: first.candidate,
    alternatives: [...scored.slice(1).map((s) => ({ candidate: s.candidate, score: s.score })), ...rest].slice(0, 6),
    assignments: first.assignments,
    confidence: Math.min(1, confidence),
    reasons,
  };
}
