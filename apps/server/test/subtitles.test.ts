import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type ProbeInfo, partialOf, replaceFile } from "@namarr/core";
import {
  allItems, type Db, getJob, getSettings, insertOperation, type JobConfig, jobWishes, listOperations, openDatabase, type SubtitleSettings, setSettings, updateItem, updateWishes, upsertLibraryFile, upsertLibraryTitle,
} from "@namarr/db"; // biome-ignore format: short
import { DemoProvider, type Subtitle, SubtitleError, type SubtitleTitle } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { localizeIn } from "~/lib/i18n";
import { deleteBackups, listBackups } from "~/server/backups.server";
import { EventBus } from "~/server/events.server";
import { fetchedFor } from "~/server/job-common.server";
import { JobService } from "~/server/jobs.server";
import { hideAccess, restoreAccess, STORED } from "~/server/secrets.server";
import { type SubtitleDeps, SubtitleService, testSubtitles } from "~/server/subtitles.server";
import { recordNewVersion } from "~/server/tracks.server";

const SRT = new TextEncoder().encode("1\n00:00:01,000 --> 00:00:02,000\nHallo\n");
const DAY = 86_400_000;
const ACCESS: SubtitleSettings = { enabled: true, languages: ["de"], apiKey: "key", user: "ich", password: "pw" };
const FILM = "Das Boot (1981)/Das Boot (1981)";

let tmp: string;
let db: Db;
let jobs: JobService;
let subtitles: SubtitleService;
let now: number;
let logged: string[];
let refreshed: number;
let asked: string[];
/** What the service has. */
let exact: Subtitle[];
let byId: (title: SubtitleTitle, language: string) => Subtitle[];
let answer: (fileId: number) => { bytes: Uint8Array; remaining?: number; resetAt?: number };
let search: () => void;
let refresh: () => Promise<void>;
let adjust: (video: string, data: Uint8Array) => Promise<{ bytes: Uint8Array; shift: { offsetMs: number; scale: number } } | undefined>;
let known: SubtitleTitle | undefined;
let embedded: ProbeInfo["subtitles"];

const sub = (fileId: number, s: Partial<Subtitle> = {}): Subtitle => ({
  fileId, language: "de", hash: false, machine: false, hearingImpaired: false, trusted: false, downloads: 0, ...s,
}); // biome-ignore format: short
const client = {
  byHash: async (hash: string, languages: string[], title: SubtitleTitle) => {
    known = title;
    asked.push(`hash ${hash.length} ${languages}`);
    search();
    return exact;
  },
  byId: async (title: SubtitleTitle, language: string) => {
    asked.push(`id ${JSON.stringify(title)} ${language}`);
    search();
    return byId(title, language);
  },
  download: async (id: number) => {
    asked.push(`download ${id}`);
    return answer(id);
  },
  check: async () => {
    asked.push("check");
    search();
    return { downloads: 20 };
  },
};

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-subtitles-")));
  db = openDatabase(":memory:");
  for (const d of ["movies", "series"]) await fs.mkdir(path.join(tmp, d));
  setSettings(db, {
    folders: [
      { path: tmp, name: "root", kind: "folder" },
      { path: path.join(tmp, "movies"), name: "movies", kind: "movies", default: true },
      { path: path.join(tmp, "series"), name: "series", kind: "series", default: true },
    ],
    subtitles: ACCESS,
  });
  now = Date.now();
  logged = [];
  asked = [];
  refreshed = 0;
  exact = [];
  byId = () => [sub(1)];
  answer = () => ({ bytes: SRT, remaining: 10 });
  search = () => {};
  embedded = undefined;
  known = undefined;
  refresh = async () => void refreshed++;
  adjust = async () => undefined;
  const bus = new EventBus();
  const log = { info: () => {}, error: (o: object | string, text?: string) => void logged.push(`${JSON.stringify(o)} ${text}`) };
  const provider = () => new DemoProvider();
  const probe = async () => ({ audio: [], subtitles: embedded });
  jobs = new JobService({
    db, bus, provider, log, probe, notify: async () => {}, notifyInbox: async () => {}, renamed: (ids) => subtitles.want(ids),
  }); // biome-ignore format: short
  subtitles = new SubtitleService({
    db, bus, provider, log, probe,
    client: () => client,
    inFileQueue: (work) => jobs.inFileQueue(work),
    refresh: () => refresh(),
    adjust: (video, data) => adjust(video, data),
    now: () => now,
  }); // biome-ignore format: short
});
afterEach(async () => {
  await jobs.idle();
  await fs.rm(tmp, { recursive: true, force: true });
});

const at = (...p: string[]) => path.join(tmp, ...p);
const put = async (rel: string, content: string | Buffer = rel) => {
  await fs.mkdir(path.dirname(at(rel)), { recursive: true });
  await fs.writeFile(at(rel), content);
};
const run = async (config: Partial<JobConfig> = {}, dir = "dl") => {
  const job = await jobs.create({
    paths: [at(dir)],
    config: {
      mode: "media",
      action: "move",
      conflictPolicy: "skip",
      targets: { movie: at("movies"), series: at("series") },
      template: { movie: "{n} ({y})/{n} ({y})", episode: "{n}/{n} - {s00e00}" },
      ...config,
    },
  });
  await jobs.idle();
  for (const i of allItems(db, job.id)) await jobs.approve([i.id]).catch(() => {});
  await jobs.executeNow(job.id, {});
  await jobs.idle();
  await subtitles.idle();
  return job.id;
};
/** As `SubsyncService.write` does it. */
/** A name of its own for every backup, also for two in one millisecond. */
let stamp = Date.now();
const retimeFile = async (file: string, next: string) => {
  await fs.writeFile(partialOf(file), next);
  const digest = createHash("sha256").update(next).digest("hex");
  const retimed = { digest, shift: { offsetMs: 1000, scale: 1 } };
  const record = await replaceFile(file, partialOf(file), { retimed, now: () => ++stamp });
  recordNewVersion(db, record);
  return record;
};
const film = async (config?: Partial<JobConfig>) => {
  await put("dl/Das.Boot.1981.1080p.BluRay.mkv");
  return run(config);
};
const wishes = (jobId: number) =>
  jobWishes(db, jobId).map(({ wish: w }) => [w.language, w.state, w.nextAt ? Math.round((w.nextAt.getTime() - now) / 60_000) : null]);
const why = (jobId: number) => localizeIn(jobWishes(db, jobId)[0]!.wish.reason!, "de");
const there = (p: string) => fs.access(at(p)).then(() => true, () => false); // biome-ignore format: short
/** The next look by the clock. */
const later = async (ms: number) => {
  now += ms;
  await subtitles.run();
};

