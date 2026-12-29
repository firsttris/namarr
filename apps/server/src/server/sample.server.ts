import { randomBytes } from "node:crypto";
import * as fsSync from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import {
  type Capabilities,
  type Choice,
  capabilities,
  checkHdr,
  choiceKey,
  type Estimate,
  encodeScene,
  estimate,
  type Measure,
  measureSource,
  msg,
  pickScenes,
  pictureFilters,
  readVideo,
  resolveInRoots,
  type Scene,
  type SourceScene,
  takePicture,
  type VideoSource,
} from "@namarr/core";
import { allowedRoots, type Db, getLibraryFileById, getSettings } from "@namarr/db";
import { type AuthContext, isAuthenticated } from "./auth.server.ts";
import { streamMediaFile } from "./stream.server.ts";

/**
 * Trying out what converting a video would do: a few scenes are converted into temporary files, with pictures to
 * compare and an estimate for the whole file. The video itself is only read. One at a time; everything it writes is
 * in one folder, which is emptied at the start and the end of namarr, after some hours, and on request.
 */

/** A result waits this long for the user. */
const TTL_MS = 6 * 3600_000;
/** A sample that is not done by then is stopped. */
const TIME_LIMIT_MS = 2 * 3600_000;
/** Videos whose results are kept, and how much they may take on the disk. */
const KEPT = 3;
const MAX_BYTES = 2 * 1024 ** 3;
/** Left free on the disk besides what the sample is expected to take. */
const SPARE_BYTES = 200 * 1024 ** 2;

export type SampleScene = Scene & { old?: string };

export type Variant = {
  key: string;
  choice: Choice;
  state: "running" | "done" | "failed";
  /** 0 to 1. */
  progress: number;
  /** A message (`msg`). */
  error?: string;
  estimate?: Estimate;
  /** By scene: the converted clip and its picture. */
  scenes?: { clip: string; picture: string }[];
};

export type SampleSession = {
  id: string;
  fileId: number;
  scenes: SampleScene[];
  variants: Variant[];
  /** The pictures of an HDR video are shown as on an ordinary screen, or flat where ffmpeg cannot. */
  hdr?: "HDR10" | "HLG";
  toneMapped: boolean;
};

export type SampleState = {
  name: string;
  size: number;
  /** Why this video is not tried (`msg`). */
  refused?: string;
  can: Capabilities;
  hdr?: "HDR10" | "HLG";
  /** Not Matroska: where a device only cannot open the container, no converting is needed. */
  repack: boolean;
  /** The source has more colour resolution than a converted one. */
  reducedColor?: boolean;
  /** The sample that runs, if it is not of this video. */
  busy?: { fileId: number; name: string };
  session?: SampleSession;
};

/** `before`: the result of the same choice, kept until the new try has one. */
type HeldVariant = Variant & { before?: Variant };

type Held = Omit<SampleSession, "variants"> & {
  name: string;
  /** The video as it was when it was looked at. */
  seen: string;
  usedAt: number;
  video: VideoSource;
  variants: HeldVariant[];
  /** Numbers the runs: each writes files of its own, so a new try does not touch the result before. */
  runs: number;
  source: SourceScene[];
};

type Running = { fileId: number; name: string; controller: AbortController; done: Promise<void> };

export type SampleDeps = {
  db: Db;
  log: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
  ffmpeg: string;
  ffprobe: string;
  /** Where the temporary files go; nothing else may be in there. */
  dir: string;
  timeLimitMs?: number;
  now?: () => number;
  maxBytes?: number;
  freeBytes?: (dir: string) => Promise<number>;
  /** How long the scenes really took, for the estimates of this machine; not asked while a file is converted. */
  measured?: (choice: Choice, size: [number, number], pixels: number, seconds: number) => void;
};

/** The folders namarr makes, named by the session: nothing else is ever removed. */
const OWN_FOLDER = /^[0-9a-f]{32}$/;

/** Leaves one processor to the rest of the machine. */
const threads = () => Math.max(1, os.availableParallelism() - 1);

const freeBytes = async (dir: string) => {
  const found = await fs.statfs(dir);
  return found.bavail * found.bsize;
};

