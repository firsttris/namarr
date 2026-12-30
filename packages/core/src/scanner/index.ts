import * as fs from "node:fs/promises";
import * as path from "node:path";
import picomatch from "picomatch";
import { mapLimit } from "../concurrency.ts";
import type { SegmentChapter } from "../intro/skip-times.ts";
import { pacer } from "../pace.ts";
import {
  AUDIO_EXTENSIONS,
  parse,
  parseName,
  SIDECAR_EXTENSIONS,
  SUBTITLE_EXTENSIONS,
  splitExtension,
  VIDEO_EXTENSIONS,
} from "../parser/index.ts";
import { IS_CREDITS, IS_INTRO, IS_RECAP } from "../tracks/chapter-names.ts";
import { packedIn } from "../unpack/names.ts";

export type Companion = {
  path: string;
  /** What follows the main file's stem: `.de.srt`, `-poster.jpg`, `.nfo` */
  suffix: string;
};

export type ScannedFile = {
  path: string;
  relative: string;
  size: number;
  mtime: Date;
  birthtime: Date;
  inode: number;
  companions: Companion[];
};

export type ScanOptions = {
  recursive?: boolean;
  /** Globs relative to the root, e.g. `**\/*.mkv`. Default: video files. */
  include?: string[];
  /** Globs relative to the root, e.g. `**\/sample/**`. A leading `!` is accepted too. */
  exclude?: string[];
  /** `media`: video files with sidecars attached. `all`: every file on its own (rule mode). */
  mode?: "media" | "all";
  /** In media mode: `music` picks audio files instead of video (lyrics attach as sidecars). */
  media?: "video" | "music";
  signal?: AbortSignal;
};

export type ScanResult = { files: ScannedFile[]; orphans: string[] };

const ALWAYS_EXCLUDE = ["**/@eaDir/**", "**/.*", "**/.*/**", "**/*.part", "**/*.!qB", "**/*.tmp", "**/*.namarr-bak-*"];
const ARTWORK_SUFFIX = /^-(poster|fanart|thumb|banner|landscape|clearlogo)\.(jpe?g|png)$/i;

/** `e2` before `e10`. One collator for all: `localeCompare` sets up its own for every comparison. */
const byName = new Intl.Collator("en", { numeric: true });

async function* walk(dir: string, recursive: boolean, signal?: AbortSignal, top = true): AsyncGenerator<string> {
  let entries: import("node:fs").Dirent[];
  try {
    entries = await fs.readdir(dir, { withFileTypes: true });
  } catch (e) {
    const code = (e as NodeJS.ErrnoException).code;
    if (code === "EACCES" || (code === "ENOENT" && !top)) return;
    throw e;
  }
  entries.sort((a, b) => byName.compare(a.name, b.name));
  for (const entry of entries) {
    if (signal?.aborted) return;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (recursive) yield* walk(full, recursive, signal, false);
    } else if (entry.isFile()) yield full;
  }
}

/** Files looked at on the disk at the same time. */
const STATS = 64;

/** Folders next to a video that hold its subtitles, as torrents have them. */
const SUBTITLE_DIR = /^(?:subs?|subtitles?|untertitel)$/i;

export const LANGUAGE_NAMES: Record<string, string> = {
  german: "de",
  deutsch: "de",
  ger: "de",
  deu: "de",
  english: "en",
  eng: "en",
  french: "fr",
  fre: "fr",
  fra: "fr",
  spanish: "es",
  spa: "es",
  italian: "it",
  ita: "it",
  japanese: "ja",
  jpn: "ja",
  dutch: "nl",
  portuguese: "pt",
  polish: "pl",
  russian: "ru",
  turkish: "tr",
  swedish: "sv",
  danish: "da",
  finnish: "fi",
  norwegian: "no",
  czech: "cs",
  hungarian: "hu",
  korean: "ko",
  chinese: "zh",
  arabic: "ar",
};
const LANGUAGE_CODES = new Set(Object.values(LANGUAGE_NAMES));

const REGION = /(?:^|[^a-z])(pt|zh|es|en|fr)[-_](br|pt|cn|tw|hk|es|mx|us|gb|ca|fr)$/i;

