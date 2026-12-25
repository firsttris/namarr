import { describe, expect, it } from "vitest";
import { classify, matchAll } from "../src/index.ts";
import { assignParts, parse } from "../src/parser/index.ts";
import type { EpisodeInfo, MediaCandidate, MetadataProvider } from "../src/types.ts";

async function match(files: string[], title: string, seasons: number[]) {
  const show: MediaCandidate = { provider: "tmdb", id: "s", kind: "series", title, year: 2015, votes: 900 };
  const all: EpisodeInfo[] = [];
  seasons.forEach((n, i) => {
    for (let e = 1; e <= n; e++) all.push({ season: i + 1, episode: e, absolute: all.length + 1 });
  });
  const provider: MetadataProvider = {
    name: "tmdb",
    searchMovie: async () => [],
    searchSeries: async (q) => (q.toLowerCase() === title.toLowerCase() ? [show] : []),
    details: async () => Promise.reject(new Error("not needed")),
    episodes: async (_, o) => all.filter((e) => o?.season === undefined || e.season === o.season),
  };
  const parsed = files.map((f) => parse(f));
  assignParts(parsed);
  const map = await matchAll(
    files.map((key, i) => ({ key, parsed: parsed[i]! })),
    provider,
    { language: "en-US" },
  );
  return files.map((f) => map.get(f)!);
}

describe("kurze Dateinamen", () => {
  it("eine lange Gruppe und ein fast passendes Kürzel halten den Server nicht an", () => {
    const start = performance.now();
    parse(`X.2020.1080p.x264-${"a".repeat(45)}/aaaaaaaaab-foo.mkv`);
    expect(performance.now() - start).toBeLessThan(200);
  }, 60000);

  it.each([
    ["Fear.the.Walking.Dead", "S03", "GRP", "grp-walkingdead.s02e01.mkv"],
    ["Hannibal", "S03E04", "RIPLEY", "r-hannibal.s02e01.mkv"],
  ])("widerspricht die Staffel der Datei dem Ordner, sieht jemand hin: %s.%s-%s/%s", async (name, number, group, file) => {
    const [r] = await match([`${name}.${number}.German.1080p.WEB.x264-${group}/${file}`], name.replaceAll(".", " "), [10, 10, 10]);
    expect(classify(r!.confidence)).toBe("suggest");
  });

  it.each(["S01-S03", "Staffel.1-3", "S01.S02.S03", "S02"])("ein Ordner mit %s enthält die Staffel der Datei", async (seasons) => {
    const [r] = await match([`Hannibal.${seasons}.German.1080p.WEB.x264-RIPLEY/ripley-hannibal.s02e01.mkv`], "Hannibal", [10, 10, 10]);
    expect([classify(r!.confidence), r!.episodes[0]?.season]).toEqual(["auto", 2]);
  });

  it("hinter der Gruppe des Ordners darf die Seite stehen, von der er kommt", () => {
    const group = (dir: string) => parse(`${dir}/a.mkv`).folder?.group;
    expect(group("Dune.2021.German.1080p.BluRay.x264-GRP - example org")).toBe("GRP");
    expect(group("Dune 2021 1080p WEB-DL - example org")).toBeUndefined();
    expect(group("Dune 2021 1080p x264-10bit - example org")).toBeUndefined();
  });

  it.each([
    "Show.S01E05-Pilot - The Beginning.mkv",
    "Film 2012-Weltuntergang - Doku.mkv",
    "Adele - 2011-21 - Someone Like You.flac",
    "Show S01E05 1080p x264-10bit - The Title.mkv",
    "Show - S01E05 - 720p-NF - Title.mkv",
  ])("was vor ' - Titel' steht, ist keine Gruppe: %s", (name) => expect(parse(name).release.group).toBeUndefined());

  it("eine durchgezählte zweite Staffel wird ganz gefunden, nicht erst ab der Mitte", async () => {
    const files = Array.from({ length: 23 }, (_, i) => `Jujutsu.Kaisen.S02E${25 + i}.1080p.WEB.x264-GRP.mkv`);
    const found = (await match(files, "Jujutsu Kaisen", [24, 23])).map((r) => r.episodes[0]?.episode);
    expect(found).toEqual(Array.from({ length: 23 }, (_, i) => i + 1));
  });

  it("ist eine Nummer der Staffel dabei, zählt die letzte nicht durch", async () => {
    const files = [1, 40].map((n) => `Jujutsu.Kaisen.S02E${n < 10 ? "0" : ""}${n}.1080p.WEB.x264-GRP.mkv`);
    expect((await match(files, "Jujutsu Kaisen", [24, 23])).map((r) => r.episodes.length)).toEqual([1, 0]);
  });
});
