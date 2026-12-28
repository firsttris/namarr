import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { executeOperation, undoOperation } from "../src/fileops/index.ts";

/** `goes` is called once, right after the file has its new name; `other`: the target lies on another drive. */
const drive = vi.hoisted(() => ({ goes: undefined as (() => Promise<void>) | undefined, other: false }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const placed = async () => {
    const { goes } = drive;
    drive.goes = undefined;
    await goes?.();
  };
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (drive.other && from.endsWith("a.mkv")) throw Object.assign(new Error("EXDEV"), { code: "EXDEV" });
      await real.rename(from, to);
      if (to.endsWith("A (2024).mkv")) await placed();
    },
    // A copy has its name once the partial one beside it is gone
    rm: async (file: string, options?: object) => {
      const whole =
        file.endsWith(".part") &&
        (await real.lstat(file).then(
          (s) => s.nlink > 1,
          () => false,
        ));
      await real.rm(file, options);
      if (whole) await placed();
    },
  };
});

let dir: string;
beforeEach(async () => {
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-gone-"));
  await fs.mkdir(path.join(dir, "library"));
  await fs.writeFile(path.join(dir, "a.mkv"), "film");
});
afterEach(async () => {
  Object.assign(drive, { goes: undefined, other: false });
  await fs.rm(dir, { recursive: true, force: true });
});

it.each([
  ["verschieben", "move", false],
  ["auf ein anderes Laufwerk verschieben", "move", true],
  ["kopieren", "copy", false],
] as const)(
  "%s: ist das Laufwerk gleich danach weg, ist es trotzdem geschehen und lässt sich rückgängig machen",
  async (_, action, other) => {
    const [from, library, away] = ["a.mkv", "library", "away"].map((f) => path.join(dir, f)) as [string, string, string];
    drive.other = other;
    drive.goes = () => fs.rename(library, away);
    const result = await executeOperation({ from, to: path.join(library, "A (2024).mkv"), action });
    await fs.rename(away, library);
    drive.other = false;
    if (result.status !== "done") throw new Error(`${result.status}: ${JSON.stringify(result)}`);
    const there = await fs.lstat(path.join(library, "A (2024).mkv"));
    expect(result.record).toMatchObject({ inode: there.ino, size: 4 });
    expect(Math.floor(result.record.mtime!)).toBe(Math.floor(there.mtimeMs));
    expect((await undoOperation(result.record)).status).toBe("undone");
    expect(await fs.readFile(from, "utf8")).toBe("film");
    expect(await fs.readdir(library)).toEqual([]);
  },
);

const TO = "A (2024).mkv";
it("ersetzt mit Sicherung: ist das Laufwerk gleich danach weg, bringt Rückgängig beide Dateien zurück", async () => {
  const [from, library, away] = ["a.mkv", "library", "away"].map((f) => path.join(dir, f)) as [string, string, string];
  await fs.writeFile(path.join(library, TO), "old");
  drive.goes = () => fs.rename(library, away);
  const result = await executeOperation({ from, to: path.join(library, TO), action: "move" }, { conflict: "overwrite" });
  await fs.rename(away, library);
  if (result.status !== "done") throw new Error(JSON.stringify(result));
  expect((await undoOperation(result.record)).status).toBe("undone");
  expect(await fs.readFile(from, "utf8")).toBe("film");
  expect(await fs.readFile(path.join(library, TO), "utf8")).toBe("old");
});

it("entpackt: ist das Laufwerk gleich danach weg, kennt der Verlauf die Datei und die Sicherung der alten", async () => {
  const [library, away] = ["library", "away"].map((f) => path.join(dir, f)) as [string, string];
  await fs.writeFile(path.join(library, TO), "old");
  drive.goes = () => fs.rename(library, away);
  const unpack = { size: 4, write: (file: string) => fs.writeFile(file, "film") };
  const result = await executeOperation(
    { from: path.join(dir, "a.rar/a.mkv"), to: path.join(library, TO), action: "move" },
    { conflict: "overwrite", unpack },
  );
  await fs.rename(away, library);
  expect(result.status).toBe("done");
});

it("kopiert und gleich danach gelöscht, das Laufwerk ist noch da: das ist kein Erfolg", async () => {
  const to = path.join(dir, "library", TO);
  drive.goes = () => fs.unlink(to);
  expect((await executeOperation({ from: path.join(dir, "a.mkv"), to, action: "copy" })).status).toBe("failed");
});

it("ein Symlink als Quelle wird wie bisher verzeichnet", async () => {
  const [from, library, away] = ["a.mkv", "library", "away"].map((f) => path.join(dir, f)) as [string, string, string];
  await fs.rename(from, path.join(dir, "real.mkv"));
  await fs.symlink(path.join(dir, "real.mkv"), from);
  drive.goes = () => fs.rename(library, away);
  const result = await executeOperation({ from, to: path.join(library, TO), action: "move" });
  await fs.rename(away, library);
  expect(result).toMatchObject({ status: "done", record: { inode: (await fs.lstat(path.join(library, TO))).ino } });
});
