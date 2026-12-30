import {
  type AudioTrack,
  audioRank,
  type MediaInfo,
  nameWarnings,
  type Parsed,
  parse,
  type ReleaseInfo,
  type ReplacementJudgement,
  rankOf,
  type SubtitleTrack,
  specialOf,
  unreadWords,
  type Version,
} from "@namarr/core";
import { codecNeed, usualVideoRate } from "~/lib/library-savings";

/**
 * Whether a file of a download may take the place of one of the library without asking. Only where every fact is known
 * on both sides and proven equal or better: what is unknown, missing or not compared asks. This is the one place that
 * decides it; the page shows what it says, and replacing decides it again.
 */

/** A new fact needs its proof below and its cases in the table test: neither compiles without. */
export const FACTS = [
  "runtime",
  "resolution",
  "bitrate",
  "hdr",
  "bitDepth",
  "frameRate",
  "shape",
  "interlaced",
  "audio",
  "subtitles",
  "chapters",
  "fonts",
  "edition",
  "threeD",
  "parts",
  "identity",
  "warnings",
  "claims",
  "source",
  "words",
] as const;
export type Fact = (typeof FACTS)[number];

/**
 * Everything that is known about a file, each with the fact that compares it, or with why it is left out. A property
 * the types of namarr gain does not compile without a line here; one ffprobe reports that is in no list fails a test.
 */
const leftOut = (why: string) => `left out: ${why}`;

export const MEDIA: Record<keyof Required<MediaInfo>, Fact | string> = {
  size: "bitrate",
  mtime: leftOut("tells whether the file is still the one that was seen"),
  version: leftOut("of namarr's reading, not of the file"),
  problem: "runtime",
  resolution: "resolution",
  videoCodec: "bitrate",
  hdr: "hdr",
  hdr10plus: "hdr",
  dvProfile: "hdr",
  width: "shape",
  height: "shape",
  pixelAspect: "shape",
  bitDepth: "bitDepth",
  frameRate: "frameRate",
  videoBitRate: "bitrate",
  interlaced: "interlaced",
  captions: "subtitles",
  chapters: "chapters",
  segmentChapters: leftOut("which of the chapters name an intro or credits; the chapters are compared"),
  fonts: "fonts",
  otherBytes: "bitrate",
  otherUnsized: "bitrate",
  audio: "audio",
  subtitles: "subtitles",
  duration: "runtime",
};
export const AUDIO_TRACK: Record<keyof Required<AudioTrack>, Fact | string> = {
  index: leftOut("where the track lies says nothing of it"),
  default: leftOut("which track a player starts with, not what is there"),
  title: "audio",
  codec: "audio",
  profile: "audio",
  channels: "audio",
  channelLayout: leftOut("the number of channels is compared; 5.1 and 5.1(side) sound alike"),
  bitRate: "audio",
  sampleRate: "audio",
  bits: "audio",
  language: "audio",
  commentary: "audio",
  visualImpaired: "audio",
  hearingImpaired: "audio",
  descriptions: "audio",
  karaoke: "audio",
  cleanEffects: "audio",
};
export const SUBTITLE_TRACK: Record<keyof Required<SubtitleTrack>, Fact | string> = {
  index: leftOut("where the track lies says nothing of it"),
  default: leftOut("which track a player starts with, not what is there"),
  title: "subtitles",
  codec: "fonts",
  language: "subtitles",
  forced: "subtitles",
  hearingImpaired: "subtitles",
};
export const RELEASE_NAME: Record<keyof Required<ReleaseInfo>, Fact | string> = {
  resolution: "claims",
  source: "source",
  videoCodec: "claims",
  audioCodec: "claims",
  audioChannels: "claims",
  hdr: "claims",
  languages: "claims",
  group: leftOut("who made the release"),
  dubbed: leftOut("says that the sound is a dub, which the languages are compared for"),
  proper: leftOut("a fixed release"),
  repack: leftOut("a fixed release"),
};
export const PARSED_NAME: Record<keyof Required<Parsed>, Fact | string> = {
  edition: "edition",
  part: "parts",
  partHint: "parts",
  partNamed: "parts",
  sample: "warnings",
  release: "claims",
  kind: "identity",
  title: "identity",
  altTitles: "identity",
  year: "identity",
  yearGuess: "identity",
  season: "identity",
  episodes: "identity",
  absolute: "identity",
  date: "identity",
  extra: "identity",
  folderGuess: "identity",
  fromFolder: "identity",
  folder: "identity",
  music: leftOut("of music files, which are not compared"),
  duration: leftOut("of music files; the running time of a video is read from the file"),
  ids: "identity",
  extension: leftOut("the container: what is in it is compared"),
};

