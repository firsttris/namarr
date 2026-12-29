import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { allItems, type Db, getJob, type JobConfig, listOverrides, openDatabase, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runFingerprint } from "~/lib/run-fingerprint";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { assertSeen, jobLeftovers, listEpisodes, listSources, takenCompanions, wouldReplace } from "~/server/rename.server";

let tmp: string;
let db: Db;
let jobs: JobService;
const log = { info: () => {}, error: () => {} };
const tv = () => path.join(tmp, "downloads/tv");
const media = () => path.join(tmp, "media/tv");

async function touch(rel: string, content = rel) {
  const full = path.join(tmp, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, content);
  return full;
}

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-rename-")));
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
  jobs = new JobService({ db, bus: new EventBus(), provider: () => new DemoProvider(), log, notify: async () => {} });
  await touch("downloads/tv/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
  await touch("downloads/tv/Severance.S02E01.German.DL.1080p.WEB.h264-GRP.de.srt");
  await touch("downloads/tv/Severance.S02E02.German.DL.1080p.WEB.h264-GRP.mkv");
  await touch("downloads/photos/IMG_0001.jpg");
  await touch("downloads/photos/IMG_0002.jpg");
  await touch("downloads/music/01 - Opening.flac");
  await touch("downloads/.hidden/secret.mkv");
  await fs.mkdir(media(), { recursive: true });
});

afterEach(async () => {
  await fs.rm(tmp, { recursive: true, force: true });
});

const config = (extra: Partial<JobConfig> = {}): JobConfig => ({
  mode: "media",
  preset: "jellyfin",
  action: "copy",
  conflictPolicy: "skip",
  targetRoot: media(),
  ...extra,
});

async function analyzed(paths = [tv()], extra: Partial<JobConfig> = {}) {
  const job = await jobs.create({ paths, config: config(extra) });
  await jobs.idle();
  const items = allItems(db, job.id);
  return { job: getJob(db, job.id)!, items, by: (name: string) => items.find((i) => i.sourcePath.endsWith(`/${name}`))! };
}

describe("Umbenennen: Dateien wählen", () => {
  it("zählt je Eintrag Videos, Musik und andere Dateien, ohne versteckte Ordner", async () => {
    const list = await listSources(db, path.join(tmp, "downloads"));
    expect(list.entries.map((e) => [e.name, e.dir, e.video, e.audio, e.other])).toEqual([
      ["music", true, 0, 1, 0],
      ["photos", true, 0, 0, 2],
      // Ein Untertitel gehört zu seinem Video und zählt nicht für sich
      ["tv", true, 2, 0, 0],
    ]);
  });

  it("ohne Ordner: die erlaubten Ordner; außerhalb davon wird nichts gelesen", async () => {
    expect((await listSources(db)).roots).toEqual([tmp]);
    await expect(listSources(db, os.tmpdir())).rejects.toThrow();
  });

  it("nennt, was bei Filmen und Serien liegen bleibt", async () => {
    const { job } = await analyzed([path.join(tmp, "downloads/tv"), path.join(tmp, "downloads/photos")]);
    const left = await jobLeftovers(db, job.id);
    expect(left).toEqual([{ folder: path.join(tmp, "downloads/photos"), count: 2, names: ["IMG_0001.jpg", "IMG_0002.jpg"] }]);
  });
});

describe("Umbenennen: was die Liste zeigt", () => {
  it("ein Untertitel, der zu keinem Video gehört, bleibt liegen und wird genannt", async () => {
    await touch("downloads/tv/Another.Show.S01E01.en.srt");
    const { job } = await analyzed();
    expect((await jobLeftovers(db, job.id)).map((l) => l.names)).toEqual([["Another.Show.S01E01.en.srt"]]);
  });

  it("zählt alles, was liegen bleibt, auch über zehntausend Dateien hinaus", async () => {
    const { job } = await analyzed();
    await Promise.all(Array.from({ length: 10_001 }, (_, i) => touch(`downloads/tv/more/${i}.jpg`, "")));
    expect((await jobLeftovers(db, job.id)).map((l) => l.count)).toEqual([10_001]);
  }, 60_000);

  it("was der Lauf an Ort und Stelle umbenannt hat, gilt nicht als liegen geblieben", async () => {
    const { job } = await analyzed([tv()], { action: "move", targetRoot: tv() });
    await jobs.executeNow(job.id);
    await jobs.idle();
    expect(allItems(db, job.id).map((i) => [i.state, i.error])).toEqual([
      ["done", null],
      ["done", null],
    ]);
    expect(await jobLeftovers(db, job.id)).toEqual([]);
  });

  it("Textdateien und Untertitel ohne Video sind Dateien wie andere", async () => {
    await touch("downloads/notes/readme.txt");
    await touch("downloads/notes/sub.srt");
    const list = await listSources(db, path.join(tmp, "downloads/notes"));
    expect(list.entries.map((e) => [e.name, e.other, e.companion])).toEqual([
      ["readme.txt", 1, false],
      ["sub.srt", 1, false],
    ]);
    // Neben ihrem Video gehört der Untertitel dazu
    const tvList = await listSources(db, tv());
    expect(tvList.entries.filter((e) => e.companion).map((e) => e.name)).toEqual(["Severance.S02E01.German.DL.1080p.WEB.h264-GRP.de.srt"]);
  });

  it("ein Archiv, das nicht entpackt wird, wird genannt", async () => {
    await touch("downloads/tv/packed.rar");
    const { job } = await analyzed();
    expect((await jobLeftovers(db, job.id)).map((l) => l.names)).toEqual([["packed.rar"]]);
  });

  it("ein Pfad zu einer Datei zeigt ihren Ordner", async () => {
    const list = await listSources(db, path.join(tmp, "downloads/photos/IMG_0001.jpg"));
    expect(list.path).toBe(path.join(tmp, "downloads/photos"));
  });
});