export class SampleService {
  private readonly sessions = new Map<number, Held>();
  private running?: Running;
  private can?: Capabilities;
  private readonly looked = new Map<number, { seen: string; video: VideoSource | { refused: string } }>();
  private readonly timer: ReturnType<typeof setInterval>;
  private readonly now: () => number;
  private readonly maxBytes: number;

  constructor(private readonly deps: SampleDeps) {
    this.now = deps.now ?? Date.now;
    this.maxBytes = deps.maxBytes ?? MAX_BYTES;
    // What a crash or a restart left
    this.empty();
    this.timer = setInterval(() => this.sweep(), 10 * 60_000);
    this.timer.unref();
  }

  get active(): boolean {
    return Boolean(this.running);
  }

  private async capabilities(): Promise<Capabilities> {
    // Asked again until ffmpeg is there, so a later installation counts
    if (!this.can?.ffmpeg) this.can = await capabilities(this.deps.ffmpeg);
    return this.can;
  }

  private row(fileId: number) {
    const row = getLibraryFileById(this.deps.db, fileId);
    if (!row) throw new Error(msg("common_notFound"));
    return row;
  }

  /** The file inside a library folder, and what tells whether it is still the same. */
  private async open(file: string): Promise<{ path: string; seen: string; size: number }> {
    const real = await resolveInRoots(file, allowedRoots(getSettings(this.deps.db)));
    const stat = await fs.stat(real).catch(() => undefined);
    if (!stat?.isFile()) throw new Error(msg("sample_refused_missing"));
    return { path: real, seen: `${stat.size}:${Math.round(stat.mtimeMs)}:${real}`, size: stat.size };
  }

  private async look(fileId: number, file: string, seen: string) {
    const known = this.looked.get(fileId);
    if (known?.seen === seen) return known.video;
    const video = await readVideo(file, { ffprobe: this.deps.ffprobe });
    // A call that failed is asked again next time
    if (!("refused" in video && video.retry)) this.looked.set(fileId, { seen, video });
    // A few are enough: asked while its dialog is open
    for (const old of [...this.looked.keys()].slice(0, -20)) this.looked.delete(old);
    return video;
  }

  async state(fileId: number): Promise<SampleState> {
    const row = this.row(fileId);
    const can = await this.capabilities();
    const name = path.basename(row.path);
    const busy = this.running && this.running.fileId !== fileId ? { fileId: this.running.fileId, name: this.running.name } : undefined;
    const state: SampleState = { name, size: row.size, can, repack: !/\.mkv$/i.test(row.path), busy };
    let found: Awaited<ReturnType<SampleService["open"]>>;
    try {
      found = await this.open(row.path);
    } catch {
      this.drop(fileId);
      return { ...state, refused: msg("sample_refused_missing") };
    }
    state.size = found.size;
    const session = this.sessions.get(fileId);
    // The file is another one now: what was tried says nothing about it. A failure stays, it says just that
    const stale = session && session.seen !== found.seen && session.variants.some((v) => v.state === "done");
    if (stale && this.running?.fileId !== fileId) this.drop(fileId);
    const video = await this.look(fileId, found.path, found.seen);
    if ("refused" in video) return { ...state, refused: video.refused };
    const held = this.sessions.get(fileId);
    if (held) {
      held.usedAt = this.now();
      const { id, scenes, variants, hdr, toneMapped } = held;
      state.session = { id, fileId, scenes, variants: variants.map(({ before: _, ...v }) => v), hdr, toneMapped };
    }
    return { ...state, hdr: video.hdr, reducedColor: video.reducedColor };
  }

  /** Starts one variant; throws right away when it cannot begin. The work goes on in the background. */
  async start(fileId: number, choice: Choice): Promise<void> {
    if (this.running) throw new Error(msg("sample_error_busy", { name: this.running.name }));
    const row = this.row(fileId);
    const name = path.basename(row.path);
    const controller = new AbortController();
    const running: Running = { fileId, name, controller, done: Promise.resolve() };
    // Taken at once: two clicks start one
    this.running = running;
    try {
      const { session, variant } = await this.prepare(fileId, row.path, name, choice);
      // Cancelled while the file was looked at: nothing may stay behind as running
      if (controller.signal.aborted) {
        this.takeBack(session, variant);
        if (!session.variants.length) this.drop(fileId);
        controller.signal.throwIfAborted();
      }
      running.done = this.run(session, variant, controller).finally(() => {
        if (this.running === running) this.running = undefined;
      });
    } catch (e) {
      if (this.running === running) this.running = undefined;
      throw e;
    }
  }