/** What ffprobe reports, by section, as `-show_streams -show_format -show_chapters` names it. */
const keys = (compared: Partial<Record<Fact, string>>, without: Record<string, string>): Record<string, string> => ({
  ...Object.fromEntries(Object.entries(compared).flatMap(([fact, names]) => names!.split(" ").map((n) => [n, fact]))),
  ...Object.fromEntries(Object.entries(without).flatMap(([why, names]) => names.split(" ").map((n) => [n, leftOut(why)]))),
});

export const FFPROBE: Record<"stream" | "disposition" | "streamTags" | "format" | "formatTags" | "chapter", Record<string, string>> = {
  stream: keys(
    {
      resolution: "width height coded_width coded_height",
      shape: "sample_aspect_ratio display_aspect_ratio",
      bitrate: "codec_name bit_rate extradata_size codec_tag_string",
      hdr: "color_transfer side_data_list",
      bitDepth: "pix_fmt bits_per_raw_sample",
      frameRate: "avg_frame_rate r_frame_rate",
      interlaced: "field_order",
      subtitles: "closed_captions",
      audio: "profile channels channel_layout sample_rate sample_fmt bits_per_sample",
      runtime: "duration duration_ts",
    },
    {
      "how the stream is numbered and timed": "index id codec_type time_base start_pts start_time nb_frames nb_read_frames nb_read_packets",
      "names the codec, which codec_name does": "codec_long_name codec_tag",
      "inner workings of the encoding": "level refs has_b_frames is_avc nal_length_size initial_padding film_grain",
      "a peak of the rate, which the average stands for": "max_bit_rate",
      "go with the kind of HDR or with how it was mastered": "color_range color_space color_primaries chroma_location",
      "how AC-3 asks 5.1 to be mixed down to stereo": "dmix_mode ltrt_cmixlev ltrt_surmixlev loro_cmixlev loro_surmixlev",
      "quirks of old MPEG-4 encoders": "divx_packed quarter_sample",
      "says again what codec_name and profile say": "mime_codec_string",
      "how much is skipped to seek in the stream": "seek_preroll",
      "how transparency is stored, which video files do not use": "alpha_mode",
      "how a transport stream is packed": "ts_id ts_packetsize",
      "that a container announced a stream it does not hold": "missing_streams",
      "sections listed on their own": "disposition tags",
    },
  ),
  disposition: keys(
    { audio: "comment visual_impaired hearing_impaired descriptions karaoke clean_effects", subtitles: "forced" },
    {
      "which track a player starts with": "default",
      "says where a language comes from; the language is compared": "dub original",
      "of music and pictures": "lyrics timed_thumbnails still_image attached_pic captions metadata dependent non_diegetic multilayer",
    },
  ),
  streamTags: keys(
    { audio: "language title", fonts: "filename mimetype", bitrate: "BPS NUMBER_OF_BYTES DURATION" },
    {
      "names and counts of the muxer": "handler_name vendor_id encoder ENCODER NUMBER_OF_FRAMES creation_time",
      "about mkvmerge's statistics": "_STATISTICS_WRITING_APP _STATISTICS_WRITING_DATE_UTC _STATISTICS_TAGS",
    },
  ),
  format: keys(
    { bitrate: "size bit_rate", runtime: "duration" },
    {
      "the container and how ffprobe read it":
        "filename nb_streams nb_programs nb_stream_groups format_name format_long_name start_time probe_score tags",
    },
  ),
  formatTags: keys(
    {},
    {
      "text about the file, not of the picture or sound":
        "title ENCODER encoder creation_time major_brand minor_version compatible_brands comment MUXING_APP WRITING_APP",
    },
  ),
  chapter: keys(
    { chapters: "id start end" },
    { "the same times in other units": "time_base start_time end_time", "names of the chapters": "tags" },
  ),
};

type Raw = Record<string, unknown>;
type RawProbe = { streams?: Raw[]; format?: Raw; chapters?: Raw[] };