const FLAGS = ["forced", "sdh", "cc", "hi", "full"];
/** What a year or an episode number ends: behind it no word belongs to the title. */
const TITLE_END = /^(?:(?:19|20)\d{2}|s\d+e\d+|\d+x\d{2,})$/;

/**
 * `2_German.srt` → `.de.srt`, `English.forced.srt` → `.en.forced.srt`: what the name of a file in `Subs/` says.
 * Titles have such words too ("The.Italian.Job.2003.srt", "It.2017.srt"), so a language counts at the very end
 * or right behind a number in front; written out also behind the year or the episode.
 */
function subtitleSuffix(name: string, video: string): string {
  const { ext, name: stem } = path.parse(name);
  const tokens = (s: string) =>
    s
      .toLowerCase()
      .split(/[^a-z\d]+/)
      .filter(Boolean);
  const words = tokens(stem);
  const flags = ["forced", "sdh"].filter((f) => words.includes(f));
  while (words.length > 1 && FLAGS.includes(words.at(-1)!)) words.pop();
  const title = tokens(splitExtension(path.basename(video)).stem);
  const languageOf = (w: string | undefined) => {
    const plain = w?.replace(/\d+$/, "") ?? "";
    return LANGUAGE_NAMES[plain] ?? (LANGUAGE_CODES.has(plain) ? plain : undefined);
  };
  let language: string | undefined;
  // The beginning of the video's own name says nothing about the language.
  if (words.some((w, i) => w !== title[i])) {
    const region = REGION.exec(words.slice(-2).join("-"));
    const end = words.findLastIndex((w) => TITLE_END.test(w));
    language = region
      ? `${region[1]}-${region[2]}`.toLowerCase()
      : (languageOf(words.at(-1)) ??
        (/^\d+$/.test(words[0]!) && !TITLE_END.test(words[0]!) ? languageOf(words[1]) : undefined) ??
        (end < 0 ? undefined : LANGUAGE_NAMES[words.slice(end + 1).findLast((w) => LANGUAGE_NAMES[w]) ?? ""]));
  }
  return `${[language, ...flags]
    .filter(Boolean)
    .map((t) => `.${t}`)
    .join("")}${ext.toLowerCase()}`;
}

/** The files of one kind in a folder, by name; names count without regard to case. */
type Shelf = { paths: string[]; exact: Map<string, string>; folded: Map<string, string> };

const fold = (s: string) => s.normalize("NFC").toLowerCase();

function shelfOf(paths: string[]): Shelf {
  const shelf: Shelf = { paths, exact: new Map(), folded: new Map() };
  for (const p of paths) {
    const { stem } = splitExtension(path.basename(p));
    if (!shelf.exact.has(stem)) shelf.exact.set(stem, p);
    if (!shelf.folded.has(fold(stem))) shelf.folded.set(fold(stem), p);
  }
  return shelf;
}

/** The file whose name `name` starts with, and what follows it; the longest name wins ("Show.S01E01.Extended"). */
function ownerByName(name: string, shelf: Shelf): { path: string; suffix: string } | undefined {
  for (let i = name.length - 1; i > 0; i--) {
    if (name[i] !== "." && name[i] !== "-") continue;
    const suffix = name.slice(i);
    if (name[i] === "-" && !ARTWORK_SUFFIX.test(suffix)) continue;
    const stem = name.slice(0, i);
    const found = shelf.exact.get(stem) ?? shelf.folded.get(fold(stem));
    if (found) return { path: found, suffix };
  }
  return undefined;
}

