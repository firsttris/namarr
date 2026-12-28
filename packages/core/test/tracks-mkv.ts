import { execFileSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { FFMPEG } from "./tracks-helpers.ts";

export const ffmpeg = (...args: string[]) => execFileSync(FFMPEG, ["-v", "error", "-y", ...args]);

/** Video, two or three sound tracks (ger, eng, fre) and two subtitles (ger, eng); no subtitle is a default. */
export function plain(dir: string, name: string): string {
  const srt = path.join(dir, "s.srt");
  fs.writeFileSync(srt, "1\n00:00:00,000 --> 00:00:01,000\nHallo\n");
  const file = path.join(dir, name);
  const sound = (hz: number) => ["-f", "lavfi", "-i", `sine=f=${hz}:d=3`];
  ffmpeg(
    ...["-f", "lavfi", "-i", "testsrc=d=3:s=160x120:r=25", ...sound(300), ...sound(400), ...sound(500), "-i", srt, "-i", srt],
    ...[0, 1, 2, 3, 4, 5].flatMap((i) => ["-map", `${i}`]),
    ...["-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-c:s", "srt"],
    ...["-metadata:s:a:0", "language=ger", "-metadata:s:a:1", "language=eng", "-metadata:s:a:2", "language=fre"],
    ...["-metadata:s:s:0", "language=ger", "-metadata:s:s:1", "language=eng"],
    ...["-disposition:a:0", "default", "-disposition:a:1", "0", "-disposition:a:2", "0", "-disposition:s:0", "0", "-disposition:s:1", "0"],
    file,
  );
  fs.rmSync(srt);
  return file;
}

// ---------- Matroska ----------
export type El = { id: number; data?: Buffer; kids?: El[] };
const MASTER = new Set([
  0x18538067, 0x1549a966, 0x1654ae6b, 0xae, 0xe0, 0xe1, 0x1043a770, 0x45b9, 0xb6, 0x80, 0x1254c367, 0x7373, 0x63c0, 0x67c8, 0x1f43b675,
  0xa0, 0x75a1, 0xa6, 0x41e4,
]);
const CLUSTER = 0x1f43b675;
function parse(b: Buffer): El[] {
  const found: El[] = [];
  for (let at = 0; at < b.length; ) {
    const idLength = Math.clz32(b[at]!) - 23;
    const id = b.readUIntBE(at, idLength);
    at += idLength;
    const length = Math.clz32(b[at]!) - 23;
    let size = b[at]! & (0xff >> length);
    for (let i = 1; i < length; i++) size = size * 256 + b[at + i]!;
    at += length;
    const data = b.subarray(at, at + size);
    at += size;
    found.push(MASTER.has(id) ? { id, kids: parse(data) } : { id, data });
  }
  return found;
}
function write(e: El): Buffer {
  const body = e.kids ? Buffer.concat(e.kids.map(write)) : e.data!;
  const hex = e.id.toString(16);
  const size = Buffer.alloc(8);
  size.writeUInt32BE(0x01000000);
  size.writeUInt32BE(body.length, 4);
  return Buffer.concat([Buffer.from(hex.length % 2 ? `0${hex}` : hex, "hex"), size, body]);
}
export const uint = (id: number, n: number): El => {
  const data = Buffer.alloc(4);
  data.writeUInt32BE(n);
  return { id, data };
};
export const text = (id: number, s: string): El => ({ id, data: Buffer.from(s) });
export const master = (id: number, ...kids: El[]): El => ({ id, kids });
/** Changes the elements of a segment; index, seek table and checksums go, they would be wrong. */
/** A number too big for four bytes, as UIDs are. */
export const id = (element: number, data: Buffer): El => ({ id: element, data });

export function editMkv(file: string, change: (find: (id: number) => El, segment: El) => void) {
  const all = parse(fs.readFileSync(file));
  const unchecked = (e: El) => {
    e.kids = e.kids?.filter((k) => k.id !== 0xbf);
    e.kids?.forEach(unchecked);
  };
  all.forEach(unchecked);
  const segment = all[1]!;
  segment.kids = segment.kids!.filter((k) => ![0x114d9b74, 0x1c53bb6b, 0xec].includes(k.id));
  change((id) => segment.kids!.find((k) => k.id === id)!, segment);
  const clusters = segment.kids.filter((k) => k.id === CLUSTER);
  segment.kids = [...segment.kids.filter((k) => k.id !== CLUSTER), ...clusters];
  fs.writeFileSync(file, Buffer.concat(all.map(write)));
}
export function elements(file: string, id: number): Buffer[] {
  const walk = (e: El): Buffer[] => [...(e.id === id ? [e.data ?? Buffer.alloc(0)] : []), ...(e.kids ?? []).flatMap(walk)];
  return parse(fs.readFileSync(file)).flatMap(walk);
}