/** What an ffprobe answer holds that no list above names. */
export function unlisted(probe: RawProbe): string[] {
  const out = new Set<string>();
  const check = (section: keyof typeof FFPROBE, of: Raw | undefined) => {
    for (const key of Object.keys(of ?? {})) {
      // Matroska writes its statistics per language: "BPS-eng"
      const name = key.replace(/-[a-z]{3}$/, "");
      if (!(name in FFPROBE[section])) out.add(`${section}.${key}`);
    }
  };
  for (const stream of probe.streams ?? []) {
    check("stream", stream);
    check("disposition", stream.disposition as Raw);
    check("streamTags", stream.tags as Raw);
  }
  check("format", probe.format);
  check("formatTags", probe.format?.tags as Raw);
  for (const chapter of probe.chapters ?? []) check("chapter", chapter);
  return [...out].sort();
}

export type Proof = {
  next: Version;
  old: Version;
  /** Seconds the old file should run by the metadata. */
  expected?: number;
  /** One of the two names a cut the other does not. */
  otherEdition: boolean;
  /** The film is in parts, and one of them would be replaced. */
  onePart: boolean;
  /** The file is surely of this title and, of a series, of these episodes. */
  sure: boolean;
};

/** Seconds by which the same film may differ between two files: a logo, a different end of the credits. */
const SAME_LENGTH = 60;
/** A shape this far apart is the same picture. */
const SAME_SHAPE = 0.02;
/** Below this share of the usual bit rate a picture is compressed hard enough to say so. */
export const STARVED = 0.25;

const namesOf = (v: Version) => [v.name ?? []].flat();
const warningsOf = (v: Version) => new Set(namesOf(v).flatMap((n) => nameWarnings(n, v.titles)));

/** Without loss, so a rate far below this is no sound of that kind. */
const isLossless = (t: Track) => /^(truehd|mlp|flac|alac|pcm_)/.test(t.codec) || /HD MA/i.test(t.profile ?? "");

/**
 * The most a sound track can take, in bit/s, where the file does not say: what its format allows, per channel for
 * what grows with them. Set high on purpose: what the sound may take is not the picture's for sure.
 */
function mostSound(t: Track): number {
  const { codec, profile, channels = 8, sampleRate } = t;
  if (codec === "ac3") return 640_000;
  if (codec === "eac3") return 6_144_000;
  if (codec === "dts" && !/hd|x/i.test(profile ?? "")) return 1_536_000;
  if (codec === "mp3" || codec === "mp2") return 640_000;
  // 6144 bits for every 1024 samples of a channel
  if (codec === "aac") return 6 * (sampleRate ?? 96_000) * channels;
  if (codec === "opus") return 510_000 * channels;
  if (codec === "vorbis") return 500_000 * channels;
  // Without loss, and whatever is not known: no more than uncompressed
  return (sampleRate ?? 192_000) * 24 * channels;
}

/** Below this per channel a named rate cannot be right. */
const LEAST_LOSSY = 8_000;
const LEAST_LOSSLESS = 100_000;

/**
 * What to take off the file for a sound track. Uncompressed sound is calculated; a named rate that cannot be right,
 * as a tag copied from another file is, counts as none.
 */
function soundRate(t: Track): number {
  const channels = t.channels ?? 8;
  const pcm = /^pcm_[a-z]+(\d+)/.exec(t.codec);
  if (pcm) return (t.sampleRate ?? 192_000) * Number(pcm[1]) * channels;
  const least = (isLossless(t) ? LEAST_LOSSLESS : LEAST_LOSSY) * channels;
  return t.bitRate && t.bitRate >= least ? t.bitRate : mostSound(t);
}

/** Of a file's size, what headers and the index may take, and what each subtitle track in it may. */
const OVERHEAD = 0.02;
const SUBTITLE_RATE = 50_000;

/**
 * What the picture takes, in bit/s, at least and at most; proven, not estimated. From the size of the file without
 * what is known to lie beside the streams, and its running time: at most all of it, at least what is left after the
 * most everything else can take. A rate the file names (ffprobe's, or mkvmerge's statistics) counts only between the
 * two. Undefined for a damaged file: what is on the disk is not what its running time speaks of.
 */
