/** The conversations the MCP tools have to carry, each with the tools in the order an agent calls them. */
import * as fs from "node:fs/promises";
import { getJob, saveCollection } from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type Harness, harness } from "./mcp-harness.ts";

let h: Harness;
beforeEach(async () => {
  h = await harness();
});
afterEach(() => h.close());

const severance = { id: "95396", kind: "series" as const, title: "Severance", year: 2022, imdbId: "tt11280740" };
const season2 = (episodes: number[]) =>
  episodes.map((episode) => ({
    file: `tv/Severance (2022)/Season 02/Severance (2022) - S02E0${episode}.mkv`,
    season: 2,
    episode,
  }));
const release = (name: string, size = 3e9) => ({ id: `quasarr:${name}`, title: name, size_bytes: size });

/** The first release of a search, loaded and arrived as these files. */
async function grabAndArrive(searched: { releases: { releaseId: string }[] }, files: Record<string, string>) {
  const grabbed = await h.call("grab_release", { releaseId: searched.releases[0]!.releaseId });
  expect(grabbed.isError, String(grabbed.data)).toBe(false);
  await h.arrive(grabbed.data.id, files);
  return grabbed.data.id as string;
}

describe("Gespräch 1: Gibt es neue Downloads? Benenne sie um.", () => {
  it("zeigt Downloads mit ihrem Schicksal und den Ordnerinhalt, führt nach der Vorschau aus und gibt den Posteingang frei", async () => {
    await h.inLibrary(severance, season2([1]));
    // One of Quasarr's that does not fit what was looked for: it waits in the inbox
    h.fake.releases = [release("Severance.S02E02.German.1080p.WEB.h264-GRP")];
    const searched = await h.call("search_releases", { titleId: 1, season: 2, episode: 2 });
    const downloadId = await grabAndArrive(searched.data, { "Severance.S02E03.German.1080p.WEB.h264-GRP.mkv": "1080p de" });

    const downloads = await h.call("list_downloads", { id: downloadId, waitSeconds: 20 });
    expect(downloads.data.inbox).toBe(1);
    expect(downloads.data.downloads[0]).toMatchObject({ result: "review", group: "finished" });
    expect(downloads.data.downloads[0].waiting[0].reasons).toContain("Filename contradicts expected Quasarr download");

    // A file somebody put into the download folder by hand
    await h.write("dl/manual/Severance.S02E04.German.1080p.WEB.h264-GRP.mkv");
    const overview = await h.call("get_overview");
    expect(overview.data.folders.map((f: { name: string }) => f.name)).toContain("dl");
    const browse = await h.call("browse_folder", { path: h.at("dl/manual") });
    expect(browse.data.entries).toHaveLength(1);
    const preview = await h.call("create_job", { paths: [h.at("dl/manual")] });
    expect(preview.data.items[0]).toMatchObject({ state: "ready", target: expect.stringContaining("S02E04") });
    const run = await h.call("execute_job", { jobId: preview.data.job.jobId, action: "move" });
    expect(run.data.job.status).toBe("done");
    expect(await h.exists(preview.data.items[0].target)).toBe(true);

    const inbox = await h.call("list_inbox");
    expect(inbox.data).toHaveLength(1);
    expect(inbox.data[0].reasons.join()).toMatch(/contradicts/);
    const approved = await h.call("approve_inbox", { itemIds: [inbox.data[0].itemId] });
    expect(approved.data).toEqual({ approved: 1, done: 1 });
  });

  it("die Downloads ohne Zustand bleiben lesbar, wenn Quasarr weg ist", async () => {
    h.fake.releases = [release("Severance.S02E02.German.1080p.WEB.h264-GRP")];
    await h.inLibrary(severance, season2([1]));
    const searched = await h.call("search_releases", { titleId: 1, season: 2, episode: 2 });
    await h.call("grab_release", { releaseId: searched.data.releases[0].releaseId });
    h.fake.failWith = new TypeError("fetch failed");
    const downloads = await h.call("list_downloads");
    expect(downloads.data.quasarr.problem).toMatch(/could not be asked/);
    expect(downloads.data.downloads).toHaveLength(1);
  });
});

