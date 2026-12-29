import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { suggestRemoval } from "@namarr/core";
import {
  createJob,
  type Db,
  dashboardStats,
  insertItems,
  insertOperation,
  openDatabase,
  setSettings,
  updateJob,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LangProvider } from "~/lib/i18n";
import { EventBus } from "~/server/events.server";
import { type TrackPreview, TracksService, type TrackTask } from "~/server/tracks.server";
import { CODES } from "../../../packages/core/src/scanner/subtitles.ts";
import de from "../messages/de.json";
import { KeepLanguages } from "../src/components/KeepLanguages.tsx";
import { RemoveTracksDialog } from "../src/components/RemoveTracksDialog.tsx";
import { TrackTasks } from "../src/components/TrackTasks.tsx";
import { getLocale, overwriteGetLocale } from "../src/paraglide/runtime.js";

const before = getLocale;
beforeEach(() => overwriteGetLocale(() => "de"));
afterEach(() => overwriteGetLocale(before));

function html(element: ReactElement, data: [unknown[], unknown][] = []) {
  const qc = new QueryClient();
  for (const [key, value] of data) qc.setQueryData(key, value);
  const inGerman = createElement(LangProvider, { initial: "de" } as { initial: "de"; children: ReactElement }, element);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, inGerman));
}

const scan = (fileId: number, more: object = {}): TrackPreview => ({
  fileId,
  file: `E${fileId}.mkv`,
  tracks: [
    { index: 1, type: "audio", codec: "ac3", channels: 6, language: "de", bitRate: 640_000 },
    { index: 2, type: "audio", codec: "ac3", channels: 6, language: "fr", bitRate: 640_000 },
  ],
  seen: "a".repeat(64),
  size: 1_000_000_000,
  duration: 3600,
  hardlinked: false,
  suggested: [2],
  ...more,
});
const dialog = (previews: TrackPreview[]) => {
  const fileIds = previews.map((p) => p.fileId);
  return html(createElement(RemoveTracksDialog, { fileIds, name: "Dark", backupDays: null, hasKeep: true, onClose: () => {} }), [
    [["trackPreview", ...fileIds], previews],
  ]);
};

describe("Dialog", () => {
  it("der Hinweis auf die Sicherungen nennt den Reiter, wie er heißt", () => {
    expect(de.remove_backupKept).toContain(`„${de.library_tabTrash}“`);
  });

  it("die gezeigte Bitrate gilt für jede Datei der Gruppe", () => {
    const small = scan(2);
    if ("tracks" in small) small.tracks = small.tracks.map((t) => ({ ...t, bitRate: 192_000 }));
    const text = dialog([scan(1), small]);
    expect(text.includes("640") && !text.includes("192")).toBe(false);
  });

  it("ist etwas angekreuzt, heißt es nicht „Nichts ausgewählt“", () => {
    const text = dialog([scan(1)]);
    expect(text).toContain("checked");
    expect(text).not.toContain(de.remove_nothing);
  });

  it("bei einem zweiten Namen verspricht die Zeile keine Ersparnis", () => {
    expect(dialog([scan(1, { hardlinked: true })])).not.toContain("spart etwa");
  });
});

describe("Einstellung", () => {
  it.each(["Rumänisch", "Kroatisch", "Slowakisch", "Hebräisch", "Bulgarisch"])("%s lässt sich wählen", (name) => {
    expect(html(createElement(KeepLanguages, { value: [], onChange: () => {} }))).toContain(name);
  });

  it("jede Sprache, die der Kern kennt, steht zur Wahl", () => {
    const text = html(createElement(KeepLanguages, { value: [], onChange: () => {} }));
    const names = new Intl.DisplayNames("de", { type: "language" });
    expect([...new Set(Object.values(CODES))].filter((c) => !text.includes(names.of(c)!))).toEqual([]);
  });

  it("Untertitel werden nie angekreuzt vorgeschlagen, und der Hinweis sagt es", () => {
    const ticked = suggestRemoval(
      [
        { index: 1, type: "audio", language: "de" },
        { index: 2, type: "subtitle", language: "en" },
      ],
      ["de"],
    );
    expect(ticked).toEqual([]);
    expect(de.settings_keepHint).toContain("Untertitel werden nie angekreuzt");
  });
});