export function pictureBounds(v: Pick<Version, "media" | "size">): { low: number; high: number } | undefined {
  const media = v.media;
  if (!media?.duration || media.problem) return undefined;
  const high = (Math.max(0, v.size - (media.otherBytes ?? 0)) * 8) / media.duration;
  // What nobody can size may be nearly all of it
  if (media.otherUnsized) return { low: 0, high };
  const rest = media.audio.reduce((sum, t) => sum + soundRate(t), (media.subtitles?.length ?? 0) * SUBTITLE_RATE);
  const low = Math.max(0, high * (1 - OVERHEAD) - rest);
  const named = media.videoBitRate;
  return named && named >= low && named <= high ? { low: named, high: named } : { low, high };
}

/**
 * The kind of HDR, "SDR" for none. Undefined where nobody can tell: HDR10+ lies over HDR10 and only the frames say it,
 * and a file whose name says more than it holds is not known.
 */
function hdrOf(v: Version): string | undefined {
  const media = v.media;
  if (!media) return undefined;
  let has = media.hdr ?? "SDR";
  if (has === "HDR10" || has === "DV") {
    if (media.hdr10plus === undefined) return undefined;
    if (media.hdr10plus) has = has === "DV" ? "DV+HDR10+" : "HDR10+";
    else if (has === "DV") has = `DV ${media.dvProfile ?? "?"}`;
  }
  const said = v.release?.hdr;
  return said && (rankOf("hdr", said) ?? 0) > (rankOf("hdr", has.split(/[ +]/)[0] === "DV" ? "DV" : has) ?? 0) ? undefined : has;
}

/** Whether nothing of the old picture's HDR is lost. */
function hdrKept(mine: string, theirs: string): boolean {
  if (mine === theirs || theirs === "SDR") return true;
  // HDR10+ and Dolby Vision 7 and 8 carry HDR10 within
  return theirs === "HDR10" && ["HDR10+", "DV 7", "DV 8", "DV+HDR10+"].includes(mine);
}

type Track = MediaInfo["audio"][number];

/** What a track is there for: each kind is matched only with its own. */
const roleOf = (t: Track) => specialOf(t) ?? (t.karaoke ? "karaoke" : t.cleanEffects ? "effects" : t.hearingImpaired ? "hearing" : "sound");

const known = (t: Track) => Boolean(t.language && t.language !== "und" && t.channels && t.sampleRate);

/** Object sound over the channels: Atmos, DTS:X. ffprobe names it in the profile. */
const objectsOf = (t: Track) => /atmos|dts:x/i.exec(`${t.profile ?? ""}`)?.[0].toLowerCase();
/** At least as much of a track: channels, format, objects, and for lossy sound about as much data. */
function covers(next: Track, old: Track): boolean {
  if (next.channels! < old.channels! || next.sampleRate! < old.sampleRate!) return false;
  if (objectsOf(old) && objectsOf(next) !== objectsOf(old)) return false;
  const same = next.codec === old.codec && next.profile === old.profile;
  const [mine, theirs] = [audioRank(next), audioRank(old)];
  if (!same && (mine === undefined || theirs === undefined || mine < theirs)) return false;
  if (isLossless(next)) return !isLossless(old) || !old.bits || Boolean(next.bits && next.bits >= old.bits);
  if (isLossless(old)) return false;
  // Another, newer format does with less; the same one not
  return Boolean(next.bitRate && old.bitRate && next.bitRate >= old.bitRate * (same ? 0.9 : 0.6));
}

/** Every old track has its own counterpart in the new file, of the same language and role. */
function audioKept(next: MediaInfo, old: MediaInfo): boolean {
  if (![...next.audio, ...old.audio].every(known)) return false;
  if (!next.audio.some((t) => roleOf(t) === "sound")) return false;
  const free = [...next.audio];
  // The best first, so that a good track is not spent on a poor one
  return [...old.audio]
    .sort((a, b) => b.channels! - a.channels! || (audioRank(b) ?? 0) - (audioRank(a) ?? 0))
    .every((track) => {
      const fits = free.filter((t) => t.language === track.language && roleOf(t) === roleOf(track) && covers(t, track));
      if (!fits.length) return false;
      const least = fits.sort((a, b) => a.channels! - b.channels! || (audioRank(a) ?? 0) - (audioRank(b) ?? 0))[0]!;
      free.splice(free.indexOf(least), 1);
      return true;
    });
}