/** Collects files below `root`; in media mode subtitles, NFOs and artwork attach to their video. */
export async function scan(root: string, options: ScanOptions = {}): Promise<ScanResult> {
  const mode = options.mode ?? "media";
  const base = path.resolve(root);
  const include = options.include?.length ? options.include : ["**/*"];
  const exclude = [...ALWAYS_EXCLUDE, ...(options.exclude ?? []).map((g) => g.replace(/^!/, ""))];
  const isIncluded = picomatch(include, { dot: true, nocase: true });
  const isExcluded = picomatch(exclude, { dot: true, nocase: true });

  const breathe = pacer();
  const all: string[] = [];
  const rootStat = await fs.stat(base);
  if (rootStat.isFile()) all.push(base);
  else {
    for await (const file of walk(base, options.recursive ?? true, options.signal)) {
      const rel = path.relative(base, file).split(path.sep).join("/");
      if (!isExcluded(rel)) all.push(file);
      await breathe();
    }
  }

  const relative = (p: string) => (rootStat.isFile() ? path.basename(p) : path.relative(base, p).split(path.sep).join("/"));
  // Another job may move files away while this one looks: what is gone is not there.
  const toFile = async (p: string): Promise<ScannedFile | undefined> => {
    const st = await fs.stat(p).catch((e: NodeJS.ErrnoException) => {
      if (e.code === "ENOENT" && p !== base) return undefined;
      throw e;
    });
    if (!st) return undefined;
    return { path: p, relative: relative(p), size: st.size, mtime: st.mtime, birthtime: st.birthtime, inode: st.ino, companions: [] };
  };

  if (mode === "all") {
    const files = (
      await mapLimit(
        all.filter((p) => isIncluded(relative(p))),
        STATS,
        toFile,
      )
    ).filter((f) => f !== undefined);
    return { files, orphans: [] };
  }

  const isMain = (p: string) => isMainFile(p, options.media);
  const files = (
    await mapLimit(
      all.filter((p) => isMain(p) && isIncluded(relative(p))),
      STATS,
      toFile,
    )
  ).filter((f) => f !== undefined);

  // A single file: its sidecars lie next to it. The other videos there are not part of the job, nor are those the
  // filter leaves out, but they keep what is theirs.
  const around = rootStat.isFile() && isMain(base) ? await neighbours(base, isExcluded) : [];
  const orphans = await attachSidecars(files, rootStat.isFile() ? around : all, options.media);
  return { files, orphans: rootStat.isFile() ? all.filter(isSidecar) : orphans };
}

const ext = (p: string) => path.extname(p).slice(1).toLowerCase();
const isSidecar = (p: string) => SIDECAR_EXTENSIONS.includes(ext(p));
/** Whether a file is what a job of this kind renames: a video, or a music file. */
export const isMainFile = (p: string, media?: "video" | "music") =>
  (media === "music" ? AUDIO_EXTENSIONS : VIDEO_EXTENSIONS).includes(ext(p));

/**
 * Gives every sidecar in `nearby` to its video (`companions` of `files`) and returns those that belong to none.
 * Goes by the names alone, so the files need not be on the disk.
 */
