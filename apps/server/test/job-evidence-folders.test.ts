import { execFileSync } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  type FileIdentity,
  type MatchResult,
  type MediaCandidate,
  type MetadataProvider,
  matchAll,
  type ProbeInfo,
  parse,
} from "@namarr/core";
import { allItems, type Db, openDatabase, setSettings } from "@namarr/db";
import { afterEach, beforeEach, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { askFiles } from "~/server/job-evidence.server";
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

it("die NFO einer anderen Folge entscheidet nicht zwischen zwei Serien gleichen Namens", async () => {
  await put("dl/The.Office.S01E01.1080p.mkv");
  const before = (await run())["The.Office.S01E01.1080p.mkv"];
  expect(before).toContain("needs_review");
  await put("dl/The.Office.US.S02E04.1080p.mkv");
  await put("dl/The.Office.US.S02E04.1080p.nfo", "tt0000002");
  expect((await run())["The.Office.S01E01.1080p.mkv"]).toContain("needs_review");
});

it("eine liegengebliebene NFO, die einen anderen Film nennt, verdrängt keinen guten Vorschlag", async () => {
  await put("dl/Dune.1080p.mkv");
  expect((await run())["Dune.1080p.mkv"]).toContain("dune needs_review");
  await put("dl/Rocky.1976.1080p.BluRay.x264-GRP.nfo", "tt0000006");
  expect((await run())["Dune.1080p.mkv"]).toContain("dune needs_review");
});

it("im gemischten Ordner verdrängt die NFO einer anderen Serie den Vorschlag nicht", async () => {
  await put("dl/dark.203.mkv");
  expect((await run())["dark.203.mkv"]).toContain("dark needs_review");
  await put("dl/Severance.S01E01.mkv");
  await put("dl/Severance.S01E01.nfo", "tt0000004");
  expect((await run())["dark.203.mkv"]).toContain("dark needs_review");
});

it("mehr als fünf NFOs: auch die sechste kann widersprechen", async () => {
  await put("dl/The.Office.S01E01.1080p.mkv");
  for (const n of [1, 2, 3, 4, 5]) await put(`dl/a${n}.nfo`, "tt0000002");
  await put("dl/b6.nfo", "tt0000001");
  const names = await fs.readdir(path.join(tmp, "dl"));
  expect(names).toHaveLength(7);
  expect((await run())["The.Office.S01E01.1080p.mkv"]).toContain("needs_review");
});

it("Zeichensalat, innen und Fingerabdruck dieselbe Folge: der Zielname hat die Folge", async () => {
  await put("dl/x/a8f7d6b5c3.mkv", Buffer.alloc(200_000, 1));
  titles["a8f7d6b5c3.mkv"] = "Severance S02E03";
  identity = { kind: "series", ids: { imdb: "tt0000004" }, season: 2, episode: 3 };
  expect((await run())["a8f7d6b5c3.mkv"]).toBe("severance ready Severance - S02E03.mkv");
});

it("FIFO, Verknüpfung und Ordner namens .nfo halten nichts an", async () => {
  await put("dl/x/Dune.1080p.mkv");
  await put("secret", "tt0000005");
  execFileSync("mkfifo", [path.join(tmp, "dl/x/a.nfo")]);
  await fs.symlink(path.join(tmp, "secret"), path.join(tmp, "dl/x/b.nfo"));
  await fs.mkdir(path.join(tmp, "dl/x/c.nfo"));
  expect((await run())["Dune.1080p.mkv"]).toContain("needs_review");
});

it("Tausende offene Folgen mit je einer NFO in einem Ordner dauern nicht im Quadrat", async () => {
  const n = 3000;
  await fs.mkdir(path.join(tmp, "dl"));
  const inputs = [];
  for (let i = 0; i < n; i++) {
    const file = path.join(tmp, "dl", `Unbekannt ${i}.S01E01.mkv`);
    await fs.writeFile(file, "");
    await fs.writeFile(file.replace(/mkv$/, "nfo"), "nichts");
    inputs.push({ key: String(i), parsed: parse(file), file });
  }
  const results = await matchAll(inputs, provider);
  const start = performance.now();
  await askFiles({ db, log, probe }, { id: 1, config: {} } as never, inputs, results, provider, new AbortController().signal);
  const took = performance.now() - start;
  expect(took).toBeLessThan(5000);
}, 120000);

it("ein loses Video neben einem Archiv ist nicht das einzige: der Titel in der Datei macht es nicht sicher", async () => {
  await put("dl/Rocky.1976.German.1080p.BluRay.x264-GRP/xyz-abc.mkv");
  titles["xyz-abc.mkv"] = "Rocky";
  expect((await run())["xyz-abc.mkv"]).toContain("rocky ready");
  await put("dl/Rocky.1976.German.1080p.BluRay.x264-GRP/grp-rocky.rar");
  expect((await run())["xyz-abc.mkv"]).toContain("rocky needs_review");
});
