import { msg } from "@namarr/core/i18n";
import type { MatchResult } from "@namarr/core/matcher";
import type { JobItem } from "@namarr/db/types";
import { describe, expect, it } from "vitest";
import { changedByHand, filterItems, statesOf } from "~/lib/preview-filter";

const item = (sourcePath: string, more: Partial<JobItem> = {}) =>
  ({
    sourcePath,
    targetPath: null,
    state: "ready",
    excluded: false,
    approved: false,
    overrideTarget: null,
    conflict: null,
    ...more,
  }) as JobItem;

const match = (over: Partial<MatchResult>): MatchResult => ({ episodes: [], alternatives: [], confidence: 1, reasons: [], ...over });

describe("Filter der Vorschau", () => {
  it("findet jedes Wort im alten oder neuen Pfad, egal in welcher Reihenfolge", () => {
    const list = [item("/dl/Dark.S01E01.mkv", { targetPath: "/tv/Dark/Geheimnisse.mkv" }), item("/dl/Severance.S01E01.mkv")];
    expect(filterItems(list, "geheim DARK")).toEqual([list[0]]);
    expect(filterItems(list, "s01e01")).toEqual(list);
    expect(filterItems(list, " ")).toBe(list);
  });

  it("zählt eine Datei ohne Ziel zu „ohne Treffer“, nicht zu „prüfen“", () => {
    expect(statesOf(item("/a", { state: "needs_review" }))).toEqual(["noMatch"]);
    expect(statesOf(item("/a", { state: "needs_review", targetPath: "/b" }))).toEqual(["review"]);
    expect(statesOf(item("/a", { targetPath: "/b", excluded: true, conflict: "exists" as JobItem["conflict"] }))).toEqual(["skipped"]);
    expect(statesOf(item("/a", { targetPath: "/b", conflict: "duplicate" as JobItem["conflict"] }))).toEqual(["ready", "conflicts"]);
  });

  it("zählt von Hand geänderte Dateien, die noch nicht ausgeführt sind", () => {
    const list = [
      item("/a"),
      item("/b", { excluded: true }),
      item("/c", { overrideTarget: "/x" }),
      item("/d", { approved: true, state: "done" }),
      // Assigned in the inbox, not approved yet; a remembered match is not a change
      item("/e", { matchJson: match({ reasons: [msg("jobs_reason_chosenManually")] }) }),
      item("/f", { matchJson: match({ reasons: ["x"], overridden: true }) }),
    ];
    expect(changedByHand(list)).toBe(3);
  });
});