describe("nach dem Umbenennen", () => {
  it("liegt der fehlende Untertitel unter dem Namen von namarr daneben, steht im Verlauf und geht mit Rückgängig", async () => {
    const id = await film();
    expect(await fs.readFile(at(`movies/${FILM}.de.srt`))).toEqual(Buffer.from(SRT));
    expect(asked).toEqual(['id {"tmdb":"387"} de', "download 1"]);
    expect(wishes(id)).toEqual([]);
    expect(refreshed).toBe(1);
    const [op] = listOperations(db, { jobId: id });
    expect(op).toMatchObject({ action: "download", fromPath: "opensubtitles.com/1", toPath: at(`movies/${FILM}.de.srt`) });
    expect(await jobs.undo({ jobId: id })).toMatchObject({ undone: 2, failed: [] });
    expect(await there("movies/Das Boot (1981)")).toBe(false);
    expect(await there("dl/Das.Boot.1981.1080p.BluRay.mkv")).toBe(true);
    expect(getJob(db, id)!.status).toBe("undone");
  });

  it("mit angepassten Zeiten nur, wenn es eingeschaltet ist; der Verlauf sagt, um wie viel", async () => {
    const fixed = Buffer.from("1\n00:00:00,500 --> 00:00:01,000\nneu\n");
    adjust = async () => ({ bytes: fixed, shift: { offsetMs: -2400, scale: 1 } });
    await film();
    expect(await fs.readFile(at(`movies/${FILM}.de.srt`))).toEqual(Buffer.from(SRT));
    setSettings(db, { subtitles: { ...ACCESS, adjust: true } });
    await put("dl/The.Matrix.1999.1080p.mkv");
    const id = await run();
    const [op] = listOperations(db, { jobId: id });
    expect(op).toMatchObject({ action: "download", shift: { offsetMs: -2400, scale: 1 } });
    expect(await fs.readFile(op!.toPath)).toEqual(fixed);
    expect(await jobs.undo({ jobId: id })).toMatchObject({ failed: [] });
    expect(await fs.access(op!.toPath).catch(() => "weg")).toBe("weg");
  });

  it("scheitert das Prüfen der Zeiten, bleibt der Untertitel, wie er kam", async () => {
    setSettings(db, { subtitles: { ...ACCESS, adjust: true } });
    adjust = async () => Promise.reject(new Error("kaputt"));
    await film();
    expect(await fs.readFile(at(`movies/${FILM}.de.srt`))).toEqual(Buffer.from(SRT));
  });

  it("nur den Untertitel zurück: er kommt nicht von selbst wieder", async () => {
    const id = await film();
    const [op] = listOperations(db, { jobId: id });
    await jobs.undo({ operationIds: [op!.id] });
    await later(30 * DAY);
    expect(await there(`movies/${FILM}.de.srt`)).toBe(false);
    expect(await there(`movies/${FILM}.mkv`)).toBe(true);
    expect(allItems(db, id)[0]!.state).toBe("done");
  });

  it("ausgeschaltet, im Test und bei Musik passiert nichts", async () => {
    setSettings(db, { subtitles: { ...ACCESS, enabled: false } });
    await film();
    setSettings(db, { subtitles: ACCESS });
    await put("dl/The.Matrix.1999.1080p.mkv");
    await run({ action: "test" });
    expect(asked).toEqual([]);
  });

  it("erst der Hash der Datei, dann die ID; der beste der passenden", async () => {
    setSettings(db, { subtitles: { ...ACCESS, languages: ["de", "en"] } });
    await put("dl/Das.Boot.1981.1080p.BluRay.mkv", Buffer.alloc(140_000, 1));
    exact = [sub(8, { hash: true, hearingImpaired: true })];
    byId = (_, language) => [sub(3, { language, machine: true }), sub(4, { language })];
    await run();
    expect(asked).toEqual(["hash 16 de,en", "download 8", 'id {"tmdb":"387"} en', "download 4"]);
    expect((await fs.readdir(at("movies/Das Boot (1981)"))).sort()).toEqual([
      "Das Boot (1981).de.sdh.srt",
      "Das Boot (1981).en.srt",
      "Das Boot (1981).mkv",
    ]);
  });

  it("eine Folge über Serie, Staffel und Folge; eine Doppelfolge und eine andere Zählung nur über den Hash", async () => {
    await put("dl/Severance.S02E01.1080p.WEB.mkv");
    await run();
    expect(asked[0]).toBe('id {"tmdb":"95396","season":2,"episode":1} de');
    asked = [];
    await put("dl/Severance.S02E02E03.1080p.WEB.mkv");
    const double = await run();
    expect(asked).toEqual([]);
    expect(wishes(double)).toEqual([["de", "missing", 24 * 60]]);
    await put("dl/Severance.S02E04.1080p.WEB.mkv");
    await run({ order: "dvd" });
    expect(asked).toEqual([]);
  });

  it("ohne Treffer wird nie nach dem Namen gesucht", async () => {
    await put("dl/Das.Boot.1981.mkv");
    const id = await run({ mode: "rules", rules: [], targets: undefined, targetRoot: at("movies") });
    expect(allItems(db, id)[0]!.state).toBe("done");
    expect(asked).toEqual([]);
    expect(why(id)).toMatch(/Titel/);
  });

  it("vorhandene und eingebettete werden nicht geladen", async () => {
    setSettings(db, { subtitles: { ...ACCESS, languages: ["de", "en"] } });
    await put("dl/Das.Boot.1981.1080p.BluRay.ger.srt");
    embedded = [{ language: "eng", forced: false }];
    const id = await film();
    expect(asked).toEqual([]);
    expect(wishes(id)).toEqual([]);
  });
});

describe("für eine Datei der Mediathek auf Wunsch geholt", () => {
  it("wird nicht mehr gesucht und geht mit, wenn das Umbenennen zurückgenommen wird", async () => {
    byId = () => [];
    await put("dl/Das.Boot.1981.mkv", Buffer.alloc(200_000, 1));
    const id = await run();
    expect(jobWishes(db, id)).toHaveLength(1);
    const [item] = allItems(db, id);
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "387", kind: "movie", title: "x", rootFolder: at("movies") });
    const file = upsertLibraryFile(db, { titleId: title.id, path: item!.targetPath!, size: item!.size, jobItemId: item!.id });
    byId = () => [sub(1)];
    expect(await subtitles.fetchNow(file.id, "de")).toEqual({ ok: true, path: at("movies", `${FILM}.de.srt`) });
    expect(jobWishes(db, id)).toEqual([]);
    expect((await jobs.undo({ jobId: id })).failed).toEqual([]);
    expect(await fs.readdir(at("movies"))).toEqual([]);
  });
});

describe("was schiefgeht", () => {
  it("lässt das Umbenennen gelingen", async () => {
    search = () => {
      throw new Error("kaputt");
    };
    const id = await film();
    expect(getJob(db, id)!.status).toBe("done");
    expect(allItems(db, id)[0]).toMatchObject({ state: "done", error: null });
    expect(wishes(id)).toEqual([["de", "failed", null]]);
  });

  it("auch wenn schon das Vormerken scheitert", async () => {
    subtitles.want = () => {
      throw new Error("Datenbank voll");
    };
    const id = await film();
    expect(getJob(db, id)!.status).toBe("done");
    expect(logged.join()).toContain("Subtitles");
  });

  it("gibt es noch keinen, wird nach 1, 3 und 7 Tagen noch einmal gesucht, dann nicht mehr", async () => {
    byId = () => [];
    const id = await film();
    expect(wishes(id)).toEqual([["de", "missing", 24 * 60]]);
    await later(DAY - 1000);
    expect(asked).toHaveLength(1);
    await later(1000);
    expect(asked).toHaveLength(2);
    expect(wishes(id)).toEqual([["de", "missing", 3 * 24 * 60]]);
    await later(3 * DAY);
    expect(wishes(id)).toEqual([["de", "missing", 7 * 24 * 60]]);
    await later(7 * DAY);
    expect(wishes(id)).toEqual([["de", "missing", null]]);
    await later(300 * DAY);
    expect(asked).toHaveLength(4);
    byId = () => [sub(1)];
    subtitles.lookAgain(id);
    await subtitles.idle();
    expect(await there(`movies/${FILM}.de.srt`)).toBe(true);
  });

  it("ist das Tageslimit erreicht, wartet alles bis dahin, auch was neu dazukommt, ohne weiter zu fragen", async () => {
    await put("dl/The.Matrix.1999.1080p.mkv");
    answer = () => ({ bytes: SRT, remaining: 0, resetAt: now + 5 * 3_600_000 });
    const id = await film();
    expect(asked.filter((a) => a.startsWith("download"))).toHaveLength(1);
    expect(wishes(id)).toEqual([["de", "limit", 300]]);
    expect(why(id)).toMatch(/Tageslimit/);
    asked = [];
    await put("dl2/Dune.Part.Two.2024.1080p.mkv");
    const second = await run({}, "dl2");
    expect(wishes(second)).toEqual([["de", "limit", 300]]);
    subtitles.lookAgain(second);
    await later(4 * 3_600_000);
    expect(asked).toEqual([]);
    answer = () => ({ bytes: SRT, remaining: 10 });
    await later(3_600_000);
    expect(asked.filter((a) => a.startsWith("download"))).toHaveLength(2);
    expect([...wishes(id), ...wishes(second)]).toEqual([]);
  });

  it("eine Ablehnung wegen des Limits ohne brauchbare Zeit wird erst nach einer Stunde wieder versucht, nie im Kreis", async () => {
    answer = () => {
      throw new SubtitleError("voll", "limit", now - 5000);
    };
    const id = await film();
    expect(wishes(id)).toEqual([["de", "limit", 60]]);
    for (let i = 0; i < 5; i++) await subtitles.run();
    expect(asked.filter((a) => a.startsWith("download"))).toHaveLength(1);
    answer = () => {
      throw new SubtitleError("voll", "limit", now + 400 * DAY);
    };
    await later(3_600_000);
    expect(wishes(id)).toEqual([["de", "limit", 25 * 60]]);
  });

  it("ein abgelehnter Zugang wird nicht noch einmal versucht, bis er geändert ist", async () => {
    search = () => {
      throw new SubtitleError("Passwort falsch", "access");
    };
    await put("dl/The.Matrix.1999.1080p.mkv");
    const id = await film();
    expect(asked).toHaveLength(1);
    expect(wishes(id)).toEqual([["de", "waiting", null], ["de", "waiting", null]]); // biome-ignore format: short
    await later(9 * DAY);
    expect(asked).toHaveLength(1);
    search = () => {};
    subtitles.accessChanged();
    await subtitles.idle();
    expect(wishes(id)).toEqual([]);
  });

  it("eine Sperre, die vorübergehen kann, wird dreimal nach einer Stunde noch einmal versucht, dann nicht mehr", async () => {
    search = () => {
      throw new SubtitleError("403", "access", undefined, true);
    };
    const id = await film();
    expect(wishes(id)).toEqual([["de", "waiting", 60]]);
    for (let i = 0; i < 3; i++) await later(3_600_000);
    expect(wishes(id)).toEqual([["de", "waiting", null]]);
    await later(9 * DAY);
    expect(asked).toHaveLength(4);
    search = () => {};
    subtitles.lookAgain(id);
    await subtitles.idle();
    expect(wishes(id)).toEqual([]);
  });

  it("antwortet der Dienst nicht, geht es nach einer Stunde von selbst weiter", async () => {
    search = () => {
      throw Object.assign(new Error("nicht erreichbar"), { name: "ProviderError" });
    };
    const id = await film();
    expect(wishes(id)).toEqual([["de", "waiting", 60]]);
    search = () => {};
    await later(3_600_000);
    expect(wishes(id)).toEqual([]);
  });

  it("ein unbrauchbarer Untertitel hält die anderen Filme nicht auf", async () => {
    await put("dl/The.Matrix.1999.1080p.mkv");
    byId = (t) => [sub(Number(t.tmdb))];
    answer = (id) => {
      if (id === 387) throw new SubtitleError("kein Untertitel", "file");
      return { bytes: SRT };
    };
    const id = await film();
    expect(wishes(id)).toEqual([["de", "failed", null]]);
    expect(await there("movies/The Matrix (1999)/The Matrix (1999).de.srt")).toBe(true);
  });

  it("zwischen Suche und Ablage aufgetaucht: die Datei des Nutzers bleibt", async () => {
    answer = () => {
      require("node:fs").writeFileSync(at(`movies/${FILM}.de.srt`), "meiner");
      return { bytes: SRT };
    };
    const id = await film();
    expect(await fs.readFile(at(`movies/${FILM}.de.srt`), "utf8")).toBe("meiner");
    expect(wishes(id)).toEqual([]);
    expect(listOperations(db, { jobId: id })).toHaveLength(1);
  });

  it("ist der Film inzwischen weitergezogen, kommt der Untertitel zu ihm; ist er zurückgenommen, gar nicht", async () => {
    byId = () => [];
    const first = await film();
    byId = () => [sub(1)];
    await run({ template: { movie: "{n}" } }, "movies/Das Boot (1981)");
    expect(await there("movies/Das Boot.de.srt")).toBe(true);
    expect(await fs.readdir(at("movies/Das Boot (1981)"))).toEqual([]);
    await later(DAY);
    expect(wishes(first)).toEqual([]);
    await jobs.undo({ since: new Date(0) });
    asked = [];
    await later(DAY);
    expect(asked).toEqual([]);
  });

  it("was nicht in den Verlauf kommt, bleibt nicht liegen", async () => {
    db.$client.exec("CREATE TRIGGER full BEFORE INSERT ON operations WHEN new.action = 'download' BEGIN SELECT RAISE(ABORT, 'voll'); END");
    const id = await film();
    expect(await fs.readdir(at("movies/Das Boot (1981)"))).toEqual(["Das Boot (1981).mkv"]);
    expect(wishes(id)).toEqual([["de", "failed", null]]);
  });

  it("außerhalb der erlaubten Ordner wird nichts geladen und nichts geschrieben", async () => {
    byId = () => [];
    const id = await film();
    asked = [];
    byId = () => [sub(1)];
    setSettings(db, { folders: [{ path: at("series"), name: "series", kind: "series" }] });
    await later(DAY);
    expect(asked).toEqual([]);
    expect(wishes(id)).toEqual([["de", "failed", null]]);
  });

  it("abgelegt wird erst, wenn nichts anderes Dateien ändert", async () => {
    let free = () => {};
    const busy = new Promise<void>((resolve) => {
      free = resolve;
    });
    byId = () => [];
    await film();
    byId = () => [sub(1)];
    void jobs.inFileQueue(() => busy);
    const look = later(DAY);
    await expect.poll(() => asked.at(-1)).toBe("download 1");
    await new Promise((r) => setTimeout(r, 50));
    expect(await there(`movies/${FILM}.de.srt`)).toBe(false);
    free();
    await look;
    expect(await there(`movies/${FILM}.de.srt`)).toBe(true);
  });

  it("ein gelöschter Film legt keinen Ordner an", async () => {
    byId = () => [];
    const id = await film();
    byId = () => [sub(1)];
    await fs.rm(at("movies/Das Boot (1981)"), { recursive: true });
    await later(DAY);
    expect(asked).toHaveLength(1);
    expect(wishes(id)).toEqual([["de", "failed", 3 * 24 * 60]]);
    expect(await there("movies/Das Boot (1981)")).toBe(false);
  });

  it("eine abgewählte Sprache wird nicht mehr gesucht", async () => {
    byId = () => [];
    const id = await film();
    setSettings(db, { subtitles: { ...ACCESS, languages: ["en"] } });
    await later(DAY);
    expect(wishes(id)).toEqual([]);
    expect(asked).toHaveLength(1);
  });

  it("die IDs einer anderen Quelle werden nachgefragt, sonst zählt nur der Hash", async () => {
    byId = () => [];
    const id = await film();
    const item = allItems(db, id)[0]!;
    const other = (best: object) =>
      updateItem(db, item.id, { matchJson: { ...item.matchJson!, best: { ...item.matchJson!.best!, ...best } } });
    asked = [];
    other({ provider: "tvdb", id: "99", ids: { imdb: "tt0082096" } });
    await later(DAY);
    expect(asked).toEqual(['id {"imdb":"tt0082096"} de']);
    asked = [];
    // The demo source knows neither this ID nor others for it
    other({ provider: "tvdb", id: "99", ids: undefined });
    await later(3 * DAY);
    expect(asked).toEqual([]);
  });
});

