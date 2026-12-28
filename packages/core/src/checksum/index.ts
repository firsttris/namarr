/**
 * The checksum of a whole file, read in pieces so that nothing blocks and a long read can be gone on with later,
 * and what a second look at it means. Nothing here ever writes to the file.
 */
import { createHash } from "node:crypto";
import { type BigIntStats, constants, type Stats } from "node:fs";
import * as fs from "node:fs/promises";

/**
 * A file is hashed in segments, and the checksum is the SHA-256 of their SHA-256 sums: the sums of the finished
 * segments can be stored, the state of a single hash cannot. A restart loses one segment at most.
 */
export const SEGMENT = 256 * 1024 * 1024;
/** Read at once; 1 MiB hashes in under a few milliseconds, so the event loop stays free. */
const CHUNK = 1024 * 1024;

export const algorithmOf = (segment = SEGMENT) => `sha256-${segment}`;

/** What a file looked like when it was read; `mtime` in whole milliseconds. */
export type FileState = { size: number; mtime: number; inode: number };

/** The finished segments of a file that was not read to its end. */
export type PartialChecksum = FileState & {
  algorithm: string;
  digests: string[];
  /** These segments belong to the second reading: what the finished first one said. */
  first?: Reading;
  /** When the first segment of this file was read (ms). */
  since?: number;
};

export type FileReader = {
  stat: () => Promise<Stats | BigIntStats>;
  read: (buffer: Uint8Array, offset: number, length: number, position: number) => Promise<{ bytesRead: number }>;
  close: () => Promise<void>;
  /** For dropping what is read from the page cache. */
  fd?: number;
};

export type ChecksumOptions = {
  segment?: number;
  chunk?: number;
  resume?: PartialChecksum;
  /** After each piece, with its length and the time the disk took: where a caller waits, paces or stops (by throwing). */
  between?: (bytes: number, ms: number) => void | Promise<void>;
  onSegment?: (partial: PartialChecksum) => void;
  /** Forgets cached pages, so that the next read comes from the disk. */
  drop?: (fd: number, offset: number, length: number) => void;
  open?: (file: string) => Promise<FileReader>;
  /** The path as it is now, to tell that the file read still is the one there. */
  stat?: (file: string) => Promise<Stats | BigIntStats>;
};

/** `changed`: written to, replaced or renamed while it was read; nothing can be said. */
export type ChecksumResult = ({ value: string; resumed: boolean } & FileState) | { changed: true };

const state = (s: Stats | BigIntStats): FileState => ({ size: Number(s.size), mtime: Math.floor(Number(s.mtimeMs)), inode: Number(s.ino) });

/** Time of the last change of any kind: catches a write that keeps the modification time. */
const ctime = (s: Stats | BigIntStats) => Number(s.ctimeMs);

/** Content and time: some mounts (sshfs, rclone) give a file a new inode each time. */
const sameContent = (a: Pick<FileState, "size" | "mtime">, b: Pick<FileState, "size" | "mtime">) =>
  a.size === b.size && a.mtime === b.mtime;
const same = (a: FileState, b: FileState) => sameContent(a, b) && a.inode === b.inode;

const openFile = async (file: string): Promise<FileReader> => {
  const handle = await fs.open(file, constants.O_RDONLY);
  return {
    fd: handle.fd,
    stat: () => handle.stat(),
    read: (buffer, offset, length, position) => handle.read(buffer, offset, length, position),
    close: () => handle.close(),
  };
};

