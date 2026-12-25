import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { DetailsOptions } from "@namarr/core";
import { allItems, type Db, type JobConfig, listInbox, openDatabase, setSettings, updateItem, updateJob } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { EventBus } from "~/server/events.server";
import { libraryFormat } from "~/server/infer.server";
import { JobService } from "~/server/jobs.server";
import { libraryReport, startCheck } from "~/server/library-check.server";
import type { Runtime } from "~/server/runtime.server";

const FOLDER = "{?collection}{collection}/{/}{n} ({y})/{n} ({y})";
let tmp: string;
let db: Db;
let jobs: JobService;
/** What the source does not answer: "603", "603 full". */
let down: RegExp | undefined;
let asked: string[];
let languages: (string | undefined)[];
/** Runs while a title's details are on their way. */
let meanwhile: ((id: string) => Promise<void>) | undefined;

class Source extends DemoProvider {
  override async details(kind: "movie" | "series", id: string, opts?: DetailsOptions) {
    const what = `${id}${opts?.full ? " full" : ""}`;
    asked.push(what);
    languages.push(opts?.language);
    await meanwhile?.(what);
    if (down?.test(what)) throw new Error("fetch failed");
    return super.details(kind, id, opts);
  }
}
/** Another source: its IDs are other titles. */
class Other extends Source {
  override readonly name = "tvdb" as never;
}
const provider = new Source();
/** The source of the settings; undefined: none is set up. The factory gives another one by name, like the real one. */
let current: DemoProvider | undefined;
/** Sources that are not set up. */
let gone: string[];
const movies = (...p: string[]) => path.join(tmp, "movies", ...p);
const rt = () => ({ db, jobs, provider: () => provider }) as unknown as Runtime;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-details-")));
  db = openDatabase(":memory:");
  await fs.mkdir(movies());
  setSettings(db, {
    folders: [
      { path: tmp, name: "root", kind: "folder" },
      { path: movies(), name: "movies", kind: "movies", default: true },
    ],
  });
  down = undefined;
  meanwhile = undefined;
  asked = [];
  languages = [];
  current = provider;
  gone = [];
  jobs = new JobService({
    db,
    bus: new EventBus(),
    provider: (_settings, choice) => {
      const name = choice?.movies;
      if (name && gone.includes(name)) return undefined;
      return name === "tmdb" ? provider : current;
    },
    log: { info: () => {}, error: () => {} },
    notify: async () => {},
    notifyInbox: async () => {},
  });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

async function put(rel: string) {
  const full = path.join(tmp, rel);
  await fs.mkdir(path.dirname(full), { recursive: true });
  await fs.writeFile(full, rel);
  return full;
}
async function analyzed(template: string, kind: "manual" | "watch" = "manual", extra: Partial<JobConfig> = {}) {
  await put("dl/The.Matrix.1999.1080p.BluRay.mkv");
  await put("dl/Das.Boot.1981.1080p.BluRay.mkv");
  const config: JobConfig = {
    mode: "media",
    template: { movie: template },
    action: "move",
    conflictPolicy: "skip",
    targetRoot: movies(),
    ...extra,
  };
  const job = await jobs.create({ paths: [path.join(tmp, "dl")], config, kind });
  await jobs.idle();
  return job.id;
}
const file = (jobId: number, name: string) => allItems(db, jobId).find((i) => i.sourcePath.includes(name))!;