  private async prepare(fileId: number, file: string, name: string, choice: Choice) {
    const can = await this.capabilities();
    if (!can.ffmpeg) throw new Error(msg("sample_error_noFfmpeg"));
    if (!can[choice.format]) throw new Error(msg("sample_error_noEncoder", { format: choice.format === "av1" ? "AV1" : "H.265" }));
    const found = await this.open(file);
    const video = await this.look(fileId, found.path, found.seen);
    if ("refused" in video) throw new Error(video.refused);
    // 4:2:0 has one colour for two by two pixels, and x265 takes no half ones
    if (choice.format === "h265" && (video.width % 2 || video.height % 2)) throw new Error(msg("sample_error_oddSize"));

    let session = this.sessions.get(fileId);
    if (session && session.seen !== found.seen) {
      this.drop(fileId);
      session = undefined;
    }
    const scenes = session?.scenes ?? pickScenes(video.duration);
    // What the scenes of the source take, twice over for what is converted, and the pictures
    const seconds = scenes.reduce((sum, s) => sum + s.length, 0);
    const need = Math.round(((found.size / video.duration) * seconds * 2 + scenes.length * 2 * video.width * video.height) * 1.1);
    await this.makeRoom(need, fileId);
    if (!session) {
      session = {
        id: randomBytes(16).toString("hex"),
        fileId,
        name,
        seen: found.seen,
        usedAt: this.now(),
        video,
        source: [],
        scenes,
        variants: [],
        runs: 0,
        hdr: video.hdr,
        toneMapped: Boolean(video.hdr) && can.toneMap,
      };
      this.sessions.set(fileId, session);
    }
    const key = choiceKey(choice);
    const variant: HeldVariant = { key, choice, state: "running", progress: 0 };
    const at = session.variants.findIndex((v) => v.key === key);
    const old = session.variants[at];
    if (old?.state === "done") variant.before = old;
    if (at < 0) session.variants.push(variant);
    else session.variants[at] = variant;
    return { session, variant };
  }

  private folder(session: { id: string }) {
    return path.join(this.deps.dir, session.id);
  }

  /** Older results go until there is room; without it nothing begins. */
  private async makeRoom(need: number, keep: number): Promise<void> {
    if (need > this.maxBytes) throw new Error(msg("sample_error_tooLarge"));
    await fs.mkdir(this.deps.dir, { recursive: true });
    const oldest = () => [...this.sessions.values()].filter((s) => s.fileId !== keep).sort((a, b) => a.usedAt - b.usedAt)[0];
    for (;;) {
      const used = await this.used();
      const free = await (this.deps.freeBytes ?? freeBytes)(this.deps.dir);
      const others = this.sessions.size - (this.sessions.has(keep) ? 1 : 0);
      if (used + need <= this.maxBytes && free >= need + SPARE_BYTES && others < KEPT) return;
      const next = oldest();
      if (!next) break;
      this.drop(next.fileId);
    }
    if ((await (this.deps.freeBytes ?? freeBytes)(this.deps.dir)) < need + SPARE_BYTES) {
      throw new Error(msg("sample_error_space", { size: Math.ceil((need + SPARE_BYTES) / 1024 ** 2) }));
    }
    if ((await this.used()) + need > this.maxBytes) throw new Error(msg("sample_error_tooLarge"));
  }

  private async used(): Promise<number> {
    let sum = 0;
    for (const session of this.sessions.values()) {
      const folder = this.folder(session);
      for (const name of await fs.readdir(folder).catch(() => [])) {
        sum += (await fs.stat(path.join(folder, name)).catch(() => undefined))?.size ?? 0;
      }
    }
    return sum;
  }

