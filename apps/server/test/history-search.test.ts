import { describe, expect, it } from "vitest";
import { historySearch } from "~/lib/history-search";
import { actionHistoryInput, jobHistoryInput } from "~/lib/inputs";
import { periodSearch } from "~/lib/period";

describe("Adresse des Verlaufs", () => {
  it("gibt für jeden Teil des Zeitraums etwas zurück, damit kein kaputter Wert durchrutscht", () => {
    expect(Object.keys(periodSearch({ from: "2026-99-99", to: "x", hour: 5 })).sort()).toEqual(["from", "hour", "range", "to"]);
    expect(periodSearch({ from: 5, hour: "abc" })).toEqual({});
    expect(periodSearch({ range: "zz", from: "2026-12-01" })).toMatchObject({ from: "2026-12-01", range: undefined });
  });

  it("kürzt eine lange Suche und verwirft eine unmögliche Aktion, statt die Seite zu verlieren", () => {
    const long = historySearch({ q: "/media/".padEnd(5000, "x"), action: "x".repeat(60) });
    expect(actionHistoryInput.safeParse({ search: long.q, action: long.action }).success).toBe(true);
    expect(jobHistoryInput.safeParse({ search: long.q }).success).toBe(true);
    // A whole path still fits
    expect(historySearch({ q: "a".repeat(400) }).q).toHaveLength(400);
  });

  it("bleibt am Ende der Liste, statt wieder oben anzufangen", () => {
    expect(historySearch({ n: 10_200 }).n).toBe(10_000);
  });
});