describe("Gespräch 2: Folge 4 von Staffel 2 fehlt, such sie und lade sie", () => {
  it("findet die Serie, sieht die Lücke, sucht, lädt und meldet den Endpfad", async () => {
    await h.inLibrary(severance, season2([1, 2, 3, 5]));
    const found = await h.call("search_library", { query: "sever" });
    expect(found.data.titles).toEqual([
      expect.objectContaining({ titleId: 1, kind: "series", missingEpisodes: expect.any(Number), problems: ["missing"] }),
    ]);

    const title = await h.call("get_title", { titleId: 1 });
    const two = title.data.seasons.find((s: { season: number }) => s.season === 2);
    expect(two).toMatchObject({ have: 4, missing: "4, 6-10" });

    h.fake.releases = [release("Severance.S02E04.German.DL.1080p.WEB.h264-GRP")];
    const searched = await h.call("search_releases", { titleId: 1, season: 2, episode: 4 });
    expect(searched.data).toMatchObject({ inLibrary: false, total: 1 });
    expect(searched.data.releases[0]).toMatchObject({ resolution: "1080p", sizeGB: 3, languages: ["de", "en"] });
    // Quasarr's own id stays in the server
    expect(searched.data.releases[0].releaseId).toMatch(/^rel_[0-9a-f]{16}$/);

    const downloadId = await grabAndArrive(searched.data, { "Severance.S02E04.German.DL.1080p.WEB.h264-GRP.mkv": "1080p de" });
    const state = await h.call("list_downloads", { id: downloadId, waitSeconds: 30 });
    expect(state.data.downloads[0]).toMatchObject({ result: "renamed" });
    const [final] = state.data.downloads[0].finalPaths;
    expect(final).toContain("tv/Severance (2022)/Season 02/Severance (2022) - S02E04");
    expect(await h.exists(final)).toBe(true);
  });

  it("sagt, wie weit er ist, und warum er wartet", async () => {
    await h.inLibrary(severance, season2([1]));
    h.fake.releases = [release("Severance.S02E02.German.1080p.WEB.h264-GRP")];
    const searched = await h.call("search_releases", { titleId: 1, season: 2, episode: 2 });
    const grabbed = await h.call("grab_release", { releaseId: searched.data.releases[0].releaseId });
    expect(grabbed.data).toMatchObject({ state: "queued", group: "queued" });
    // Loading the same release twice costs one download
    const again = await h.call("grab_release", { releaseId: searched.data.releases[0].releaseId });
    expect(again.data).toMatchObject({ alreadyLoading: true });
    Object.assign(h.fake.downloads.get(grabbed.data.id)!, {
      state: "awaiting_interaction",
      interaction: { url: "https://quasarr.test/captcha?apikey=quasarr-secret-key" },
    });
    const state = await h.call("list_downloads", { id: grabbed.data.id, waitSeconds: 20 });
    expect(state.data.downloads[0]).toMatchObject({ state: "awaiting_interaction", group: "attention" });
    expect(state.data.downloads[0].needs).toMatch(/captcha/);
    expect(h.answers.join()).not.toMatch(/quasarr-secret-key|https:/);
  });
});

describe("Gespräch 3: Was fehlt in meinen Serien und Filmreihen?", () => {
  it("nennt fehlende Folgen als Bereiche und fehlende Filme mit filmId", async () => {
    await h.inLibrary(severance, season2([1, 2, 3, 5]));
    saveCollection(h.db, {
      id: "2344",
      name: "Matrix Filmreihe",
      parts: [
        { id: "603", title: "The Matrix", year: 1999, releaseDate: "1999-03-31" },
        { id: "604", title: "The Matrix Reloaded", year: 2003, releaseDate: "2003-05-15" },
      ],
    });
    await h.inLibrary({ id: "603", kind: "movie", title: "The Matrix", year: 1999, imdbId: "tt0133093", collectionId: "2344" }, [
      { file: "mv/The Matrix (1999)/The Matrix (1999).mkv" },
    ]);

    const missing = await h.call("list_missing");
    expect(missing.data.series).toMatchObject({ total: 1, more: 0 });
    expect(missing.data.series.series[0].seasons).toEqual(expect.arrayContaining([{ season: 2, missing: "4, 6-10" }]));
    expect(missing.data.films.collections).toEqual([
      { collection: "Matrix Filmreihe", have: 1, missing: [{ filmId: "604", title: "The Matrix Reloaded", year: 2003 }] },
    ]);

    // The missing film of the collection, loaded without a title in the library
    h.fake.releases = [release("The.Matrix.Reloaded.2003.German.1080p.BluRay.x264-GRP", 9e9)];
    const searched = await h.call("search_releases", { filmId: "604" });
    const downloadId = await grabAndArrive(searched.data, { "mtx2.german.1080p.mkv": "1080p de" });
    const state = await h.call("list_downloads", { id: downloadId, waitSeconds: 30 });
    expect(state.data.downloads[0]).toMatchObject({ result: "renamed" });
    expect(state.data.downloads[0].finalPaths[0]).toContain("The Matrix Reloaded (2003)");
  });
});