  private async run(session: Held, variant: HeldVariant, controller: AbortController): Promise<void> {
    const folder = this.folder(session);
    const limit = AbortSignal.timeout(this.deps.timeLimitMs ?? TIME_LIMIT_MS);
    const signal = AbortSignal.any([controller.signal, limit]);
    const tools = { ffmpeg: this.deps.ffmpeg, ffprobe: this.deps.ffprobe, signal };
    const { video, scenes } = session;
    const made: NonNullable<Variant["scenes"]> = [];
    const measures: Measure[] = [];
    session.runs++;
    const prefix = `${variant.key}-r${session.runs}`;
    try {
      await fs.mkdir(folder, { recursive: true });
      const filters = pictureFilters(video, session.toneMapped);
      for (const [i, scene] of scenes.entries()) {
        const share = (part: number) => {
          variant.progress = (i + Math.min(1, part)) / scenes.length;
        };
        session.source[i] ??= await measureSource(video, scene, tools);
        const source = session.source[i]!;
        const clip = `${prefix}-s${i}.mkv`;
        const encoded = await encodeScene(video, scene, variant.choice, path.join(folder, clip), {
          ...tools,
          threads: threads(),
          maxBytes: await this.room(),
          onTime: (seconds) => share((seconds / scene.length) * 0.9),
        });
        if (i === 0) await checkHdr(video, path.join(folder, clip), tools);
        const frame = Math.min(Math.floor(source.sourceFrames / 2), encoded.encodedFrames - 1);
        const old = `s${i}-old.jpg`;
        if (!session.scenes[i]!.old) {
          await takePicture({ file: video.file, scene }, frame, filters, path.join(folder, old), tools);
          session.scenes[i]!.old = old;
        }
        const picture = `${prefix}-s${i}.jpg`;
        await takePicture({ file: path.join(folder, clip) }, frame, filters, path.join(folder, picture), tools);
        made.push({ clip, picture });
        measures.push({ ...source, ...encoded, length: scene.length });
        share(1);
      }
      if ((await this.open(video.file).catch(() => undefined))?.seen !== session.seen) throw new Error(msg("sample_error_changed"));
      const stat = await fs.stat(video.file);
      const length = scenes.reduce((sum, s) => sum + s.length, 0);
      const other = session.source.reduce((sum, s) => sum + s.otherBytes, 0) / length;
      const pixels = measures.reduce((sum, m) => sum + m.encodedFrames, 0) * video.width * video.height;
      this.deps.measured?.(
        variant.choice,
        [video.width, video.height],
        pixels,
        measures.reduce((sum, m) => sum + m.seconds, 0),
      );
      variant.scenes = made;
      variant.estimate = estimate({ size: stat.size, duration: video.duration, otherBytesPerSecond: other }, measures);
      variant.state = "done";
      variant.progress = 1;
      for (const file of variant.before?.scenes?.flatMap((s) => [s.clip, s.picture]) ?? []) {
        await fs.rm(path.join(folder, file), { force: true });
      }
      delete variant.before;
      this.deps.log.info({ file: video.file, choice: variant.key, seconds: measures.reduce((s, m) => s + m.seconds, 0) }, "Sample made");
    } catch (e) {
      for (const name of await fs.readdir(folder).catch(() => [])) {
        if (name.startsWith(`${prefix}-`)) await fs.rm(path.join(folder, name), { force: true });
      }
      const cancelled = controller.signal.aborted;
      const changed = !cancelled && (await this.open(video.file).catch(() => undefined))?.seen !== session.seen;
      const error = changed ? msg("sample_error_changed") : limit.aborted ? msg("sample_error_timeLimit") : (e as Error).message;
      // Cancelled: nothing to report, and the result before stands. After a failure it stands too, with the reason;
      // not for a file that is another one now
      if (cancelled) this.takeBack(session, variant);
      else if (variant.before && !changed) this.takeBack(session, variant, error);
      else {
        variant.state = "failed";
        variant.error = error;
        delete variant.before;
      }
      // Without any result nothing is worth keeping
      if (session.variants.every((v) => v.state !== "done")) {
        await fs.rm(folder, { recursive: true, force: true });
        for (const scene of session.scenes) delete scene.old;
      }
      if (!cancelled) this.deps.log.warn({ file: video.file, choice: variant.key, error: (e as Error).message }, "Sample failed");
    }
  }

  /** A try that came to nothing makes way for the result it was to replace, if there is one. */
  private takeBack(session: Held, variant: HeldVariant, error?: string): void {
    const { before } = variant;
    session.variants = session.variants.flatMap((v) => (v !== variant ? [v] : before ? [{ ...before, error }] : []));
  }

