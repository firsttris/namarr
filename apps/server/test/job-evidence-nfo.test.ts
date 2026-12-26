import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { FileIdentity, MatchResult, MediaCandidate, MetadataProvider, ProbeInfo } from "@namarr/core";
import { allItems, type Db, openDatabase, setSettings } from "@namarr/db";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

let tmp: string;
let db: Db;
let titles: Record<string, string>;
let identity: FileIdentity | undefined;
const c = (kind: "movie" | "series", id: string, title: string, year: number): MediaCandidate => ({
  provider: "tmdb",
  id,
  kind,
  title,
  year,
  votes: 9000,
});
const LIST: Record<string, MediaCandidate> = {
  tt0000001: c("series", "uk", "The Office", 2001),
  tt0000002: c("series", "us", "The Office", 2005),
  tt0000003: c("series", "dark", "Dark", 2017),
  tt0000004: c("series", "severance", "Severance", 2022),
  tt0000005: c("movie", "dune", "Dune", 2021),
  tt0000006: c("movie", "rocky", "Rocky", 1976),
};
const find = (kind: string) => async (q: string) =>
  Object.values(LIST).filter((x) => x.kind === kind && x.title.toLowerCase() === q.toLowerCase());
const provider: MetadataProvider = {
  name: "tmdb",
  searchMovie: find("movie"),
  searchSeries: find("series"),
  details: async (_, id) => ({ ...Object.values(LIST).find((x) => x.id === id)! }),
  findById: async (kind, ids) => (LIST[ids.imdb ?? ""]?.kind === kind ? LIST[ids.imdb!] : undefined),
  episodes: async () => Array.from({ length: 20 }, (_, i) => ({ season: 1 + Math.floor(i / 10), episode: 1 + (i % 10), title: `T${i}` })),
};
const probe = async (file: string): Promise<ProbeInfo> => ({
  audio: [],
  tags: titles[path.basename(file)] ? { title: titles[path.basename(file)]! } : {},
});
const log = { info: () => {}, error: () => {} };

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review-")));
  db = openDatabase(":memory:");
  setSettings(db, {
    folders: [{ path: tmp, name: "root", kind: "folder" }],
    subtitles: { enabled: false, languages: [], apiKey: "k", user: "", password: "", identify: true },
  });
  titles = {};
  identity = undefined;
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));
const put = async (rel: string, content: string | Buffer = rel) => {
  await fs.mkdir(path.dirname(path.join(tmp, rel)), { recursive: true });
  await fs.writeFile(path.join(tmp, rel), content);
};
async function run() {
  const jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: () => provider,
    log,
    probe,
    identify: () => ({ identify: async () => identity }),
  });
  const job = await jobs.create({
    paths: [path.join(tmp, "dl")],
    config: {
      mode: "media",
      action: "copy",
      conflictPolicy: "skip",
      targets: { movie: path.join(tmp, "m"), series: path.join(tmp, "s") },
      template: { movie: "{n} ({y})", episode: "{n} - {s00e00}" },
    },
  });
  await jobs.idle();
  return Object.fromEntries(
    allItems(db, job.id).map((i) => [
      path.basename(i.sourcePath),
      `${(i.matchJson as MatchResult).best?.id} ${i.state} ${path.basename(i.targetPath ?? "-")}`,
    ]),
  );
}

const one = async (file: string) => (await run())[path.basename(file)];

it.each(["Rocky.nfo", "Rocky.German.1080p.BluRay.x264-GRP.nfo"])(
  "eine liegengebliebene NFO ohne Jahr verdrängt keinen guten Vorschlag: %s",
  async (nfo) => {
    await put("dl/Dune.1080p.mkv");
    expect(await one("Dune.1080p.mkv")).toContain("dune needs_review");
    await put(`dl/${nfo}`, "tt0000006");
    expect(await one("Dune.1080p.mkv")).toContain("dune needs_review");
  },
);

it("die NFO einer anderen Folge, deren Video schon weg ist, entscheidet nicht zwischen Namensvettern", async () => {
  await put("dl/The.Office.S01E01.1080p.mkv");
  await put("dl/The.Office.S02E04.1080p.WEB.x264-GRP.nfo", "tt0000002");
  expect(await one("The.Office.S01E01.1080p.mkv")).toContain("needs_review");
});

it("ein Film mit Zeichensalat als Namen und der NFO seines Releases: ein Vorschlag", async () => {
  await put("dl/x/a8f7d6b5c3.mkv");
  await put("dl/x/Rocky.1976.German.1080p.BluRay.x264-GRP.nfo", "tt0000006");
  expect(await one("a8f7d6b5c3.mkv")).toContain("rocky needs_review");
});

it("deutscher Name, die NFO heißt wie das englische Release: ein Vorschlag", async () => {
  await put("dl/x/Der Boxer.mkv");
  await put("dl/x/Rocky.1976.1080p.BluRay.x264-GRP.nfo", "tt0000006");
  expect(await one("Der Boxer.mkv")).toContain("rocky needs_review");
});

it("ein Film mit seiner NFO und einem Sample daneben läuft", async () => {
  await put("dl/x/Dune.1080p.mkv");
  await put("dl/x/release.nfo", "tt0000005");
  expect(await one("Dune.1080p.mkv")).toContain("dune ready");
  await put("dl/x/dune-sample.mkv");
  expect(await one("Dune.1080p.mkv")).toContain("dune ready");
});

it("ein Film mit seiner NFO und gepackten Untertiteln daneben läuft", async () => {
  await put("dl/x/Dune.1080p.mkv");
  await put("dl/x/release.nfo", "tt0000005");
  await put("dl/x/dune.subs.rar");
  expect(await one("Dune.1080p.mkv")).toContain("dune ready");
});

it("Staffel mit einer NFO: alle Folgen laufen", async () => {
  const dir = "dl/The.Office.S01.German.1080p.WEB.x264-GRP";
  for (const e of [1, 2, 3]) await put(`${dir}/grp-theoffice.s01e0${e}.mkv`);
  await put(`${dir}/The.Office.S01.German.1080p.WEB.x264-GRP.nfo`, "tt0000002");
  expect(Object.values(await run()).every((v) => v.startsWith("us ready"))).toBe(true);
});

it("ein Film im Release-Ordner mit der NFO des Releases läuft", async () => {
  const dir = "dl/Dune.German.1080p.BluRay.x264-GRP";
  await put(`${dir}/grp-dune.mkv`);
  await put(`${dir}/Dune.2021.German.1080p.BluRay.x264-GRP.nfo`, "tt0000005");
  expect(await one("grp-dune.mkv")).toContain("dune ready");
});