const HOUR = 3_600_000;
const NEW = new TextEncoder().encode("1\n00:00:09,000 --> 00:00:10,000\nNeu\n");
const downloads = () => asked.filter((a) => a.startsWith("download"));
const passing = (message = "HTTP 503") => new SubtitleError(message, "file", undefined, true);

describe("ein anderer Film oder eine andere Fassung", () => {
  it.each(["Das.Boot.1981.CD1.1080p.mkv", "Das.Boot.1981.Trailer.mkv", "Das.Boot.1981.Directors.Cut.1080p.mkv"])(
    "%s bekommt nicht den Untertitel des ganzen Films, nur einen mit seinem Hash",
    async (name) => {
      await put(`dl/${name}`, Buffer.alloc(140_000, 1));
      const id = await run();
      expect(asked).toEqual(["hash 16 de"]);
      expect(why(id)).toMatch(/genau diese Datei/);
      exact = [sub(8, { hash: true })];
      await later(DAY);
      expect(wishes(id)).toEqual([]);
    },
  );

  it("die Suche mit dem Hash weiß, welcher Titel es ist", async () => {
    await put("dl/Das.Boot.1981.1080p.BluRay.mkv", Buffer.alloc(140_000, 1));
    await run();
    expect(known).toMatchObject({ tmdb: "387" });
    await put("dl/Severance.S02E02E03.1080p.WEB.mkv", Buffer.alloc(140_000, 1));
    await run();
    expect(known).toMatchObject({ tmdb: "95396", series: true });
  });

  it("Folgennummern von TheTVDB gehen nie mit einer ID von TMDB zusammen hinaus", async () => {
    byId = () => [];
    await put("dl/Severance.S02E01.1080p.WEB.mkv");
    const id = await run();
    const item = allItems(db, id)[0]!;
    const best = { ...item.matchJson!.best!, provider: "tvdb", id: "371980", ids: { tmdb: "95396" } };
    updateItem(db, item.id, { matchJson: { ...item.matchJson!, best } });
    asked = [];
    await later(DAY);
    expect(asked).toEqual([]);
    expect(why(id)).toMatch(/Folge/);
  });
});

describe("ein Untertitel, der nicht zu haben ist", () => {
  const two = async () => {
    await put("dl/The.Matrix.1999.1080p.mkv");
    byId = (t) => [sub(Number(t.tmdb))];
    return film();
  };

  it("macht dem nächstbesten Platz, höchstens drei am Stück", async () => {
    byId = () => [1, 2, 3, 4].map((id) => sub(id, { downloads: 10 - id }));
    answer = (id) => {
      if (id < 3) throw new SubtitleError("kein Untertitel", "file");
      return { bytes: SRT };
    };
    await film();
    expect(downloads()).toEqual(["download 1", "download 2", "download 3"]);
    expect(await there(`movies/${FILM}.de.srt`)).toBe(true);
    asked = [];
    answer = () => {
      throw new SubtitleError("kein Untertitel", "file");
    };
    await put("dl2/The.Matrix.1999.1080p.mkv");
    expect(wishes(await run({}, "dl2"))).toEqual([["de", "failed", null]]);
    expect(downloads()).toHaveLength(3);
  });

  it("sind die für genau diese Datei kaputt, kommt einer des Titels", async () => {
    await put("dl/Das.Boot.1981.1080p.BluRay.mkv", Buffer.alloc(140_000, 1));
    exact = [sub(8, { hash: true })];
    byId = () => [sub(8), sub(1)];
    answer = (id) => {
      if (id === 8) throw new SubtitleError("kein Untertitel", "file");
      return { bytes: SRT };
    };
    await run();
    expect(downloads()).toEqual(["download 8", "download 1"]);
    expect(await there(`movies/${FILM}.de.srt`)).toBe(true);
  });

  it("hält die andere Sprache desselben Films nicht auf", async () => {
    setSettings(db, { subtitles: { ...ACCESS, languages: ["de", "en"] } });
    byId = (_, language) => [sub(language === "de" ? 1 : 2, { language })];
    answer = (id) => {
      if (id === 1) throw new SubtitleError("kein Untertitel", "file");
      return { bytes: SRT };
    };
    expect(wishes(await film())).toEqual([["de", "failed", null]]);
    expect(await there(`movies/${FILM}.en.srt`)).toBe(true);
  });

  it("ein Link, der gerade nicht antwortet, kostet einen Download am Tag, und die anderen kommen dran", async () => {
    answer = (id) => {
      if (id === 387) throw passing();
      return { bytes: SRT };
    };
    const id = await two();
    expect(wishes(id)).toEqual([["de", "failed", 24 * 60]]);
    expect(await there("movies/The Matrix (1999)/The Matrix (1999).de.srt")).toBe(true);
    for (let i = 0; i < 20; i++) await later(HOUR);
    expect(downloads()).toHaveLength(2);
    answer = () => ({ bytes: SRT });
    await later(4 * HOUR);
    expect(wishes(id)).toEqual([]);
  });

  it("antworten zwei Links hintereinander nicht, liegt es am Dienst: der Rest wartet eine Stunde", async () => {
    await put("dl/Dune.Part.Two.2024.1080p.mkv");
    answer = () => {
      throw passing();
    };
    const id = await two();
    expect(downloads()).toHaveLength(2);
    expect(
      wishes(id)
        .map((w) => w[1])
        .sort(),
    ).toEqual(["failed", "failed", "waiting"]);
  });

  it("kommt dazwischen einer an, ist es nicht der Dienst; und an der Stelle eines solchen wird kein anderer geladen", async () => {
    await put("dl/Dune.Part.Two.2024.1080p.mkv");
    await put("dl/Severance.S02E01.1080p.WEB.mkv");
    const order: number[] = [];
    byId = (t) => {
      const id = Number(t.tmdb);
      order.push(id);
      return [sub(id, { downloads: 9 }), sub(id * 10)];
    };
    answer = (id) => {
      if (id !== order[1]) throw passing();
      return { bytes: SRT };
    };
    await put("dl/The.Matrix.1999.1080p.mkv");
    const id = await film();
    expect(downloads()).toEqual(order.map((n) => `download ${n}`));
    expect(wishes(id).map((w) => w[1])).toEqual(["failed", "failed", "failed"]);
    expect(downloads()).toHaveLength(4);
  });

  it("ein Titel, auf den der Dienst nie antwortet, kommt nach der Pause zuletzt dran", async () => {
    let asking = 0;
    byId = (t) => {
      asking++;
      if (t.tmdb === "387") throw new SubtitleError("HTTP 500", "service");
      return [sub(1)];
    };
    await put("dl/The.Matrix.1999.1080p.mkv");
    const id = await film();
    for (let i = 0; i < 3; i++) await later(HOUR);
    expect(await there("movies/The Matrix (1999)/The Matrix (1999).de.srt")).toBe(true);
    expect(wishes(id)).toEqual([["de", "failed", 70 * 60]]);
    expect(asking).toBeLessThanOrEqual(5);
  });
});

