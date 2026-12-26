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
  tt0000007: c("movie", "tpb", "Trailer Park Boys The Movie", 2006),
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

it("Zeichensalat: die NFO und der Titel in der Datei ohne Jahr nennen denselben Film", async () => {
  await put("dl/x/a8f7d6b5c3.mkv");
  await put("dl/x/release.nfo", "tt0000006");
  titles["a8f7d6b5c3.mkv"] = "Rocky";
  expect(await one("a8f7d6b5c3.mkv")).toContain("rocky ready");
});

it("Ordner mit Jahr und Titel in der Datei nennen denselben Film", async () => {
  await put("dl/Rocky.1976.German.1080p.BluRay.x264-GRP/xyz-abc.mkv");
  titles["xyz-abc.mkv"] = "Rocky";
  expect(await one("xyz-abc.mkv")).toContain("rocky ready");
});

it("ein Film mit Trailer im Titel und seiner NFO läuft", async () => {
  await put("dl/x/Trailer.Park.Boys.The.Movie.1080p.mkv");
  await put("dl/x/release.nfo", "tt0000007");
  expect(await one("Trailer.Park.Boys.The.Movie.1080p.mkv")).toContain("tpb ready");
});

it("ein Archiv mit Film und Untertiteln daneben: das lose Video ist nicht sicher der Film", async () => {
  const dir = "dl/Rocky.1976.German.Subs.1080p.BluRay.x264-GRP";
  await put(`${dir}/xyz-abc.mkv`);
  await put(`${dir}/Rocky.1976.German.Subs.1080p.BluRay.x264-GRP.rar`);
  titles["xyz-abc.mkv"] = "Rocky";
  expect(await one("xyz-abc.mkv")).toContain("rocky needs_review");
});

it("Staffel im Ordner, unklare Namen: der Titel in der Datei nennt die Folge", async () => {
  await put("dl/x/dark.203.mkv");
  titles["dark.203.mkv"] = "Dark S02E03";
  expect(await one("dark.203.mkv")).toContain("dark ready");
});
