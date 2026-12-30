import { describe, expect, it } from "vitest";
import { choiceCounts, chosenKind, listedSeries, listedTitles, type Selection } from "../src/lib/library-counts";
import { HEALTH_FILTERS, OVERVIEW_FILTERS } from "../src/lib/library-health";
import { COLLECTION_STATES, KINDS } from "../src/lib/library-list";
import type { LibraryHealth } from "../src/server/library-health.server";

const health = (i: number): LibraryHealth =>
  ({
    inspected: 1,
    damaged: i % 5 === 0 ? 1 : 0,
    audio: [{ languages: i % 3 ? ["de"] : ["en"], files: 1 }],
    subtitles: [{ languages: i % 4 ? [] : ["de"], files: 1 }],
    resolutions: [{ resolution: i % 2 ? "720p" : "1080p", files: 1, bytes: 1 }],
    formats: [{ codec: i % 3 ? "h264" : "hevc", files: 1, bytes: 1 }],
  }) as LibraryHealth;

const titles = Array.from({ length: 60 }, (_, i) => ({
  id: i,
  kind: i % 4 ? ("movie" as const) : ("series" as const),
  title: i % 6 ? `Titel ${i}` : `Haus ${i}`,
  year: 1980 + (i % 30),
  genres: [i % 2 ? "Drama" : "Krimi"],
  ignored: i % 11 === 0,
  missingCount: i % 8 === 0 ? 1 : 0,
  duplicateCount: i % 9 === 0 ? 1 : 0,
  wrongNameCount: i % 7 === 0 ? 1 : 0,
  health: health(i),
}));

const series = Array.from({ length: 12 }, (_, i) => ({
  id: String(i),
  name: i % 3 ? `Reihe ${i}` : `Haus ${i}`,
  ignored: i % 5 === 0,
  missing: i % 2,
  films: [{ id: `f${i}`, title: "x", year: 1980 + i, titleId: i }],
}));

const library = { titles, series };
const base: Selection = { titleLanguage: "de" };
const SELECTIONS: Selection[] = [
  base,
  { ...base, topic: "Drama" },
  { ...base, since: 1990, until: 2005 },
  { ...base, find: "haus" },
  { ...base, filter: "duplicates" },
  { ...base, format: "hevc" },
  { ...base, health: "lowres", topic: "Krimi" },
  { ...base, show: "series", since: 1984 },
  { ...base, show: "collections", topic: "Drama" },
  { ...base, show: "collections", filter: "complete", find: "haus" },
];

/** What is shown below the bar. */
const length = (s: Selection) => (s.show === "collections" ? listedSeries(library, s) : listedTitles(library, s)).length;

describe("Die Zahlen an der Leiste", () => {
  it.each(SELECTIONS)("sind die Länge der Liste, die die Auswahl ergibt: %o", (selection) => {
    const counts = choiceCounts(library, selection);
    for (const kind of KINDS) {
      const then = chosenKind(selection, kind);
      // Series of films are counted all of them, whichever state the list then shows
      expect(counts.kinds[kind], kind).toBe(length(kind === "collections" ? { ...then, filter: "all" } : then));
    }
    if (selection.show === "collections") {
      for (const filter of COLLECTION_STATES) expect(counts.states[filter], filter).toBe(length({ ...selection, filter }));
      return;
    }
    for (const filter of OVERVIEW_FILTERS) expect(counts.states[filter], filter).toBe(length({ ...selection, filter }));
    for (const id of HEALTH_FILTERS) expect(counts.health[id], id).toBe(length({ ...selection, health: id }));
  });

  it("zählen bei Filmreihen alle nicht ignorierten, auch die vollständigen", () => {
    const kept = series.filter((c) => !c.ignored).length;
    expect(choiceCounts(library, base).kinds.collections).toBe(kept);
    expect(choiceCounts(library, { ...base, show: "collections", filter: "complete" }).kinds.collections).toBe(kept);
  });

  it("zeigen bei „Alles“ jede Filmreihe, die nicht ignoriert ist", () => {
    const all = listedSeries(library, { ...base, show: "collections", filter: "all" });
    expect(all.map((c) => c.id)).toEqual(series.filter((c) => !c.ignored).map((c) => c.id));
    // Without a filter in the address it stays the incomplete ones
    expect(listedSeries(library, { ...base, show: "collections" }).every((c) => c.missing && !c.ignored)).toBe(true);
  });

  it("zählen ignorierte Titel bei den Arten nicht mit", () => {
    expect(choiceCounts(library, base).kinds.all).toBe(titles.filter((t) => !t.ignored).length);
  });
});