export async function attachSidecars(files: ScannedFile[], nearby: string[], media?: "video" | "music"): Promise<string[]> {
  const breathe = pacer();
  const isMain = (p: string) => isMainFile(p, media);
  const byDir = new Map<string, string[]>();
  for (const p of nearby.filter(isMain)) {
    const list = byDir.get(path.dirname(p));
    if (list) list.push(p);
    else byDir.set(path.dirname(p), [p]);
  }
  const shelves = new Map<string, Shelf>();
  for (const [dir, paths] of byDir) {
    shelves.set(dir, shelfOf(paths));
    await breathe();
  }

  const owned = new Map<string, Companion[]>(files.map((f) => [f.path, []]));
  const orphans: string[] = [];
  const taken = (owner: string, suffix: string) => owned.get(owner)?.some((c) => c.suffix.toLowerCase() === suffix.toLowerCase());
  // Artwork without a name of its own and subtitles from `Subs/` come after what is named like the video.
  const generic: { owner: string; path: string; suffix: string }[] = [];
  const later = new Map<string, { owner: string; paths: string[] }>();
  const add = (owner: string, sidecar: string) => {
    const pair = `${owner}\0${sidecar.slice(0, -path.extname(sidecar).length)}`;
    const entry = later.get(pair);
    if (entry) entry.paths.push(sidecar);
    else later.set(pair, { owner, paths: [sidecar] });
  };
  for (const sidecar of nearby.filter(isSidecar)) {
    await breathe();
    const name = path.basename(sidecar);
    const shelf = shelves.get(path.dirname(sidecar));
    const named = shelf && ownerByName(name, shelf);
    // poster.jpg, folder.jpg, movie.nfo next to a single video belong to it.
    // Pictures of an album keep their names and go with the whole album only (`listAlbumFolder`).
    const art = media !== "music" && shelf?.paths.length === 1 ? /^(poster|folder|fanart|movie)\.(jpe?g|png|nfo)$/i.exec(name) : null;
    const owner =
      named?.path ?? (art ? shelf!.paths[0]! : SUBTITLE_EXTENSIONS.includes(ext(sidecar)) ? subtitleOwner(sidecar, shelves) : undefined);
    if (!owner || !owned.has(owner)) orphans.push(sidecar);
    else if (named && !taken(owner, named.suffix)) owned.get(owner)!.push({ path: sidecar, suffix: named.suffix });
    // "Movie.de.srt" next to "movie.de.srt": the second subtitle gets a number, a second poster stays.
    else if (named && !SUBTITLE_EXTENSIONS.includes(ext(sidecar))) orphans.push(sidecar);
    else if (art) {
      const kind = art[1]!.toLowerCase() === "folder" ? "poster" : art[1]!.toLowerCase();
      generic.push({ owner, path: sidecar, suffix: art[2]!.toLowerCase() === "nfo" ? ".nfo" : `-${kind}.${art[2]}` });
    } else add(owner, sidecar);
  }
  // Both folder.jpg and poster.jpg: one becomes the poster, the other stays where it is.
  for (const { owner, path: file, suffix } of generic.sort(
    (a, b) => Number(/folder\.\w+$/i.test(a.path)) - Number(/folder\.\w+$/i.test(b.path)),
  )) {
    if (taken(owner, suffix)) orphans.push(file);
    else owned.get(owner)!.push({ path: file, suffix });
  }
  // Several files of one language get a number, so none takes the place of another; `.idx` and `.sub`
  // of one name stay a pair.
  for (const { owner, paths } of later.values()) {
    const suffixes = paths.map((p) => subtitleSuffix(path.basename(p), owner));
    let number = "";
    for (let n = 2; suffixes.some((s) => taken(owner, number + s)); n++) number = `.${n}`;
    for (const [i, p] of paths.entries()) owned.get(owner)!.push({ path: p, suffix: number + suffixes[i] });
  }
  for (const f of files) f.companions = owned.get(f.path)!;
  return orphans;
}

/** The video a file in `Subs/` belongs to: `Subs/<video>/2_English.srt`, `Subs/<video>.srt`, or the only one there. */
function subtitleOwner(sidecar: string, shelves: Map<string, Shelf>): string | undefined {
  const dir = path.dirname(sidecar);
  const nested = SUBTITLE_DIR.test(path.basename(path.dirname(dir))) && !SUBTITLE_DIR.test(path.basename(dir));
  if (!nested && !SUBTITLE_DIR.test(path.basename(dir))) return undefined;
  const shelf = shelves.get(path.dirname(nested ? path.dirname(dir) : dir));
  if (!shelf) return undefined;
  if (nested) return shelf.folded.get(fold(path.basename(dir)));
  const named = ownerByName(path.basename(sidecar), shelf);
  if (named) return named.path;
  const videos = shelf.paths.filter((p) => !/(?<![a-z])(?:sample|trailer)(?![a-z])/i.test(path.basename(p)));
  return videos.length === 1 && !namesAnother(sidecar, videos[0]!) ? videos[0] : undefined;
}

/** "Show.S01E02.srt" next to nothing but Show.S01E01.mkv: the subtitle of an episode or film that is not here. */
function namesAnother(sidecar: string, video: string): boolean {
  const sub = parseName(path.basename(sidecar));
  // With its folder: the video itself can have a scrambled name.
  const own = parse(path.join(path.basename(path.dirname(video)), path.basename(video)));
  if (sub.episodes.length && sub.kind.confidence >= 0.7)
    return sub.season !== own.season || !sub.episodes.some((e) => own.episodes.includes(e));
  return sub.year !== undefined && own.year !== undefined && sub.year !== own.year;
}

