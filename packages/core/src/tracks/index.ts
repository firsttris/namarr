import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import type { Stats } from "node:fs";
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  backupNameOf,
  exists,
  FileOpError,
  flushed,
  type OperationRecord,
  partialOf,
  type ReplaceStep,
  replaceFile,
} from "../fileops/index.ts";
import { msg } from "../i18n.ts";
import { isTruncated } from "../scanner/inspect.ts";
import { trackLanguage } from "../scanner/subtitles.ts";
import { copyWithout } from "./copy.ts";
import { checkKept, type MatroskaTrack, readMatroska } from "./matroska.ts";
import { verifyCopy } from "./verify.ts";

/**
 * Audio and subtitle tracks leave a Matroska file without anything being encoded or written anew: the file is copied
 * and they are left out (`copy.ts`), the copy is checked (`verify.ts`, then ffprobe) and takes the place of the old
 * one. Only Matroska: files with several sound tracks nearly always are.
 */

/** `stallMs`: so long without any progress, and the removal is given up. */
export type Tools = { ffprobe?: string; stallMs?: number };

/** A drive can take minutes to answer again, not this long. */
const STALL_MS = 10 * 60_000;

/**
 * Named as the track details the library keeps (`AudioTrack`, `SubtitleTrack`), so that suggestions can be made from
 * those too. `index`: its stream in the file; the flags are the container's, unset: not set.
 */
export type Track = {
  index: number;
  type: "audio" | "subtitle";
  codec?: string;
  profile?: string;
  channels?: number;
  language?: string;
  title?: string;
  /** Bit/s, where the file says. */
  bitRate?: number;
  default?: boolean;
  forced?: boolean;
  commentary?: boolean;
  visualImpaired?: boolean;
  hearingImpaired?: boolean;
  descriptions?: boolean;
  /** Marked as the original language. */
  original?: boolean;
  /** Karaoke and whatever else sets it apart. */
  other?: boolean;
};

export type TrackScan = {
  tracks: Track[];
  /** What the user saw: the removal is refused once the file or its streams are others. */
  seen: string;
  size: number;
  duration?: number;
  /** Another name holds the file (a seeding download): deleting the backup will not free its space. */
  hardlinked: boolean;
};

type Stream = {
  index: number;
  codec_type?: string;
  codec_name?: string;
  codec_tag_string?: string;
  profile?: string;
  channels?: number;
  bit_rate?: string;
  extradata_hash?: string;
  disposition?: Record<string, number>;
  tags?: Record<string, string>;
  side_data_list?: unknown[];
  [key: string]: unknown;
};
type Chapter = { start_time: string; end_time: string; tags?: Record<string, string> };
type Probe = { streams: Stream[]; format: { duration?: string; tags?: Record<string, string> }; chapters: Chapter[] };

/** A name is never an option or a protocol, whatever it starts with. */
const url = (file: string) => `file:${path.resolve(file)}`;
/** The demuxer is said, so that a file cannot make ffprobe open something else (a playlist named .mkv). */
const input = (file: string) => ["-protocol_whitelist", "file", "-f", "matroska", "-i", url(file)];

const notInstalled = (e: unknown) => (e as NodeJS.ErrnoException).code === "ENOENT";

function probe(file: string, ffprobe = "ffprobe"): Promise<Probe> {
  const args = ["-v", "error", "-show_streams", "-show_format", "-show_chapters", "-show_data_hash", "md5", "-of", "json"];
  return new Promise((resolve, reject) => {
    execFile(ffprobe, [...args, ...input(file)], { timeout: 120_000, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
      if (err) return reject(new FileOpError(notInstalled(err) ? msg("tracks_error_noFfprobe") : msg("tracks_refused_unreadable")));
      try {
        const found = JSON.parse(stdout) as Partial<Probe>;
        resolve({ streams: found.streams ?? [], format: found.format ?? {}, chapters: found.chapters ?? [] });
      } catch {
        reject(new FileOpError(msg("tracks_refused_unreadable")));
      }
    });
  });
}

