import { type ChildProcess, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { msg } from "../i18n.ts";
import { pacer } from "../pace.ts";
import { AUDIO_EXTENSIONS, SUBTITLE_EXTENSIONS, VIDEO_EXTENSIONS } from "../parser/index.ts";
import { type ArchiveSet, archiveSets, packedIn } from "./names.ts";

export * from "./names.ts";

/** What is taken out of an archive; everything else in it is ignored, archives too. */
const USEFUL = new Set([...VIDEO_EXTENSIONS, ...SUBTITLE_EXTENSIONS, ...AUDIO_EXTENSIONS, "nfo", "lrc"]);

const MB = 1024 ** 2;
export const UNPACK_LIMITS = {
  /** All files of an archive together. */
  bytes: 1024 ** 4,
  /** Video and audio are compressed already: what grows more than this is an archive bomb. */
  ratio: 20,
  /** Small texts shrink a lot: up to this much, the ratio does not count. */
  ratioFrom: 100 * MB,
  /** Useful files in one archive. */
  files: 1000,
  /** What 7-Zip may print about an archive. */
  listing: 16 * MB,
  /** Memory an archive may ask for to be unpacked. */
  dictionary: 1024 * MB,
  /** Free space that has to be left. */
  reserve: 256 * MB,
  listMs: 120_000,
  /** Neither data nor progress for so long: it hangs. */
  stallMs: 600_000,
  /** How long the answer that the program is missing holds: it may be installed meanwhile. */
  askAgainMs: 60_000,
};
export type UnpackLimits = typeof UNPACK_LIMITS;

export type UnpackProblem = "tool" | "missing" | "encrypted" | "damaged" | "unsafe" | "tooLarge" | "space" | "changed" | "stalled";

/** Thrown for everything that is wrong with an archive; the message is for the user. */
export class UnpackError extends Error {
  constructor(
    readonly problem: UnpackProblem,
    message: string,
  ) {
    super(message);
    this.name = "UnpackError";
  }
}

export type PackedFile = {
  /** As 7-Zip prints it and wants it back. */
  name: string;
  /** With `/` between folders. */
  path: string;
  size: number;
  /** Entries below a "folder" of the same name: they would come out with the file. */
  below?: string[];
};

export type UnpackerState = "ok" | "noRar" | "missing";

/** The magic bytes decide what 7-Zip opens it as: it knows many more formats, down to disk images. */
const TYPES: [magic: string, type: string][] = [
  ["526172211a0700", "Rar"],
  ["526172211a070100", "Rar5"],
  ["504b0304", "zip"],
  ["504b0506", "zip"],
  // First volume of a zip that was split while packing
  ["504b0708", "zip"],
  ["377abcaf271c", "7z"],
];

const SEPARATOR = "-".repeat(10);
/** So many entries below a file's name are left out one by one. */
const MAX_BELOW = 100;

/** Control characters, a way out of the folder, or an absolute path. */
const UNSAFE = /[\p{Cc}\u2028\u2029]|^\/|^[a-z]:|(?:^|\/)\.\.(?:\/|$)/iu;

/**
 * 7-Zip as a separate program. It never writes a file: it lists an archive, or gives one file of it on its
 * standard output, and namarr writes that itself. So no name, link or device in an archive can reach the disk.
 */
export class Unpacker {
  private state?: { answer: Promise<{ command: string; state: UnpackerState }>; until: number };
  private readonly limits: UnpackLimits;

  constructor(
    private readonly commands: string[] = ["7zz", "7z"],
    limits: Partial<UnpackLimits> = {},
    private readonly freeSpace: (dir: string) => Promise<number> = freeBytes,
  ) {
    this.limits = { ...UNPACK_LIMITS, ...limits };
  }

  /** Whether the program is there, and whether it can read RAR (Debian has that in a package of its own). */
  async available(): Promise<UnpackerState> {
    return (await this.find()).state;
  }

  private find() {
    if (!this.state || Date.now() >= this.state.until) {
      const answer = this.look();
      this.state = { answer, until: Date.now() + this.limits.askAgainMs };
    }
    return this.state.answer;
  }

  private async look(): Promise<{ command: string; state: UnpackerState }> {
    let found: { command: string; state: UnpackerState } | undefined;
    for (const command of this.commands) {
      const out = await this.capture(command, ["i"]).catch(() => undefined);
      if (out?.code !== 0) continue;
      if (/\bRar5\b/.test(out.stdout)) return { command, state: "ok" };
      found ??= { command, state: "noRar" };
    }
    return found ?? { command: "", state: "missing" };
  }

  private async tool(type: string): Promise<string> {
    const { command, state } = await this.find();
    if (state === "missing") throw new UnpackError("tool", msg("unpack_error_noTool"));
    if (state === "noRar" && type.startsWith("Rar")) throw new UnpackError("tool", msg("unpack_error_noRar"));
    return command;
  }

  /** The useful files in an archive. Throws an `UnpackError` for everything that speaks against unpacking it. */
  async list(set: ArchiveSet): Promise<PackedFile[]> {
    if (set.missing) throw new UnpackError("missing", msg("unpack_error_missing", { name: set.missing }));
    const volumes = await sizes(set);
    // A placeholder of the client; 7-Zip lists such a set without a word
    const empty = volumes.findIndex((v) => v.size === 0);
    if (empty >= 0) throw new UnpackError("missing", msg("unpack_error_missing", { name: path.basename(set.volumes[empty]!) }));
    const type = await typeOf(set.first);
    const command = await this.tool(type);
    const { code, stdout, stderr } = await this.capture(command, ["l", "-slt", ...COMMON, `-t${type}`, "--", set.first]);
    const { head, entries } = await parseListing(stdout);
    // The error texts name the archive, whatever that is called
    if (code !== 0) throw problemOf(`${head}\n${stderr}`.replaceAll(set.first, ""), set);
    // 7-Zip finds volumes by name, also ones that are only links to somewhere else
    const used = Math.max(0, ...[...head.matchAll(/^Volumes = (\d{1,9})$/gm)].map((m) => Number(m[1])));
    if (used > set.volumes.length) throw new UnpackError("missing", msg("unpack_error_incomplete", { name: path.basename(set.first) }));

    const packed = volumes.reduce((sum, v) => sum + v.size, 0);
    const files: PackedFile[] = [];
    const byPath = new Map<string, PackedFile>();
    const all: { name: string; path: string }[] = [];
    let total = 0;
    const breathe = pacer();
    for (const field of entries) {
      await breathe();
      const name = field.get("Path")!;
      if (field.get("Folder") === "+") continue;
      const clean = name.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
      if (UNSAFE.test(clean) || clean.length > 1000) throw new UnpackError("unsafe", msg("unpack_error_unsafe"));
      all.push({ name, path: clean });
      if (!USEFUL.has(path.extname(clean).slice(1).toLowerCase()) || path.basename(clean).startsWith(".") || isSpecial(field)) continue;
      if (field.get("Encrypted") === "+") throw new UnpackError("encrypted", msg("unpack_error_encrypted"));
      const size = Number(field.get("Size") || Number.NaN);
      if (!Number.isSafeInteger(size) || size < 0) throw new UnpackError("damaged", msg("unpack_error_damaged"));
      // Two files of one name: 7-Zip would give both in one stream
      if (byPath.has(clean)) throw new UnpackError("unsafe", msg("unpack_error_unsafe"));
      total += size;
      const { bytes, ratio, ratioFrom, dictionary } = this.limits;
      if (total > bytes || total > packed * ratio + ratioFrom || dictionaryOf(field.get("Method") ?? "") > dictionary)
        throw new UnpackError("tooLarge", msg("unpack_error_tooLarge"));
      const file: PackedFile = { name, path: clean, size };
      files.push(file);
      byPath.set(clean, file);
      if (files.length > this.limits.files) throw new UnpackError("tooLarge", msg("unpack_error_tooMany", { max: this.limits.files }));
    }
    for (const entry of all) {
      await breathe();
      for (let at = entry.path.indexOf("/"); at > 0; at = entry.path.indexOf("/", at + 1)) {
        const file = byPath.get(entry.path.slice(0, at));
        if (!file) continue;
        file.below = [...(file.below ?? []), entry.name];
        if (file.below.length > MAX_BELOW) throw new UnpackError("unsafe", msg("unpack_error_unsafe"));
      }
    }
    return this.reachable(command, type, set, files);
  }

  /**
   * Asks 7-Zip for these files by name, as unpacking will. One it does not find then has a name that got lost on the
   * way (another encoding, a line break), or is none: a comment in the archive can look like part of the listing.
   */
  private async reachable(command: string, type: string, set: ArchiveSet, files: PackedFile[]): Promise<PackedFile[]> {
    const found = new Set<string>();
    for (let from = 0; from < files.length; ) {
      const names: string[] = [];
      for (let length = 0; from < files.length && length < 50_000; from++) {
        names.push(files[from]!.name);
        length += Buffer.byteLength(files[from]!.name);
      }
      const { stdout } = await this.capture(command, ["l", "-ba", ...COMMON, `-t${type}`, "--", set.first, ...names]);
      // Date, attributes and two sizes of 12 digits; a larger one moves the name
      for (const line of linesOf(stdout)) for (const at of [53, 54, 55]) found.add(line.slice(at));
    }
    return files.filter((f) => {
      if (!f.name.includes("\ufffd") && found.has(f.name)) return true;
      const ext = path.extname(f.path).slice(1).toLowerCase();
      if (!VIDEO_EXTENSIONS.includes(ext) && !AUDIO_EXTENSIONS.includes(ext)) return false;
      throw new UnpackError("unsafe", msg("unpack_error_name", { name: f.path.replaceAll("\ufffd", "?") }));
    });
  }

  /**
   * What `executeOperation` needs to unpack one file (`…/x.rar!//a.mkv`). `size`: what it has to have. Throws when
   * it cannot be unpacked.
   */
  async source(file: string, size?: number): Promise<UnpackSource> {
    const { set, entry } = await this.entryOf(file);
    if (size !== undefined && entry.size !== size) throw new UnpackError("changed", msg("unpack_error_changed"));
    // Not the inode: some network drives give another one each time
    const state = async () => JSON.stringify((await sizes(set)).map(({ size, mtime }) => [size, mtime]));
    const before = await state();
    return {
      size: entry.size,
      write: async (part, options) => {
        await this.write(set, entry, part, options);
        if ((await state().catch(() => "")) !== before) throw new UnpackError("changed", msg("unpack_error_changed"));
      },
    };
  }

  /**
   * Unpacks the file once more and compares it with `copy`, byte by byte; throws unless both are the same. Only then
   * may an undo delete the copy: what a listing says is no proof that the data can still be read. Nor is this one for
   * long: 7-Zip goes on reading an archive that is deleted meanwhile. The returned check throws unless the volumes are
   * still the same ones; ask it right before deleting.
   */
  async compare(file: string, copy: string, abort?: AbortSignal): Promise<() => Promise<void>> {
    abort?.throwIfAborted();
    const { set, entry } = await this.entryOf(file);
    const before = JSON.stringify(await sizes(set));
    const unchanged = async () => {
      const now = await sizes(set).catch(() => []);
      if (JSON.stringify(now) !== before) throw new UnpackError("changed", msg("unpack_error_changed"));
    };
    const differs = () => new UnpackError("changed", msg("unpack_error_differs"));
    const handle = await fs.open(copy, "r");
    try {
      if ((await handle.stat()).size !== entry.size) throw differs();
      let at = 0;
      const sink = async (chunk: Buffer) => {
        const own = Buffer.alloc(chunk.length);
        for (let read = 0; read < own.length; ) {
          const { bytesRead } = await handle.read(own, read, own.length - read, at + read);
          if (!bytesRead) throw differs();
          read += bytesRead;
        }
        if (!own.equals(chunk)) throw differs();
        at += chunk.length;
      };
      await this.stream(set, entry, sink, { abort });
      await unchanged();
      return unchanged;
    } finally {
      await handle.close();
    }
  }

  private async entryOf(file: string): Promise<{ set: ArchiveSet; entry: PackedFile }> {
    const { archive, inner } = packedIn(file)!;
    const set = await setOf(archive);
    if (!set) throw new UnpackError("missing", msg("unpack_error_missing", { name: path.basename(archive) }));
    const entry = (await this.list(set)).find((f) => f.path === inner);
    if (!entry) throw new UnpackError("changed", msg("unpack_error_changed"));
    return { set, entry };
  }

  /** Writes one file of the archive to `part`, which must not exist. Whatever goes wrong: the caller removes it. */
  private async write(set: ArchiveSet, entry: PackedFile, part: string, options: UnpackOptions): Promise<void> {
    const free = await this.freeSpace(path.dirname(part));
    if (entry.size + this.limits.reserve > free) throw new UnpackError("space", msg("unpack_error_space"));
    const file = await fs.open(part, "wx");
    try {
      const sink = async (chunk: Buffer) => {
        for (let at = 0; at < chunk.length; ) at += (await file.write(chunk, at)).bytesWritten;
      };
      await this.stream(set, entry, sink, options);
    } catch (e) {
      const { code } = e as NodeJS.ErrnoException;
      throw code === "ENOSPC" || code === "EDQUOT" ? new UnpackError("space", msg("unpack_error_space")) : e;
    } finally {
      await file.close();
    }
  }

  /** Hands over the content of one file; returns only if it was complete and 7-Zip found nothing wrong. */
  private async stream(
    set: ArchiveSet,
    { name, size, below = [] }: PackedFile,
    sink: (chunk: Buffer) => Promise<void>,
    { onBytes, abort }: UnpackOptions = {},
  ): Promise<void> {
    const type = await typeOf(set.first);
    const command = await this.tool(type);
    let child: ChildProcess | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stalled: (e: Error) => void = () => {};
    const hangs = new Promise<never>((_, reject) => {
      stalled = reject;
    });
    hangs.catch(() => {});
    /** Any sign of life: data, or the progress on stderr while a solid archive is read up to the file. */
    const alive = () => {
      clearTimeout(timer);
      timer = setTimeout(() => stalled(new UnpackError("stalled", msg("unpack_error_stalled"))), this.limits.stallMs);
    };
    const onAbort = () => stalled(new DOMException("Aborted", "AbortError"));
    try {
      abort?.throwIfAborted();
      abort?.addEventListener("abort", onAbort);
      alive();
      const run = start(command, ["e", "-so", "-bsp2", ...COMMON, `-t${type}`, ...below.map((b) => `-x!${b}`), "--", set.first, name]);
      child = run.child;
      let stderr = "";
      child.stderr!.on("data", (d: Buffer) => {
        alive();
        stderr = (stderr + d.toString()).slice(-4000);
      });
      let done = 0;
      const copy = async () => {
        for await (const chunk of child!.stdout! as AsyncIterable<Buffer>) {
          alive();
          if (done + chunk.length > size) throw new UnpackError("tooLarge", msg("unpack_error_moreThanListed"));
          await sink(chunk);
          done += chunk.length;
          onBytes?.(done, size);
        }
        return run.exit;
      };
      const copying = copy();
      copying.catch(() => {});
      const code = await Promise.race([copying, hangs]);
      if (code !== 0) throw problemOf(stderr.replaceAll(set.first, ""), set);
      if (done !== size) throw new UnpackError("damaged", msg("unpack_error_damaged"));
    } finally {
      clearTimeout(timer);
      abort?.removeEventListener("abort", onAbort);
      if (child?.exitCode === null) child.kill("SIGKILL");
    }
  }

  /** Runs the program and keeps what it prints, up to a limit. */
  private async capture(command: string, args: string[]): Promise<{ code: number | null; stdout: string; stderr: string }> {
    const { child, exit } = start(command, args);
    const out: Record<"stdout" | "stderr", Buffer[]> = { stdout: [], stderr: [] };
    let size = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const stopped = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new UnpackError("stalled", msg("unpack_error_stalled"))), this.limits.listMs);
      for (const name of ["stdout", "stderr"] as const)
        child[name]!.on("data", (d: Buffer) => {
          size += d.length;
          if (size > this.limits.listing) reject(new UnpackError("tooLarge", msg("unpack_error_tooMany", { max: this.limits.files })));
          else out[name].push(d);
        });
    });
    try {
      const code = await Promise.race([exit, stopped]);
      return { code, stdout: Buffer.concat(out.stdout).toString(), stderr: Buffer.concat(out.stderr).toString() };
    } finally {
      clearTimeout(timer);
      if (child.exitCode === null) child.kill("SIGKILL");
    }
  }
}