/** The files in the folder of `file` and in the subtitle folders there. */
async function neighbours(file: string, isExcluded: (rel: string) => boolean): Promise<string[]> {
  const dir = path.dirname(file);
  const out: string[] = [];
  const list = (d: string) => fs.readdir(d, { withFileTypes: true }).catch(() => []);
  for (const entry of await list(dir)) {
    const full = path.join(dir, entry.name);
    if (entry.isFile() && !isExcluded(entry.name)) out.push(full);
    else if (entry.isDirectory() && SUBTITLE_DIR.test(entry.name)) {
      for await (const sub of walk(full, true, undefined, false)) if (!isExcluded(path.basename(sub))) out.push(sub);
    }
  }
  // The file itself counts even when the folder cannot be listed.
  return out.includes(file) ? out.sort() : [...out, file].sort();
}

/**
 * What sets a track apart. `index`: its stream in the file; the flags are the container's, unset: not set.
 * Not all of it is shown: removing tracks needs it, and reading a library again for it would take long.
 */
type TrackMarks = { index?: number; title?: string; default?: boolean };

/** `profile` tells Atmos, DTS-HD and the like apart; `bitRate` in bit/s. */
export type AudioTrack = TrackMarks & {
  codec: string;
  profile?: string;
  channels?: number;
  /** ffprobe's name for where they are: `stereo`, `5.1(side)`, `7.0`. */
  channelLayout?: string;
  bitRate?: number;
  language?: string;
  commentary?: boolean;
  visualImpaired?: boolean;
  hearingImpaired?: boolean;
  descriptions?: boolean;
  karaoke?: boolean;
  cleanEffects?: boolean;
  /** Hz. */
  sampleRate?: number;
  /** Bits of a sample, where the codec keeps them (lossless). */
  bits?: number;
};

export type SubtitleTrack = TrackMarks & { codec?: string; language?: string; forced: boolean; hearingImpaired?: boolean };

export type ProbeInfo = {
  resolution?: string;
  videoCodec?: string;
  /** DV, HDR10, HLG; undefined for SDR. HDR10+ only shows in frame data and reads as HDR10. */
  hdr?: string;
  width?: number;
  height?: number;
  bitDepth?: number;
  frameRate?: number;
  /** Bit/s of the video stream alone. */
  videoBitRate?: number;
  /** Unset: the file does not say. */
  interlaced?: boolean;
  /** Width of a pixel by its height, where it is not square. */
  pixelAspect?: number;
  dvProfile?: number;
  /** Captions carried inside the picture. */
  captions?: boolean;
  /** How many chapters and attached fonts; unset: not asked for. */
  chapters?: number;
  /** Chapters that name an intro, a recap or the end credits. */
  segmentChapters?: SegmentChapter[];
  fonts?: number;
  /** Bytes of what lies in the file beside picture, sound and subtitles, where ffprobe names them (attachments). */
  otherBytes?: number;
  /** Something lies in the file whose size nobody names: a cover, a data or a second video stream. */
  otherUnsized?: boolean;
  audio: AudioTrack[];
  /** Subtitles inside the file; unset: none. */
  subtitles?: SubtitleTrack[];
  duration?: number;
  /** Container and audio-stream tags with lower-case names (artist, title, creation_time, …). */
  tags?: Record<string, string>;
};

type FfprobeStream = {
  index?: number;
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  width?: number;
  height?: number;
  channels?: number;
  channel_layout?: string;
  color_transfer?: string;
  pix_fmt?: string;
  bits_per_raw_sample?: string;
  avg_frame_rate?: string;
  bit_rate?: string;
  side_data_list?: { side_data_type?: string; dv_profile?: number }[];
  field_order?: string;
  sample_aspect_ratio?: string;
  closed_captions?: number;
  extradata_size?: number;
  codec_tag_string?: string;
  sample_rate?: string;
  disposition?: Record<string, number>;
  tags?: Record<string, string>;
};

const CODEC_NAMES: Record<string, string> = { h264: "H.264", hevc: "H.265", av1: "AV1", mpeg4: "XviD", vp9: "VP9" };

/** ffprobe leaves a number out, or writes "N/A" or "0" for it. */
const positive = (text: string | undefined) => (Number(text) > 0 ? Number(text) : undefined);

const encoder = (tags: Record<string, string> | undefined) => tags?.ENCODER ?? tags?.encoder ?? "";

