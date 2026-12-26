import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { BY_FINGERPRINT, BY_INNER_TITLE, BY_NFO, type FileIdentity, type MatchResult, type ProbeInfo } from "@namarr/core";
import { allItems, type Db, type JobConfig, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider, SubtitleError } from "@namarr/providers";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";

let tmp: string;
let db: Db;
let jobs: JobService;
let titles: Record<string, string>;
let identify: ReturnType<typeof vi.fn<(hash: string) => Promise<FileIdentity | undefined>>>;
const probe = vi.fn(
  async (file: string): Promise<ProbeInfo> => ({
    audio: [],
    tags: { ...(titles[path.basename(file)] ? { title: titles[path.basename(file)]! } : {}) },
  }),
);
const IMDB = "https://www.imdb.com/title/tt0082096/";
const FILM: FileIdentity = { kind: "movie", ids: { imdb: "tt0082096" } };
const access = { enabled: false, languages: [], apiKey: "k", user: "", password: "" };

/** The demo source knows no IMDb IDs. */
class Source extends DemoProvider {
  override async findById(kind: "movie" | "series", ids: { imdb?: string }) {
    return kind === "movie" && ids.imdb === "tt0082096" ? (await this.searchMovie("Das Boot"))[0] : undefined;
  }
}

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-evidence-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  titles = {};
  probe.mockClear();
  identify = vi.fn(async () => FILM);
  const log = { info: () => {}, error: () => {} };
  jobs = new JobService({ db, bus: new EventBus(), provider: () => new Source(), log, probe, identify: () => ({ identify }) });
});
afterEach(async () => {
  await jobs.idle();
  await fs.rm(tmp, { recursive: true, force: true });
});

const put = async (rel: string, content: string | Buffer = rel) => {
  await fs.mkdir(path.dirname(path.join(tmp, rel)), { recursive: true });
  await fs.writeFile(path.join(tmp, rel), content);
};
const big = (fill: number) => Buffer.alloc(200_000, fill);
async function run(source = "dl", config: Partial<JobConfig> = {}) {
  const template = { movie: "{n} ({y})/{n}", episode: "{n}/{n} - {s00e00}" };
  const targets = { movie: path.join(tmp, "movies"), series: path.join(tmp, "series") };
  const job = await jobs.create({
    paths: [path.join(tmp, source)],
    config: { mode: "media", action: "copy", conflictPolicy: "skip", targets, template, ...config },
  });
  await jobs.idle();
  return Object.fromEntries(
    allItems(db, job.id).map((i) => {
      const { best, reasons } = i.matchJson as MatchResult;
      return [path.basename(i.sourcePath), { state: i.state, title: best?.title, reasons }];
    }),
  );
}

it("NFO neben einem Film mit unklarem Namen: der Treffer steht und wartet nicht mehr", async () => {
  await put("dl/x/Das.Boot.mkv");
  expect((await run())["Das.Boot.mkv"]!.state).not.toBe("ready");
  await put("dl/x/release.nfo", `░▒▓ GRP ▓▒░\n${IMDB}\n`);
  expect((await run())["Das.Boot.mkv"]).toMatchObject({ state: "ready", title: "Das Boot", reasons: [BY_NFO] });
});

it("mehrere Filme im Ordner: nur die NFO mit dem Namen der Datei zählt", async () => {
  await put("dl/x/abc.mkv");
  await put("dl/x/def.mkv");
  await put("dl/x/info.nfo", IMDB);
  expect(await run()).toMatchObject({ "abc.mkv": { title: undefined }, "def.mkv": { title: undefined } });
  await put("dl/x/def.nfo", IMDB);
  expect(await run()).toMatchObject({ "abc.mkv": { title: undefined }, "def.mkv": { title: "Das Boot", state: "needs_review" } });
});

it("ein weiteres Video im Ordner zählt auch, wenn es nicht Teil des Jobs ist", async () => {
  await put("dl/x/abc.mkv");
  await put("dl/x/def.mkv");
  await put("dl/x/info.nfo", IMDB);
  expect((await run("dl/x/abc.mkv"))["abc.mkv"]!.title).toBeUndefined();
});

it("der Titel in der Datei findet den Film zu einem Namen aus Zeichensalat, und ffprobe liest sie nur einmal", async () => {
  await put("dl/x/a8f7d6b5c3.mkv");
  titles["a8f7d6b5c3.mkv"] = "Das.Boot.1981.German.1080p.BluRay.x264-GRP";
  expect((await run())["a8f7d6b5c3.mkv"]).toMatchObject({ state: "needs_review", title: "Das Boot" });
  expect(probe).toHaveBeenCalledTimes(1);
});

it("Titel in der Datei und Fingerabdruck sind sich einig: das ist sicher", async () => {
  await put("dl/x/a8f7d6b5c3.mkv", big(1));
  titles["a8f7d6b5c3.mkv"] = "Das.Boot.1981.German.1080p.BluRay.x264-GRP";
  setSettings(db, { subtitles: { ...access, identify: true } });
  const file = (await run())["a8f7d6b5c3.mkv"]!;
  expect(file).toMatchObject({ state: "ready", title: "Das Boot" });
  expect(file.reasons).toEqual(expect.arrayContaining([BY_INNER_TITLE, BY_FINGERPRINT]));
});

it.each([
  ["ausgeschaltet", { ...access }],
  ["ohne Schlüssel", { ...access, apiKey: "", identify: true }],
])("Fingerabdruck %s: OpenSubtitles erfährt nichts", async (_, subtitles) => {
  await put("dl/x/a8f7d6b5c3.mkv", big(1));
  setSettings(db, { subtitles });
  expect((await run())["a8f7d6b5c3.mkv"]!.title).toBeUndefined();
  expect(identify).not.toHaveBeenCalled();
});

it("ein sicherer Name wird weder bei OpenSubtitles nachgeschlagen noch noch einmal gelesen", async () => {
  await put("dl/x/Das.Boot.1981.1080p.BluRay.x264-GRP.mkv", big(1));
  setSettings(db, { subtitles: { ...access, identify: true } });
  expect((await run())["Das.Boot.1981.1080p.BluRay.x264-GRP.mkv"]!.state).toBe("ready");
  expect(identify).not.toHaveBeenCalled();
  expect(probe).not.toHaveBeenCalled();
});

it("lehnt OpenSubtitles ab, wird nicht für jede Datei neu gefragt, und der Job läuft weiter", async () => {
  for (let i = 0; i < 12; i++) await put(`dl/${i}/a8f7d6b5c${i}.mkv`, big(i + 1));
  setSettings(db, { subtitles: { ...access, identify: true } });
  identify.mockRejectedValue(new SubtitleError("zu viele", "limit"));
  const files = await run();
  expect(Object.values(files).every((f) => f.state === "needs_review")).toBe(true);
  // Those that were on their way when the first answer came
  expect(identify.mock.calls.length).toBeLessThanOrEqual(4);
});