const tag = (s: Stream, name: string) => Object.entries(s.tags ?? {}).find(([k]) => k.toLowerCase() === name)?.[1];
const isPicture = (s: Stream) => s.disposition?.attached_pic === 1;
const SPECIAL_TITLE = /comment|kommentar|descri|beschreib|h(?:ö|oe)rfilm|audiodes|director|regie|\bsdh\b|\bad\b/i;
/** Never suggested for removal. */
export const isSpecial = (t: Pick<Track, "commentary" | "visualImpaired" | "hearingImpaired" | "descriptions" | "other" | "title">) =>
  Boolean(t.commentary || t.visualImpaired || t.hearingImpaired || t.descriptions || t.other) || SPECIAL_TITLE.test(t.title ?? "");

/** Anybody's text: no line breaks or other controls, nothing that turns the writing direction around. */
const clean = (text: string | undefined) =>
  [
    ...(text ?? "")
      .replace(/\p{Cc}/gu, " ")
      .replace(/\p{Cf}/gu, "")
      .replace(/\s+/g, " ")
      .trim(),
  ]
    .slice(0, 100)
    .join("");

function trackOf(s: Stream): Track {
  const title = clean(tag(s, "title"));
  const bitRate = Number(s.bit_rate ?? tag(s, "bps") ?? tag(s, "bps-eng"));
  const is = (flag: string) => s.disposition?.[flag] === 1;
  const other = ["lyrics", "karaoke", "clean_effects"].some(is);
  return {
    index: s.index,
    type: s.codec_type as Track["type"],
    codec: s.codec_name ?? "unknown",
    profile: s.profile,
    channels: s.channels,
    language: trackLanguage(tag(s, "language")),
    ...(title ? { title } : {}),
    ...(bitRate > 0 ? { bitRate } : {}),
    ...(is("default") ? { default: true } : {}),
    ...(is("forced") ? { forced: true } : {}),
    ...(is("comment") ? { commentary: true } : {}),
    ...(is("visual_impaired") ? { visualImpaired: true } : {}),
    ...(is("hearing_impaired") ? { hearingImpaired: true } : {}),
    ...(is("descriptions") ? { descriptions: true } : {}),
    ...(is("original") ? { original: true } : {}),
    ...(other ? { other: true } : {}),
  };
}

const covers = (has: string, wanted: string) => has === wanted || has === wanted.split("-")[0] || wanted === has.split("-")[0];

const wantedIn = (keep: string[]) => (t: Track) => Boolean(t.language && keep.some((k) => covers(t.language!, k)));

/** Whether a sound track of the film itself is in a language to keep. */
export const hasKeptAudio = (tracks: Track[], keep: string[]) =>
  // A commentary or an audio description in a wanted language does not replace the sound of the film
  tracks.some((t) => t.type === "audio" && wantedIn(keep)(t) && !isSpecial(t));

/**
 * The tracks to suggest for removal, by their index: sound in a known language that is not to be kept, nothing
 * special, and only while the film's sound stays in a wanted one. Nothing while no language is set. Subtitles are tiny
 * and never suggested. A language the file marks as the original one stays.
 */
export function suggestRemoval(tracks: Track[], keep: string[]): number[] {
  if (!hasKeptAudio(tracks, keep)) return [];
  const original = new Set(tracks.flatMap((t) => (t.type === "audio" && t.original && t.language ? [t.language] : [])));
  return tracks
    .filter((t) => t.type === "audio" && t.language && !wantedIn(keep)(t) && !isSpecial(t) && !original.has(t.language))
    .map((t) => t.index);
}

/** `ger`, `de-AT`, `deu` → `de`. */
function mainLanguage(code: string): string {
  const main = code.split("-")[0]!;
  try {
    return new Intl.Locale(trackLanguage(main) ?? main).language;
  } catch {
    return main;
  }
}