describe("Filmreihe und andere Angaben aus den Details", () => {
  it("lädt sie nur, wenn das Schema sie nennt, und nur einmal", async () => {
    const id = await analyzed("{n} ({y})");
    expect(asked).toEqual([]);
    await jobs.recompute(id, { template: { movie: FOLDER } });
    expect(file(id, "Matrix").targetPath).toBe(movies("Matrix Filmreihe/The Matrix (1999)/The Matrix (1999).mkv"));
    expect(file(id, "Boot").targetPath).toBe(movies("Das Boot (1981)/Das Boot (1981).mkv"));
    expect(asked.sort()).toEqual(["387 full", "603 full"]);
    await jobs.recompute(id, { template: { movie: `{genre}/${FOLDER}` } });
    expect(asked).toHaveLength(2);
  });

  it.each([FOLDER, "{n} [imdbid-{imdb}]"])("ohne Antwort der Quelle kein Name mit Lücke, auch nicht freigegeben: %s", async (template) => {
    down = /603/;
    const id = await analyzed(template);
    expect(file(id, "Matrix")).toMatchObject({ state: "needs_review", targetPath: null });
    expect(file(id, "Matrix").reasons[0]).toContain("jobs_reason_detailsFailed");
    // The others are not held up
    expect(file(id, "Boot").state).toBe("ready");
    await jobs.approve([file(id, "Matrix").id]);
    expect(file(id, "Matrix")).toMatchObject({ state: "needs_review", targetPath: null });
    down = undefined;
    await jobs.recompute(id);
    expect(file(id, "Matrix").state).toBe("ready");
  });

  it("ein überwachter Ordner holt es nach, sobald die Quelle antwortet", async () => {
    down = /603/;
    const id = await analyzed(FOLDER, "watch");
    expect(file(id, "Boot").state).toBe("done");
    expect(listInbox(db)[0]!.reason).toContain("jobs_reason_detailsFailed");
    expect(await jobs.retryUnavailable()).toBe(1);
    expect(listInbox(db)).toHaveLength(1);
    down = undefined;
    expect(await jobs.retryUnavailable()).toBe(0);
    await jobs.idle();
    expect(file(id, "Matrix").state).toBe("done");
    expect(listInbox(db)).toHaveLength(0);
    expect((await fs.stat(movies("Matrix Filmreihe/The Matrix (1999)/The Matrix (1999).mkv"))).isFile()).toBe(true);
  });

  it("ein von Hand gewählter Treffer bleibt beim Nachholen und wartet weiter auf die Freigabe", async () => {
    down = /603/;
    const id = await analyzed(FOLDER, "watch");
    // The title is found, what the format needs of it is not
    down = /full/;
    await jobs.assign([file(id, "Matrix").id], { id: "438631", kind: "movie" });
    expect(file(id, "Matrix").targetPath).toBeNull();
    down = undefined;
    await jobs.retryUnavailable();
    await jobs.idle();
    expect(file(id, "Matrix").targetPath).toBe(movies("Dune Filmreihe/Dune (2021)/Dune (2021).mkv"));
    expect(file(id, "Matrix").state).toBe("needs_review");
  });

  it("ein anderer Treffer, gewählt während die Details laden, bleibt", async () => {
    const id = await analyzed("{n} ({y})");
    const matrix = file(id, "Matrix").id;
    let once = true;
    meanwhile = async (title) => {
      if (title !== "603 full" || !once) return;
      once = false;
      await jobs.updateItem(matrix, { match: { id: "438631", kind: "movie" } });
    };
    await jobs.recompute(id, { template: { movie: FOLDER } });
    expect(file(id, "Matrix").matchJson).toMatchObject({ best: { id: "438631" } });
    expect(file(id, "Matrix").targetPath).toBe(movies("Dune Filmreihe/Dune (2021)/Dune (2021).mkv"));
  });

  it("die Prüfung einer nach Reihen sortierten Mediathek ist zufrieden, wenn das Format das sagt", async () => {
    setSettings(db, { formats: [{ id: "own", kind: "movie", name: "Reihen", template: FOLDER }], defaultFormats: { movie: "own" } });
    await put("movies/Matrix Filmreihe/The Matrix (1999)/The Matrix (1999).mkv");
    await put("movies/Das Boot (1981)/Das Boot (1981).mkv");
    const check = async () => {
      const job = await startCheck(rt(), movies());
      await jobs.idle();
      return libraryReport(rt(), job.id);
    };
    expect(await check()).toMatchObject({ files: 2, wrong: { total: 0 }, unsure: 0, noDetails: [] });
    down = /603/;
    expect(await check()).toMatchObject({ wrong: { total: 0 }, noDetails: ["The Matrix"] });
  });

  it("die Erkennung des Formats findet den Ordner der Reihe", async () => {
    const chosen = await put("movies/Matrix Filmreihe/The Matrix (1999)/The Matrix (1999).mkv");
    await put("movies/Das Boot (1981)/Das Boot (1981).mkv");
    expect(await libraryFormat(rt(), chosen)).toMatchObject({ template: FOLDER, matched: 2 });
  });
});

