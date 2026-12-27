import { type Db, openDatabase, setTitleIgnored, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { describe, expect, it } from "vitest";
import {
  arcLabel,
  arcPath,
  LINE,
  labelCandidates,
  MIN_TURN,
  searchSpace,
  shade,
  spacePath,
  spaceTree,
  sunburst,
} from "../src/lib/library-space.ts";
import { EventBus } from "../src/server/events.server.ts";
import { LibraryService } from "../src/server/library.server.ts";

const names = { root: "Mediathek", movie: "Filme", series: "Serien", season: (n: number | null) => `Staffel ${n}` };
const movie = (id: number, bytes: number) => ({
  id,
  title: `Film ${id}`,
  kind: "movie" as const,
  fileCount: 1,
  health: { bytes, seasons: [] },
});
const series = (id: number, ...seasons: number[]) => ({
  id,
  title: `Serie ${id}`,
  kind: "series" as const,
  fileCount: seasons.length,
  health: {
    bytes: seasons.reduce((a, b) => a + b, 0),
    seasons: seasons.map((bytes, i) => ({ season: i + 1, files: 1, bytes })),
  },
});

describe("Speicher als Ringe", () => {
  it("ordnet Filme und Serien, Titel und Staffeln nach Größe", () => {
    const root = spaceTree([movie(1, 10), movie(2, 30), series(3, 5, 25)], names);
    expect(root.bytes).toBe(70);
    expect(root.children.map((c) => [c.name, c.bytes])).toEqual([
      ["Filme", 40],
      ["Serien", 30],
    ]);
    expect(root.children[1]!.children[0]!.children.map((s) => s.name)).toEqual(["Staffel 2", "Staffel 1"]);
  });

  it("findet die Ebene der Adresse, sonst die oberste", () => {
    const root = spaceTree([movie(1, 10), series(3, 5)], names);
    expect(spacePath(root, 3).map((n) => n.name)).toEqual(["Mediathek", "Serien", "Serie 3"]);
    expect(spacePath(root, "movie").map((n) => n.name)).toEqual(["Mediathek", "Filme"]);
    // A film is no level, and a title may be gone
    expect(spacePath(root, 1)).toHaveLength(1);
    expect(spacePath(root, 99)).toHaveLength(1);
    expect([searchSpace("series"), searchSpace(3), searchSpace("x")]).toEqual(["series", 3, undefined]);
  });

  it("fasst zu kleine Scheiben zusammen, ohne Streifen und ohne Verlust", () => {
    const films = [movie(1, 1000), ...Array.from({ length: 300 }, (_, i) => movie(i + 2, 1))];
    const arcs = sunburst(spacePath(spaceTree(films, names), "movie").at(-1)!);
    expect(arcs).toHaveLength(2);
    expect(arcs[1]!.other!.nodes).toHaveLength(300);
    expect(arcs.at(-1)!.to).toBeCloseTo(1);
    // One small one alone takes others with it until it can be seen
    const few = sunburst(spacePath(spaceTree([movie(1, 1000), movie(2, 500), movie(3, 1)], names), "movie").at(-1)!);
    expect(few.every((a) => a.to - a.from >= MIN_TURN)).toBe(true);
    expect(few.at(-1)!.other!.nodes.map((n) => n.name)).toEqual(["Film 2", "Film 3"]);
  });

  it("zeigt Tausende gleich kleiner Titel als eine Scheibe", () => {
    const films = Array.from({ length: 5000 }, (_, i) => movie(i + 1, 1));
    const arcs = sunburst(spaceTree(films, names));
    expect(arcs.map((a) => [a.depth, a.other?.nodes.length ?? a.node!.name])).toEqual([
      [0, "Filme"],
      [1, 5000],
    ]);
  });

  it("behält die größte Scheibe, auch wenn der Rest zu klein zum Sehen ist", () => {
    const films = Array.from({ length: 10 }, (_, i) => movie(i + 1, 500));
    const inner = sunburst(spaceTree([...films, series(20, 40)], names)).filter((a) => a.depth === 0);
    expect(inner.map((a) => a.node?.name ?? a.other!.nodes.map((n) => n.name))).toEqual(["Filme", ["Serien"]]);
  });

  it("zeichnet auch eine Bibliothek mit nur einem Film und eine leere", () => {
    const arcs = sunburst(spaceTree([movie(1, 10)], names));
    expect(arcs.map((a) => [a.from, a.to])).toEqual([
      [0, 1],
      [0, 1],
    ]);
    // Two whole circles: no line runs through the ring
    expect(arcPath(60, 90, 0, 1)).not.toContain("L");
    expect(sunburst(spaceTree([], names))).toEqual([]);
  });

  const measure = (text: string) => text.length * 6;

  it("schreibt waagrecht, wo es passt, sonst entlang des Rings, nie auf dem Kopf und nie gekürzt", () => {
    expect(arcLabel([["Filme"]], 60, 120, 0, 0.5, measure)).toMatchObject({ lines: ["Filme"], rotate: 0 });
    expect(arcLabel([["Staffel 10"], ["S10"]], 60, 90, 0.2, 0.26, measure)?.lines).toEqual(["S10"]);
    expect(arcLabel([["Staffel 10"]], 60, 100, 0, MIN_TURN, measure)).toBeUndefined();
    expect(labelCandidates("Sehr lange Weltraumserie", "1 GB")).toEqual([
      ["Sehr lange Weltraumserie", "1 GB"],
      ["Sehr lange Weltraumserie"],
      ["Sehr lange", "Weltraumserie"],
    ]);
  });

  it("lässt keine Beschriftung über ihre Scheibe hinausragen", () => {
    let written = 0;
    for (const [inner, outer] of [
      [62, 101],
      [101, 139],
      [62, 178],
    ] as const)
      for (let span = 0.015; span < 1; span += 0.035)
        for (let from = 0; from + span <= 1; from += 0.045) {
          const label = arcLabel(labelCandidates("Stargate SG-1", "607 GB", "S1"), inner, outer, from, from + span, measure);
          if (!label) continue;
          written++;
          expect(Math.abs(label.rotate)).toBeLessThanOrEqual(90);
          const turned = (label.rotate * Math.PI) / 180;
          const w = Math.max(...label.lines.map(measure)) / 2;
          const h = (label.lines.length * LINE) / 2;
          for (const [dx, dy] of [
            [-w, -h],
            [w, -h],
            [-w, h],
            [w, h],
          ] as const) {
            const x = label.x + dx * Math.cos(turned) - dy * Math.sin(turned);
            const y = label.y + dx * Math.sin(turned) + dy * Math.cos(turned);
            const turn = (Math.atan2(x, -y) / (2 * Math.PI) + 1) % 1;
            expect(Math.hypot(x, y)).toBeLessThanOrEqual(outer);
            expect(Math.hypot(x, y)).toBeGreaterThanOrEqual(inner);
            expect(turn >= from && turn <= from + span).toBe(true);
          }
        }
    expect(written).toBeGreaterThan(100);
  });

  it("gibt Nachbarn verschiedene Töne, dem größten den kräftigsten", () => {
    for (const depth of [0, 1, 2]) {
      const shades = Array.from({ length: 40 }, (_, rank) => shade(rank, depth));
      expect(Math.max(...shades)).toBe(shades[0]);
      expect(shades.slice(1).every((s, i) => Math.abs(s - shades[i]!) >= 10)).toBe(true);
    }
  });

  it("zählt je Staffel alle Dateien, auch ignorierte und mehrfach vorhandene: so viel wie die Seite", () => {
    const db: Db = openDatabase(":memory:");
    const library = new LibraryService({
      db,
      bus: new EventBus(),
      jobs: { create: async () => Promise.reject() },
      provider: () => undefined,
      log: { info: () => {}, warn: () => {}, error: () => {} },
    });
    const { id } = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "series", title: "Serie", rootFolder: "/m" });
    for (const [path, season, episode, size] of [
      ["/m/a.mkv", 1, 1, 10],
      ["/m/b.mkv", 1, 1, 7],
      ["/m/c.mkv", 0, 1, 3],
      ["/m/d.mkv", null, null, 2],
    ] as const)
      upsertLibraryFile(db, { titleId: id, path, size, season, episode });
    setTitleIgnored(db, id, true);
    const titles = library.listOverview();
    expect(titles[0]!.health.seasons.map((s) => [s.season, s.files, s.bytes])).toEqual(
      expect.arrayContaining([
        [1, 2, 17],
        [0, 1, 3],
        [null, 1, 2],
      ]),
    );
    expect(spaceTree(titles, names).bytes).toBe(titles.reduce((n, t) => n + t.health.bytes, 0));
  });
});