  /** How much ffmpeg may write now: what is left of the folder's limit, and never the last of the disk. */
  private async room(): Promise<number> {
    const free = await (this.deps.freeBytes ?? freeBytes)(this.deps.dir);
    const room = Math.min(this.maxBytes - (await this.used()), free - SPARE_BYTES);
    if (room <= 0) throw new Error(msg("sample_error_space", { size: Math.ceil(SPARE_BYTES / 1024 ** 2) }));
    return room;
  }

  /** Stops what runs for this video; what was done before stays. */
  async cancel(fileId: number): Promise<void> {
    const running = this.running;
    if (running?.fileId !== fileId) return;
    running.controller.abort(new Error("cancelled"));
    await running.done;
    const session = this.sessions.get(fileId);
    if (!session) return;
    if (!session.variants.length) this.drop(fileId);
  }

  /** Stops and removes everything of this video. */
  async close(fileId: number): Promise<void> {
    await this.cancel(fileId);
    this.drop(fileId);
  }

  private drop(fileId: number): void {
    const session = this.sessions.get(fileId);
    if (!session) return;
    if (this.running?.fileId === fileId) this.running.controller.abort(new Error("dropped"));
    this.sessions.delete(fileId);
    fsSync.rmSync(this.folder(session), { recursive: true, force: true });
  }

  /** Puts away what nobody has looked at for hours. */
  sweep(): void {
    for (const session of [...this.sessions.values()]) {
      if (this.running?.fileId !== session.fileId && this.now() - session.usedAt > TTL_MS) this.drop(session.fileId);
    }
  }

  /**
   * Removes what namarr put into the folder of the temporary files. The folder itself stays, it may be a link to
   * another disk, and so does anything else in it. A failure is no reason not to start or stop namarr.
   */
  private empty(): void {
    try {
      if (!fsSync.existsSync(this.deps.dir)) return;
      for (const entry of fsSync.readdirSync(this.deps.dir, { withFileTypes: true })) {
        if (entry.isDirectory() && OWN_FOLDER.test(entry.name)) {
          fsSync.rmSync(path.join(this.deps.dir, entry.name), { recursive: true, force: true });
        }
      }
    } catch (err) {
      this.deps.log.error({ err }, "The temporary files of the samples could not be removed");
    }
  }

  stop(): void {
    clearInterval(this.timer);
    this.running?.controller.abort(new Error("stopping"));
    this.sessions.clear();
    this.empty();
  }

  /** A file of a result, only by a name the result itself has: never a path from outside. */
  file(sessionId: string, name: string): { path: string; download: string } | undefined {
    const session = [...this.sessions.values()].find((s) => s.id === sessionId);
    if (!session) return undefined;
    const stem = path.basename(session.name, path.extname(session.name));
    const found = session.scenes.findIndex((s) => s.old === name);
    let download = found < 0 ? undefined : `${stem} - ${found + 1} original.jpg`;
    for (const variant of session.variants) {
      for (const [i, scene] of (variant.scenes ?? []).entries()) {
        const label = `${stem} - ${i + 1} ${variant.choice.format === "av1" ? "AV1" : "H.265"} ${variant.choice.quality}`;
        if (scene.clip === name) download = `${label}.mkv`;
        if (scene.picture === name) download = `${label}.jpg`;
      }
    }
    if (!download) return undefined;
    session.usedAt = this.now();
    return { path: path.join(this.folder(session), name), download };
  }
}

/** `/api/sample/:sessionId/:name`: a picture or a converted scene, for a logged-in user only. */
export async function serveSample(
  rt: AuthContext & { samples: SampleService },
  request: Request,
  sessionId: string,
  name: string,
): Promise<Response> {
  if (!isAuthenticated(rt, request.headers)) return new Response("Unauthorized", { status: 401 });
  const found = rt.samples.file(sessionId, name);
  if (!found) return new Response("Not found", { status: 404 });
  const response = await streamMediaFile(found.path, request);
  if (found.path.endsWith(".jpg")) response.headers.set("content-type", "image/jpeg");
  if (new URL(request.url).searchParams.has("download")) {
    response.headers.set("content-disposition", `attachment; filename*=UTF-8''${encodeURIComponent(found.download)}`);
  }
  return response;
}
