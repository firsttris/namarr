/**
 * What the overview lists, and the numbers next to its choices: each is the length of the list the choice gives, with
 * everything else as it is. Both come from here.
 */
import { affected, type Filtered, HEALTH_FILTERS, type HealthFilter, OVERVIEW_FILTERS } from "~/lib/library-health";
import {
  COLLECTION_STATES,
  countTitles,
  KINDS,
  type Kind,
  type ListedCollection,
  type ListedTitle,
  narrowCollections,
  narrowTitles,
  stateOf,
  withStatus,
} from "~/lib/library-list";
import type { LibraryHealth } from "~/server/library-health.server";

type Title = ListedTitle & { health: LibraryHealth };

export type Selection = Filtered & {
  /** What the titles are in: the language looked for unless another is chosen. */
  titleLanguage: string;
};

type Library<T extends Title, C extends ListedCollection> = { titles: T[]; series: C[] };

const statusOf = (s: Selection) => OVERVIEW_FILTERS.find((f) => f === s.filter) ?? "all";
export const stateChosen = (s: Filtered) => COLLECTION_STATES.find((f) => f === s.filter) ?? "incomplete";

/** Everything but the state, which counts within this. */
const narrowed = <T extends Title>(titles: T[], s: Selection): T[] =>
  narrowTitles(titles, {
    q: s.find,
    kind: s.show,
    genre: s.topic,
    year: s.since,
    until: s.until,
    format: s.format,
    affects: s.health && ((t) => affected(t.health, s.health!, s.language ?? s.titleLanguage) > 0),
    language: s.titleLanguage,
  });

export const listedTitles = <T extends Title>({ titles }: Library<T, ListedCollection>, s: Selection): T[] =>
  withStatus(narrowed(titles, s), statusOf(s), Boolean(s.format));

const genresOf = new WeakMap<Title[], Map<number, string[]>>();

export function genresByTitle(titles: Title[]): Map<number, string[]> {
  let found = genresOf.get(titles);
  if (!found) {
    found = new Map(titles.flatMap((t) => (t.genres ? [[t.id, t.genres] as const] : [])));
    genresOf.set(titles, found);
  }
  return found;
}

const narrowedSeries = <C extends ListedCollection>({ titles, series }: Library<Title, C>, s: Selection): C[] =>
  narrowCollections(series, { q: s.find, genre: s.topic, year: s.since, until: s.until }, genresByTitle(titles));

export function listedSeries<C extends ListedCollection>(library: Library<Title, C>, s: Selection): C[] {
  const state = stateChosen(s);
  return narrowedSeries(library, s).filter((c) => (state === "all" ? !c.ignored : stateOf(c) === state));
}

const listOf = (kind: Kind | undefined) => (kind === "collections" || kind === "music" ? kind : "titles");

/** What choosing a kind changes. Between titles, series of films and albums the choices are not the same: they start anew. */
export function chosenKind<S extends Filtered>(s: S, kind: Kind): S {
  const from = listOf(s.show);
  const to = listOf(kind);
  const crosses = from !== to;
  // Albums have no genre, and their state and format are others than those of films
  const music = crosses && (from === "music" || to === "music");
  return {
    ...s,
    show: kind === "all" ? undefined : kind,
    ...(crosses ? { filter: undefined, rank: undefined } : {}),
    ...(music ? { topic: undefined, health: undefined, language: undefined, format: undefined, lack: undefined } : {}),
  };
}

export function choiceCounts(library: Library<Title, ListedCollection>, s: Selection) {
  const collections = s.show === "collections";
  const kinds = Object.fromEntries(
    KINDS.map((kind) => {
      // Series of films are counted all of them, though the list starts with the incomplete ones
      const then = kind === "collections" ? { ...chosenKind(s, kind), filter: "all" as const } : chosenKind(s, kind);
      // Albums are counted by the page that has them
      return [kind, kind === "music" ? 0 : (kind === "collections" ? listedSeries(library, then) : listedTitles(library, then)).length];
    }),
  ) as Record<Kind, number>;
  const states: Record<string, number> = collections
    ? Object.fromEntries(COLLECTION_STATES.map((filter) => [filter, listedSeries(library, { ...s, filter }).length]))
    : countTitles(narrowed(library.titles, s), Boolean(s.format));
  const health = Object.fromEntries(
    HEALTH_FILTERS.map((id) => [id, collections ? 0 : listedTitles(library, { ...s, health: id }).length]),
  ) as Record<HealthFilter, number>;
  return { kinds, states, health };
}
