import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { driveThere } from "~/server/job-common.server";

let tmp: string;
let root: string;
const settings = () => ({ folders: [{ path: root, name: "movies", kind: "movies" as const }] });
const there = (file: string) => driveThere(settings(), path.join(root, file));

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-drive-")));
  root = path.join(tmp, "movies");
  await fs.mkdir(path.join(root, "Other"), { recursive: true });
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

describe("Ob das Laufwerk einer Datei da ist", () => {
  it("ist da, wenn nur der Ordner des Films gelöscht wurde", async () => {
    expect(await there("Film (2020)/Film.mkv")).toBe(true);
  });

  it("fehlt, wenn der Bibliotheksordner leer oder weg ist, auch wenn daneben etwas liegt", async () => {
    await fs.writeFile(path.join(tmp, "beside"), "x");
    await fs.rmdir(path.join(root, "Other"));
    expect(await there("Film (2020)/Film.mkv")).toBe(false);
    await fs.rmdir(root);
    expect(await there("Film (2020)/Film.mkv")).toBe(false);
  });

  it("fehlt, wenn ein zweites Laufwerk in einem Unterordner nur seinen leeren Ordner hinterlässt", async () => {
    await fs.mkdir(path.join(root, "Drive2"));
    expect(await there("Drive2/Film (2020)/Film.mkv")).toBe(false);
  });

  it("fehlt, wenn der Bibliotheksordner ein Link auf ein Laufwerk ist, das gerade leer ist", async () => {
    const real = path.join(tmp, "drive", "movies");
    await fs.mkdir(real, { recursive: true });
    await fs.rm(root, { recursive: true });
    await fs.symlink(real, root);
    expect(await there("Film/Film.mkv")).toBe(false);
    // Jobs know their files by the real path
    expect(await driveThere(settings(), path.join(real, "Film/Film.mkv"))).toBe(false);
    await fs.mkdir(path.join(real, "Other"));
    expect(await driveThere(settings(), path.join(real, "Film/Film.mkv"))).toBe(true);
  });

  it("richtet sich außerhalb der Bibliothek nach dem nächsten Ordner, den es gibt", async () => {
    expect(await driveThere(settings(), path.join(tmp, "downloads/Film.mkv"))).toBe(true);
    await fs.mkdir(path.join(tmp, "downloads"));
    expect(await driveThere(settings(), path.join(tmp, "downloads/Film.mkv"))).toBe(false);
  });
});
