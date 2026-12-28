import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { removeTracks, scanTracks } from "../src/tracks/index.ts";
import { FFPROBE, hasFfmpeg, makeVideo } from "./tracks-helpers.ts";

type Write = (data: Buffer, offset: number, length: number, position: number) => Promise<{ bytesWritten: number }>;
type Read = (data: Buffer, offset: number, length: number, position: number) => Promise<{ bytesRead: number }>;
/** What the drive does while the new file is written, or while the old one is read for that. */
const fault = vi.hoisted(() => ({
  write: undefined as ((real: Write, ...args: Parameters<Write>) => ReturnType<Write>) | undefined,
  read: undefined as ((real: Read, ...args: Parameters<Read>) => ReturnType<Read>) | undefined,
  writing: false,
  flush: undefined as ((part: string) => Promise<void>) | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    open: async (file: string, ...rest: [string?]) => {
      if (rest[0] === "r+" && file.endsWith(".part")) await fault.flush?.(file);
      const handle = await real.open(file, ...rest);
      if (rest[0] === "wx" && file.endsWith(".part")) {
        fault.writing = true;
        const write = handle.write.bind(handle) as unknown as Write;
        if (fault.write) handle.write = ((...args: Parameters<Write>) => fault.write!(write, ...args)) as typeof handle.write;
      } else if (rest[0] === "r" && fault.writing) {
        // The first one opened after the new file is the copy's source
        const read = handle.read.bind(handle) as unknown as Read;
        if (fault.read) handle.read = ((...args: Parameters<Read>) => fault.read!(read, ...args)) as typeof handle.read;
      }
      return handle;
    },
  };
});

const tools = { ffprobe: FFPROBE };
let dir: string;
let file: string;
beforeEach(async () => {
  Object.assign(fault, { write: undefined, read: undefined, flush: undefined, writing: false });
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-faults-"));
  if (hasFfmpeg) file = await makeVideo(dir, "a.mkv");
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const error = (code: string) => Object.assign(new Error(`${code}: fault`), { code });
/** Fails for that reason; the file is as it was, and nothing lies next to it. */
async function untouched(reason: string, options: { signal?: AbortSignal; stallMs?: number } = {}) {
  const before = await fs.readFile(file);
  const { seen } = await scanTracks(file, tools);
  const work = removeTracks(file, { remove: [3], seen, signal: options.signal, tools: { ...tools, stallMs: options.stallMs } });
  await expect(work).rejects.toThrow(reason);
  expect((await fs.readFile(file)).equals(before)).toBe(true);
  expect(await fs.readdir(dir)).toEqual(["a.mkv"]);
}

describe.skipIf(!hasFfmpeg)("Fehler beim Kopieren", () => {
  it("die Platte ist voll", async () => {
    fault.write = async () => {
      throw error("ENOSPC");
    };
    await untouched("tracks_error_noSpace");
  });

  it("ein Lesefehler", async () => {
    fault.read = async () => {
      throw error("EIO");
    };
    await untouched("EIO");
  });

  it("die Platte schreibt ein Byte falsch", async () => {
    fault.write = async (write, data, offset, length, position) => {
      const wrong = Buffer.from(data);
      wrong[offset + Math.floor(length / 2)]! ^= 1;
      return write(wrong, offset, length, position);
    };
    await untouched("tracks_error_differs");
  });

  it("die Platte schreibt nicht, was sie sagt", async () => {
    fault.write = async (_, __, ___, length) => ({ bytesWritten: length });
    await untouched("tracks_error_differs");
  });

  it("die neue Datei ist abgeschnitten", async () => {
    fault.flush = async (part) => fs.truncate(part, (await fs.stat(part)).size - 3000);
    await untouched("tracks_error_differs");
  });

  it("geschrieben wird nur stückweise: das macht nichts", async () => {
    fault.write = (write, data, offset, length, position) => write(data, offset, Math.min(length, 1000), position);
    const { seen } = await scanTracks(file, tools);
    await removeTracks(file, { remove: [3], seen, tools });
  });

  it("steht die Platte zu lange still, wird aufgegeben", async () => {
    // Answers long after it was given up on
    fault.read = () => new Promise((_, reject) => setTimeout(() => reject(error("EIO")), 3000));
    await untouched("tracks_error_stalled", { stallMs: 600 });
  });

  it("Abbrechen, während geschrieben wird", async () => {
    const stop = new AbortController();
    fault.write = async (write, ...args) => {
      stop.abort();
      return write(...args);
    };
    await untouched("tracks_error_cancelled", { signal: stop.signal });
  });

  it("währenddessen geschrieben: die neue Datei wird verworfen", async () => {
    fault.flush = () => fs.utimes(file, new Date(), new Date("2001-01-01"));
    const { seen } = await scanTracks(file, tools);
    await expect(removeTracks(file, { remove: [3], seen, tools })).rejects.toThrow("tracks_refused_changed");
    expect(await fs.readdir(dir)).toEqual(["a.mkv"]);
  });

  it("währenddessen verschoben: nichts wird an den alten Namen gelegt", async () => {
    fault.flush = () => fs.rename(file, path.join(dir, "moved.mkv"));
    const { seen } = await scanTracks(file, tools);
    await expect(removeTracks(file, { remove: [3], seen, tools })).rejects.toThrow("ENOENT");
    expect(await fs.readdir(dir)).toEqual(["moved.mkv"]);
  });
});