/** Bit/s of one stream; Matroska has it only in the statistics tags of mkvmerge. */
function streamBitRate(s: FfprobeStream, format: { bit_rate?: string; tags?: Record<string, string> } = {}): number | undefined {
  const own = positive(s.bit_rate);
  if (own) return own;
  const tag = positive(s.tags?.BPS ?? s.tags?.["BPS-eng"]);
  // ffmpeg copies the source's tag to what it encodes anew: it names itself on the file (Lavf) and on such a stream (Lavc)
  if (encoder(format.tags).startsWith("Lavf") && encoder(s.tags).startsWith("Lavc")) return undefined;
  // More than the whole file is not this stream either, whoever copied it
  const total = positive(format.bit_rate);
  return tag && total && tag > total * 1.05 ? undefined : tag;
}

function bitDepth(video: FfprobeStream): number | undefined {
  const raw = positive(video.bits_per_raw_sample);
  if (raw) return raw;
  // yuv420p10le, p010le; yuv420p and nv12 have eight
  const f = video.pix_fmt ?? "";
  const deep = /(?:p|p0)(9|10|12|14|16)(?:le|be)$/.exec(f);
  return deep ? Number(deep[1]) : /^(?:yuvj?a?4\d\dp|nv12)$/.test(f) ? 8 : undefined;
}

/** "24000/1001" → 23.976; "0/0": unknown. */
function frameRate(fraction: string | undefined): number | undefined {
  const [n, d] = (fraction ?? "").split("/").map(Number);
  return n && d ? Math.round((n / d) * 1000) / 1000 : undefined;
}

/** Longer than any real track title; it is kept in the database. */
const MAX_TITLE = 100;

function trackMarks(s: FfprobeStream): TrackMarks {
  // Anybody's text: no line breaks or other controls, nothing that turns the writing direction around
  const title = [
    ...String(s.tags?.title ?? "")
      .replace(/\p{Cc}/gu, " ")
      .replace(/\p{Cf}/gu, "")
      .replace(/\s+/g, " ")
      .trim(),
  ]
    .slice(0, MAX_TITLE)
    .join("");
  return { index: s.index, ...(title ? { title } : {}), ...(s.disposition?.default ? { default: true } : {}) };
}

/** ffprobe's `field_order`: whole pictures, or two half ones woven. */
const INTERLACED: Record<string, boolean> = { progressive: false, tt: true, bb: true, tb: true, bt: true };

function pixelAspectOf(video: FfprobeStream): number | undefined {
  const [n, d] = (video.sample_aspect_ratio ?? "").split(":").map(Number);
  return n && d && n !== d ? Math.round((n / d) * 1000) / 1000 : undefined;
}

const isFont = (s: FfprobeStream) => /font|truetype|opentype|\.(ttf|otf|ttc)$/i.test(`${s.tags?.mimetype ?? ""} ${s.tags?.filename ?? ""}`);

/** What takes room in a file beside picture, sound and subtitles: it is no part of the picture's bit rate. */
function otherContent(streams: FfprobeStream[], video: FfprobeStream | undefined): { otherBytes?: number; otherUnsized?: boolean } {
  let bytes = 0;
  let unsized = false;
  for (const s of streams) {
    if (s === video || s.codec_type === "audio" || s.codec_type === "subtitle") continue;
    if (s.codec_type === "attachment" && s.extradata_size !== undefined) bytes += s.extradata_size;
    // The chapter names and the timecode of an MP4 are next to nothing
    else if (!(s.codec_type === "data" && /^(text|tmcd)$/.test(s.codec_tag_string ?? ""))) unsized = true;
  }
  return { ...(bytes ? { otherBytes: bytes } : {}), ...(unsized ? { otherUnsized: true } : {}) };
}

const audioFlags = (d: FfprobeStream["disposition"] = {}) => ({
  ...(d.karaoke ? { karaoke: true } : {}),
  ...(d.clean_effects ? { cleanEffects: true } : {}),
  ...(d.comment ? { commentary: true } : {}),
  ...(d.visual_impaired ? { visualImpaired: true } : {}),
  ...(d.hearing_impaired ? { hearingImpaired: true } : {}),
  ...(d.descriptions ? { descriptions: true } : {}),
});