it("gebraucht wird nur ffprobe", () => {
  expect(de.storage_tracksNoTool).not.toContain("ffmpeg");
});

describe("Fortschritt", () => {
  const task = (id: number, state: TrackTask["state"], batch: number): TrackTask => ({
    kind: "tracks",
    id,
    batch,
    fileId: id,
    file: `${id}.mkv`,
    state,
    progress: 0.5,
    saved: 1000,
  });
  it("ein neuer Film zählt die Filme von gestern nicht mit", () => {
    const tasks = [task(1, "done", 1), task(2, "done", 1), task(3, "running", 2)];
    expect(html(createElement(TrackTasks), [[["tracks"], tasks]])).toContain("0 von 1 fertig");
  });
});

describe("Dienst", () => {
  let tmp: string;
  let db: Db;
  let tracks: TracksService;
  let waiting: (() => Promise<unknown>)[];
  beforeEach(async () => {
    tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-rui-")));
    db = openDatabase(":memory:");
    setSettings(db, { folders: [{ path: tmp, name: "m", kind: "movies" }] });
    waiting = [];
    tracks = new TracksService({
      db,
      bus: new EventBus(),
      log: { info: () => {}, error: () => {} },
      ffprobe: "ffprobe",
      inFileQueue: (work) => {
        waiting.push(work);
        return new Promise(() => {});
      },
      changed: () => {},
      refresh: async () => {},
    });
  });
  afterEach(() => fs.rm(tmp, { recursive: true, force: true }));
  async function film() {
    const file = path.join(tmp, "Film.mkv");
    await fs.writeFile(file, "x");
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "movie", title: "Film", rootFolder: tmp });
    return upsertLibraryFile(db, { titleId: title.id, path: file, size: 1 });
  }

  it("eine abgelehnte Datei steht mit ihrem Namen da, auch wenn ein Auftrag an ihr arbeitet", async () => {
    const row = await film();
    const job = createJob(db, {
      sourcePaths: [row.path],
      config: { mode: "media", action: "move", conflictPolicy: "skip" },
      kind: "watch",
    });
    updateJob(db, job.id, { status: "executing" });
    insertItems(db, [{ jobId: job.id, sourcePath: row.path, state: "ready" }]);
    const [found] = await tracks.preview([row.id]);
    expect(found).toHaveProperty("refused", expect.stringContaining("tracks_refused_busy"));
    expect(found!.file).toBe("Film.mkv");
  });

  it("eine neue Auswahl für eine wartende Datei geht nicht still verloren", async () => {
    const row = await film();
    tracks.start([{ fileId: row.id, remove: [2], seen: "a".repeat(64) }]);
    let refused = false;
    try {
      tracks.start([{ fileId: row.id, remove: [3], seen: "a".repeat(64) }]);
    } catch {
      refused = true;
    }
    const choice = (tracks as unknown as { tasks: { choice: { remove: number[] } }[] }).tasks[0]!.choice;
    expect(refused || choice.remove.includes(3)).toBe(true);
  });

  it("nach dem Rückgängig heißt es nicht mehr „neu geschrieben“", async () => {
    const row = await film();
    tracks.start([{ fileId: row.id, remove: [2], seen: "a".repeat(64) }]);
    Object.assign((tracks as unknown as { tasks: TrackTask[] }).tasks[0]!, { state: "done", saved: 1000 });
    await tracks.reread([row.path]);
    expect(tracks.list().filter((t) => t.state === "done")).toEqual([]);
  });

  it("Spuren entfernen zählt nicht als umbenannt", async () => {
    const row = await film();
    insertOperation(db, {
      action: "tracks",
      fromPath: row.path,
      toPath: row.path,
      size: 1,
      inode: 1,
      createdDirs: [],
      executedAt: new Date(),
    });
    expect(dashboardStats(db).renamedToday).toBe(0);
  });
});
