import { msg } from "../i18n.ts";
import { extractIds, isShortFor, parseName } from "../parser/index.ts";
import type { ExternalIds, MediaCandidate, MetadataProvider, Parsed } from "../types.ts";
import {
  ASSUMED,
  AUTO_THRESHOLD,
  COUNTED,
  FOLDER_SHARED,
  ID_FROM_FOLDER,
  isNamed,
  type MatchOptions,
  type MatchResult,
  matchAll,
  readAsFolder,
  SUGGEST_THRESHOLD,
  SURE_STRUCTURE,
  TITLE_FROM_FOLDER,
  withParserConfidence,
} from "./index.ts";

// What else tells the title of a file whose name does not do. One rule: only two that agree make a match sure (the
// name and one of these, or two of these); one alone is a suggestion.

export const BY_NFO = msg("matcher_reason_nfo");
export const BY_INNER_TITLE = msg("matcher_reason_innerTitle");
export const BY_FINGERPRINT = msg("matcher_reason_fingerprint");

/** Two that agree. Below 1, which only a decision of the user or an ID in the name gets. */
const AGREED = 0.95;

/** The title a file has in a database of files. */
export type FileIdentity = { kind: "movie" | "series"; ids: ExternalIds; season?: number; episode?: number };

/** Asked one after another, only until the match is sure. */
export type Evidence = {
  /** The IMDb ID in the NFO; `named`: the NFO is called like the file, so it speaks of the file and not of its folder. */
  nfo?: () => Promise<{ imdb: string; named: boolean } | undefined>;
  /** The title in the container. */
  innerTitle?: () => Promise<string | undefined>;
  fingerprint?: () => Promise<FileIdentity | undefined>;
  /** The only video in its folder. */
  alone: boolean;
};

/** The IMDb title an NFO links to; undefined when it names none or several. */
export function imdbOfNfo(text: string): string | undefined {
  const ids = new Set([...text.matchAll(/(?<![a-z0-9])tt\d{7,9}(?!\d)/gi)].map(([id]) => id.toLowerCase()));
  return ids.size === 1 ? [...ids][0] : undefined;
}

/** Whether more than the name should be asked: a video that would wait. */
export const isOpen = (parsed: Parsed, match: MatchResult, auto = AUTO_THRESHOLD): boolean =>
  match.confidence < auto &&
  !match.overridden &&
  !match.sourceFailed &&
  !match.best?.seasonsAsEntries &&
  !parsed.ids &&
  !parsed.sample &&
  !parsed.extra &&
  parsed.kind.value !== "track" &&
  // Several files, and nobody knows which one is meant: that the title is right does not help
  !match.reasons.includes(FOLDER_SHARED);

type State = {
  parsed: Parsed;
  match: MatchResult;
  /** The most that one alone can reach, always below what runs on its own. */
  limit: number;
  /** What an ID led to: no doubt which one of that name it is. */
  known?: MatchResult;
};
type Witness = {
  reason: string;
  /** Speaks of the file itself, not only of its folder. */
  ofFile: boolean;
  /** Names the same episode. */
  ofEpisode?: boolean;
};

const same = (a: MediaCandidate | undefined, b: MediaCandidate) => a?.id === b.id && a.kind === b.kind && a.provider === b.provider;

/** By its title, and not as a movie when it is a show. */
const isCalled = ({ title, kind }: Parsed, best: MediaCandidate) =>
  isNamed(title, best) && (kind.value === "unknown" || (kind.value === "episode") === (best.kind === "series"));

/** Names and sources can be a year apart, unless there is one of that name from exactly this year. */
function isOfYear({ parsed: { title, year }, match }: State, best: MediaCandidate): boolean {
  if (year === undefined || best.year === undefined || year === best.year) return true;
  const others = othersOf(match, best).map((o) => o.candidate);
  return Math.abs(year - best.year) <= 1 && !others.some((o) => o.year === year && isNamed(title, o));
}

/** Another one of the same name that the year does not tell apart. */
const isTwin = (a: MediaCandidate, best: MediaCandidate, year: number | undefined) =>
  isNamed(a.title, best) && (year === undefined || a.year === undefined || a.year === year);