describe("Welche Quelle gefragt wird", () => {
  it("nach einem Wechsel der Quelle die, von der der Treffer stammt", async () => {
    down = /603/;
    const id = await analyzed(FOLDER, "watch");
    expect(file(id, "Matrix").targetPath).toBeNull();
    down = undefined;
    current = new Other();
    await jobs.retryUnavailable();
    await jobs.idle();
    expect(file(id, "Matrix").state).toBe("done");
  });

  it("ist sie nicht mehr eingerichtet, sagt die Datei das; kommt sie wieder, holt der überwachte Ordner es nach", async () => {
    const id = await analyzed("{n} ({y})", "watch", { alwaysReview: true });
    current = new Other();
    gone = ["tmdb"];
    await jobs.recompute(id, { template: { movie: FOLDER } });
    expect(file(id, "Matrix").targetPath).toBeNull();
    expect(file(id, "Matrix").reasons[0]).toContain("jobs_reason_detailsNoSource");
    expect(asked).toEqual([]);
    gone = [];
    expect(await jobs.retryUnavailable()).toBe(0);
    await jobs.idle();
    expect(file(id, "Matrix").targetPath).toContain("Matrix Filmreihe");
  });

  it("leere IDs, die eine frühere Version nach einem Fehler gespeichert hat, sind keine Antwort", async () => {
    const id = await analyzed("{n} ({y})");
    const item = file(id, "Matrix");
    updateItem(db, item.id, { matchJson: { ...item.matchJson!, best: { ...item.matchJson!.best!, ids: {} } } });
    await jobs.recompute(id, { template: { movie: "{n} [imdbid-{imdb}]" } });
    expect(path.basename(file(id, "Matrix").targetPath!)).toBe("The Matrix [imdbid-tt0133093].mkv");
  });

  it.each(["{?imdb}[{imdb}] {/}{n}", "{?collection}{collection}/{/}{n}"])(
    "einen Titel, den es dort nicht mehr gibt, nur einmal: %s",
    async (template) => {
      meanwhile = async () => Promise.reject(Object.assign(new Error("gone"), { status: 404 }));
      const id = await analyzed(template);
      expect(file(id, "Matrix").targetPath).toBe(movies("The Matrix.mkv"));
      expect(asked).toHaveLength(2);
      await jobs.recompute(id);
      expect(asked).toHaveLength(2);
    },
  );

  it("ein Film, für den sie keine IMDb-ID hat, wartet nicht", async () => {
    const details = provider.details.bind(provider);
    provider.details = async (...args) => ({ ...(await details(...args)), ids: { tmdb: args[1] } });
    try {
      const id = await analyzed("{n} ({y}){?imdb} [imdbid-{imdb}]{/}");
      expect(file(id, "Matrix").targetPath).toBe(movies("The Matrix (1999).mkv"));
    } finally {
      provider.details = details;
    }
  });

  it("in der Sprache des Jobs", async () => {
    await analyzed(FOLDER, "manual", { language: "fr-FR" });
    expect(languages).toEqual(["fr-FR", "fr-FR"]);
  });

  it("der Treffer kommt nach, die Angaben noch nicht: die Datei bleibt mit dem neuen Grund im Eingang", async () => {
    const search = provider.searchMovie.bind(provider);
    provider.searchMovie = async () => Promise.reject(new Error("fetch failed"));
    try {
      await analyzed(FOLDER, "watch");
    } finally {
      provider.searchMovie = search;
    }
    down = /full/;
    expect(listInbox(db).every((e) => e.reason.includes("matcher_reason_sourceFailed"))).toBe(true);
    expect(await jobs.retryUnavailable()).toBe(2);
    expect(listInbox(db)).toHaveLength(2);
    expect(listInbox(db).every((e) => e.reason.includes("jobs_reason_detailsFailed"))).toBe(true);
  });
});

describe("Ein Lauf, während die Angaben laden", () => {
  it("die Vorschau gibt auf, und die Namen bleiben", async () => {
    const id = await analyzed("{n} ({y})");
    const before = file(id, "Matrix").targetPath;
    meanwhile = async () => void updateJob(db, id, { status: "executing" });
    await expect(jobs.recompute(id, { template: { movie: FOLDER } })).rejects.toThrow("jobs_error_running");
    expect(file(id, "Matrix").targetPath).toBe(before);
  });

  it.each([0, 150])("nimmt die Namen, die zu sehen waren (Start nach %i ms)", async (after) => {
    const id = await analyzed("{n} ({y})");
    meanwhile = () => new Promise((r) => setTimeout(r, 120));
    const late = jobs.recompute(id, { template: { movie: FOLDER } }).catch(() => {});
    await new Promise((r) => setTimeout(r, after));
    const shown = file(id, "Matrix").targetPath!;
    await jobs.executeNow(id, { action: "move" });
    await late;
    expect((await fs.stat(shown)).isFile()).toBe(true);
    expect(file(id, "Matrix").targetPath).toBe(shown);
  });
});