export type UnpackOptions = { onBytes?: (done: number, total: number) => void; abort?: AbortSignal };
/** A file that is not on the disk yet: its size, and how it gets to `part`. */
export type UnpackSource = { size: number; write: (part: string, options: UnpackOptions) => Promise<void> };

/** No question for a password (an empty one instead), no wildcards in names, UTF-8, no progress bar on stdout. */
const COMMON = ["-p", "-y", "-spd", "-bd", "-sccUTF-8"];

/** No shell, nothing on stdin, and only what the program needs from namarr's environment (it holds secrets). */
function start(command: string, args: string[]): { child: ChildProcess; exit: Promise<number | null> } {
  const child = spawn(command, args, {
    stdio: ["ignore", "pipe", "pipe"],
    env: { PATH: process.env.PATH, LC_ALL: "C.UTF-8" },
  });
  const exit = new Promise<number | null>((resolve, reject) => {
    child.once("error", reject);
    child.once("close", resolve);
  });
  exit.catch(() => {});
  return { child, exit };
}

/** All volumes of the archive, as they lie next to `first` now. */
export async function setOf(first: string): Promise<ArchiveSet | undefined> {
  const dir = path.dirname(first);
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => []);
  return archiveSets(entries.filter((e) => e.isFile()).map((e) => path.join(dir, e.name))).find((s) => s.volumes.includes(first));
}