const TRACK_TYPE: Record<string, number> = { video: 1, audio: 2, subtitle: 17 };

/** Which stream is which track entry can only be told when ffprobe lists exactly those, in their order. */
function inOrder(tracks: MatroskaTrack[], streams: Stream[]) {
  const own = streams.filter((s) => s.codec_type !== "attachment" && !isPicture(s));
  return (
    own.length === tracks.length &&
    tracks.every((t, i) => own[i]!.index === i && (TRACK_TYPE[own[i]!.codec_type ?? ""] ?? t.type) === t.type)
  );
}

type Looked = { scan: TrackScan; probe: Probe; stat: Stats };

/** The file as it is now; throws with the reason when tracks cannot be removed from it without losing something else. */
async function look(file: string, tools: Tools, signal?: AbortSignal): Promise<Looked> {
  if (path.extname(file).toLowerCase() !== ".mkv") throw new FileOpError(msg("tracks_refused_container"));
  // The old version gets a longer name
  if (Buffer.byteLength(path.basename(backupNameOf(file, Date.now()))) > 255) throw new FileOpError(msg("tracks_refused_longName"));
  const stat = await fs.lstat(file);
  if (stat.isSymbolicLink()) throw new FileOpError(msg("tracks_refused_symlink"));
  if (!stat.isFile()) throw new FileOpError(msg("fileops_error_notAFile", { path: file }));
  if (await isTruncated(file, stat.size)) throw new FileOpError(msg("tracks_refused_truncated"));
  const found = await probe(file, tools.ffprobe);
  const { streams } = found;
  const matroska = await readMatroska(file, { signal, quick: true });
  if (!inOrder(matroska.tracks, streams)) throw new FileOpError(msg("tracks_refused_matroska", { what: "tracks" }));

  // Where the precise language tag names another language than the old field, it is right
  const tracks = streams
    .filter((s) => s.codec_type === "audio" || s.codec_type === "subtitle")
    .map(trackOf)
    .map((t) => {
      const { bcp47, language } = matroska.tracks[t.index]!;
      return bcp47 && mainLanguage(bcp47) !== mainLanguage(language) ? { ...t, language: trackLanguage(mainLanguage(bcp47)) } : t;
    });
  const seen = createHash("sha256")
    .update(
      JSON.stringify([
        stat.size,
        stat.mtimeMs,
        stat.ino,
        streams.map((s) => [s.index, s.codec_type, s.codec_name, s.channels, tag(s, "language"), tag(s, "title"), s.disposition]),
      ]),
    )
    .digest("hex");
  const duration = Number(found.format.duration);
  return {
    probe: found,
    stat,
    scan: { tracks, seen, size: stat.size, duration: duration > 0 ? duration : undefined, hardlinked: stat.nlink > 1 },
  };
}

export const scanTracks = async (file: string, tools: Tools = {}): Promise<TrackScan> => (await look(file, tools)).scan;

const STREAM_FACTS = [
  "codec_type", "codec_name", "profile", "width", "height", "pix_fmt", "bits_per_raw_sample", "color_range", "color_space",
  "color_transfer", "color_primaries", "chroma_location", "field_order", "sample_aspect_ratio", "channels", "channel_layout",
  "sample_rate",
]; // biome-ignore format: a list

const differs = (what: string) => new FileOpError(msg("tracks_error_differs", { what }));

/** Not known from the old file: with fewer streams, more of the others gets read and ffprobe can tell. */
const unknown = (value: unknown) => value === undefined || value === 0 || value === "unknown" || value === "0:1";

