import * as fs from "node:fs/promises";
import * as path from "node:path";
import picomatch from "picomatch";
import { mapLimit } from "../concurrency.ts";
import { pacer } from "../pace.ts";
import { AUDIO_EXTENSIONS, SIDECAR_EXTENSIONS, SUBTITLE_EXTENSIONS, splitExtension, VIDEO_EXTENSIONS } from "../parser/index.ts";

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

const LANGUAGE_NAMES: Record<string, string> = {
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

/** `2_German.srt` → `.de.srt`, `English.forced.srt` → `.en.forced.srt`: what the name of a file in `Subs/` says. */
function subtitleSuffix(name: string): string {
  const { ext, name: stem } = path.parse(name);
  const words = stem.toLowerCase().split(/[^a-z]+/);
  const word = words.findLast((w) => LANGUAGE_NAMES[w]) ?? words.at(-1)!;
  const language = LANGUAGE_NAMES[word] ?? (LANGUAGE_CODES.has(word) ? word : undefined);
  const flags = ["forced", "sdh"].filter((f) => words.includes(f));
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

  const ext = (p: string) => path.extname(p).slice(1).toLowerCase();
  const mainExtensions = options.media === "music" ? AUDIO_EXTENSIONS : VIDEO_EXTENSIONS;
  const isMain = (p: string) => mainExtensions.includes(ext(p));
  const isSidecar = (p: string) => SIDECAR_EXTENSIONS.includes(ext(p));
  const files = (
    await mapLimit(
      all.filter((p) => isMain(p) && isIncluded(relative(p))),
      STATS,
      toFile,
    )
  ).filter((f) => f !== undefined);

  // A single file: its sidecars lie next to it. The other videos there are not part of the job, but they
  // keep what is theirs.
  const around = rootStat.isFile() && isMain(base) ? await neighbours(base, isExcluded) : [];
  const byDir = new Map<string, string[]>();
  for (const p of rootStat.isFile() ? around.filter(isMain) : files.map((f) => f.path)) {
    const list = byDir.get(path.dirname(p));
    if (list) list.push(p);
    else byDir.set(path.dirname(p), [p]);
  }
  const shelves = new Map<string, Shelf>();
  for (const [dir, paths] of byDir) {
    shelves.set(dir, shelfOf(paths));
    await breathe();
  }

  const owned = new Map<string, Companion[]>();
  const attach = (owner: string, companion: Companion) => {
    const list = owned.get(owner);
    if (list) list.push(companion);
    else owned.set(owner, [companion]);
  };
  const orphans: string[] = [];
  const inSubs: { owner: string; path: string }[] = [];
  for (const sidecar of (rootStat.isFile() ? around : all).filter(isSidecar)) {
    await breathe();
    const dir = path.dirname(sidecar);
    const name = path.basename(sidecar);
    const shelf = shelves.get(dir);
    const owner = shelf && ownerByName(name, shelf);
    // poster.jpg, folder.jpg, movie.nfo next to a single video belong to it.
    const generic = /^(poster|folder|fanart|movie)\.(jpe?g|png|nfo)$/i.exec(name);
    const inSubsOf = SUBTITLE_EXTENSIONS.includes(ext(sidecar)) ? subtitleOwner(sidecar, shelves) : undefined;
    if (owner) attach(owner.path, { path: sidecar, suffix: owner.suffix });
    else if (shelf?.paths.length === 1 && generic) {
      const kind = generic[1]!.toLowerCase() === "folder" ? "poster" : generic[1]!.toLowerCase();
      attach(shelf.paths[0]!, { path: sidecar, suffix: generic[2]!.toLowerCase() === "nfo" ? ".nfo" : `-${kind}.${generic[2]}` });
    } else if (inSubsOf) inSubs.push({ owner: inSubsOf, path: sidecar });
    else orphans.push(sidecar);
  }

  // Several files of one language get a number, so none takes the place of another; `.idx` and `.sub`
  // of one name stay a pair.
  const names = new Map<string, string>();
  for (const { owner, path: sidecar } of inSubs) {
    const suffix = subtitleSuffix(path.basename(sidecar));
    const pair = `${owner}\0${sidecar.slice(0, -path.extname(sidecar).length)}`;
    const taken = (s: string) => owned.get(owner)?.some((c) => c.suffix.toLowerCase() === s);
    let number = names.get(pair) ?? "";
    for (let n = 2; taken(number + suffix); n++) number = `.${n}`;
    names.set(pair, number);
    attach(owner, { path: sidecar, suffix: number + suffix });
  }
  for (const f of files) f.companions = owned.get(f.path) ?? [];
  return { files, orphans: rootStat.isFile() ? all.filter(isSidecar) : orphans };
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
  return videos.length === 1 ? videos[0] : undefined;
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

export type ProbeInfo = {
  resolution?: string;
  videoCodec?: string;
  /** DV, HDR10, HLG; undefined for SDR. HDR10+ only shows in frame data and reads as HDR10. */
  hdr?: string;
  audio: { codec: string; profile?: string; channels?: number; language?: string }[];
  duration?: number;
  /** Container and audio-stream tags with lower-case names (artist, title, creation_time, …). */
  tags?: Record<string, string>;
};

type FfprobeStream = {
  codec_type?: string;
  codec_name?: string;
  profile?: string;
  width?: number;
  height?: number;
  channels?: number;
  color_transfer?: string;
  side_data_list?: { side_data_type?: string }[];
  tags?: Record<string, string>;
};

const CODEC_NAMES: Record<string, string> = { h264: "H.264", hevc: "H.265", av1: "AV1", mpeg4: "XviD", vp9: "VP9" };

/** Turns `ffprobe -print_format json -show_streams -show_format` output into release fields. */
export function parseFfprobe(json: {
  streams?: FfprobeStream[];
  format?: { duration?: string; tags?: Record<string, string> };
}): ProbeInfo {
  const streams = json.streams ?? [];
  const video = streams.find((s) => s.codec_type === "video");
  let resolution: string | undefined;
  if (video?.width && video.height) {
    const w = video.width;
    resolution = w >= 3200 ? "2160p" : w >= 1800 ? "1080p" : w >= 1200 ? "720p" : w >= 900 ? "576p" : "480p";
  }
  const hdr = video?.side_data_list?.some((d) => /dovi|dolby vision/i.test(d.side_data_type ?? ""))
    ? "DV"
    : video?.color_transfer === "smpte2084"
      ? "HDR10"
      : video?.color_transfer === "arib-std-b67"
        ? "HLG"
        : undefined;
  return {
    resolution,
    hdr,
    videoCodec: video?.codec_name ? (CODEC_NAMES[video.codec_name] ?? video.codec_name.toUpperCase()) : undefined,
    audio: streams
      .filter((s) => s.codec_type === "audio")
      .map((s) => ({ codec: s.codec_name ?? "unknown", profile: s.profile, channels: s.channels, language: s.tags?.language })),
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
      ["-v", "quiet", "-print_format", "json", "-show_streams", "-show_format", file],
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