describe("Rückgängig, wenn der Untertitel nicht mehr ist, wie er kam", () => {
  const back = async (id: number) => {
    expect(await there("dl/Das.Boot.1981.1080p.BluRay.mkv")).toBe(true);
    expect(allItems(db, id)[0]!.state).toBe("undone");
    expect(getJob(db, id)!.status).toBe("undone");
  };

  it("gelöscht: der Film ist trotzdem zurück und kann wieder umbenannt werden", async () => {
    const id = await film();
    await fs.rm(at(`movies/${FILM}.de.srt`));
    expect(await jobs.undo({ jobId: id })).toMatchObject({ undone: 2, failed: [] });
    await back(id);
    await jobs.executeNow(id, {});
    expect(allItems(db, id)[0]!.state).toBe("undone");
    await run();
    expect(await there(`movies/${FILM}.mkv`)).toBe(true);
  });

  it("ist der Film selbst gelöscht, gilt er nicht als zurück, und der Untertitel bleibt, solange er nicht geht", async () => {
    const id = await film();
    await fs.rm(at(`movies/${FILM}.mkv`));
    await jobs.undo({ jobId: id });
    expect(allItems(db, id)[0]!.state).toBe("done");
    expect(getJob(db, id)!.status).toBe("done");
    expect(listOperations(db, { jobId: id })).toHaveLength(2);
  });

  it("bearbeitet: ebenso, und er bleibt liegen", async () => {
    const id = await film();
    await fs.writeFile(at(`movies/${FILM}.de.srt`), "bearbeitet");
    expect((await jobs.undo({ jobId: id })).failed).toHaveLength(1);
    await back(id);
    expect(await fs.readFile(at(`movies/${FILM}.de.srt`), "utf8")).toBe("bearbeitet");
  });

  it("ein mitgebrachter Untertitel, den der Nutzer gelöscht hat, hält den Film auch nicht fest", async () => {
    await put("dl/Das.Boot.1981.1080p.BluRay.de.srt");
    const id = await film();
    await fs.rm(at(`movies/${FILM}.de.srt`));
    await jobs.undo({ jobId: id });
    await back(id);
    expect(listOperations(db, { jobId: id })).toEqual([]);
  });

  it("ein mitgebrachter, der noch da ist und nicht zurück kann, schon", async () => {
    await put("dl/Das.Boot.1981.1080p.BluRay.de.srt");
    const id = await film();
    await fs.writeFile(at(`movies/${FILM}.de.srt`), "bearbeitet, viel länger");
    await jobs.undo({ jobId: id });
    expect(allItems(db, id)[0]!.state).toBe("done");
    expect(getJob(db, id)!.status).toBe("done");
  });

  it("geht nur ein späterer Umzug zurück, bleibt der Untertitel nicht allein liegen und kommt am alten Ort wieder", async () => {
    byId = () => [];
    await film();
    byId = () => [sub(1)];
    setSettings(db, { subtitles: { ...ACCESS, enabled: false } });
    const second = await run({ template: { movie: "{n}" } }, "movies/Das Boot (1981)");
    setSettings(db, { subtitles: ACCESS });
    await later(DAY);
    expect(await there("movies/Das Boot.de.srt")).toBe(true);
    await jobs.undo({ jobId: second });
    await subtitles.idle();
    expect((await fs.readdir(at("movies"), { recursive: true })).sort()).toEqual(["Das Boot (1981)", `${FILM}.de.srt`, `${FILM}.mkv`]);
  });
});

describe("ein besseres Video ersetzt das alte", () => {
  const replace = async () => {
    await put("dl/Das.Boot.1981.720p.WEB.mkv", Buffer.alloc(140_000, 1));
    exact = [sub(8, { hash: true })];
    const first = await run();
    exact = [sub(9, { hash: true })];
    answer = () => ({ bytes: NEW });
    await put("dl/Das.Boot.1981.2160p.BluRay.mkv", Buffer.alloc(150_000, 2));
    return { first, better: () => run({ conflictPolicy: "keep-better" }) };
  };
  const text = () => fs.readFile(at(`movies/${FILM}.de.srt`), "utf8");

  it("der dafür geladene Untertitel geht mit ins Backup, ein neuer kommt, und Rückgängig stellt alles wieder her", async () => {
    const { first, better } = await replace();
    const second = await better();
    expect((await fs.stat(at(`movies/${FILM}.mkv`))).size).toBe(150_000);
    expect(await text()).toContain("Neu");
    expect((await fs.readdir(at("movies/Das Boot (1981)"))).filter((f) => f.includes(".namarr-bak-"))).toHaveLength(2);
    expect(await listBackups(db)).toMatchObject([{ size: 140_000 + SRT.length, replaced: true }]);
    expect(await jobs.undo({ jobId: second })).toMatchObject({ failed: [] });
    expect(await text()).toContain("Hallo");
    expect(await fs.readdir(at("movies/Das Boot (1981)"))).toHaveLength(2);
    expect(await jobs.undo({ jobId: first })).toMatchObject({ failed: [] });
    expect(await fs.readdir(at("movies"))).toEqual([]);
  });

  it("den alten Job zurücknehmen, während das neue dort liegt, lässt dessen Untertitel in Ruhe", async () => {
    const { first, better } = await replace();
    await better();
    asked = [];
    await jobs.undo({ jobId: first });
    await subtitles.idle();
    expect(await text()).toContain("Neu");
    expect(asked).toEqual([]);
  });

  it("beim Löschen der Backups geht er mit", async () => {
    const { better } = await replace();
    await better();
    expect(await deleteBackups(db, { olderThanDays: 0 }, Date.now() + DAY)).toMatchObject({ deleted: 1, bytes: 140_000 + SRT.length });
    expect((await fs.readdir(at("movies/Das Boot (1981)"))).sort()).toEqual(["Das Boot (1981).de.srt", "Das Boot (1981).mkv"]);
    expect(listOperations(db, {}).some((o) => o.along)).toBe(false);
  });

  it("ein bearbeiteter oder eigener bleibt", async () => {
    const { better } = await replace();
    await fs.writeFile(at(`movies/${FILM}.de.srt`), "bearbeitet");
    await put(`movies/${FILM}.en.srt`, "eigener");
    asked = [];
    await better();
    expect(asked).toEqual([]);
    expect(await text()).toBe("bearbeitet");
    expect(await there(`movies/${FILM}.en.srt`)).toBe(true);
  });

  it("was für das alte noch gesucht wurde, sucht niemand mehr", async () => {
    byId = () => [];
    const old = await film();
    await put("dl/Das.Boot.1981.2160p.BluRay.mkv", "ein viel größerer Film als der erste");
    const second = await run({ conflictPolicy: "overwrite" });
    asked = [];
    await later(DAY);
    expect(asked).toHaveLength(1);
    expect([wishes(old), wishes(second).length]).toEqual([[], 1]);
  });
});