/** The outside opinion: ffprobe finds every stream that was to stay as it was, and the same running time. */
function compare(before: Probe, after: Probe, kept: Stream[], heir: Stream | undefined) {
  if (kept.length !== after.streams.length) throw differs("number of streams");
  kept.forEach((old, i) => {
    const now = after.streams[i]!;
    const where = `stream ${old.index}`;
    for (const key of STREAM_FACTS) if (old[key] !== now[key] && !unknown(old[key])) throw differs(`${where} ${key}`);
    if (old.extradata_hash && old.extradata_hash !== now.extradata_hash) throw differs(`${where} extradata`);
    for (const flag of new Set([...Object.keys(old.disposition ?? {}), ...Object.keys(now.disposition ?? {})])) {
      const wanted = flag === "default" && old === heir ? 1 : (old.disposition?.[flag] ?? 0);
      if (wanted !== (now.disposition?.[flag] ?? 0)) throw differs(`${where} ${flag}`);
    }
    const tags = (s: Stream) => JSON.stringify(Object.entries(s.tags ?? {}).sort());
    if (tags(old) !== tags(now)) throw differs(`${where} tags`);
  });
  if (before.chapters.length !== after.chapters.length) throw differs("chapters");
  if (before.format.duration !== after.format.duration) throw differs("running time");
}

/** Room for the new file, with a little to spare; undefined where the file system does not say. */
export async function freeSpace(dir: string): Promise<number | undefined> {
  const found = await fs.statfs(dir).catch(() => undefined);
  return found && found.blocks > 0 ? found.bavail * found.bsize : undefined;
}

/**
 * Runs `work`, which says when it gets ahead. So long without that, it is given up: a drive that hangs does not even
 * let a read be cancelled, and the queue goes on without it.
 */
async function watched(stallMs: number, signal: AbortSignal | undefined, work: (signal: AbortSignal, moved: () => void) => Promise<void>) {
  const stop = new AbortController();
  const abort = () => stop.abort();
  signal?.addEventListener("abort", abort, { once: true });
  if (signal?.aborted) abort();
  let advanced = Date.now();
  let timer: NodeJS.Timeout | undefined;
  const stalled = new Promise<never>((_, reject) => {
    timer = setInterval(
      () => {
        if (Date.now() - advanced < stallMs) return;
        stop.abort();
        reject(new FileOpError(msg("tracks_error_stalled")));
      },
      Math.min(stallMs / 4, 30_000),
    );
  });
  const going = work(stop.signal, () => {
    advanced = Date.now();
  });
  // Whatever it still says after it was given up
  going.catch(() => {});
  try {
    await Promise.race([going, stalled]);
  } catch (e) {
    if (signal?.aborted) throw new FileOpError(msg("tracks_error_cancelled"));
    throw e;
  } finally {
    clearInterval(timer);
    signal?.removeEventListener("abort", abort);
  }
}

export type RemoveOptions = {
  /** Indexes of the audio and subtitle streams that go. */
  remove: number[];
  /** `TrackScan.seen` of the preview. */
  seen: string;
  tools?: Tools;
  signal?: AbortSignal;
  onProgress?: (share: number) => void;
  /** Before the partial file is written, for after a crash. */
  onPart?: (part: string) => void;
  /** Before the new file takes the place of the old one. */
  onStep?: (step: ReplaceStep) => void;
  now?: () => number;
  freeSpace?: (dir: string) => Promise<number | undefined>;
};

/**
 * Writes the file again without these tracks, checks the new one against the old one and puts it in its place; the
 * old one stays as a backup. Anything that fails leaves the old file as it was.
 */
