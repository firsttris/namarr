import { describe, expect, it } from "vitest";
import { parseFfprobe } from "../src/index.ts";

const format = { duration: "5400.000000", bit_rate: "60000000" };
const video = (more: object) =>
  parseFfprobe({ streams: [{ codec_type: "video", codec_name: "hevc", width: 3840, height: 2160, ...more }], format });
const audio = (more: object) => parseFfprobe({ streams: [{ codec_type: "audio", ...more }], format }).audio[0]!;

describe("Bild und Ton aus ffprobe", () => {
  it("HEVC in HDR10 mit 10 Bit: Maße, Bildrate und die Bitrate aus dem Matroska-Tag", () => {
    expect(
      video({
        profile: "Main 10",
        pix_fmt: "yuv420p10le",
        color_transfer: "smpte2084",
        avg_frame_rate: "24000/1001",
        r_frame_rate: "24000/1001",
        tags: { "BPS-eng": "55123456" },
      }),
    ).toMatchObject({ width: 3840, height: 2160, hdr: "HDR10", bitDepth: 10, frameRate: 23.976, videoBitRate: 55123456 });
  });

  it("H.264 mit 8 Bit, die Bitrate des Streams geht dem Tag vor", () => {
    expect(
      video({
        codec_name: "h264",
        width: 1920,
        height: 800,
        pix_fmt: "yuv420p",
        bits_per_raw_sample: "8",
        avg_frame_rate: "24000/1001",
        bit_rate: "8000000",
        tags: { BPS: "1" },
      }),
    ).toMatchObject({ width: 1920, height: 800, resolution: "1080p", bitDepth: 8, frameRate: 23.976, videoBitRate: 8000000 });
  });

  it("Dolby Vision", () => {
    const info = video({ pix_fmt: "yuv420p10le", side_data_list: [{ side_data_type: "DOVI configuration record" }] });
    expect(info).toMatchObject({ hdr: "DV", bitDepth: 10 });
  });

  it("behält vom Ton Profil, Kanäle und Bitrate", () => {
    const atmos = audio({
      codec_name: "eac3",
      profile: "Dolby Digital Plus + Dolby Atmos",
      channels: 6,
      bit_rate: "768000",
      tags: { language: "ger" },
    });
    expect(atmos).toEqual({
      codec: "eac3",
      profile: "Dolby Digital Plus + Dolby Atmos",
      channels: 6,
      bitRate: 768000,
      language: "ger",
    });
    expect(audio({ codec_name: "dts", profile: "DTS-HD MA", channels: 8, tags: { BPS: "4200000" } })).toMatchObject({
      profile: "DTS-HD MA",
      channels: 8,
      bitRate: 4200000,
    });
  });

  it("erfindet nichts, wenn Angaben fehlen oder unbrauchbar sind", () => {
    const info = video({ width: undefined, height: undefined, avg_frame_rate: "0/0", bit_rate: "N/A", bits_per_raw_sample: "N/A" });
    for (const key of ["width", "height", "bitDepth", "frameRate", "videoBitRate"] as const) expect(info[key]).toBeUndefined();
    expect(audio({ codec_name: "aac", bit_rate: "N/A" }).bitRate).toBeUndefined();
  });

  it("glaubt keinem Tag, das mehr behauptet, als die ganze Datei hergibt (von der Quelle geerbt)", () => {
    expect(video({ tags: { BPS: "90000000" } }).videoBitRate).toBeUndefined();
  });

  it("merkt sich, was eine Spur von den anderen unterscheidet", () => {
    const info = parseFfprobe({
      streams: [
        {
          index: 2,
          codec_type: "audio",
          codec_name: "ac3",
          disposition: { default: 1, comment: 1, visual_impaired: 1, hearing_impaired: 1, descriptions: 1 },
          tags: { title: "  Commentary by\nthe \u0007director\u202e  " },
        },
        { index: 3, codec_type: "subtitle", codec_name: "subrip", disposition: { default: 0, forced: 1 }, tags: { title: "Signs" } },
      ],
    });
    expect(info.audio[0]).toMatchObject({
      index: 2,
      title: "Commentary by the director",
      default: true,
      commentary: true,
      visualImpaired: true,
      hearingImpaired: true,
      descriptions: true,
    });
    expect(info.subtitles).toEqual([{ index: 3, codec: "subrip", title: "Signs", forced: true }]);
  });

  it("errät aus dem Titel nichts und kürzt überlange Titel", () => {
    const track = audio({ codec_name: "ac3", tags: { title: `Commentary ${"x".repeat(5000)}` }, disposition: { comment: 0 } });
    expect(track.commentary).toBeUndefined();
    expect(track.title).toHaveLength(100);
    expect(audio({ codec_name: "ac3", tags: { title: " \u0000 " } }).title).toBeUndefined();
  });

  it("glaubt dem BPS-Tag nicht, wenn ffmpeg neu kodiert und den Tag der Quelle mitgenommen hat", () => {
    const bitRate = (container: string | undefined, stream: string | undefined) =>
      parseFfprobe({
        streams: [{ codec_type: "audio", codec_name: "aac", tags: { BPS: "1200000", ...(stream ? { ENCODER: stream } : {}) } }],
        format: { bit_rate: "9000000", tags: container ? { ENCODER: container } : {} },
      }).audio[0]!.bitRate;
    expect(bitRate("Lavf61.7.100", "Lavc61.19.101 aac")).toBeUndefined();
    // Only remuxed, or written by mkvmerge: the tag is of this very stream
    expect(bitRate("Lavf61.7.100", undefined)).toBe(1_200_000);
    expect(bitRate("libebml v1.4.5 + libmatroska v1.7.1", "Lavc61.19.101 aac")).toBe(1_200_000);
  });

  it("hält ein Titelbild nicht für das Video", () => {
    const cover = { codec_type: "video", codec_name: "mjpeg", width: 600, height: 900, disposition: { attached_pic: 1 } };
    const film = { codec_type: "video", codec_name: "h264", width: 1920, height: 1080 };
    expect(parseFfprobe({ streams: [cover, film] })).toMatchObject({ resolution: "1080p", videoCodec: "H.264", width: 1920 });
    const song = parseFfprobe({ streams: [{ codec_type: "audio", codec_name: "mp3" }, cover] });
    expect([song.videoCodec, song.resolution, song.width]).toEqual([undefined, undefined, undefined]);
  });

  it("merkt sich die Anordnung der Kanäle", () => {
    expect(audio({ codec_name: "ac3", channels: 6, channel_layout: "5.1(side)" }).channelLayout).toBe("5.1(side)");
  });
});