describe("Gespräch 4: Such den Film, den ich nicht habe", () => {
  it("search_metadata, Releases dazu, laden: der Import trifft den Titel ohne titleId", async () => {
    const found = await h.call("search_metadata", { q: "Matrix", kind: "movie" });
    expect(found.data[0]).toMatchObject({ provider: "tmdb", id: "603", kind: "movie" });
    h.fake.releases = [release("The.Matrix.1999.German.1080p.BluRay.x264-GRP", 12e9)];
    const searched = await h.call("search_releases", { metadata: { provider: "tmdb", kind: "movie", id: "603" } });
    expect(searched.data).toMatchObject({ inLibrary: false, total: 1 });
    // A name the file search would not know
    const downloadId = await grabAndArrive(searched.data, { "matrix.german.1080p.mkv": "1080p de" });
    const state = await h.call("list_downloads", { id: downloadId, waitSeconds: 30 });
    expect(state.data.downloads[0]).toMatchObject({ result: "renamed" });
    expect(state.data.downloads[0].finalPaths[0]).toContain("The Matrix (1999)");
    expect(getJob(h.db, state.data.downloads[0].jobId)!.config.hint).toMatchObject({ externalId: "603", kind: "movie" });
  });

  it("eine Staffelfolge einer Serie, die fehlt: die Suche entscheidet, welche Serie gemeint ist", async () => {
    // Two series of one name: only what was looked for says which one
    h.fake.releases = [release("The.Office.S01E02.German.1080p.WEB.h264-GRP")];
    const searched = await h.call("search_releases", { metadata: { provider: "tmdb", kind: "series", id: "2996" }, season: 1, episode: 2 });
    const downloadId = await grabAndArrive(searched.data, { "The.Office.S01E02.German.1080p.WEB.h264-GRP.mkv": "1080p de 30" });
    const state = await h.call("list_downloads", { id: downloadId, waitSeconds: 30 });
    expect(state.data.downloads[0].finalPaths?.[0], JSON.stringify(state.data)).toContain("The Office (2001)");
  });

  it("ein ganzer Titel, den es schon gibt, wird als solcher erkannt", async () => {
    await h.inLibrary({ id: "603", kind: "movie", title: "The Matrix", year: 1999, imdbId: "tt0133093" }, [
      { file: "mv/The Matrix (1999)/The Matrix (1999).mkv" },
    ]);
    h.fake.releases = [release("The.Matrix.1999.German.2160p.UHD.BluRay.x265-GRP", 30e9)];
    const searched = await h.call("search_releases", { metadata: { provider: "tmdb", kind: "movie", id: "603" } });
    expect(searched.data).toMatchObject({ titleId: 1, inLibrary: { resolution: "1080p" } });
    expect(searched.data.releases[0].verdict).toMatchObject({ why: "resolution" });
    // It would replace something: the model has to ask first
    const refused = await h.call("grab_release", { releaseId: searched.data.releases[0].releaseId });
    expect(refused.isError).toBe(true);
    expect(refused.data).toMatch(/existing/);
    expect(h.fake.requests.filter((r) => r.method === "POST")).toHaveLength(0);
  });
});

const matrix = { id: "603", kind: "movie" as const, title: "The Matrix", year: 1999, imdbId: "tt0133093" };
const oldFilm = "mv/The Matrix (1999)/The Matrix (1999).mkv";