/** The title is only that of the folder; the file's own name does not say that it is this movie or episode. */
function isOnlyFolder({ parsed, match }: State): boolean {
  if (parsed.folderGuess) return true;
  const { folder } = parsed;
  if (!folder || match.confidence >= AUTO_THRESHOLD || !match.reasons.includes(TITLE_FROM_FOLDER)) return false;
  return !folder.ownTitle || !isShortFor(folder.ownTitle, folder);
}

/** The match with a second one that agrees; the doubts about what was found stay. */
function confirmed(state: State, found: MatchResult, { reason, ofFile, ofEpisode }: Witness): MatchResult {
  const { parsed, match } = state;
  const best = found.best!;
  const series = best.kind === "series";
  let confidence = Math.min(AGREED, found.confidence);
  if (series && !ofEpisode) confidence = withParserConfidence(confidence, parsed, parsed.kind.confidence >= SURE_STRUCTURE);
  if (isOnlyFolder(state) && !(series ? ofEpisode : ofFile)) confidence = Math.min(confidence, state.limit);
  if (found.reasons.includes(COUNTED)) confidence = Math.min(confidence, state.limit);
  if (same(match.best, best))
    return { ...match, episodes: found.episodes, confidence: Math.max(match.confidence, confidence), reasons: [...match.reasons, reason] };
  return { ...found, alternatives: othersOf(match, best), confidence, reasons: [reason, ...found.reasons] };
}

const suggested = ({ match, limit }: State, found: MatchResult, reason: string): MatchResult => ({
  ...found,
  alternatives: found.alternatives.length ? found.alternatives : othersOf(match, found.best!),
  confidence: Math.min(found.confidence, limit),
  reasons: [reason, ...found.reasons],
});

const othersOf = ({ best, confidence, alternatives }: MatchResult, chosen: MediaCandidate) =>
  [...(best ? [{ candidate: best, score: confidence }] : []), ...alternatives].filter((a) => !same(a.candidate, chosen)).slice(0, 6);

const hasNumber = (p: Parsed) => p.episodes.length > 0 || p.absolute !== undefined || p.date !== undefined;

/**
 * Asks what else speaks of a file until its match is sure or nothing is left. A source that does not answer counts as
 * nothing (`onError`): the match by the name stays.
 */