describe("mittendrin", () => {
  it("wird der Film gelöscht, während geladen wird, bleibt kein Untertitel allein zurück", async () => {
    byId = () => [];
    const id = await film();
    await put("movies/Das Boot (1981)/poster.jpg");
    byId = () => [sub(1)];
    answer = () => {
      require("node:fs").rmSync(at(`movies/${FILM}.mkv`));
      return { bytes: SRT };
    };
    await later(DAY);
    expect(await fs.readdir(at("movies/Das Boot (1981)"))).toEqual(["poster.jpg"]);
    expect(wishes(id)).toEqual([["de", "failed", 3 * 24 * 60]]);
  });

  it("wird er zurückgenommen, während geladen wird, kommt keiner an", async () => {
    byId = () => [];
    const id = await film();
    byId = () => [sub(1)];
    let undo: Promise<unknown> = Promise.resolve();
    answer = () => {
      undo = jobs.undo({ jobId: id });
      return { bytes: SRT };
    };
    await later(DAY);
    await undo;
    expect(await fs.readdir(at("movies"))).toEqual([]);
  });

  /** What a crash between the file and the history leaves behind. */
  const crashed = async () => {
    byId = () => [];
    const id = await film();
    const to = at(`movies/${FILM}.de.srt`);
    const digest = new Bun.CryptoHasher("sha256").update(SRT).digest("hex");
    await fs.writeFile(to, SRT);
    updateWishes(db, allItems(db, id)[0]!.id, ["de"], { saving: { from: "opensubtitles.com/1", to, digest } });
    asked = [];
    return id;
  };

  it("nach einem Absturz vor dem Verlauf wird nachgetragen statt neu geladen, und Rückgängig nimmt ihn mit", async () => {
    const id = await crashed();
    await subtitles.run();
    expect(asked).toEqual([]);
    expect(wishes(id)).toEqual([]);
    expect(await jobs.undo({ jobId: id })).toMatchObject({ undone: 2, failed: [] });
    expect(await fs.readdir(at("movies"))).toEqual([]);
  });

  it("ging der Film nach dem Absturz schon zurück, geht der Untertitel auch; ein anderer unter dem Namen bleibt", async () => {
    const id = await crashed();
    await jobs.undo({ jobId: id });
    await subtitles.run();
    expect(await there(`movies/${FILM}.de.srt`)).toBe(false);
    await crashed();
    await fs.writeFile(at(`movies/${FILM}.de.srt`), "meiner");
    await subtitles.run();
    expect(await fs.readFile(at(`movies/${FILM}.de.srt`), "utf8")).toBe("meiner");
    expect(listOperations(db, {}).some((o) => o.action === "download")).toBe(false);
  });

  it("ein Wunsch, während die Medienserver benachrichtigt werden, geht nicht verloren", async () => {
    let free = () => {};
    refresh = () =>
      new Promise((resolve) => {
        free = resolve;
      });
    await put("dl/Das.Boot.1981.1080p.BluRay.mkv");
    const first = run();
    await expect.poll(() => there(`movies/${FILM}.de.srt`)).toBe(true);
    await new Promise((r) => setTimeout(r, 50));
    await put("dl2/The.Matrix.1999.1080p.mkv");
    const job = await jobs.create({ paths: [at("dl2")], config: getJob(db, 1)!.config });
    await jobs.idle();
    for (const i of allItems(db, job.id)) await jobs.approve([i.id]).catch(() => {});
    await jobs.executeNow(job.id, {});
    refresh = async () => {};
    free();
    await first;
    expect(await there("movies/The Matrix (1999)/The Matrix (1999).de.srt")).toBe(true);
  });

  it("20 000 Videos vorzumerken hält den Server nicht auf", { timeout: 60_000 }, async () => {
    const id = await film();
    db.$client.exec(
      `WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i+1 FROM n WHERE i < 20000) INSERT INTO job_items (job_id, source_path, size, state, target_path) SELECT ${id}, '/x/'||i||'.mkv', 1, 'done', '${tmp}/movies/'||i||'.mkv' FROM n`,
    );
    const ids = allItems(db, id).map((i) => i.id);
    setSettings(db, { subtitles: { ...ACCESS, languages: ["de", "en"] } });
    subtitles.run = async () => {};
    const start = performance.now();
    subtitles.want(ids);
    expect(performance.now() - start).toBeLessThan(1000);
    expect(jobWishes(db, id)).toHaveLength(2 * ids.length);
  });
});

it("ist der Name des Videos zu lang für einen Untertitel, steht das da, bevor ein Download verbraucht ist", async () => {
  await put("dl/Das.Boot.1981.1080p.BluRay.mkv");
  const id = await run({ template: { movie: `{n} ${"ü".repeat(118)}` } });
  expect(allItems(db, id)[0]!.state).toBe("done");
  expect(asked).toEqual([]);
  expect(why(id)).toMatch(/zu lang/);
});

const read = (p: string) => fs.readFile(at(p), "utf8").catch(() => "-");
const V = `movies/${FILM}.mkv`;
const S = `movies/${FILM}.de.srt`;
const NAMES = ["Das.Boot.1981.720p.WEB.mkv", "Das.Boot.1981.1080p.BluRay.mkv", "Das.Boot.1981.2160p.BluRay.mkv"];
/** Version n of the film, each with its own subtitle `sn`, or none. */
const version = async (n: number, has = true) => {
  byId = () => (has ? [sub(n)] : []);
  answer = (id) => ({ bytes: new TextEncoder().encode(`1\n00:00:01,000 --> 00:00:02,000\ns${id}\n`), remaining: 10 });
  await put(`dl${n}/${NAMES[n - 1]}`, `video ${n}${"x".repeat(n * 10)}`);
  return run({ conflictPolicy: n > 1 ? "keep-better" : "skip" }, `dl${n}`);
};
const library = async () => (await fs.readdir(at("movies"), { recursive: true })).filter((f) => /\.(mkv|srt)/.test(f)).sort();