/** How the volumes look now. The same later: the same archive. Not ctime, which a hard link for cross-seeding changes. */
export async function signatureOf(set: ArchiveSet): Promise<string> {
  const now = (await sizes(set)).map((v, i) => `${path.basename(set.volumes[i]!)}\0${v.size}\0${Math.floor(v.mtime / 1000)}`);
  return createHash("sha256").update(now.join("\n")).digest("hex").slice(0, 24);
}

/** Size, time and inode of every volume: a set that is still being written or was replaced changes them. */
async function sizes(set: ArchiveSet): Promise<{ size: number; mtime: number; inode: number }[]> {
  return Promise.all(set.volumes.map((v) => fs.stat(v).then((st) => ({ size: st.size, mtime: st.mtimeMs, inode: st.ino }))));
}

async function typeOf(file: string): Promise<string> {
  const handle = await fs.open(file, "r");
  try {
    const { buffer, bytesRead } = await handle.read(Buffer.alloc(8), 0, 8, 0);
    const magic = buffer.subarray(0, bytesRead).toString("hex");
    // The last volume of a split zip starts in the middle of a file
    const type = TYPES.find(([m]) => magic.startsWith(m))?.[1] ?? (/\.zip$/i.test(file) ? "zip" : undefined);
    if (!type) throw new UnpackError("damaged", msg("unpack_error_damaged"));
    return /\.\d{3}$/.test(file) ? `${type}.split` : type;
  } finally {
    await handle.close();
  }
}

