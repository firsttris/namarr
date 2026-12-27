import type { MediaInfo, ProbeInfo } from "@namarr/core";
import { languageName } from "~/lib/library-health";
import * as m from "~/paraglide/messages";

type Track = ProbeInfo["audio"][number];

/** By the names on the packaging, not translated. Atmos and DTS:X only where ffprobe names them in the profile. */
export function audioFormat({ codec, profile = "" }: Pick<Track, "codec" | "profile">): string | undefined {
  const atmos = /atmos/i.test(profile) ? " Atmos" : "";
  if (codec === "ac3") return "Dolby Digital";
  if (codec === "eac3") return `Dolby Digital Plus${atmos}`;
  if (codec === "truehd") return `TrueHD${atmos}`;
  if (codec === "dts") return /DTS:X/i.test(profile) ? "DTS:X" : /^DTS[- ]/i.test(profile) ? profile : "DTS";
  if (codec.startsWith("pcm_")) return "PCM";
  if (codec === "unknown") return undefined;
  return { vorbis: "Vorbis", opus: "Opus", wmav2: "WMA" }[codec] ?? codec.toUpperCase();
}

const CHANNELS: Record<number, string> = { 1: "1.0", 2: "2.0", 6: "5.1", 7: "6.1", 8: "7.1" };
/** Layouts that ffprobe does not name by their numbers. */
const LAYOUTS: Record<string, string> = { mono: "1.0", stereo: "2.0", downmix: "2.0", quad: "4.0", hexagonal: "6.0", octagonal: "8.0" };

/** `5.1(side)` is 5.1. Without a layout the count has to do, and 6 may as well be 6.0. */
export function channelName({ channels, channelLayout = "" }: Pick<Track, "channels" | "channelLayout">): string | undefined {
  const layout = channelLayout.replace(/\(.*/, "");
  const named = LAYOUTS[layout] ?? (/^\d+(\.\d+)+$/.test(layout) ? layout : undefined);
  return named ?? (channels ? (CHANNELS[channels] ?? `${channels}ch`) : undefined);
}

export function bitRateText(bits: number, locale: string): string {
  const mega = bits >= 1_000_000;
  const number = new Intl.NumberFormat(locale, { maximumFractionDigits: mega ? 1 : 0 }).format(bits / (mega ? 1_000_000 : 1000));
  // No line break between a number and its unit
  return `${number}\u00a0${mega ? "Mbit/s" : "kbit/s"}`;
}

/** `Dolby Digital 5.1 · 640 kbit/s`; the language is the caller's. */
export const audioText = (track: Track, locale: string) =>
  [[audioFormat(track), channelName(track)].filter(Boolean).join(" "), track.bitRate && bitRateText(track.bitRate, locale)]
    .filter(Boolean)
    .join(" · ");

/** Words a title repeats from what stands before it anyway: codec, channels, bit rate. */
const KNOWN = new Set(
  `dolby digital plus dd dd+ ddp ac3 ac eac3 e truehd true dts hd ma master aac lc flac opus pcm lpcm mp3 vorbis
  surround stereo mono ch channel channels kanal kanäle kbps kbit mbps mbit s audio sound track ton tonspur spur default`.split(/\s+/),
);

/** The codes a title may call a language by: ISO 639-1 first, then 639-2. */
const CODES = ["de ger deu", "en eng", "fr fre fra", "es spa", "it ita", "ja jpn", "ru rus", "pl pol"].map((c) => c.split(" "));

/** `known`: what is said of this track anyway. Atmos and DTS:X are only that when the profile says so. */
function saysMore(title: string, language: string | undefined, known: string[]): boolean {
  const own = language && language !== "und" ? (CODES.find((c) => c.includes(language)) ?? [language]) : [];
  const names = own.length ? [own[0]!, "de", "en"].map((l) => languageName(own[0]!, l)) : [];
  const words = (text: string) =>
    text
      .toLowerCase()
      // A dot belongs to 5.1, not to DTS.HD
      .split(/[^\p{L}\p{N}.+]+|(?<!\d)\.|\.(?!\d)/u)
      .filter(Boolean);
  const repeated = new Set([...own, ...names, ...known].flatMap(words));
  return words(title).some((w) => !KNOWN.has(w) && !repeated.has(w) && !/^\d(\.\d)?(ch)?$|^\d{2,4}k?$/.test(w));
}

/** What sets a track apart from another of the same language and format: what it is for, and its title if that says more. */
export function trackNotes(track: Track): string[] {
  const flags = [
    track.commentary && m.library_trackCommentary(),
    (track.visualImpaired || track.descriptions) && m.library_trackDescription(),
    track.hearingImpaired && m.library_trackHearing(),
  ].filter(Boolean) as string[];
  const { title } = track;
  return title && saysMore(title, track.language, [...flags, audioFormat(track) ?? ""]) ? [...flags, title] : flags;
}

export const hdrName = (hdr?: string) => (hdr === "DV" ? "Dolby Vision" : hdr);

type Video = Pick<MediaInfo, "width" | "height" | "hdr" | "bitDepth" | "frameRate" | "videoBitRate" | "problem"> &
  Partial<Pick<MediaInfo, "size" | "duration">>;

/** What there is to the picture beyond resolution and format. Without a bit rate of its own: that of the whole file. */
export function videoDetails(video: Video, locale: string): string[] {
  const { width, height, bitDepth, frameRate, videoBitRate, size, duration } = video;
  // A cut off file is smaller than its running time says
  const total = !video.problem && size && duration ? (size * 8) / duration : undefined;
  return [
    width && height ? `${width}×${height}` : undefined,
    hdrName(video.hdr),
    bitDepth ? m.library_trackBitDepth({ n: bitDepth }) : undefined,
    frameRate ? `${new Intl.NumberFormat(locale, { maximumFractionDigits: 3 }).format(frameRate)}\u00a0fps` : undefined,
    videoBitRate
      ? bitRateText(videoBitRate, locale)
      : total
        ? m.library_trackTotalBitRate({ rate: bitRateText(total, locale) })
        : undefined,
  ].filter((x): x is string => Boolean(x));
}