describe("mehrere Läufe nacheinander", () => {
  it("zweimal ersetzt, das neueste zuerst zurück: jedes Video bekommt seinen eigenen Untertitel wieder", async () => {
    const [a, b, c] = [await version(1), await version(2), await version(3)];
    expect([await read(V), await read(S)].join()).toMatch(/video 3[\s\S]*s3/);
    await jobs.undo({ jobId: c });
    expect([await read(V), await read(S)].join()).toMatch(/video 2[\s\S]*s2/);
    await jobs.undo({ jobId: b });
    expect([await read(V), await read(S)].join()).toMatch(/video 1[\s\S]*s1/);
    await jobs.undo({ jobId: a });
    expect(await library()).toEqual([]);
  });
  it("in der falschen Reihenfolge wird es abgelehnt, und nichts geht verloren", async () => {
    const [a, b, c] = [await version(1), await version(2), await version(3)];
    for (const id of [a, b]) await jobs.undo({ jobId: id });
    expect([await read(V), await read(S)].join()).toMatch(/video 3[\s\S]*s3/);
    for (const id of [c, b, a]) await jobs.undo({ jobId: id });
    expect(await library()).toEqual([]);
  });
  it("ebenso, solange das neueste noch keinen Untertitel hat", async () => {
    const [a, b, c] = [await version(1), await version(2), await version(3, false)];
    await jobs.undo({ jobId: b }); // refused: video 3 lies there
    await jobs.undo({ jobId: c });
    expect([await read(V), await read(S)].join()).toMatch(/video 2[\s\S]*s2/);
    await jobs.undo({ jobId: b });
    expect([await read(V), await read(S)].join()).toMatch(/video 1[\s\S]*s1/);
    await jobs.undo({ jobId: a });
    expect(await library()).toEqual([]);
  });
  it("legt der Nutzer inzwischen einen eigenen hin, bleibt der beim Rückgängigmachen", async () => {
    await version(1);
    const b = await version(2, false);
    await fs.writeFile(at(S), "mine");
    await jobs.undo({ jobId: b });
    expect(await read(V)).toContain("video 1");
    expect(await read(S)).toBe("mine");
  });
  it("und der Untertitel im Backup bleibt dann nicht ohne Besitzer liegen", async () => {
    await version(1);
    const b = await version(2, false);
    await fs.writeFile(at(S), "mine");
    await jobs.undo({ jobId: b });
    const listed = (await listBackups(db)).flatMap((x) => [x.path, ...x.along]).length;
    expect((await library()).filter((f) => f.includes("namarr-bak")).length).toBe(listed);
  });
  it("Aufräumen löscht nur, was zum Backup gehört, und Rückgängig verliert danach nichts", async () => {
    await version(1);
    const b = await version(2);
    await fs.writeFile(at(`movies/${FILM}.en.srt`), "mine");
    await jobs.deleteBackups({ olderThanDays: 0 });
    expect(await library()).toEqual([`${FILM}.de.srt`, `${FILM}.en.srt`, `${FILM}.mkv`]);
    await jobs.undo({ jobId: b });
    expect(await library()).toEqual([`${FILM}.en.srt`]);
    expect(await there(`dl2/${NAMES[1]}`)).toBe(true);
  });
  it("kann das Video nicht zurück, bleibt sein Untertitel", async () => {
    const a = await version(1);
    await put(`dl1/${NAMES[0]}`, "a new download");
    const r = await jobs.undo({ jobId: a });
    await subtitles.idle();
    for (let i = 0; i < 12; i++) await later(DAY);
    expect(r.failed.length).toBe(1);
    expect(await there(V)).toBe(true);
    expect(await there(S)).toBe(true);
  });
  const OTHER = { template: { movie: "{n}/{n}", episode: "{n}" } };
  it("geht ein späterer Umzug zurück, zieht auch der Untertitel mit, den erst dieser Lauf geholt hat", async () => {
    await version(1, false);
    byId = () => [sub(1)];
    const b = await run(OTHER, "movies");
    expect(await there("movies/Das Boot/Das Boot.de.srt")).toBe(true);
    await later(DAY); // the wish of the first job sees that one and ends
    await jobs.undo({ jobId: b });
    for (let i = 0; i < 12; i++) await later(DAY);
    expect(await there(V)).toBe(true);
    expect(await there(S)).toBe(true);
  });
  it("angepasste Zeiten ziehen mit zurück und lassen sich danach noch zurücknehmen", async () => {
    await version(1, false);
    byId = () => [sub(1)];
    const b = await run(OTHER, "movies");
    await retimeFile(at("movies/Das Boot/Das Boot.de.srt"), "1\n00:00:02,000 --> 00:00:03,000\nHallo\n");
    await jobs.undo({ jobId: b });
    expect(await read(S)).toContain("00:00:02,000 --> 00:00:03,000");
    const retimed = listOperations(db, {}).find((o) => o.action === "retime")!;
    expect((await jobs.undo({ operationIds: [retimed.id] })).failed).toEqual([]);
    expect(await read(S)).toBe("1\n00:00:01,000 --> 00:00:02,000\ns1\n");
  });
  it("angepasst, Sicherung aufgeräumt: das Umbenennen lässt sich noch zurücknehmen", async () => {
    await put("dl1/Das.Boot.1981.720p.WEB.de.srt", "mine");
    const a = await version(1);
    await retimeFile(at(S), `1\n00:00:02,000 --> 00:00:03,000\n${"Hallo ".repeat(300)}\n`);
    const [backup] = await listBackups(db);
    expect(await deleteBackups(db, { operationIds: [backup!.operationId] })).toMatchObject({ deleted: 1 });
    const r = await jobs.undo({ jobId: a });
    expect(r.failed).toEqual([]);
    expect(await library()).toEqual([]);
  });
  const LONG = `1\n00:00:02,000 --> 00:00:03,000\nHallo, etwas laenger als vorher\n`;
  /** A file namarr moved there, in the history. */
  const movedTo = async (from: string, to: string) => {
    await fs.rename(at(from), at(to));
    const st = await fs.stat(at(to));
    return insertOperation(db, { action: "move", fromPath: at(from), toPath: at(to), size: st.size, inode: st.ino, mtime: Math.floor(st.mtimeMs), createdDirs: [], executedAt: new Date() }); // biome-ignore format: short
  };
  it("ein früheres Umbenennen zurück: eine andere Datei, die jetzt so heißt, bleibt, wo sie ist (ohne Sicherung)", async () => {
    await put("a.srt", "first");
    await put(S, "");
    const first = await movedTo("a.srt", S);
    await movedTo(S, "movies/elsewhere.srt");
    await put("b.srt", "second");
    await movedTo("b.srt", S);
    await retimeFile(at(S), LONG);
    await deleteBackups(db, { olderThanDays: 0 }, Date.now() + 1000);
    await jobs.undo({ operationIds: [first.id] });
    expect(await read(S)).toBe(LONG);
    expect(await there("a.srt")).toBe(false);
  });
  it("ein früheres Umbenennen zurück: eine andere Datei, die jetzt so heißt, behält ihre angepassten Zeiten", async () => {
    await put("a.srt", "first");
    await put(S, "");
    const first = await movedTo("a.srt", S);
    await movedTo(S, "movies/elsewhere.srt");
    await put("b.srt", "second");
    await movedTo("b.srt", S);
    await retimeFile(at(S), LONG);
    await jobs.undo({ operationIds: [first.id] });
    expect(await read(S)).toBe(LONG);
  });
  it("einen früheren Download zurück: ein später geladener, angepasster ohne Sicherung wird nicht gelöscht", async () => {
    const id = await version(1);
    const [first] = listOperations(db, { jobId: id }).filter((o) => o.action === "download");
    await fs.rm(at(S));
    await put("b.srt", "mine");
    await movedTo("b.srt", S);
    await retimeFile(at(S), LONG);
    await deleteBackups(db, { olderThanDays: 0 }, Date.now() + 1000);
    await jobs.undo({ operationIds: [first!.id] });
    expect(await read(S)).toBe(LONG);
  });
  it("den geladenen Untertitel durch einen eigenen ersetzt, angepasst, Sicherung aufgeräumt: das Umbenennen zurück löscht ihn nicht", async () => {
    const a = await version(1);
    // The user's own file, put there by hand
    await fs.rm(at(S));
    await put(S, "my own subtitle");
    await retimeFile(at(S), LONG);
    await deleteBackups(db, { olderThanDays: 0 }, Date.now() + 1000);
    const result = await jobs.undo({ jobId: a });
    const left = await Promise.all((await fs.readdir(tmp, { recursive: true })).filter((f) => f.endsWith(".srt")).map((f) => read(f)));
    expect(left, JSON.stringify(result)).toEqual([LONG]);
  });
  it("zurückgenommen und noch einmal umbenannt: einmal da, und wieder zurückzunehmen", async () => {
    const a = await version(1);
    await fs.writeFile(at(S), "edited");
    await jobs.undo({ jobId: a });
    expect(allItems(db, a)[0]!.state).toBe("undone");
    await jobs.approve([allItems(db, a)[0]!.id]);
    await jobs.executeNow(a, {});
    await jobs.idle();
    await subtitles.idle();
    expect([await read(V), await read(S), await there(`dl1/${NAMES[0]}`)].join()).toMatch(/video 1x*,edited,false/);
    await jobs.undo({ jobId: a });
    expect([await there(`dl1/${NAMES[0]}`), await there(V), await read(S)]).toEqual([true, false, "edited"]);
  });
  it("antwortet der Dienst für einen Titel nie, fragt irgendwann niemand mehr", async () => {
    search = () => {
      throw new SubtitleError("503", "service");
    };
    await version(1);
    asked = [];
    for (let h = 0; h < 24 * 30; h++) await later(HOUR + 1000);
    expect(asked.length).toBeLessThan(100);
  });
  it("„noch einmal suchen“ fragt nicht, solange das Limit gilt", async () => {
    byId = () => [sub(1)];
    answer = () => {
      throw new SubtitleError("quota", "limit", now + 5 * HOUR);
    };
    await put(`dl/${NAMES[0]}`);
    const a = await run();
    asked = [];
    subtitles.lookAgain(a);
    await subtitles.idle();
    expect(asked).toEqual([]);
  });
  it("nach dem letzten Download des Tages wartet auch der nächste Film, ohne zu fragen", async () => {
    answer = () => ({ bytes: SRT, remaining: 0, resetAt: now + 5 * HOUR });
    await put(`dl/${NAMES[0]}`);
    await run();
    asked = [];
    await put("dlm/The.Matrix.1999.1080p.mkv");
    await run({}, "dlm");
    expect(asked).toEqual([]);
  });
  it("eine Pause gilt auch nach einem Neustart", async () => {
    answer = () => {
      throw new SubtitleError("quota", "limit", now + 5 * HOUR);
    };
    await put(`dl/${NAMES[0]}`);
    await run();
    asked = [];
    const again = new SubtitleService({ ...(subtitles as unknown as { deps: SubtitleDeps }).deps });
    await again.run();
    expect(asked).toEqual([]);
  });
  it("ausgeschaltet zieht der Untertitel ebenso mit zurück", async () => {
    await version(1, false);
    byId = () => [sub(1)];
    const b = await run(OTHER, "movies");
    // as if the wish of the first job had brought it
    db.$client.exec("update operations set job_item_id = 1, job_id = 1 where action = 'download'");
    setSettings(db, { subtitles: { ...ACCESS, enabled: false } });
    await jobs.undo({ jobId: b });
    await subtitles.idle();
    expect(await there(V)).toBe(true);
    expect((await library()).filter((f) => f.endsWith(".srt")).length).toBe(1);
  });
  it("ein eigener Untertitel, der nur weitergezogen ist, gilt nicht als gelöscht", async () => {
    await put("dl1/Das.Boot.1981.720p.WEB.de.srt", "mine");
    const a = await version(1);
    const b = await run(OTHER, "movies");
    const ops = listOperations(db, { jobId: b });
    const video = ops.find((o) => o.toPath.endsWith(".mkv"))!;
    await jobs.undo({ jobId: b, operationIds: [video.id] });
    expect(await library()).toEqual(["Das Boot/Das Boot.de.srt", `${FILM}.mkv`].sort());
    await jobs.undo({ jobId: a });
    await jobs.undo({ jobId: b });
    await jobs.undo({ jobId: a });
    expect(await library()).toEqual([]);
    expect(await read("dl1/Das.Boot.1981.720p.WEB.de.srt")).toBe("mine");
  });
  it("ein Titel ohne Antwort hält einen neuen Film nicht auf", async () => {
    byId = (t) => {
      if (t.tmdb === "387") throw new SubtitleError("503", "service");
      return [sub(1)];
    };
    await put(`dl/${NAMES[0]}`);
    await run();
    for (let h = 0; h < 48; h++) await later(HOUR + 1000);
    await put("dlm/The.Matrix.1999.1080p.mkv");
    await run({}, "dlm");
    expect((await library()).filter((f) => f.endsWith(".srt")).length).toBe(1);
  });
});

it("ein Untertitel für sich allein, der gerade im Backup liegt oder weitergezogen ist, gilt nicht als gelöscht", async () => {
  const first = await version(1);
  const [download] = listOperations(db, { jobId: first });
  await version(2, false);
  expect(await jobs.undo({ operationIds: [download!.id] })).toMatchObject({ undone: 0, failed: [{ id: download!.id }] });
  expect(listOperations(db, { jobId: first })).toHaveLength(2);
});

