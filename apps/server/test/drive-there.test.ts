import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { driveThere } from "~/server/job-common.server";

const disk = vi.hoisted(() => ({
  /** Below here every access fails with this error. */
  broken: undefined as { at: string; code: string } | undefined,
  /** Real paths below here are never answered. */
  hangs: undefined as string | undefined,
  /** What happens once a folder was looked into. */
  after: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const fail = (p: string) => {
    if (disk.broken && p.startsWith(disk.broken.at)) throw Object.assign(new Error(disk.broken.code), { code: disk.broken.code });
  };
  const lstat = async (p: string) => {
    fail(p);
    return real.lstat(p);
  };
  const realpath = async (p: string) => {
    if (disk.hangs && p.startsWith(disk.hangs)) return new Promise(() => {});
    fail(p);
    return real.realpath(p);
  };
  const opendir = async (p: string) => {
    fail(p);
    const dir = await real.opendir(p);
    const close = async () => {
      await dir.close();
      const { after } = disk;
      disk.after = undefined;
      await after?.();
    };
    return { read: () => dir.read(), close };
  };
  return { ...real, lstat, realpath, opendir, default: { ...real, lstat, realpath, opendir } };
});

let tmp: string;
let root: string;
const settings = () => ({ folders: [{ path: root, name: "movies", kind: "movies" as const }] });
const there = (file: string) => driveThere(settings(), path.join(root, file));

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-drive-")));
  root = path.join(tmp, "movies");
  await fs.mkdir(path.join(root, "Other"), { recursive: true });
});
afterEach(async () => {
  Object.assign(disk, { broken: undefined, hangs: undefined, after: undefined });
  await fs.rm(tmp, { recursive: true, force: true });
});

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

  it("fehlt, wenn der Bibliotheksordner ein Link auf ein abgezogenes Laufwerk ist und daneben ein anderes steckt", async () => {
    await fs.mkdir(path.join(tmp, "media/other"), { recursive: true });
    await fs.rm(root, { recursive: true });
    await fs.symlink(path.join(tmp, "media/usb/movies"), root);
    expect(await driveThere(settings(), path.join(tmp, "media/usb/movies/Film/Film.mkv"))).toBe(false);
  });

  it("fehlt, wenn es zwischen den beiden Fragen mitsamt seinem Ordner verschwindet", async () => {
    await fs.mkdir(path.join(tmp, "beside"));
    disk.after = () => fs.rm(root, { recursive: true });
    expect(await there("Film/Film.mkv")).toBe(false);
  });

  it.each(["EIO", "ENOTCONN", "EACCES", "ESTALE"])("fehlt bei %s, wo auch immer der Fehler auftritt", async (code) => {
    await fs.mkdir(path.join(root, "Drive2/Film"), { recursive: true });
    for (const at of ["", "Drive2", "Drive2/Film"]) {
      disk.broken = { at: path.join(root, at), code };
      expect(await there("Drive2/Film/Film.mkv")).toBe(false);
    }
  });

  it("wartet nicht auf einen anderen Bibliotheksordner, dessen Laufwerk hängt", async () => {
    disk.hangs = path.join(tmp, "nas");
    const both = { folders: [...settings().folders, { path: disk.hangs, name: "nas", kind: "movies" as const }] };
    expect(await driveThere(both, path.join(root, "Film/Film.mkv"))).toBe(true);
  }, 2_000);

  it("fragt außerhalb der Bibliothek nur den eigenen Ordner der Datei", async () => {
    const downloads = path.join(tmp, "downloads");
    expect(await driveThere(settings(), path.join(downloads, "Film.mkv"))).toBe(false);
    await fs.mkdir(downloads);
    expect(await driveThere(settings(), path.join(downloads, "Film.mkv"))).toBe(false);
    await fs.writeFile(path.join(downloads, "other.mkv"), "x");
    expect(await driveThere(settings(), path.join(downloads, "Film.mkv"))).toBe(true);
  });
});