type Sub = MediaInfo["subtitles"][number];
/** Full, forced, for the hard of hearing or a commentary: each is a track of its own. */
const subtitleKind = (s: Sub) =>
  [
    s.language ?? "und",
    s.forced ? "forced" : "full",
    s.hearingImpaired || /\b(sdh|cc)\b|hearing|hörgeschädigt|gehörlos/i.test(s.title ?? "") ? "sdh" : "",
    /comment|kommentar/i.test(s.title ?? "") ? "commentary" : "",
  ].join(" ");
const subtitlesOf = (v: Version) => [
  ...(v.media?.subtitles ?? []).map(subtitleKind),
  ...(v.sidecars ?? []).map((language) => subtitleKind({ language, forced: false })),
];

const isStyled = (s: Sub) => s.codec === "ass" || s.codec === "ssa";

/** Frame rates that are the same film: cinema and its speed-up for PAL television. */
const FILM_RATES = (r: number) => r >= 23.9 && r <= 25.01;

/** Words of the new names that nothing reads and the old ones do not carry either. */
export function unknownWords({ next, old }: Pick<Proof, "next" | "old">): string[] {
  const read = (v: Version) => namesOf(v).flatMap((n) => unreadWords(n, v.titles));
  const had = new Set(read(old).map((w) => w.toLowerCase()));
  return [...new Set(read(next).filter((w) => !had.has(w.toLowerCase())))];
}

/** ffprobe's names for the sound a release name claims. */
const CLAIMED: Record<string, (t: Track) => boolean> = {
  "DTS-HD": (t) => t.codec === "dts" && /hd|x/i.test(t.profile ?? ""),
  TrueHD: (t) => t.codec === "truehd",
  "DD+": (t) => t.codec === "eac3",
  AC3: (t) => t.codec === "ac3" || t.codec === "eac3",
  DTS: (t) => t.codec === "dts",
  AAC: (t) => t.codec === "aac",
  FLAC: (t) => t.codec === "flac",
  MP3: (t) => t.codec === "mp3",
  Opus: (t) => t.codec === "opus",
};
const holds = (t: Track, claimed: string) => CLAIMED[claimed]?.(t) ?? false;