type FfprobeChapter = { start_time?: string; end_time?: string; tags?: { title?: string } };

/** More chapters of one kind than any file has; the result is kept in the database. */
const MAX_SEGMENT_CHAPTERS = 10;

/** The chapters whose name says what they are, in seconds from the start of the file. */
function segmentChaptersOf(json: { format?: { start_time?: string }; chapters?: FfprobeChapter[] }) {
  const clock = Number(json.format?.start_time) || 0;
  const at = (time?: string) => Math.max(0, Math.round((Number(time) - clock) * 1000) / 1000);
  const found = (json.chapters ?? []).flatMap((c): SegmentChapter[] => {
    const name = c.tags?.title ?? "";
    // As chapters.ts: "Opening Credits" is an intro, not the end credits
    const kind = IS_RECAP.test(name) ? "recap" : IS_INTRO.test(name) ? "intro" : IS_CREDITS.test(name) ? "credits" : undefined;
    const [start, end] = [at(c.start_time), at(c.end_time)];
    return kind && end > start ? [{ kind, start, end }] : [];
  });
  return found.length ? { segmentChapters: found.slice(0, MAX_SEGMENT_CHAPTERS) } : {};
}

/** Turns `ffprobe -print_format json -show_streams -show_format` output into release fields. */
export function parseFfprobe(json: {
  streams?: FfprobeStream[];
  format?: { start_time?: string; duration?: string; bit_rate?: string; tags?: Record<string, string> };
  chapters?: FfprobeChapter[];
}): ProbeInfo {
  const streams = json.streams ?? [];
  // A cover picture is a "video" stream too, and may come first
  const video = streams.find((s) => s.codec_type === "video" && !s.disposition?.attached_pic);
  let resolution: string | undefined;
  if (video?.width && video.height) {
    // 4:3 is as wide as its height would be in 16:9: 1440×1080 is 1080p
    const w = Math.max(video.width, (video.height * 16) / 9);
    resolution = w >= 3200 ? "2160p" : w >= 1800 ? "1080p" : w >= 1200 ? "720p" : w >= 900 ? "576p" : "480p";
  }
  const hdr = video?.side_data_list?.some((d) => /dovi|dolby vision/i.test(d.side_data_type ?? ""))
    ? "DV"
    : video?.color_transfer === "smpte2084"
      ? "HDR10"
      : video?.color_transfer === "arib-std-b67"
        ? "HLG"
        : undefined;
  const subtitles = streams
    .filter((s) => s.codec_type === "subtitle")
    .map((s) => ({
      ...trackMarks(s),
      ...(s.disposition?.hearing_impaired ? { hearingImpaired: true } : {}),
      codec: s.codec_name,
      language: s.tags?.language,
      forced: s.disposition?.forced === 1,
    }));
  const interlaced = INTERLACED[video?.field_order ?? ""];
  const pixelAspect = video && pixelAspectOf(video);
  const dvProfile = video?.side_data_list?.find((d) => d.dv_profile !== undefined)?.dv_profile;
  return {
    resolution,
    hdr,
    videoCodec: video?.codec_name ? (CODEC_NAMES[video.codec_name] ?? video.codec_name.toUpperCase()) : undefined,
    width: video?.width,
    height: video?.height,
    bitDepth: video && bitDepth(video),
    frameRate: frameRate(video?.avg_frame_rate),
    videoBitRate: video && streamBitRate(video, json.format),
    ...(interlaced === undefined ? {} : { interlaced }),
    ...(pixelAspect === undefined ? {} : { pixelAspect }),
    ...(dvProfile === undefined ? {} : { dvProfile }),
    ...(video?.closed_captions ? { captions: true } : {}),
    ...(json.chapters ? otherContent(streams, video) : {}),
    ...segmentChaptersOf(json),
    // Asked for together: a run without chapters says nothing about attachments either
    ...(json.chapters
      ? { chapters: json.chapters.length, fonts: streams.filter((s) => s.codec_type === "attachment" && isFont(s)).length }
      : {}),
    audio: streams
      .filter((s) => s.codec_type === "audio")
      .map((s) => ({
        ...trackMarks(s),
        ...audioFlags(s.disposition),
        codec: s.codec_name ?? "unknown",
        profile: s.profile,
        channels: s.channels,
        channelLayout: s.channel_layout,
        bitRate: streamBitRate(s, json.format),
        language: s.tags?.language,
        ...(positive(s.sample_rate) ? { sampleRate: positive(s.sample_rate) } : {}),
        ...(positive(s.bits_per_raw_sample) ? { bits: positive(s.bits_per_raw_sample) } : {}),
      })),
    ...(subtitles.length ? { subtitles } : {}),
    duration: json.format?.duration ? Number(json.format.duration) : undefined,
    tags: probeTags(json.format?.tags, streams),
  };
}

