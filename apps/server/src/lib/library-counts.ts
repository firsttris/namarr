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
  return narrowedSeries(library, s).filter((c) => stateOf(c) === state);
}

/** What choosing a kind changes. Between titles and series of films, state and sorting are not the same: they start anew. */
export function chosenKind<S extends Filtered>(s: S, kind: Kind): S {
  const crosses = (kind === "collections") !== (s.show === "collections");
  return { ...s, show: kind === "all" ? undefined : kind, ...(crosses ? { filter: undefined, rank: undefined } : {}) };
}

export function choiceCounts(library: Library<Title, ListedCollection>, s: Selection) {
  const collections = s.show === "collections";
  const kinds = Object.fromEntries(
    KINDS.map((kind) => {
      const then = chosenKind(s, kind);
      return [kind, (kind === "collections" ? listedSeries(library, then) : listedTitles(library, then)).length];
    }),
  ) as Record<Kind, number>;
  const series = collections ? narrowedSeries(library, s) : [];
  const states: Record<string, number> = collections
    ? Object.fromEntries(COLLECTION_STATES.map((state) => [state, series.filter((c) => stateOf(c) === state).length]))
    : countTitles(narrowed(library.titles, s), Boolean(s.format));
  const health = Object.fromEntries(
    HEALTH_FILTERS.map((id) => [id, collections ? 0 : listedTitles(library, { ...s, health: id }).length]),
  ) as Record<HealthFilter, number>;
  return { kinds, states, health };
}
