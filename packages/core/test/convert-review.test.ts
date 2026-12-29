import { execFile } from "node:child_process";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { promisify } from "node:util";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type ConvertOptions, convertVideo } from "../src/convert/index.ts";
import { canEncode, FFMPEG, FFPROBE, makeFfmpeg, makeLarge, run } from "./convert-helpers.ts";
import { editMkv, text } from "./tracks-mkv.ts";

let tmp: string;
let dir: string;
let stub: Awaited<ReturnType<typeof makeFfmpeg>>;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-convert-")));
  dir = path.join(tmp, "movies");
  await fs.mkdir(dir);
  stub = await makeFfmpeg(tmp);
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const film = (name = "Film.mkv") => path.join(dir, name);
const listing = async () => (await fs.readdir(dir)).sort();
const options = (more: Partial<ConvertOptions> = {}): ConvertOptions => ({
  choice: { format: "h265", quality: "balanced" },
  tools: { ffmpeg: stub.ffmpeg, ffprobe: FFPROBE },
  threads: 2,
  now: () => 1,
  pollMs: 50,
  ...more,
});
const converted = async (file: string, more: Partial<ConvertOptions> = {}) => {
  const result = await convertVideo(file, options(more));
  if (result.kept) throw new Error("kept");
  return result;
};
/** The file is as it was and nothing else is there. */
const untouched = async (before: Buffer, name = "Film.mkv") => {
  expect(await listing()).toEqual([name]);
  expect((await fs.readFile(film(name))).equals(before)).toBe(true);
};

const sh = promisify(execFile);
const times = async (f: string) =>
  (await sh(FFPROBE, ["-v", "error", "-of", "csv=p=0", "-select_streams", "v:0", "-show_entries", "packet=pts_time", f])).stdout
    .trim()
    .split("\n")
    .map((l) => Number.parseFloat(l));

/** H.264 with closed captions (CEA-608 in A/53) before every picture: they say "HELLO". */
async function withCaptions(file: string) {
  const raw = path.join(tmp, "raw.h264");
  await run([
    ...["-f", "lavfi", "-i", "testsrc2=d=4:s=320x180:r=30", "-c:v", "libx264", "-qp", "4", "-bf", "0", "-pix_fmt", "yuv420p"],
    ...["-x264-params", "slices=1:sliced-threads=0", "-f", "h264", raw],
  ]);
  const odd = (b: number) => (b.toString(2).replaceAll("0", "").length % 2 ? b : b | 0x80);
  const pairs = [
    [0x14, 0x20],
    [0x14, 0x20],
    [0x14, 0x70],
    [0x14, 0x70],
    ...["HE", "LL", "O "].map((p) => [p.charCodeAt(0), p.charCodeAt(1)]),
    [0x14, 0x2f],
    [0x14, 0x2f],
  ];
  const data = await fs.readFile(raw);
  const mark = Buffer.from([0, 0, 1]);
  const out: Buffer[] = [];
  let n = 0;
  for (let at = data.indexOf(mark); at >= 0; ) {
    const next = data.indexOf(mark, at + 3);
    if ([1, 5].includes(data[at + 3]! & 31)) {
      const [a, b] = pairs[n++ % 30] ?? [0, 0];
      const p = [0xb5, 0, 0x31, 0x47, 0x41, 0x39, 0x34, 3, 0x41, 0xff, 0xfc, odd(a!), odd(b!), 0xff];
      out.push(Buffer.from([0, 0, 1, 6, 4, p.length, ...p, 0x80]));
    }
    out.push(data.subarray(at, next < 0 ? undefined : next));
    at = next;
  }
  await fs.writeFile(raw, Buffer.concat(out));
  await run(["-r", "30", "-i", raw, "-c", "copy", file]);
}
const captions = async (f: string) =>
  (
    await sh(FFMPEG, ["-v", "error", "-f", "lavfi", "-i", `movie=${f}[out0+subcc]`, "-map", "0:s", "-f", "srt", "-"]).catch(() => ({
      stdout: "",
    }))
  ).stdout;

