import type { JobItem } from "@namarr/db/types";
import { describe, expect, it } from "vitest";
import { filterRows, groupItems, isPicked, needsAnswer, runnable, stateOf, togglePick, wayOf } from "~/lib/rename-view";

const counts = (video: number, audio: number, other: number, archive = 0) => ({ video, audio, other, archive });
const item = (id: number, source: string, extra: { [K in keyof JobItem]?: unknown } = {}): JobItem =>
  ({
    id,
    jobId: 1,
    sourcePath: source,
    targetPath: `/lib/${id}.mkv`,
    state: "ready",
    excluded: false,
    approved: false,
    conflict: null,
    confidence: 1,
    reasons: [],
    companions: [],
    matchJson: null,
    parsedJson: null,
    ...extra,
  }) as JobItem;
const series = (season: number) => ({
  best: { id: "1", kind: "series", title: "Dark", provider: "tmdb" },
  episodes: [{ season, episode: 1 }],
  alternatives: [],
  confidence: 1,
  reasons: [],
});

describe("Umbenennen: der Weg zu den gewählten Dateien", () => {
  it("Filme, Serien und Musik links, Fotos und anderes rechts", () => {
    expect(wayOf([counts(8, 0, 0)])).toEqual({ way: "media", media: "video" });
    expect(wayOf([counts(0, 11, 1)])).toEqual({ way: "media", media: "music" });
    expect(wayOf([counts(0, 0, 214)])).toEqual({ way: "rules", media: "video" });
    expect(wayOf([counts(1, 0, 214)])).toEqual({ way: "rules", media: "video" });
    expect(wayOf([counts(8, 0, 2), counts(1, 0, 0)])).toEqual({ way: "media", media: "video" });
    // Nichts gezählt (ein Verweis von woanders): der Abgleich, dort läuft nichts ungesehen
    expect(wayOf([])).toEqual({ way: "media", media: "video" });
  });
});

describe("Umbenennen: Häkchen", () => {
  it("ein Haken am Ordner gilt für alles darin; einer weniger darin löst ihn auf", () => {
    let picked = togglePick(new Map(), { path: "/d/tv" }, []);
    expect(isPicked(picked, "/d/tv/a.mkv")).toBe(true);
    expect(isPicked(picked, "/d/tvx")).toBe(false);
    picked = togglePick(picked, { path: "/d/tv/a.mkv" }, [{ path: "/d/tv/a.mkv" }, { path: "/d/tv/b.mkv" }]);
    expect([...picked.keys()]).toEqual(["/d/tv/b.mkv"]);
    picked = togglePick(picked, { path: "/d/tv/b.mkv" }, []);
    expect(picked.size).toBe(0);
  });
});

describe("Umbenennen: Zustand und Gruppen", () => {
  it("bereit, wartet, schon da, übersprungen", () => {
    expect(stateOf(item(1, "/a"))).toBe("ready");
    expect(stateOf(item(1, "/a", { state: "needs_review" }))).toBe("waiting");
    expect(stateOf(item(1, "/a", { targetPath: null, state: "needs_review" }))).toBe("waiting");
    expect(stateOf(item(1, "/a", { conflict: "exists" }))).toBe("exists");
    expect(stateOf(item(1, "/a", { excluded: true }))).toBe("skipped");
  });

  it("der Knopf zählt, was wirklich läuft", () => {
    const items = [
      item(1, "/s/a.mkv"),
      item(2, "/s/b.mkv", { conflict: "exists" }),
      item(3, "/s/c.mkv", { state: "needs_review" }),
      item(4, "/s/d.mkv", { targetPath: "/s/d.mkv" }),
    ];
    expect(runnable(items, "media", "skip").map((i) => i.id)).toEqual([1, 4]);
    expect(runnable(items, "media", "overwrite").map((i) => i.id)).toEqual([1, 2, 4]);
    // Regeln: was seinen Namen behält, bleibt außen vor
    expect(runnable(items, "rules", "skip").map((i) => i.id)).toEqual([1]);
  });

  it("je Titel und Staffel eine Gruppe, auch wenn die Dateien nicht hintereinander liegen", () => {
    const groups = groupItems(
      [
        item(1, "/a/1.mkv", { matchJson: series(1) }),
        item(2, "/b/2.mkv", { matchJson: series(2) }),
        item(3, "/c/3.mkv", { matchJson: series(1) }),
      ],
      "media",
    );
    expect(groups.map((g) => g.items.map((i) => i.id))).toEqual([[1, 3], [2]]);
  });

  it("Regeln gruppieren nach Ordner", () => {
    const groups = groupItems([item(1, "/a/1.jpg"), item(2, "/a/2.jpg"), item(3, "/b/3.jpg")], "rules");
    expect(groups.map((g) => [g.kind, g.items.length])).toEqual([
      ["folder", 2],
      ["folder", 1],
    ]);
  });

  it("fragt nur, wo eine Antwort fehlt: ohne Treffer, oder ein unsicherer Film mit Auswahl", () => {
    const movie = {
      best: { id: "1", kind: "movie", title: "A" },
      episodes: [],
      alternatives: [{ candidate: { id: "2", kind: "movie" }, score: 1 }],
      confidence: 0.6,
      reasons: [],
    };
    expect(needsAnswer(item(1, "/a", { state: "needs_review", targetPath: null }))).toBe(true);
    expect(needsAnswer(item(2, "/b", { state: "needs_review", matchJson: movie }))).toBe(true);
    expect(needsAnswer(item(3, "/c", { state: "needs_review", matchJson: series(1) }))).toBe(false);
    expect(needsAnswer(item(4, "/d", { state: "skipped", targetPath: null }))).toBe(false);
  });

  it("filtert nach Zustand und Namen", () => {
    const items = [item(1, "/a/Foo.mkv"), item(2, "/a/Bar.mkv", { state: "needs_review" })];
    expect(filterRows(items, "", "waiting").map((i) => i.id)).toEqual([2]);
    expect(filterRows(items, "foo", "all").map((i) => i.id)).toEqual([1]);
  });
});