export async function removeTracks(file: string, options: RemoveOptions): Promise<OperationRecord> {
  const { remove, tools = {}, signal, onProgress } = options;
  const { probe: before, scan, stat } = await look(file, tools, signal);
  if (scan.seen !== options.seen) throw new FileOpError(msg("tracks_refused_changed"));
  const gone = new Set(remove);
  if (!gone.size || [...gone].some((i) => !scan.tracks.some((t) => t.index === i))) throw new FileOpError(msg("tracks_refused_choice"));
  const audio = scan.tracks.filter((t) => t.type === "audio");
  if (audio.length && audio.every((t) => gone.has(t.index))) throw new FileOpError(msg("tracks_refused_lastAudio"));
  const room = await (options.freeSpace ?? freeSpace)(path.dirname(file));
  if (room !== undefined && room < stat.size + 16 * 1024 * 1024) throw new FileOpError(msg("tracks_error_noSpace"));

  const kept = before.streams.filter((s) => !gone.has(s.index));
  const keptAudio = kept.filter((s) => s.codec_type === "audio");
  const lostDefault = audio.some((t) => t.default && gone.has(t.index)) && !keptAudio.some((s) => s.disposition?.default === 1);
  const heir = lostDefault ? (keptAudio.find((s) => !isSpecial(trackOf(s))) ?? keptAudio[0]) : undefined;

  const part = partialOf(file);
  let swapping = false;
  try {
    await watched(tools.stallMs ?? STALL_MS, signal, async (stop, moved) => {
      const matroska = await readMatroska(file, { signal: stop, onLoad: moved });
      // The streams of ffprobe are the track entries in their order (see `look`)
      const entry = (index: number) => matroska.tracks[index]!;
      const removed = [...gone].map(entry);
      checkKept(matroska, removed);
      const takes = heir && entry(heir.index);

      options.onPart?.(part);
      await fs.rm(part, { force: true });
      // Read once to copy, once more to check, and the new file once
      const total = stat.size * 3;
      let done = 0;
      let told = 0;
      const progress = (read: number) => {
        // Said block by block: passed on in larger steps (a step back is the next reading starting)
        if (Math.abs(read - told) < 1 << 20) return;
        told = read;
        moved();
        onProgress?.(Math.min(0.99, read / total));
      };
      await copyWithout(file, part, matroska, {
        gone: removed,
        heir: takes,
        signal: stop,
        onRead: (at) => {
          done = at;
          progress(done);
        },
      });
      await flushed(part);
      const wrong = await verifyCopy(
        file,
        part,
        { numbers: new Set(removed.map((t) => t.number)), uids: new Set(removed.map((t) => t.uid)), heir: takes?.number },
        {
          signal: stop,
          onLoad: moved,
          onRead: (bytes) => {
            done += bytes;
            progress(done);
          },
        },
      );
      if (wrong) throw differs(wrong);
      compare(before, await probe(part, tools.ffprobe), kept, heir);
      stop.throwIfAborted();
    });

    // Played, moved or written meanwhile: then this is not the file that was copied
    const still = await fs.lstat(file);
    if (still.size !== stat.size || still.mtimeMs !== stat.mtimeMs || still.ino !== stat.ino)
      throw new FileOpError(msg("tracks_refused_changed"));
    signal?.throwIfAborted();
    // A NAS may refuse any of these; the file is complete without them
    await fs.chown(part, stat.uid, stat.gid).catch(() => {});
    await fs.chmod(part, stat.mode & 0o7777).catch(() => {});
    await fs.utimes(part, stat.atime, stat.mtime).catch(() => {});
    await flushed(part);
    const record = await replaceFile(file, part, {
      now: options.now,
      expected: stat,
      onStep: (step) => {
        swapping = true;
        options.onStep?.(step);
      },
    });
    onProgress?.(1);
    const removed = scan.tracks.filter((t) => gone.has(t.index));
    const audioGone = removed.filter((t) => t.type === "audio").length;
    return { ...record, removed: { audio: audioGone, subtitles: removed.length - audioGone, size: stat.size } };
  } catch (e) {
    // Once the swap began and the name is empty, the new file may be all there is: `recoverReplace` decides
    if (!swapping || (await exists(file).catch(() => false))) await fs.rm(part, { force: true }).catch(() => {});
    if ((e as NodeJS.ErrnoException).code === "ENOSPC") throw new FileOpError(msg("tracks_error_noSpace"));
    throw e;
  }
}
