import { describe, expect, it } from "vitest";
import {
  addDays,
  addMonths,
  canStep,
  dayEntries,
  episodeCodes,
  formatDay,
  hasPage,
  localToday,
  monthGrid,
  nextAfterMonth,
  parseMonth,
  weekStart,
} from "~/lib/calendar";

const ep = (episode: number, over: Partial<{ titleId: number; season: number; have: boolean }> = {}) => ({
  titleId: 1,
  title: "Dark",
  poster: null,
  season: 1,
  episode,
  episodeTitle: `Folge ${episode}`,
  have: false,
  date: "2027-03-01",
  ...over,
});

describe("Kalenderrechnung", () => {
  it("die Woche beginnt auf Deutsch am Montag, auf Englisch am Sonntag", () => {
    expect([weekStart("de"), weekStart("en")]).toEqual([1, 0]);
  });

  it("ein Monat, der am Montag beginnt, hat auf Deutsch keine Tage davor", () => {
    const de = monthGrid("2027-03", 1);
    expect(de[0]![0]).toBe("2027-03-01");
    expect(de.at(-1)!.at(-1)).toBe("2027-04-04");
    expect(monthGrid("2027-03", 0)[0]![0]).toBe("2027-02-28");
  });

  it("ein Monat, der am Sonntag beginnt, bekommt auf Deutsch eine Woche davor", () => {
    expect(monthGrid("2026-11", 1)[0]).toEqual([
      "2026-10-26",
      "2026-10-27",
      "2026-10-28",
      "2026-10-29",
      "2026-10-30",
      "2026-10-31",
      "2026-11-01",
    ]);
    expect(monthGrid("2026-11", 0)[0]![0]).toBe("2026-11-01");
  });

  it("Schaltjahr, Jahreswechsel und die Zeitumstellung verschieben keinen Tag", () => {
    expect(monthGrid("2028-02", 1).flat()).toContain("2028-02-29");
    expect(monthGrid("2027-02", 1).flat()).not.toContain("2027-02-29");
    expect(monthGrid("2027-02", 1)).toHaveLength(4);
    expect([addMonths("2026-12", 1), addMonths("2027-01", -1)]).toEqual(["2027-01", "2026-12"]);
    expect([addDays("2027-03-27", 1), addDays("2027-03-28", 1), addDays("2027-10-31", 1), addDays("2027-01-01", -1)]).toEqual([
      "2027-03-28",
      "2027-03-29",
      "2027-11-01",
      "2026-12-31",
    ]);
    for (const month of ["2027-03", "2027-10", "2026-12"]) {
      const days = monthGrid(month, 1).flat();
      expect(new Set(days).size).toBe(days.length);
      expect(days.length % 7).toBe(0);
    }
  });

  it("nimmt nur echte Monate aus der Adresse", () => {
    expect(parseMonth("2027-03")).toBe("2027-03");
    for (const bad of ["2027-13", "2027-00", "2027-3", "x", "0001-01", undefined, 202703]) expect(parseMonth(bad)).toBeUndefined();
  });

  it("heute ist der Tag der Uhr des Betrachters, nicht der in UTC", () => {
    expect(localToday(new Date(2027, 0, 1, 0, 5))).toBe("2027-01-01");
    expect(localToday(new Date(2026, 11, 31, 23, 55))).toBe("2026-12-31");
  });

  it("ein Tag bleibt beim Schreiben derselbe Tag", () => {
    expect(formatDay("2027-01-01", "de-DE", { dateStyle: "medium" })).toBe("01.01.2027");
  });
});

describe("Folgen eines Tages", () => {
  it("fasst Folgen in Reihe zusammen und nennt Lücken einzeln", () => {
    expect(episodeCodes([ep(1), ep(2), ep(3), ep(5)])).toBe("S01E01–03, E05");
    expect(episodeCodes([ep(10), ep(1, { season: 2 })])).toBe("S01E10 · S02E01");
  });

  it("ein Eintrag je Serie, mit der Zahl der fehlenden Folgen, Filme dazu", () => {
    const entries = dayEntries(
      [ep(1, { have: true }), ep(2), ep(1, { titleId: 2 })],
      [{ date: "2027-03-01", filmId: "9", title: "Dune", poster: null, titleId: 4, have: true }],
    );
    expect(entries.map((e) => [e.kind, e.title, e.episodes.length, e.missing])).toEqual([
      ["series", "Dark", 2, 1],
      ["series", "Dark", 1, 1],
      ["film", "Dune", 0, 0],
    ]);
  });
});

describe("Wege aus dem Monat", () => {
  it("der nächste Termin wird nach dem Monat gesucht, nicht erst nach dem Raster", () => {
    // 1 April stands in the last week of March
    expect(nextAfterMonth(["2091-03-01", "2091-04-01"], "2091-03", "2091-06-01")).toBe("2091-04-01");
    expect(nextAfterMonth(["2091-03-01"], "2091-03", "2091-06-01")).toBe("2091-06-01");
    expect(nextAfterMonth([], "2091-03", undefined)).toBeNull();
  });

  it("an den Grenzen der Adresse geht es nicht weiter", () => {
    expect([canStep("1900-01", -1), canStep("2999-12", 1), canStep("2999-12", -1)]).toEqual([false, false, true]);
  });

  it("ein Film, der noch nicht erschienen ist, führt nirgendwohin", () => {
    expect(hasPage({ titleId: null }, false)).toBe(false);
    expect(hasPage({ titleId: null }, true)).toBe(true);
    expect(hasPage({ titleId: 4 }, false)).toBe(true);
  });
});