it("mitgezogen gehört er zum früheren Lauf: der nimmt ihn mit zurück, ohne neuen Download", async () => {
  const first = await version(1, false);
  byId = () => [sub(1)];
  const second = await run({ template: { movie: "{n}/{n}", episode: "{n}" } }, "movies");
  asked = [];
  expect(await jobs.undo({ jobId: second })).toMatchObject({ failed: [] });
  expect(await library()).toEqual([`${FILM}.de.srt`, `${FILM}.mkv`]);
  expect(asked).toEqual([]);
  expect(listOperations(db, { jobId: first }).map((o) => o.action)).toEqual(["download", "move"]);
  expect(getJob(db, second)!.status).toBe("undone");
  expect(await jobs.undo({ jobId: first })).toMatchObject({ undone: 2, failed: [] });
  expect(await library()).toEqual([]);
});

it("auch ein bearbeiteter zieht mit zurück und bleibt danach geschützt", async () => {
  const first = await version(1, false);
  byId = () => [sub(1)];
  const second = await run({ template: { movie: "{n}/{n}", episode: "{n}" } }, "movies");
  await fs.writeFile(at("movies/Das Boot/Das Boot.de.srt"), "bearbeitet");
  await jobs.undo({ jobId: second });
  expect(await read(S)).toBe("bearbeitet");
  await jobs.undo({ jobId: first });
  expect(await library()).toEqual([`${FILM}.de.srt`]);
});

it("drei Fassungen auf einmal zurück: jeder Untertitel geht mit seinem Video", async () => {
  for (const n of [1, 2, 3]) await version(n);
  expect(await jobs.undo({ since: new Date(0) })).toEqual({ undone: 6, failed: [] });
  expect(await library()).toEqual([]);
});

it("beides auf einmal zurück lässt nichts liegen", async () => {
  await version(1, false);
  byId = () => [sub(1)];
  await run({ template: { movie: "{n}/{n}", episode: "{n}" } }, "movies");
  expect(await jobs.undo({ since: new Date(0) })).toMatchObject({ failed: [] });
  expect(await library()).toEqual([]);
});

const AWAY = { template: { movie: "{n}/{n}", episode: "{n}" } };
const Y = "movies/Das Boot/Das Boot";
const X = `movies/${FILM}`;
describe("mehr als ein Video und ein Untertitel im Ordner", () => {
  for (const beside of [".nfo", ".srt", "-poster.jpg"])
    it(`liegt ${beside} vom Nutzer daneben, geht der geladene Untertitel trotzdem mit zurück`, async () => {
      await version(1, false);
      await fs.writeFile(at(X + beside), "mine");
      byId = () => [sub(1)];
      const b = await run(AWAY, "movies");
      expect(await there(`${Y}.de.srt`)).toBe(true);
      await jobs.undo({ jobId: b });
      expect(await read(X + beside)).toBe("mine");
      expect(await there(`${X}.de.srt`)).toBe(true);
    });
  it("ebenso ein bearbeiteter: er bleibt nicht allein zurück", async () => {
    await version(1, false);
    await fs.writeFile(at(`${X}.nfo`), "mine");
    byId = () => [sub(1)];
    const b = await run(AWAY, "movies");
    await fs.writeFile(at(`${Y}.de.srt`), "edited");
    await jobs.undo({ jobId: b });
    expect(await read(`${X}.de.srt`)).toBe("edited");
  });
  it("kann das Video nicht zurück, seine mitgebrachte .nfo aber schon, bleibt der Untertitel", async () => {
    await put(`dl1/${NAMES[0]!.replace(".mkv", ".nfo")}`, "nfo");
    const a = await version(1);
    expect(await there(`${X}.nfo`)).toBe(true);
    await put(`dl1/${NAMES[0]}`, "a new download");
    await jobs.undo({ jobId: a });
    expect(await there(V)).toBe(true);
    expect(await there(S)).toBe(true);
  });
  it("zwei Sprachen, eine bearbeitet, ein Name vom Nutzer belegt: nichts vom Nutzer wird angefasst", async () => {
    setSettings(db, { subtitles: { ...ACCESS, languages: ["de", "en"] } });
    await version(1, false);
    byId = (_, language) => [sub(language === "de" ? 1 : 2, { language })];
    const b = await run(AWAY, "movies");
    await fs.writeFile(at(`${Y}.de.srt`), "edited");
    await fs.mkdir(at("movies/Das Boot (1981)"), { recursive: true });
    await fs.writeFile(at(`${X}.en.srt`), "mine");
    await jobs.undo({ jobId: b });
    await jobs.undo({ jobId: b });
    expect([await read(`${X}.de.srt`), await read(`${X}.en.srt`), await there(V)]).toEqual(["edited", "mine", true]);
    expect((await library()).length).toBe(3);
  });
  it("zurück, wieder hin, zurück und heim: keine Kopie, kein Rest", async () => {
    const a = await version(1, false);
    byId = () => [sub(1)];
    const b = await run(AWAY, "movies");
    await jobs.undo({ jobId: b });
    await jobs.undo({ jobId: b });
    const c = await run(AWAY, "movies");
    expect(await library()).toEqual(["Das Boot/Das Boot.de.srt", "Das Boot/Das Boot.mkv"]);
    await jobs.undo({ jobId: a });
    await jobs.undo({ jobId: c });
    expect(await library()).toEqual([`${FILM}.de.srt`, `${FILM}.mkv`]);
    await jobs.undo({ jobId: a });
    expect(await library()).toEqual([]);
    expect(await there(`dl1/${NAMES[0]}`)).toBe(true);
  });
  it("zurückgezogen, ersetzt, aufgeräumt, zurückgenommen", async () => {
    await version(1, false);
    byId = () => [sub(1)];
    answer = () => ({ bytes: NEW });
    await jobs.undo({ jobId: await run(AWAY, "movies") });
    const c = await version(2);
    await jobs.undo({ jobId: c });
    expect([await read(V), await read(S)].join()).toMatch(/video 1[\s\S]*Neu/);
    await version(3);
    await fs.writeFile(at(`${X}.en.srt`), "mine");
    await jobs.deleteBackups({ olderThanDays: 0 });
    expect(await library()).toEqual([`${FILM}.de.srt`, `${FILM}.en.srt`, `${FILM}.mkv`]);
  });
  it("derselbe Film als .mkv und .mp4: das eine zurückzunehmen nimmt dem anderen den Untertitel nicht", async () => {
    await version(1, false);
    byId = () => [];
    await put("dl9/Das.Boot.1981.480p.mp4", "video mp4");
    const b = await run({}, "dl9");
    expect(await there(`${X}.mp4`)).toBe(true);
    byId = () => [sub(1)];
    await later(DAY);
    expect(await there(S)).toBe(true);
    await jobs.undo({ jobId: b });
    for (let i = 0; i < 12; i++) await later(DAY);
    expect(await there(V)).toBe(true);
    expect(await there(S)).toBe(true);
  });
  it("ein Titel mit Emoji wird in der falschen Reihenfolge ebenso abgelehnt", async () => {
    const t = { template: { movie: "🎬 {n}/🎬 {n}", episode: "{n}" } };
    const v = async (n: number, has: boolean) => {
      byId = () => (has ? [sub(n)] : []);
      answer = (id) => ({ bytes: new TextEncoder().encode(`1\n00:00:01,000 --> 00:00:02,000\ns${id}\n`) });
      await put(`dl${n}/${NAMES[n - 1]}`, `video ${n}${"x".repeat(n * 10)}`);
      return run({ ...t, conflictPolicy: n > 1 ? "keep-better" : "skip" }, `dl${n}`);
    };
    const [, b, c] = [await v(1, true), await v(2, true), await v(3, false)];
    for (const id of [b, c, b]) await jobs.undo({ jobId: id });
    expect(await read("movies/🎬 Das Boot/🎬 Das Boot.de.srt")).toContain("s1");
  });
  it("ging die Uhr beim Limit ein Jahr vor, geht es weiter, sobald sie stimmt", async () => {
    const right = now;
    now += 365 * DAY;
    answer = () => {
      throw new SubtitleError("quota", "limit");
    };
    await version(1);
    answer = () => {
      throw new SubtitleError("quota", "limit");
    };
    await put(`dl2/The.Matrix.1999.1080p.mkv`);
    await run({}, "dl2");
    now = right;
    answer = () => ({ bytes: SRT });
    await later(2 * DAY);
    expect(await there("movies/The Matrix (1999)/The Matrix (1999).de.srt")).toBe(true);
    await put(`dl3/${NAMES[2]!.replace("Das.Boot.1981", "Dune.Part.Two.2024")}`);
    asked = [];
    await run({}, "dl3");
    expect(asked.length).toBeGreaterThan(0);
  });
  it("antwortet der Dienst wieder, nur für einen Titel nicht, hält der die anderen nicht mehr auf", async () => {
    const down = (all: boolean) => (title: SubtitleTitle) => {
      if (all || title.tmdb === "387") throw new SubtitleError("503", "service");
      return [sub(1)];
    };
    byId = down(true);
    await put("dl/The.Matrix.1999.1080p.mkv");
    const id = await film();
    for (let i = 0; i < 3; i++) await later(HOUR);
    byId = down(false);
    for (let i = 0; i < 3; i++) await later(HOUR);
    expect(wishes(id).map((w) => w[1])).toEqual(["failed"]);
  });

  it("ist der Dienst weg, wird nicht für jeden Film gefragt, und höchstens einer verliert einen Versuch", async () => {
    byId = () => [];
    await version(1, false);
    {
      // one wish each, as many films would have
      for (let i = 0; i < 12; i++) await fs.writeFile(at(`movies/F${i}.mkv`), `f${i}`);
      const item = db.$client.query("select * from job_items limit 1").get() as Record<string, unknown>;
      const op = db.$client.query("select * from operations limit 1").get() as Record<string, unknown>;
      const add = (table: string, row: Record<string, unknown>) =>
        db.$client
          .query(
            `insert into ${table}(${Object.keys(row).join()}) values(${Object.keys(row)
              .map(() => "?")
              .join()})`,
          )
          .run(...(Object.values(row) as never[]));
      for (let i = 0; i < 12; i++) {
        add("job_items", { ...item, id: 100 + i, target_path: at(`movies/F${i}.mkv`), source_path: at(`dl/f${i}`) });
        add("operations", { ...op, id: 100 + i, job_item_id: 100 + i, to_path: at(`movies/F${i}.mkv`), from_path: at(`dl/f${i}`) });
      }
      subtitles.want(Array.from({ length: 12 }, (_, i) => 100 + i));
      await subtitles.idle();
    }
    expect(jobWishes(db, 1).filter((w) => w.wish.tries === 1).length).toBeGreaterThan(10);
    search = () => {
      throw new SubtitleError("503", "service");
    };
    asked = [];
    await later(DAY + HOUR);
    const states = jobWishes(db, 1).map((w) => w.wish.tries);
    expect({ asked: asked.length, lost: states.filter((t) => t > 1).length }).toEqual({ asked: 2, lost: 1 });
  });
  it("die Pause steht nicht bei den Einstellungen, und Speichern lässt sie, wie sie ist", async () => {
    answer = () => ({ bytes: SRT, remaining: 0, resetAt: now + 5 * HOUR });
    await version(1).then(() => {});
    answer = () => ({ bytes: SRT, remaining: 0, resetAt: now + 5 * HOUR });
    await put("dl2/The.Matrix.1999.1080p.mkv");
    await run({}, "dl2");
    expect(JSON.stringify(getSettings(db))).not.toContain("subtitlePause");
    setSettings(db, getSettings(db));
    asked = [];
    await put("dl3/Dune.Part.Two.2024.1080p.mkv");
    await run({}, "dl3");
    expect(asked).toEqual([]);
  });
  it("Einstellungen von vorher zu speichern bringt keine alte Pause zurück", async () => {
    answer = () => ({ bytes: SRT, remaining: 0, resetAt: now + 5 * HOUR });
    await version(1).then(() => {});
    await put("dl2/The.Matrix.1999.1080p.mkv");
    answer = () => ({ bytes: SRT, remaining: 0, resetAt: now + 5 * HOUR });
    await run({}, "dl2");
    const read = getSettings(db);
    subtitles.accessChanged();
    await subtitles.idle();
    answer = () => ({ bytes: SRT, remaining: 9 });
    setSettings(db, read);
    asked = [];
    await put("dl3/Dune.Part.Two.2024.1080p.mkv");
    await run({}, "dl3");
    expect(asked.length).toBeGreaterThan(0);
  });
});