function* linesOf(text: string): Generator<string> {
  for (let at = 0; at < text.length; ) {
    const end = text.indexOf("\n", at);
    yield end < 0 ? text.slice(at) : text.slice(at, end);
    if (end < 0) return;
    at = end + 1;
  }
}

/**
 * `7z l -slt`: about the archive, a line of ten dashes, then a block per entry that starts with its path. Read line
 * by line, in time linear to its length: comments are printed as they are and may hold anything.
 */
async function parseListing(text: string): Promise<{ head: string; entries: Map<string, string>[] }> {
  const breathe = pacer();
  const head: string[] = [];
  const entries: Map<string, string>[] = [];
  let entry: Map<string, string> | undefined;
  let inHead = true;
  let last = "";
  let n = 0;
  for (const line of linesOf(text)) {
    if (++n % 1000 === 0) await breathe();
    if (line === SEPARATOR) inHead = false;
    else if (inHead) head.push(line);
    else if (line.startsWith("Path = ") && (last === "" || last === SEPARATOR)) {
      entry = new Map([["Path", line.slice(7)]]);
      entries.push(entry);
    } else if (entry) {
      const at = line.indexOf(" = ");
      // The first line of a name counts
      if (at > 0 && !entry.has(line.slice(0, at))) entry.set(line.slice(0, at), line.slice(at + 3));
    }
    last = line;
  }
  return { head: head.join("\n"), entries };
}