describe("Umbenennen: von Hand", () => {
  it("Anderer Treffer gilt für alle Dateien der Gruppe und wird auf Wunsch gemerkt", async () => {
    const { job, items } = await analyzed();
    await jobs.chooseMatch(
      job.id,
      items.map((i) => i.id),
      { id: "603", kind: "movie" },
      true,
    );
    const after = allItems(db, job.id);
    expect(after.map((i) => [i.approved, path.basename(path.dirname(i.targetPath!))])).toEqual([
      [true, "The Matrix (1999)"],
      [true, "The Matrix (1999)"],
    ]);
    expect(listOverrides(db)).toHaveLength(1);
  });

  it("Andere Folge: die gewählte Folge gibt den Namen", async () => {
    const { job, by } = await analyzed();
    const item = by("Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
    const rt = { db, provider: () => new DemoProvider() };
    const list = await listEpisodes(rt, job.id, item.id);
    expect(list.length).toBeGreaterThan(3);
    await jobs.updateItem(item.id, { episodes: [{ season: 2, episode: 4 }] });
    expect(allItems(db, job.id).find((i) => i.id === item.id)!.targetPath).toContain("S02E04");
  });

  it("Andere Folge: eine Folge, die die Quelle nicht kennt, wird abgelehnt", async () => {
    const { job, by } = await analyzed();
    const item = by("Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv");
    const before = item.targetPath;
    await expect(jobs.updateItem(item.id, { episodes: [{ season: 9, episode: 99 }] })).rejects.toThrow();
    expect(allItems(db, job.id).find((i) => i.id === item.id)!.targetPath).toBe(before);
  });
});

describe("Umbenennen: nach einem Fehlschlag", () => {
  /** A run of the first file alone, which is gone by then. */
  async function failedOne() {
    const { job, items } = await analyzed();
    const [gone, other] = items;
    await fs.rm(gone!.sourcePath);
    jobs.executeNow(job.id, { itemIds: [gone!.id], action: "copy" });
    await jobs.idle();
    const now = () => allItems(db, job.id).find((i) => i.id === gone!.id)!;
    expect(now().state).toBe("failed");
    return { job, other: other!, gone: gone!, now, error: now().error };
  }

  it("eine beantwortete Frage zu einer anderen Datei lässt sie fehlgeschlagen, mit ihrem Grund", async () => {
    const { job, other, now, error } = await failedOne();
    await jobs.chooseMatch(job.id, [other.id], { id: "603", kind: "movie" });
    expect(now()).toMatchObject({ state: "failed", error });
    await jobs.updateItem(other.id, { excluded: true });
    expect(now()).toMatchObject({ state: "failed", error });
    await jobs.approve([other.id]);
    expect(now()).toMatchObject({ state: "failed", error });
  });

  it("bekommt sie selbst einen anderen Namen oder wird neu berechnet, ist sie wieder an der Reihe", async () => {
    const { job, gone, now } = await failedOne();
    await jobs.updateItem(gone.id, { targetPath: "anders.mkv" });
    expect(now().state).toBe("ready");
    const again = await failedOne();
    await jobs.recompute(again.job.id);
    expect(again.now().state).toBe("ready");
  });
});

describe("Umbenennen: ausführen", () => {
  it("nichts läuft mit Namen, die nicht mehr die auf dem Bildschirm sind", async () => {
    const { job, items } = await analyzed();
    const seen = runFingerprint(items, "skip");
    expect(() => assertSeen(db, job.id, seen, "skip")).not.toThrow();
    // Ein anderer Tab ändert das Ziel einer Datei
    await jobs.updateItem(items[0]!.id, { targetPath: "anders.mkv" });
    expect(() => assertSeen(db, job.id, seen, "skip")).toThrow(/jobs_error_outdated/);
  });

  it("nennt, welcher Untertitel am Ziel schon liegt", async () => {
    const { job, items } = await analyzed();
    const subtitled = items.find((i) => i.companions.length)!;
    expect(await takenCompanions(db, job.id, subtitled.id)).toEqual([]);
    await touch(path.relative(tmp, subtitled.companions[0]!.to), "old");
    expect(await takenCompanions(db, job.id, subtitled.id)).toEqual([path.basename(subtitled.companions[0]!.from)]);
  });

  it("zählt, was ersetzt würde, auch nur ein Untertitel", async () => {
    const { job, items } = await analyzed();
    expect(await wouldReplace(db, job.id)).toBe(0);
    const subtitled = items.find((i) => i.companions.length)!;
    await touch(path.relative(tmp, subtitled.companions[0]!.to), "old");
    expect(await wouldReplace(db, job.id)).toBe(1);
    // Nur nach den Dateien gefragt, die jetzt laufen sollen
    const others = items.filter((i) => i.id !== subtitled.id).map((i) => i.id);
    expect(await wouldReplace(db, job.id, others)).toBe(0);
  });
});