describe("Gespräch 5: Was könnte besser sein? Lade eine bessere Fassung", () => {
  it("zeigt die Schwachstellen, lädt als Ersatz, vergleicht und ersetzt nach dem Ja; das Alte liegt im Papierkorb", async () => {
    await h.inLibrary(matrix, [{ file: oldFilm, text: "720p de" }]);
    const better = await h.call("list_better");
    expect(better.data.rows).toEqual([expect.objectContaining({ titleId: 1, reasons: ["resolution"] })]);

    h.fake.releases = [release("The.Matrix.1999.German.1080p.BluRay.x264-GRP", 9e9)];
    const searched = await h.call("search_releases", { titleId: 1 });
    expect(searched.data.releases[0].verdict).toMatchObject({ kind: "better", why: "resolution" });
    const grabbed = await h.call("grab_release", { releaseId: searched.data.releases[0].releaseId, existing: "replace" });
    await h.arrive(grabbed.data.id, { "The.Matrix.1999.German.1080p.BluRay.x264-GRP.mkv": "1080p de" });
    await h.call("list_downloads");

    // biome-ignore lint/suspicious/noExplicitAny: the answer is whatever the tool says
    let found: any;
    await expect
      .poll(
        async () => {
          found = (await h.call("list_better")).data.downloads[0];
          return found?.state;
        },
        { timeout: 20_000 },
      )
      .toBe("arrived");
    const [file] = found.files;
    expect(file).toMatchObject({ old: { resolution: "720p" }, new: { resolution: "1080p" }, verdict: "better" });
    // Nothing moved by itself
    expect(await fs.readFile(h.at(oldFilm), "utf8")).toBe("720p de");

    const wrong = await h.call("replace_files", {
      downloadId: found.downloadId,
      files: [{ itemId: file.itemId, mark: "0000000000000000" }],
    });
    expect(wrong.isError).toBe(true);
    const done = await h.call("replace_files", {
      downloadId: found.downloadId,
      files: [{ itemId: file.itemId, mark: file.mark }],
      confirmed: true,
    });
    expect(done.data).toMatchObject({ replaced: 1, oldFilesInTrash: 1 });
    expect(await fs.readFile(h.at(oldFilm), "utf8")).toBe("1080p de");
    const trash = await h.call("list_trash");
    expect(trash.data.entries).toEqual([expect.objectContaining({ why: "replaced" })]);
  });
});

describe("Gespräch 6: Räum auf", () => {
  const copy = "mv/The Matrix (1999)/The Matrix (1999) - 720p.mkv";
  const two = () =>
    h.inLibrary(matrix, [
      { file: oldFilm, text: "1080p de" },
      { file: copy, text: "720p de" },
    ]);

  it("schlägt vor, verschiebt das Gewählte in den Papierkorb und holt es zurück", async () => {
    await two();
    const list = await h.call("list_cleanup", { kind: "films" });
    const [film] = list.data.films;
    expect(film).toMatchObject({ title: "The Matrix", reasons: ["duplicate", "old"] });
    expect(film.versions.map((v: { quality: string }) => v.quality)).toEqual(["1080p", "720p"]);
    expect(list.data.trash).toMatch(/until the user empties it/);

    const gone = await h.call("clean_up", { films: [{ id: film.id, mark: film.mark, versions: [film.versions[1].version] }] });
    expect(gone.data.results).toEqual([expect.objectContaining({ status: "moved to trash" })]);
    expect(await h.exists(h.at(copy))).toBe(false);
    expect((await fs.readdir(h.at("mv/The Matrix (1999)"))).filter((n) => n.includes(".namarr-bak-"))).toHaveLength(1);

    const trash = await h.call("list_trash");
    expect(trash.data.entries).toEqual([expect.objectContaining({ title: "The Matrix", why: "deleted" })]);
    const back = await h.call("restore_trash", { trashIds: [trash.data.entries[0].trashId] });
    expect(back.data.results).toEqual([expect.objectContaining({ restored: 1, files: 1 })]);
    expect(await fs.readFile(h.at(copy), "utf8")).toBe("720p de");
  });
});

describe("Gespräch 6: eine Staffel aufräumen", () => {
  it("nimmt genau die gewählte Staffel in den Papierkorb und holt sie zurück", async () => {
    await h.inLibrary(severance, season2([1, 2]));
    const list = await h.call("list_cleanup", { kind: "seasons" });
    expect(list.data.seasons).toEqual([expect.objectContaining({ season: 2, episodes: 2, reasons: ["old"] })]);
    const [{ id, season, mark }] = list.data.seasons;
    const gone = await h.call("clean_up", { seasons: [{ id, season, mark }] });
    expect(gone.data.results).toEqual([expect.objectContaining({ season: 2, status: "moved to trash" })]);
    const dir = h.at("tv/Severance (2022)/Season 02");
    expect((await fs.readdir(dir)).every((n) => n.includes(".namarr-bak-"))).toBe(true);
    const trash = await h.call("list_trash");
    expect(trash.data.entries).toEqual([expect.objectContaining({ season: 2, episodes: "1-2" })]);
    await h.call("restore_trash", { trashIds: [trash.data.entries[0].trashId] });
    expect((await fs.readdir(dir)).every((n) => n.endsWith(".mkv"))).toBe(true);
  });
});