/** Links, devices, pipes: only plain files are taken. */
function isSpecial(field: Map<string, string>): boolean {
  const mode = /(?:^| )([-a-z])[-rwxsStT]{9}$/.exec(field.get("Attributes") ?? "")?.[1] ?? "-";
  return mode !== "-" || ["Symbolic Link", "Hard Link", "Copy Link", "Link"].some((k) => field.get(k));
}

/** `LZMA2:27`, `LZMA:1536m`, `v6:m3:128M`: a number without a unit is the exponent of 2. */
function dictionaryOf(method: string): number {
  const units: Record<string, number> = { b: 1, k: 1024, m: MB, g: 1024 * MB };
  let largest = 0;
  for (const [, n, unit] of method.matchAll(/:(?:d=?|mem)?(\d+)([bkmg]?)(?=$|[ :])/gi))
    largest = Math.max(largest, unit ? Number(n) * units[unit.toLowerCase()]! : 2 ** Number(n));
  return largest;
}

function problemOf(output: string, set: ArchiveSet): UnpackError {
  const volume = /Missing volume : (.+)/.exec(output)?.[1];
  if (volume) return new UnpackError("missing", msg("unpack_error_missing", { name: path.basename(volume.trim()) }));
  if (/encrypted archive|Wrong password/i.test(output)) return new UnpackError("encrypted", msg("unpack_error_encrypted"));
  if (/Unexpected end of (?:archive|data)/i.test(output))
    return new UnpackError("missing", msg("unpack_error_incomplete", { name: path.basename(set.first) }));
  return new UnpackError("damaged", msg("unpack_error_damaged"));
}

async function freeBytes(dir: string): Promise<number> {
  const st = await fs.statfs(dir);
  return Number(st.bavail) * Number(st.bsize);
}