describe("Zugang", () => {
  it("Schlüssel und Passwort gehen nie zum Browser und bleiben beim Speichern, wie sie sind", () => {
    const hidden = hideAccess(ACCESS);
    expect(hidden).toEqual({ ...ACCESS, apiKey: STORED, password: STORED });
    expect(hideAccess({ ...ACCESS, apiKey: "", password: "" })).toMatchObject({ apiKey: "", password: "" });
    expect(restoreAccess(hidden, ACCESS)).toEqual(ACCESS);
    expect(restoreAccess({ ...hidden, password: "neu" }, ACCESS)).toEqual({ ...ACCESS, password: "neu" });
    expect(restoreAccess({ ...hidden, apiKey: "" }, ACCESS)).toMatchObject({ apiKey: "" });
  });

  it("die Prüfung antwortet klar und nennt, was fehlt", async () => {
    expect(await testSubtitles(client, ACCESS)).toEqual({ ok: true, downloads: 20 });
    search = () => {
      throw new SubtitleError("Passwort falsch", "access");
    };
    expect(await testSubtitles(client, ACCESS)).toEqual({ ok: false, reason: "Passwort falsch" });
    asked = [];
    expect(await testSubtitles(client, { ...ACCESS, password: "" })).toMatchObject({ ok: false });
    expect(asked).toEqual([]);
  });

  it("ohne vollständigen Zugang sagt „noch einmal suchen“, was fehlt", async () => {
    const id = await film();
    setSettings(db, { subtitles: { ...ACCESS, languages: [] } });
    expect(() => subtitles.lookAgain(id)).toThrow();
    expect(getSettings(db).subtitles.languages).toEqual([]);
  });
});

describe("Angepasste Zeiten in beliebiger Reihenfolge", () => {
  /** Another time, the same words: what `SubsyncService` does to a file. */
  const later = (text: string) => text.replace(/:(\d\d),/g, (_, s) => `:${String((Number(s) + 1) % 60).padStart(2, "0")},`);
  const srt = (word: string) => `1\n00:00:01,000 --> 00:00:02,000\n${word}\n`;
  const files = async () =>
    (await fs.readdir(tmp, { recursive: true, withFileTypes: true }))
      .filter((e) => e.isFile() && e.name.includes(".srt"))
      .map((e) => path.relative(tmp, path.join(e.parentPath, e.name)))
      .sort();
  /** The words that are somewhere on disk, backups included. */
  const words = async () => new Set(await Promise.all((await files()).map(async (f) => (await read(f)).split("\n")[2]!)));
  const OTHER = { template: { movie: "{n}/{n}", episode: "{n}" } };

  /** `SUBSYNC_SEEDS=2000` for a long run. */
  const SEEDS = Number(process.env.SUBSYNC_SEEDS) || 60;
  it.each(Array.from({ length: SEEDS }, (_, i) => i + 1))(
    "verschwindet kein Text von der Platte, außer die Sicherung wird gelöscht (%i)",
    async (seed) => {
      let state = seed * 2654435761;
      const pick = (n: number) => {
        state = (Math.imul(state, 1103515245) + 12345) >>> 0;
        return (state >>> 16) % n;
      };
      await fs.rm(at("movies"), { recursive: true, force: true });
      await fs.mkdir(at("movies"));
      const jobIds: number[] = [];
      const done: string[] = [];
      let next = 0;
      let kept = new Set<string>();
      for (let step = 0; step < 14; step++) {
        const present = (await files()).filter((f) => f.startsWith("movies") && f.endsWith(".srt"));
        const action = step === 0 ? "download" : (["download", "hand", "adjust", "adjust", "clean", "rename", "undoJob", "undoOne"] as const)[pick(8)]!; // biome-ignore format: short
        done.push(action);
        if (action === "download") {
          const n = pick(3) + 1;
          if (await there(`dl${n}/${NAMES[n - 1]}`)) continue;
          byId = () => [sub(++next)];
          answer = () => ({ bytes: new TextEncoder().encode(srt(`namarr${next}`)), remaining: 10 });
          await put(`dl${n}/${NAMES[n - 1]}`, `video ${n}${"x".repeat(n * 10 + step)}`);
          jobIds.push(await run({ conflictPolicy: "keep-better" }, `dl${n}`));
        } else if (action === "hand" && present.length) {
          const file = present[pick(present.length)]!;
          await fs.rm(at(file));
          await put(file, srt(`user${++next}`));
          // What the user removed is gone on purpose
          kept = await words();
        } else if (action === "adjust" && present.length) {
          const file = present[pick(present.length)]!;
          await retimeFile(at(file), later(await read(file)));
        } else if (action === "clean") {
          await deleteBackups(db, { olderThanDays: 0 }, Date.now() + 1000);
          kept = await words();
        } else if (action === "rename" && (await library()).some((f) => f.endsWith(".mkv"))) {
          jobIds.push(await run(pick(2) ? OTHER : {}, "movies"));
        } else if (action === "undoJob" && jobIds.length) {
          await jobs.undo({ jobId: jobIds[pick(jobIds.length)]! });
        } else if (action === "undoOne") {
          const open = listOperations(db, {}).filter((o) => !o.undoneAt);
          if (open.length) await jobs.undo({ operationIds: [open[pick(open.length)]!.id] });
        }
        await subtitles.idle();
        const now = await words();
        // A download that is undone may go: it can be had again. What the user wrote never does
        const lost = [...kept].filter((w) => !now.has(w) && !(action.startsWith("undo") && w.startsWith("namarr")));
        expect(lost, `seed ${seed}: ${done.join(" ")}`).toEqual([]);
        kept = now;
      }
    },
    60_000,
  );
});

describe("Ein neuer Wunsch ersetzt das Video eines angepassten Untertitels", () => {
  it("der von namarr zählt weiter als seiner, ein eigener unter dem Namen nicht", async () => {
    await version(1);
    await retimeFile(at(S), "1\n00:00:02,000 --> 00:00:03,000\ns1\n");
    expect(await fetchedFor(db, at(V))).toEqual([at(S)]);
    await fs.rm(at(S));
    await put(S, "my own subtitle");
    expect(await fetchedFor(db, at(V))).toEqual([]);
    await retimeFile(at(S), "my own subtitle, later");
    expect(await fetchedFor(db, at(V))).toEqual([]);
  });
});