export async function checksumFile(file: string, options: ChecksumOptions = {}): Promise<ChecksumResult> {
  const { segment = SEGMENT, chunk = CHUNK, between, onSegment, drop, open = openFile, stat = fs.stat } = options;
  const algorithm = algorithmOf(segment);
  const handle = await open(file);
  try {
    const before = await handle.stat();
    const first = state(before);
    const { size } = first;
    const { resume } = options;
    const usable =
      resume && resume.algorithm === algorithm && sameContent(resume, first) && resume.digests.length * segment < size
        ? resume.digests
        : [];
    const digests = [...usable];
    const buffer = new Uint8Array(chunk);
    for (let at = digests.length * segment; at < size; ) {
      const hash = createHash("sha256");
      const end = Math.min(at + segment, size);
      // Segment by segment: of a huge file in memory, forgetting all of it at once would block for too long
      if (handle.fd !== undefined) drop?.(handle.fd, at, end - at);
      while (at < end) {
        const started = performance.now();
        const { bytesRead } = await handle.read(buffer, 0, Math.min(chunk, end - at), at);
        // Shorter than it says: it was cut while being read
        if (!bytesRead) return { changed: true };
        hash.update(buffer.subarray(0, bytesRead));
        if (handle.fd !== undefined) drop?.(handle.fd, at, bytesRead);
        at += bytesRead;
        await between?.(bytesRead, performance.now() - started);
      }
      digests.push(hash.digest("hex"));
      if (at < size) onSegment?.({ ...first, algorithm, digests: [...digests] });
    }
    const after = await handle.stat();
    // The path too: a rename or a replacement leaves the open file as it was
    const there = await stat(file).catch(() => undefined);
    if (!there || !same(state(after), first) || ctime(after) !== ctime(before) || !same(state(there), first)) return { changed: true };
    const value = createHash("sha256").update(digests.join("")).digest("hex");
    return { value, resumed: usable.length > 0, ...first };
  } finally {
    await handle.close().catch(() => {});
  }
}

/** A read that the disk or the file system refuses as broken. Everything else says nothing about the file. */
export const isDiskError = (e: unknown): boolean => ["EIO", "EBADMSG", "EUCLEAN"].includes((e as NodeJS.ErrnoException)?.code ?? "");

export const CHECKSUM_STATES = ["damaged", "unstable", "unreadable"] as const;
export type ChecksumState = (typeof CHECKSUM_STATES)[number];

/** What is known of a file from earlier readings. */
export type Known = {
  /** The confirmed content; null: never read to its end. */
  value: string | null;
  algorithm: string | null;
  size: number;
  mtime: number;
  state: ChecksumState | null;
  /** What was read instead of `value` when it was called damaged. */
  found: string | null;
};

export type Verdict =
  /** The first checksum: says nothing about the time before. */
  | { kind: "baseline"; read: Reading }
  | { kind: "ok"; read: Reading }
  /** Somebody changed it: what it holds now is the new content. */
  | { kind: "changed"; read: Reading }
  /** Same size and time, other content, read so twice. */
  | { kind: "damaged"; read: Reading }
  /** Two readings disagree: the disk, a cable or the memory, not the file for sure. */
  | { kind: "unstable"; read: Reading }
  /** Nothing can be said this time. */
  | { kind: "none" };

export type Reading = { value: string; resumed: boolean } & FileState;

/** A first reading that is kept until the second one is done, which may take another night. */
export type PendingReading = { first?: Reading; keep?: (first: Reading) => void };

/**
 * Reads the file and says what that means. `read` reads it once, `again` once more; both may go on with a reading
 * that was interrupted.
 */
export async function judge(
  known: Known | undefined,
  algorithm: string,
  read: () => Promise<ChecksumResult>,
  again: () => Promise<ChecksumResult>,
  { first, keep }: PendingReading = {},
): Promise<Verdict> {
  let one = first;
  if (!one) {
    const now = await read();
    if ("changed" in now) return { kind: "none" };
    if (!known?.value || known.algorithm !== algorithm) return { kind: "baseline", read: now };
    // Restored from a backup: the old content counts, whatever the time of the file says
    if (now.value === known.value) return { kind: "ok", read: now };
    if (known.state === "damaged" && now.value === known.found) return { kind: "damaged", read: now };
    if (!sameContent(now, known)) return { kind: "changed", read: now };
    one = now;
    keep?.(one);
  }
  for (;;) {
    const two = await again();
    if ("changed" in two || !sameContent(two, one)) return { kind: "none" };
    if (two.value === one.value) return { kind: "damaged", read: two };
    // Pieced together over a break, the first may be what is wrong: the second takes its place, once
    if (two.value === known?.value || !one.resumed) return { kind: "unstable", read: two };
    one = { ...two, resumed: false };
    keep?.(one);
  }
}