export async function askEvidence(
  parsed: Parsed,
  match: MatchResult,
  evidence: Evidence,
  provider: MetadataProvider,
  options: MatchOptions & { auto?: number } = {},
): Promise<MatchResult> {
  const lookUp = async (p: Parsed) => {
    const results = await matchAll([{ key: "file", parsed: p }], provider, { language: options.language, order: options.order });
    const found = results.get("file")!;
    return found.best && !found.sourceFailed ? found : undefined;
  };
  /** Undefined: goes on with the next one; `final`: this one contradicts the name. */
  type Step = { state: State; final?: boolean } | undefined;

  const byId = async (state: State, { ids, ...file }: Partial<FileIdentity> & { ids: ExternalIds }, witness: Witness): Promise<Step> => {
    let p = hasNumber(state.parsed) ? state.parsed : (readAsFolder(state.parsed) ?? state.parsed);
    const kind = file.kind ?? state.match.best?.kind ?? (p.kind.value === "episode" ? "series" : "movie");
    if (kind === "album") return undefined;
    let ofEpisode = false;
    if (kind === "series" && file.episode !== undefined) {
      if (!hasNumber(p)) p = { ...p, season: file.season, episodes: [file.episode] };
      // Counted in another way, or another file: of no use
      else if (p.episodes.length && (p.season !== file.season || !p.episodes.includes(file.episode))) return undefined;
      else ofEpisode = p.episodes.length === 1;
    }
    const known = await provider.findById?.(kind, ids, { language: options.language });
    if (!known) return undefined;
    const value = kind === "series" ? "episode" : "movie";
    const numbers = kind === "movie" ? { season: undefined, episodes: [], absolute: undefined, date: undefined } : {};
    const read = { ...p, ...numbers, kind: { value, confidence: p.kind.value === value ? p.kind.confidence : 0.5 } } as Parsed;
    const found = await lookUp({ ...read, title: known.title, altTitles: undefined, folder: undefined, folderGuess: undefined, ids });
    if (!found || !same(found.best, known)) return undefined;
    found.reasons = found.reasons.filter((r) => r !== ID_FROM_FOLDER);
    const { best, confidence } = state.match;
    const agrees = (same(best, known) || isCalled(state.parsed, known)) && isOfYear(state, known);
    const next = { ...state, known: found, parsed: { ...state.parsed, kind: read.kind, season: read.season, episodes: read.episodes } };
    if (agrees) return { state: { ...next, match: confirmed(state, found, { ...witness, ofEpisode }) } };
    return {
      state: { ...next, match: suggested(state, found, witness.reason) },
      final: Boolean(best) && confidence >= SUGGEST_THRESHOLD,
    };
  };

  const byTitle = async (state: State, text: string): Promise<Step> => {
    const inner = parseName(`${extractIds(text.replace(/[\r\n/\\]+/g, " ").slice(0, 300)).rest}.mkv`);
    if (!inner.title || inner.extra || inner.sample) return undefined;
    const { best, alternatives, confidence } = state.match;
    if (best && isNamed(inner.title, best) && isOfYear(state, best)) {
      const { year, kind } = state.parsed;
      const born = inner.year ?? year;
      const series = best.kind === "series";
      const own = hasNumber(state.parsed) ? state.parsed : (readAsFolder(state.parsed) ?? state.parsed);
      const ofEpisode = series && inner.episodes.length > 0 && inner.season === own.season && inner.episodes.join() === own.episodes.join();
      if ((born !== undefined && born !== best.year) || (inner.episodes.length > 0 && !ofEpisode)) return undefined;
      // Often it is only the name of the file, written there by a program: no second opinion
      const byName = !isOnlyFolder(state) && !state.parsed.fromFolder && isNamed(state.parsed.title, best);
      const saysMore = (inner.year !== undefined && inner.year !== year) || (ofEpisode && kind.confidence < SURE_STRUCTURE);
      if (byName && !saysMore) return undefined;
      // Among all of that name, with every doubt about them
      const sure = { value: series ? "episode" : "movie", confidence: 0.9 } as const;
      const read = { ...own, title: inner.title, altTitles: undefined, year: born, kind: sure, folder: undefined, folderGuess: undefined };
      const found = state.known ?? (await lookUp({ ...read, fromFolder: undefined }));
      if (!found || !same(found.best, best)) return undefined;
      if (!state.known && alternatives.some((a) => isTwin(a.candidate, best, born))) return undefined;
      // Every title of a disc carries the name of the disc, its extras too
      return { state: { ...state, match: confirmed(state, found, { reason: BY_INNER_TITLE, ofFile: evidence.alone, ofEpisode }) } };
    }
    if (confidence >= SUGGEST_THRESHOLD || (inner.year === undefined && !inner.episodes.length)) return undefined;
    const read = { ...inner, release: state.parsed.release, extension: state.parsed.extension, part: state.parsed.part };
    const found = await lookUp(read);
    if (!found || found.confidence < SUGGEST_THRESHOLD) return undefined;
    if (isCalled(state.parsed, found.best!) && isOfYear(state, found.best!)) {
      const witness = { reason: BY_INNER_TITLE, ofFile: evidence.alone };
      // A name alone fits several; the year or the episode inside is what makes it one
      return { state: { ...state, match: confirmed(state, found, witness) } };
    }
    return { state: { ...state, parsed: read, match: suggested(state, found, BY_INNER_TITLE) } };
  };

  const steps: ((state: State) => Promise<Step>)[] = [
    async (state) => {
      const nfo = await evidence.nfo?.();
      return nfo && byId(state, { ids: { imdb: nfo.imdb } }, { reason: BY_NFO, ofFile: nfo.named });
    },
    async (state) => {
      const title = await evidence.innerTitle?.();
      return title ? byTitle(state, title) : undefined;
    },
    async (state) => {
      const file = await evidence.fingerprint?.();
      return file && byId(state, file, { reason: BY_FINGERPRINT, ofFile: true });
    },
  ];
  const auto = options.auto ?? AUTO_THRESHOLD;
  let state: State = { parsed, match, limit: Math.min(ASSUMED, auto - 0.01) };
  for (const step of steps) {
    if (state.match.confidence >= auto) break;
    try {
      const next = await step(state);
      if (next) state = next.state;
      if (next?.final) break;
    } catch (e) {
      options.onError?.(e, state.parsed.title ?? "");
    }
  }
  return state.match;
}