/** Ogg and Opus keep their tags on the audio stream, everything else on the container. */
function probeTags(format: Record<string, string> | undefined, streams: FfprobeStream[]): Record<string, string> | undefined {
  const all = [format, ...streams.filter((s) => s.codec_type === "audio").map((s) => s.tags)];
  const out: Record<string, string> = {};
  for (const tags of all) {
    for (const [k, v] of Object.entries(tags ?? {})) {
      const key = k.toLowerCase();
      if (key !== "language" && v && out[key] === undefined) out[key] = String(v).trim();
    }
  }
  return Object.keys(out).length ? out : undefined;
}

/** Whether ffprobe runs at all (`ffprobe -version`). */
export async function hasFfprobe(ffprobe = "ffprobe"): Promise<boolean> {
  const { execFile } = await import("node:child_process");
  return new Promise((resolve) => execFile(ffprobe, ["-version"], { timeout: 10_000 }, (err) => resolve(!err)));
}

/**
 * `probe` that asks once whether ffprobe is there at all: without it every file is skipped right
 * away, with it a damaged or locked file costs only itself, not the files after it.
 */
export function prober(ffprobe = "ffprobe", available: () => Promise<boolean> = () => hasFfprobe(ffprobe)) {
  let installed: Promise<boolean> | undefined;
  return async (file: string): Promise<ProbeInfo | undefined> => {
    // Nothing to read yet: it is still in its archive
    if (packedIn(file)) return undefined;
    installed ??= available();
    return (await installed) ? probe(file, ffprobe) : undefined;
  };
}

/** Reads container metadata with ffprobe. Returns undefined when ffprobe is not installed. */
export async function probe(file: string, ffprobe = "ffprobe"): Promise<ProbeInfo | undefined> {
  const { execFile } = await import("node:child_process");
  return new Promise((resolve) => {
    execFile(
      ffprobe,
      ["-v", "quiet", "-print_format", "json", "-show_streams", "-show_format", "-show_chapters", file],
      { timeout: 30_000, maxBuffer: 4 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve(undefined);
        try {
          resolve(parseFfprobe(JSON.parse(stdout)));
        } catch {
          resolve(undefined);
        }
      },
    );
  });
}

/**
 * What only the pictures themselves say, from the first of them, as they are looked at before a conversion
 * (convert/video.ts): HDR10+ metadata, and half pictures where the container names no field order. Undefined where
 * ffprobe gives no answer.
 */
export async function probeFrames(file: string, ffprobe = "ffprobe"): Promise<{ hdr10plus: boolean; interlaced: boolean } | undefined> {
  const { execFile } = await import("node:child_process");
  return new Promise((resolve) => {
    execFile(
      ffprobe,
      ["-v", "error", "-of", "json", "-threads", "1", "-select_streams", "V:0", "-read_intervals", "%+#5", "-show_frames", "-i", file],
      { timeout: 60_000, maxBuffer: 16 * 1024 * 1024 },
      (err, stdout) => {
        if (err) return resolve(undefined);
        try {
          const { frames } = JSON.parse(stdout) as {
            frames?: { interlaced_frame?: number; side_data_list?: { side_data_type?: string }[] }[];
          };
          if (!frames?.length) return resolve(undefined);
          resolve({
            hdr10plus: frames.some((f) => f.side_data_list?.some((d) => /2094-40|hdr10\+/i.test(d.side_data_type ?? ""))),
            interlaced: frames.some((f) => Boolean(f.interlaced_frame)),
          });
        } catch {
          resolve(undefined);
        }
      },
    );
  });
}