describe.skipIf(!canEncode || process.platform === "win32")("Befunde der Prüfung: Umwandeln", () => {
  it("Untertitel im Bild bleiben mit H.265", async () => {
    await withCaptions(film());
    expect(await captions(film())).toContain("HELLO");
    await converted(film());
    expect(await captions(film())).toContain("HELLO");
  }, 60_000);

  it("AV1 kann sie nicht tragen und lässt die Datei in Ruhe", async () => {
    await withCaptions(film());
    const before = await fs.readFile(film());
    await expect(convertVideo(film(), options({ choice: { format: "av1", quality: "balanced" } }))).rejects.toThrow(
      "convert_refused_captions",
    );
    await untouched(before);
  }, 60_000);

  it("eine neue Datei mit zerstörten Bildern ersetzt das Original nicht", async () => {
    await makeLarge(film());
    const before = await fs.readFile(film());
    const bad = path.join(tmp, "garble.sh");
    await fs.writeFile(
      path.join(tmp, "garble.mjs"),
      `import { execFileSync } from "node:child_process"; import * as fs from "node:fs";
const f = process.argv[2]; const d = fs.readFileSync(f);
const p = JSON.parse(execFileSync(${JSON.stringify(FFPROBE)}, ["-v","error","-select_streams","v:0","-show_entries","packet=pos,size","-of","json",f]).toString()).packets;
for (const { pos, size } of p.slice(10, 40)) for (let i = Number(pos) + 60; i < Number(pos) + Number(size) - 4; i += 7) d[i] ^= 0x55;
fs.writeFileSync(f, d);`,
    );
    await fs.writeFile(
      bad,
      `#!/bin/sh\n${FFMPEG} "$@" || exit 1\ncase "$*" in *"-f matroska"*) for last; do :; done; exec bun '${tmp}/garble.mjs' "\${last#file:}" ;; esac\n`,
      { mode: 0o755 },
    );
    await expect(convertVideo(film(), options({ tools: { ffmpeg: bad, ffprobe: FFPROBE } }))).rejects.toThrow();
    await untouched(before);
  }, 60_000);

  it("auch eine WebM mit genauerer Sprache bleibt", async () => {
    const webm = film("Film.webm");
    await run([
      ...["-f", "lavfi", "-i", "testsrc2=d=2:s=320x180:r=25", "-f", "lavfi", "-i", "sine=d=2", "-c:v", "libvpx-vp9"],
      ...["-lossless", "1", "-cpu-used", "8", "-deadline", "realtime", "-c:a", "libopus", "-metadata:s:a:0", "language=por", webm],
    ]);
    editMkv(webm, (find) => {
      const s = find(0x1654ae6b).kids!.filter((k) => k.id === 0xae)[1]!;
      s.kids = [...s.kids!.filter((k) => k.id !== 0x22b59d), text(0x22b59d, "pt-BR")];
    });
    await expect(convertVideo(webm, options())).rejects.toThrow("convert_refused_languages");
  }, 60_000);

  it("eine wechselnde Bildrate behält jeden Zeitpunkt", async () => {
    await run([
      ...["-f", "lavfi", "-i", "testsrc2=d=8:s=320x180:r=24", "-f", "lavfi", "-i", "testsrc2=d=2:s=320x180:r=60"],
      ...["-filter_complex", "[0]settb=1/1000[a];[1]settb=1/1000[b];[a][b]concat[v]", "-map", "[v]"],
      ...["-fps_mode", "passthrough", "-enc_time_base", "1/1000", "-c:v", "libx264", "-qp", "4", "-pix_fmt", "yuv420p", film()],
    ]);
    expect(new Set(await times(film())).size).toBe(312);
    await converted(film());
    expect(new Set(await times(film())).size).toBe(312);
  }, 60_000);
});
