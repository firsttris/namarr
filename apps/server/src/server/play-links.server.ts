/**
 * Secret links with which an external player (VLC, mpv …) fetches one library file, unchanged, without the
 * session: it cannot sign in. A link opens GET and HEAD of that one file and nothing else.
 *
 * Kept in memory, only the hash of the token: a restart ends every link (the next click makes a new one),
 * and nothing that opens a file lies in the database or its backups.
 */
import { createHash, randomBytes } from "node:crypto";
import { constants } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { isInside, realpathLoose, SUBTITLE_EXTENSIONS, subtitleLanguage } from "@namarr/core";
import { rangeResponse } from "./stream.server.ts";

/** Holds a film with a long pause, or one paused over night. */
export const LINK_IDLE_MS = 12 * 3600_000;
/** However often it is used: a copied link is dead a day later. */
export const LINK_MAX_MS = 24 * 3600_000;
/** Links kept; the oldest goes first. */
export const LINK_LIMIT = 500;
/** Subtitle files handed out with one video at most. */
const SUBTITLE_LIMIT = 30;
/** Read from the file at once. */
const CHUNK = 512 * 1024;

export type LinkedFile = { id: number; path: string };

/** Which file it is, as the handle says: a name can point elsewhere a moment later. */
type Identity = { dev: bigint; ino: bigint; size: bigint; mtimeNs: bigint };

type Link = LinkedFile &
  Identity & {
    /** For a subtitle file: the video it lies next to, as the library has it. */
    video?: string;
    session?: string;
    created: number;
    used: number;
    /** Ends each transfer that runs. */
    running: Set<() => void>;
  };

/** Who asked, and whether anything was revoked since. */
type Asked = { session?: string; epoch: number; mark: number };

const hash = (token: string) => createHash("sha256").update(token).digest("hex");

/**
 * Opens the file and says what was really opened: between a check and an open by name, the name can be swapped
 * for a symlink. `undefined` unless it is a file inside `roots`. The caller closes the handle.
 */