const PROVEN: Record<Fact, (p: Proof) => boolean> = {
  runtime: ({ next, old, expected }) => {
    const damaged = old.broken || Boolean(old.media?.problem);
    // A damaged file says nothing reliable about how long it should run
    const should = damaged ? expected : old.media?.duration;
    const is = next.media?.duration;
    if (!is || !should) return false;
    if (Math.abs(is - should) <= SAME_LENGTH) return true;
    // Longer or shorter only by the speed-up for PAL: the same frames, at the rates both files name
    const [fast, slow] = [next.media?.frameRate, old.media?.frameRate];
    if (damaged || !fast || !slow || !FILM_RATES(fast) || !FILM_RATES(slow) || Math.abs(fast - slow) < 0.5) return false;
    return Math.abs(is * fast - should * slow) <= should * slow * 0.001;
  },
  resolution: ({ next, old }) => {
    const [mine, theirs] = [rankOf("resolution", next.media?.resolution), rankOf("resolution", old.media?.resolution)];
    return mine !== undefined && theirs !== undefined && mine >= theirs;
  },
  // The least the new picture takes has to do for both: not be starved, and be worth the most the old one takes
  bitrate: ({ next, old }) => {
    const usual = usualVideoRate(next.media?.resolution, next.media?.videoCodec);
    const [mine, theirs] = [pictureBounds(next), pictureBounds(old)];
    const [need, needed] = [codecNeed(next.media?.videoCodec), codecNeed(old.media?.videoCodec)];
    if (!usual || !mine || !theirs || !need || !needed) return false;
    // Per codec, as what the rate would be as H.265
    return mine.low >= usual * STARVED && mine.low / need >= theirs.high / needed;
  },
  hdr: ({ next, old }) => {
    const [mine, theirs] = [hdrOf(next), hdrOf(old)];
    return Boolean(mine && theirs && hdrKept(mine, theirs));
  },
  bitDepth: ({ next, old }) => Boolean(next.media?.bitDepth && old.media?.bitDepth && next.media.bitDepth >= old.media.bitDepth),
  frameRate: ({ next, old }) => {
    const [mine, theirs] = [next.media?.frameRate, old.media?.frameRate];
    if (!mine || !theirs) return false;
    return mine >= theirs * 0.99 || (FILM_RATES(mine) && FILM_RATES(theirs));
  },
  // Another shape is a cut off or a stretched picture, or bars that are gone: nobody knows which
  shape: ({ next, old }) => {
    const shown = (m: MediaInfo | undefined) => (m?.width && m.height ? (m.width * (m.pixelAspect ?? 1)) / m.height : undefined);
    const [mine, theirs] = [shown(next.media), shown(old.media)];
    return Boolean(mine && theirs && Math.abs(mine - theirs) <= theirs * SAME_SHAPE);
  },
  interlaced: ({ next, old }) => next.media?.interlaced === false || old.media?.interlaced === true,
  audio: ({ next, old }) => Boolean(next.media && old.media && audioKept(next.media, old.media)),
  subtitles: ({ next, old }) => {
    if (!next.media || !old.media) return false;
    if (old.media.captions && !next.media.captions) return false;
    const free = subtitlesOf(next);
    // One for one: two of a kind need two
    return subtitlesOf(old).every((kind) => {
      const at = free.indexOf(kind);
      if (at >= 0) free.splice(at, 1);
      return !kind.startsWith("und ") && at >= 0;
    });
  },
  chapters: ({ next, old }) => {
    const [mine, theirs] = [next.media?.chapters, old.media?.chapters];
    return mine !== undefined && theirs !== undefined && mine >= theirs;
  },
  // Fonts draw styled subtitles; without those nobody misses them
  fonts: ({ next, old }) => {
    if (!old.media) return false;
    if (!old.media.subtitles.some(isStyled)) return true;
    return next.media?.fonts !== undefined && old.media.fonts !== undefined && next.media.fonts >= old.media.fonts;
  },
  edition: ({ otherEdition }) => !otherEdition,
  threeD: ({ next, old }) => warningsOf(next).has("threeD") === warningsOf(old).has("threeD"),
  parts: ({ onePart }) => !onePart,
  identity: ({ sure }) => sure,
  warnings: ({ next, old }) => {
    const had = warningsOf(old);
    return [...warningsOf(next)].every((w) => w === "threeD" || had.has(w));
  },
  // A file that holds less than its name says is not what it was taken for
  claims: ({ next }) => {
    const media = next.media;
    if (!media) return false;
    const sound = media.audio.filter((t) => roleOf(t) === "sound");
    return namesOf(next).every((name) => {
      const said = parse(name).release;
      const [claimed, has] = [rankOf("resolution", said.resolution), rankOf("resolution", media.resolution)];
      if (claimed !== undefined && (has === undefined || has < claimed)) return false;
      if (said.videoCodec && media.videoCodec !== said.videoCodec) return false;
      if (said.hdr && !media.hdr) return false;
      if (said.hdr === "DV" && media.hdr !== "DV") return false;
      if (said.hdr === "HDR10+" && !media.hdr10plus) return false;
      // "5.1" is six channels, "2.0" two
      const wanted = said.audioChannels?.split(".").reduce((sum, n) => sum + Number(n), 0) ?? 0;
      if (said.audioCodec && !sound.some((t) => holds(t, said.audioCodec!))) return false;
      if (wanted && !sound.some((t) => (t.channels ?? 0) >= wanted)) return false;
      return said.languages.every((l) => sound.some((t) => t.language === l));
    });
  },
  // What the old one is known to come from has to be named by the new one, and be as good
  source: ({ next, old }) => {
    const theirs = rankOf("source", old.release?.source);
    if (theirs === undefined) return true;
    const mine = rankOf("source", next.release?.source);
    return mine !== undefined && mine >= theirs;
  },
  words: (p) => unknownWords(p).length === 0,
};

export const unproven = (proof: Proof): Fact[] => FACTS.filter((fact) => !PROVEN[fact](proof));
export const mayReplaceUnasked = (proof: Proof) => unproven(proof).length === 0;

/** The whole answer for one file: better, nothing lost or open, every fact proven, and nothing to say beside them. */
export const isFree = (c: { judgement: ReplacementJudgement | "new"; asks: Fact[]; deleted?: boolean; label?: string }) =>
  c.judgement !== "new" &&
  c.judgement.verdict === "better" &&
  !c.judgement.losses.length &&
  !c.judgement.doubts?.length &&
  !c.asks.length &&
  !c.deleted &&
  !c.label;
