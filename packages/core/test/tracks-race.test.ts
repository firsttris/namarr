import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { partialOf, recoverReplace, replaceFile, undoOperation } from "../src/fileops/index.ts";
import { removeTracks, scanTracks } from "../src/tracks/index.ts";
import { FFPROBE, hasFfmpeg } from "./tracks-helpers.ts";
import { plain } from "./tracks-mkv.ts";

/** `flush`: while the new file is written to the disk, which takes minutes for a film on a NAS. */
const hook = vi.hoisted(() => ({
  noLinks: false,
  flush: undefined as (() => Promise<void>) | undefined,
  aside: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    link: async (from: string, to: string) => {
      if (hook.noLinks) throw Object.assign(new Error("EPERM"), { code: "EPERM" });
      return real.link(from, to);
    },
    rename: async (from: string, to: string) => {
      await real.rename(from, to);
      if (to.includes(".namarr-bak-")) await hook.aside?.();
    },
    open: async (file: string, ...rest: [string?]) => {
      if (rest[0] === "r+" && file.endsWith(".part")) await hook.flush?.();
      return real.open(file, ...rest);
    },
  };
});

let dir: string;
const file = () => path.join(dir, "Film.mkv");
const read = (p: string) => fs.readFile(p, "utf8");
beforeEach(async () => {
  Object.assign(hook, { noLinks: false, flush: undefined, aside: undefined });
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review-swap-"));
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

describe.skipIf(!hasFfmpeg)("Während die neue Datei auf die Platte geschrieben wird", () => {
  it.each([false, true])("legt Radarr eine bessere Fassung hin: sie bleibt unter ihrem Namen (ohne Hardlinks: %s)", async (noLinks) => {
    plain(dir, "Film.mkv");
    const tools = { ffprobe: FFPROBE };
    const { seen } = await scanTracks(file(), tools);
    hook.noLinks = noLinks;
    hook.flush = async () => {
      await fs.writeFile(path.join(dir, "new"), "the better version");
      await fs.rename(path.join(dir, "new"), file());
    };
    await removeTracks(file(), { remove: [3], seen, tools }).catch(() => {});
    expect((await read(file())).slice(0, 18)).toBe("the better version");
  });
});

it("ohne Hardlinks: was zwischen den Umbenennungen am Namen auftaucht, wird nicht überschrieben", async () => {
  await fs.writeFile(file(), "old");
  await fs.writeFile(partialOf(file()), "new");
  hook.noLinks = true;
  hook.aside = () => fs.writeFile(file(), "somebody else's film");
  await replaceFile(file(), partialOf(file())).catch(() => {});
  const all = await Promise.all((await fs.readdir(dir)).map((n) => read(path.join(dir, n))));
  expect(all).toContain("somebody else's film");
});

it("nach einem Absturz: die fertige neue Fassung wird nicht gelöscht, wenn sie die letzte Kopie ist", async () => {
  const part = partialOf(file());
  await fs.writeFile(part, "new version");
  // The old one was moved aside (no hard links), then somebody deleted the strange file next to it
  await recoverReplace({ file: file(), part, backup: `${file()}.namarr-bak-5`, size: 11 });
  expect(await fs.readdir(dir)).toHaveLength(1);
});

it("Rückgängig wirft keine neue Datei weg, die in gleicher Größe geändert wurde (mkvpropedit)", async () => {
  await fs.writeFile(file(), "old version");
  await fs.writeFile(partialOf(file()), "new version");
  const record = await replaceFile(file(), partialOf(file()));
  await fs.writeFile(file(), "NEW VERSION");
  await fs.utimes(file(), new Date(), new Date(Date.now() + 60_000));
  expect(await undoOperation(record)).toMatchObject({ status: "failed" });
});