async function openInRoots(file: string, roots: string[]): Promise<{ handle: fs.FileHandle; stat: Identity } | undefined> {
  let handle: fs.FileHandle | undefined;
  try {
    // Not blocking: a pipe put there instead would hold the open forever
    handle = await fs.open(await realpathLoose(file), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = await handle.stat({ bigint: true });
    // Where the kernel says the handle leads; a folder of the path may have been swapped too
    const opened = await fs.readlink(`/proc/self/fd/${handle.fd}`);
    for (const root of roots) {
      // A root that cannot be resolved (a dead mount) holds nothing
      const folder = await realpathLoose(root).catch(() => undefined);
      if (stat.isFile() && folder !== undefined && isInside(opened, folder)) return { handle, stat };
    }
  } catch {
    // Gone, not readable, a symlink by now
  }
  await handle?.close().catch(() => {});
  return undefined;
}

/**
 * Another device or inode is another file. A network drive may give both anew after a remount: the link ends then,
 * it never leads elsewhere.
 */
const same = (a: Identity, b: Identity) => a.dev === b.dev && a.ino === b.ino && a.size === b.size && a.mtimeNs === b.mtimeNs;

/** One answer for everything that is not a working link: it says nothing about why. */
const gone = () => new Response("Not found", { status: 404, headers: { "cache-control": "no-store" } });

export class PlayLinks {
  private readonly links = new Map<string, Link>();
  /** Raised when every link ends, and per session: a link still being made then is not handed out. */
  private epoch = 0;
  private readonly signedOut = new Map<string, number>();

  constructor(
    private readonly now: () => number = Date.now,
    /** Called while a player reads. */
    private readonly playing: () => void = () => {},
  ) {}

  /**
   * The path of a new link, `/play/<token>/<file name>`; `undefined` when the file cannot be read or lies
   * outside `roots`, or the asker was signed out meanwhile. `session`: the hash of the browser session or the
   * API token that asked, so that signing out or removing the token ends it.
   */
  create(file: LinkedFile, roots: string[], session?: string): Promise<string | undefined> {
    // Read before anything is awaited: the disk may take seconds to spin up
    return this.add(file, file.path, roots, this.asked(session));
  }

  /**
   * As `create`, with a link to each subtitle file next to the video. Those hold as long as the video is in the
   * library, under the same rules.
   */
  async createWithSubtitles(
    file: LinkedFile,
    roots: string[],
    session?: string,
  ): Promise<{ url: string; subtitles: { language: string; url: string }[] } | undefined> {
    // Once for all of them: a sign-out in between must not be missed by the later ones
    const asked = this.asked(session);
    const url = await this.add(file, file.path, roots, asked);
    if (!url) return undefined;
    const subtitles: { language: string; url: string }[] = [];
    for (const { path: beside, language } of await subtitlesBeside(file.path)) {
      const link = await this.add(file, beside, roots, asked);
      if (link) subtitles.push({ language, url: link });
    }
    return this.revoked(asked) ? undefined : { url, subtitles };
  }

  /**
   * Links to subtitle files next to this video, for one that is still to come: who asked is noted now, not when the
   * file is there.
   */
  linker(file: LinkedFile, roots: string[], session?: string): (subtitle: string) => Promise<string | undefined> {
    const asked = this.asked(session);
    return (subtitle) => this.add(file, subtitle, roots, asked);
  }

  private asked(session: string | undefined): Asked {
    return { session, epoch: this.epoch, mark: this.mark(session) };
  }

  private revoked({ session, epoch, mark }: Asked): boolean {
    return epoch !== this.epoch || mark !== this.mark(session);
  }

  private async add(file: LinkedFile, target: string, roots: string[], asked: Asked): Promise<string | undefined> {
    const found = await openInRoots(target, roots);
    if (!found) return undefined;
    await found.handle.close();
    if (this.revoked(asked)) return undefined;
    const token = randomBytes(32).toString("base64url");
    const now = this.now();
    this.prune(now);
    for (const key of this.links.keys()) {
      if (this.links.size < LINK_LIMIT) break;
      this.drop(key);
    }
    const { dev, ino, size, mtimeNs } = found.stat;
    const link = {
      id: file.id,
      path: target,
      video: target === file.path ? undefined : file.path,
      dev,
      ino,
      size,
      mtimeNs,
      session: asked.session,
      created: now,
      used: now,
      running: new Set<() => void>(),
    };
    this.links.set(hash(token), link);
    return `/play/${token}/${encodeURIComponent(path.basename(target))}`;
  }

  /** Answers a request to `/play/…`. `lookup` and `roots` are what holds now, not when the link was made. */
  async serve(request: Request, lookup: (id: number) => LinkedFile | undefined, roots: string[]): Promise<Response> {
    if (request.method !== "GET" && request.method !== "HEAD") {
      return new Response("Method not allowed", { status: 405, headers: { allow: "GET, HEAD", "cache-control": "no-store" } });
    }
    const [, , token = "", name = "", ...rest] = new URL(request.url).pathname.split("/");
    const now = this.now();
    const key = hash(token);
    const link = this.links.get(key);
    if (!link || rest.length || this.expired(link, now) || decoded(name) !== path.basename(link.path)) return gone();
    // Still in the library under this path, and still the same file there
    const found = lookup(link.id)?.path === (link.video ?? link.path) ? await openInRoots(link.path, roots) : undefined;
    if (!found) return gone();
    const { handle, stat } = found;
    // Revoked while the file was opened
    if (!same(stat, link) || this.links.get(key) !== link) {
      await handle.close().catch(() => {});
      return gone();
    }
    link.used = now;
    this.playing();
    let sends = false;
    const response = rangeResponse(request, link.path, Number(stat.size), (start, end) => {
      sends = true;
      return this.send(handle, start, end, link, request.signal);
    });
    if (!sends) await handle.close().catch(() => {});
    return response;
  }

  revokeAll(): void {
    this.epoch++;
    for (const key of this.links.keys()) this.drop(key);
  }

  revokeSession(session: string): void {
    this.signedOut.set(session, this.mark(session) + 1);
    for (const [key, link] of this.links) if (link.session === session) this.drop(key);
  }

  /**
   * The bytes from `start` to `end` of the open file, which is closed when they are sent, the player leaves, the
   * link ends or reading fails. Bun sends a stream chunked, without its Content-Length; Content-Range stays.
   */
  private send(handle: fs.FileHandle, start: number, end: number, link: Link, signal: AbortSignal): ReadableStream<Uint8Array> {
    let position = start;
    let closed = false;
    let out: ReadableStreamDefaultController<Uint8Array>;
    const close = () => {
      if (closed) return;
      closed = true;
      link.running.delete(stop);
      signal.removeEventListener("abort", close);
      // Waits for a read that runs
      void handle.close().catch(() => {});
    };
    /** The link ended: an error, so that what was sent does not pass for the whole file. */
    const stop = () => {
      if (closed) return;
      close();
      out.error(new Error("Transfer ended"));
    };
    return new ReadableStream<Uint8Array>({
      start: (controller) => {
        out = controller;
        link.running.add(stop);
        // The player left: nobody to tell anything
        signal.addEventListener("abort", close);
        if (signal.aborted) close();
      },
      pull: async (controller) => {
        if (closed) return signal.aborted ? controller.close() : undefined;
        try {
          const buffer = new Uint8Array(Math.min(CHUNK, end - position + 1));
          const { bytesRead } = buffer.length ? await handle.read(buffer, 0, buffer.length, position) : { bytesRead: 0 };
          if (closed) return;
          if (buffer.length && !bytesRead) throw new Error("The file got shorter");
          position += bytesRead;
          this.playing();
          if (bytesRead) controller.enqueue(buffer.subarray(0, bytesRead));
          if (position > end) {
            close();
            controller.close();
          }
        } catch (err) {
          if (closed) return;
          close();
          controller.error(err);
        }
      },
      cancel: close,
    });
  }

  private mark(session: string | undefined): number {
    return (session && this.signedOut.get(session)) || 0;
  }

  /** A link ends, and with it what it is sending. */
  private drop(key: string): void {
    for (const stop of [...(this.links.get(key)?.running ?? [])]) stop();
    this.links.delete(key);
  }

  private expired(link: Link, now: number): boolean {
    return now - link.used > LINK_IDLE_MS || now - link.created > LINK_MAX_MS;
  }

  private prune(now: number): void {
    for (const [key, link] of this.links) if (this.expired(link, now)) this.drop(key);
  }
}

/**
 * The subtitle files of a video: its name, then language and flags. Not VobSub (`.idx` with `.sub`): a player asks
 * for the second file by the name of the first, which a link cannot answer.
 */
export async function subtitlesBeside(video: string, limit = SUBTITLE_LIMIT): Promise<{ path: string; language: string }[]> {
  const folder = path.dirname(video);
  const fold = (s: string) => s.normalize("NFC").toLowerCase();
  const stem = `${fold(path.parse(video).name)}.`;
  const names = (await fs.readdir(folder).catch(() => [])).filter((n) => fold(n).startsWith(stem)).sort();
  const all = new Set(names.map(fold));
  return names
    .filter((name) => {
      const ext = fold(path.extname(name)).slice(1);
      if (!SUBTITLE_EXTENSIONS.includes(ext) || ext === "idx") return false;
      return !(ext === "sub" && all.has(`${fold(name).slice(0, -3)}idx`));
    })
    .slice(0, limit)
    .map((name) => {
      // A forced subtitle has a language too
      const suffix = fold(name)
        .slice(stem.length - 1)
        .replace(/\.forced(?=\.)/g, "");
      return { path: path.join(folder, name), language: subtitleLanguage(suffix) ?? "und" };
    });
}

/** One decoding, never two. */
function decoded(segment: string): string | undefined {
  try {
    return decodeURIComponent(segment);
  } catch {
    return undefined;
  }
}
