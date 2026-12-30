/**
 * A namarr as the MCP endpoint meets it: real services over an in-memory database, a Quasarr and a metadata source that
 * are faked, and the tools called through the endpoint itself.
 */
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type ProbeVerdict, Unpacker } from "@namarr/core";
import { type Db, openDatabase, setFileMedia, setMovieDetails, setSettings, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { DemoProvider, MemoryCache } from "@namarr/providers";
import { expect } from "vitest";
import { CleanupService } from "~/server/cleanup.server";
import { readEnv } from "~/server/env.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";
import { handleMcp } from "~/server/mcp.server";
import { PlayLinks } from "~/server/play-links.server";
import { QuasarrService } from "~/server/quasarr.server";
import type { Runtime } from "~/server/runtime.server";
import { UpgradeService } from "~/server/upgrade.server";
import { WatchedService } from "~/server/watched.server";

/** What a tool answers is whatever it says. */
// biome-ignore lint/suspicious/noExplicitAny: the tests look into it
type Json = any;

const silent = { info: () => {}, warn: () => {}, error: () => {} };

/** A test file says in its text what ffprobe would read from it: `1080p de,en`, with the minutes it runs if not 60. */
export const probe = async (file: string): Promise<ProbeVerdict> => {
  const [resolution = "1080p", languages = "de", minutes = "60"] = (await fs.readFile(file, "utf8")).split(/\s+/);
  return {
    info: {
      resolution,
      videoCodec: "H.264",
      videoBitRate: 5e6,
      duration: Number(minutes) * 60,
      bitDepth: 8,
      frameRate: 23.976,
      width: 1920,
      height: 1080,
      interlaced: false,
      chapters: 0,
      fonts: 0,
      audio: languages.split(",").map((language) => ({ codec: "ac3", channels: 6, language, sampleRate: 48_000, bitRate: 640_000 })),
      subtitles: [],
    },
  };
};

/** The demo catalog, plus films of a series of films that the library does not have. */
export class FakeSource extends DemoProvider {
  override async details(kind: "movie" | "series", id: string, opts?: Parameters<DemoProvider["details"]>[2]) {
    if (id === "604")
      return {
        provider: "tmdb" as const,
        id,
        kind: "movie" as const,
        title: "The Matrix Reloaded",
        year: 2003,
        ids: { tmdb: id, imdb: "tt0234215" },
      };
    return super.details(kind, id, opts);
  }
}

type Release = { id: string; title: string; size_bytes?: number };
type Download = {
  id: string;
  title: string;
  category: string;
  release_id: string;
  state: string;
  import_ready?: boolean;
  output_path?: string;
  progress?: { percent: number };
  error?: { code: string; message: string };
  interaction?: { url: string };
};

export class FakeQuasarr {
  releases: Release[] = [];
  downloads = new Map<string, Download>();
  requests: { method: string; url: string }[] = [];
  /** Answer to the next request instead: an HTTP status with Quasarr's error, or a thrown error. */
  failWith?: { status: number; code: string; message: string } | Error;

  fetch = (async (input: string | URL, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = init?.method ?? "GET";
    this.requests.push({ method, url: String(input) });
    if (this.failWith instanceof Error) throw this.failWith;
    if (this.failWith) {
      const { status, code, message } = this.failWith;
      return Response.json({ error: { code, message } }, { status });
    }
    if (url.pathname === "/api/v1/releases") return Response.json({ items: this.releases, complete: true });
    if (url.pathname.endsWith("/retry")) {
      const d = this.downloads.get(decodeURIComponent(url.pathname.split("/").at(-2)!))!;
      Object.assign(d, { state: "queued", error: undefined });
      return Response.json({ download: d });
    }
    if (method === "POST") {
      const { release_id, download_category } = JSON.parse(init!.body as string);
      const release = this.releases.find((r) => r.id === release_id)!;
      const download = {
        id: `pkg-${this.downloads.size + 1}`,
        title: release.title,
        category: download_category,
        release_id,
        state: "queued",
      };
      this.downloads.set(download.id, download);
      return Response.json({ download });
    }
    const ids = url.searchParams.get("ids")?.split(",") ?? [];
    return Response.json({
      items: ids.flatMap((id) => this.downloads.get(id) ?? []),
      missing_ids: ids.filter((id) => !this.downloads.has(id)),
      downloader_connected: true,
    });
  }) as unknown as typeof fetch;
}

export type Harness = Awaited<ReturnType<typeof harness>>;

export async function harness(options: { env?: Record<string, string>; quasarr?: boolean } = {}) {
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-mcp-")));
  const at = (...p: string[]) => path.join(tmp, ...p);
  for (const dir of ["dl", "mv", "tv"]) await fs.mkdir(at(dir));
  const db: Db = openDatabase(":memory:");
  setSettings(db, {
    language: "de-DE",
    folders: [
      { path: at("dl"), name: "dl", kind: "folder" },
      { path: at("mv"), name: "mv", kind: "movies", default: true },
      { path: at("tv"), name: "tv", kind: "series", default: true },
    ],
    ...(options.quasarr === false ? {} : { quasarr: { url: "http://quasarr.test", apiKey: "quasarr-secret-key" } }),
  });
  const bus = new EventBus();
  const provider = () => new FakeSource();
  const fake = new FakeQuasarr();
  let library!: LibraryService;
  const jobs = new JobService({
    db,
    bus,
    provider,
    log: silent as never,
    probe: async (file) => {
      const found = await probe(file);
      return found && "info" in found ? found.info : undefined;
    },
    notify: async () => {},
    notifyInbox: async () => {},
    renamed: (ids) => void library.syncRenamedItems(ids),
    onUndone: (ops) => library.syncUndoneOperations(ops),
  });
  library = new LibraryService({ db, bus, jobs, provider, log: silent });
  const quasarr = new QuasarrService({ db, bus, jobs, envPathMap: [], log: silent, fetch: fake.fetch });
  const watched = new WatchedService({
    db,
    bus,
    log: silent,
    pathMap: [],
    inFileQueue: (work) => jobs.inFileQueue(work),
    settleFirst: () => jobs.settleFirst(),
    refresh: async () => {},
  });
  const logged: unknown[] = [];
  const rt = {
    env: readEnv(options.env ?? {}),
    db,
    bus,
    cache: new MemoryCache(),
    jobs,
    library,
    quasarr,
    upgrade: new UpgradeService({ db, jobs, quasarr, probe }),
    watched,
    cleanup: new CleanupService({ db, watched }),
    unpacker: new Unpacker(),
    links: new PlayLinks(),
    provider,
    log: { ...silent, warn: (o: unknown) => void logged.push(o), error: (o: unknown) => void logged.push(o) } as never,
    startedAt: new Date(),
    preparedUndos: new Map(),
  } as unknown as Runtime;

  let nextId = 1;
  const rpc = async (method: string, params?: unknown) => {
    const res = await handleMcp(
      rt,
      new Request("http://namarr:8420/api/mcp", {
        method: "POST",
        headers: { "content-type": "application/json", accept: "application/json, text/event-stream", host: "namarr:8420" },
        body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
      }),
    );
    expect(res.status).toBe(200);
    return (await res.json()) as { result: Record<string, Json>; error?: { code: number; message: string } };
  };
  /** A result as JSON; an error as the text the model reads. Every answer is kept for checks on what leaked. */
  const answers: string[] = [];
  const call = async (name: string, args: object = {}) => {
    const { result, error } = await rpc("tools/call", { name, arguments: args });
    if (error) return { isError: true, data: error.message as Json };
    const text: string = result.content[0].text;
    answers.push(text);
    const isError = Boolean(result.isError);
    let data: Json = text;
    try {
      data = JSON.parse(text);
    } catch {
      // a plain sentence
    }
    return { isError, data };
  };

  const write = async (file: string, text = "1080p de") => {
    await fs.mkdir(path.dirname(at(file)), { recursive: true });
    await fs.writeFile(at(file), text);
    return at(file);
  };
  const exists = (file: string) =>
    fs.access(file).then(
      () => true,
      () => false,
    );

  /** A film or series in the library with these files; ids are those of the demo catalog. */
  const inLibrary = async (
    title: { id: string; kind: "movie" | "series"; title: string; year: number; imdbId?: string; collectionId?: string },
    files: { file: string; season?: number; episode?: number; text?: string }[] = [],
  ) => {
    const root = at(title.kind === "movie" ? "mv" : "tv");
    const row = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: title.id,
      kind: title.kind,
      title: title.title,
      year: title.year,
      imdbId: title.imdbId,
      tmdbId: title.id,
      rootFolder: root,
    });
    if (title.collectionId) setMovieDetails(db, row, { runtime: null, collectionId: title.collectionId, tmdbId: title.id });
    for (const f of files) {
      const text = f.text ?? "1080p de";
      const full = await write(f.file, text);
      const fileRow = upsertLibraryFile(db, { titleId: row.id, path: full, size: text.length, season: f.season, episode: f.episode });
      const st = await fs.stat(full);
      const read = await probe(full);
      if (read && "info" in read) {
        const i = read.info;
        setFileMedia(
          db,
          fileRow,
          { ...i, size: st.size, mtime: Math.round(st.mtimeMs), audio: i.audio, subtitles: i.subtitles } as never,
          [],
        );
      }
    }
    if (title.kind === "series") await library.refreshSeries(row.id);
    return row.id;
  };

  /** Quasarr has loaded a download: its files lie in the download folder under `name`. */
  const arrive = async (downloadId: string, files: Record<string, string>, folder = downloadId) => {
    for (const [name, text] of Object.entries(files)) await write(`dl/${folder}/${name}`, text);
    Object.assign(fake.downloads.get(downloadId)!, { state: "completed", import_ready: true, output_path: at("dl", folder) });
  };

  return {
    tmp,
    at,
    db,
    rt,
    fake,
    jobs,
    library,
    rpc,
    call,
    answers,
    logged,
    write,
    exists,
    inLibrary,
    arrive,
    close: async () => {
      await jobs.idle();
      await fs.rm(tmp, { recursive: true, force: true });
    },
  };
}
