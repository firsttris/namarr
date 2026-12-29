import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { readHeader, readTags, TagError } from "../src/tags/index.ts";
import { FIXTURES } from "./tags-helpers.ts";

const NAMES = ["rich.flac", "v23.mp3", "v24.mp3", "faststart.m4a", "tail.m4a", "rich.ogg", "rich.opus"];

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-header-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const copy = async (name: string, as = name) => {
  const at = path.join(dir, as);
  await fs.copyFile(path.join(FIXTURES, name), at);
  return at;
};

/** How much of the file was read. */
async function counted(file: string) {
  let bytes = 0;
  const read = await readHeader(file, (n) => {
    bytes += n;
  });
  return { ...read, bytes };
}

describe("Nur die Tags lesen", () => {
  it.each(NAMES)("liest aus %s dasselbe wie das Lesen der ganzen Datei, und sieht das Bild", async (name) => {
    const file = await copy(name);
    const { format, tags } = await readTags(file);
    expect(await readHeader(file)).toEqual({ format, tags, picture: true });
  });

  it.each(["rich.flac", "v24.mp3", "faststart.m4a"])("liest von einer großen Datei (%s) nur den Anfang", async (name) => {
    const file = await copy(name);
    // Sparse: far more than readTags takes (512 MB), without using the disk
    if (name === "faststart.m4a") await grow(file, 600 * 1024 ** 2);
    else await fs.truncate(file, 600 * 1024 ** 2);
    const { tags, bytes } = await counted(file);
    expect(tags.album).toBeTruthy();
    expect(bytes).toBeLessThan(1024 ** 2);
  });

  it("überspringt bei M4A die Tondaten, auch wenn die Tags dahinter stehen", async () => {
    const file = await copy("tail.m4a");
    const { bytes } = await counted(file);
    expect(bytes).toBeLessThan((await fs.stat(file)).size);
  });

  it("meldet eine abgeschnittene Datei als unlesbar", async () => {
    const file = await copy("rich.flac");
    await fs.truncate(file, 60);
    await expect(readHeader(file)).rejects.toMatchObject({ code: "unreadable" });
  });

  it("sagt, wenn eine Datei gar keine Musik ist", async () => {
    const file = path.join(dir, "x.flac");
    await fs.writeFile(file, "no music at all");
    await expect(readHeader(file)).rejects.toSatisfy((e) => e instanceof TagError && e.notMusic === true);
  });
});

/** Lengthens the last box, the audio, so that the file stays whole. */
async function grow(file: string, size: number) {
  const data = await fs.readFile(file);
  const mdat = data.indexOf("mdat") - 4;
  data.writeUInt32BE(size - mdat, mdat);
  await fs.writeFile(file, data);
  await fs.truncate(file, size);
}
