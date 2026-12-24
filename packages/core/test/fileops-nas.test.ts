import { rmSync } from "node:fs";
import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { executeOperation, undoOperation } from "../src/fileops/index.ts";

/** Two file systems (rename refused with EXDEV), the second one refusing to set times. */
const refuse = vi.hoisted(() => ({ utimes: "EPERM" as string | undefined }));
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  const error = (code: string) => Object.assign(new Error(`${code}: refused`), { code });
  return {
    ...real,
    rename: async (from: string, to: string) => {
      if (path.basename(path.dirname(from)) !== path.basename(path.dirname(to))) throw error("EXDEV");
      return real.rename(from, to);
    },
    utimes: async (...args: Parameters<typeof real.utimes>) => {
      if (refuse.utimes) throw error(refuse.utimes);
      return real.utimes(...args);
    },
  };
});

let dir: string;
beforeEach(async () => {
  refuse.utimes = "EPERM";
  dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-nas-"));
  await fs.mkdir(path.join(dir, "downloads"));
  await fs.writeFile(path.join(dir, "downloads/a.mkv"), "film");
});
afterEach(() => fs.rm(dir, { recursive: true, force: true }));

const from = () => path.join(dir, "downloads/a.mkv");
const to = () => path.join(dir, "library/A (2024).mkv");
const listing = async (sub: string) => (await fs.readdir(path.join(dir, sub))).sort();

/** ZFS with NFSv4 ACLs, NFS with squashed users, some SMB mounts: the content is written, its times cannot be set. */
describe("Ziel verweigert das Setzen der Zeitstempel (NAS)", () => {
  it.each(["EPERM", "EACCES", "ENOTSUP", "ENOSYS"])("%s: verschieben gelingt trotzdem, auch zurück", async (code) => {
    refuse.utimes = code;
    const result = await executeOperation({ from: from(), to: to(), action: "move" });
    expect(result.status).toBe("done");
    expect(await listing("downloads")).toEqual([]);
    expect(await fs.readFile(to(), "utf8")).toBe("film");
    if (result.status !== "done") return;
    expect(await undoOperation(result.record)).toEqual({ status: "undone" });
    expect(await fs.readFile(from(), "utf8")).toBe("film");
  });

  it("ein anderer Fehler beim Abschluss lässt keine Kopie am Ziel liegen", async () => {
    refuse.utimes = "EIO";
    const result = await executeOperation({ from: from(), to: to(), action: "move" });
    expect(result.status).toBe("failed");
    expect(await fs.readFile(from(), "utf8")).toBe("film");
    // Otherwise the next try would be skipped as "target exists"
    await expect(fs.stat(to())).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("die Zeitstempel gehen mit, wo das Ziel es zulässt", async () => {
    refuse.utimes = undefined;
    const time = new Date("2020-01-02T03:04:05Z");
    await fs.utimes(from(), time, time);
    await executeOperation({ from: from(), to: to(), action: "copy" });
    expect((await fs.stat(to())).mtime).toEqual(time);
  });
});

/** A download client may remove its file while namarr still copies it: the copy is then the only one left. */
describe("Quelle verschwindet am Ende des Kopierens", () => {
  const onBytes = (done: number, total: number) => {
    if (done === total) rmSync(from(), { force: true });
  };

  it.each(["copy", "move"] as const)("%s: die vollständige Kopie bleibt und steht im Verlauf", async (action) => {
    const result = await executeOperation({ from: from(), to: to(), action }, { onBytes });
    expect(result.status).toBe("done");
    expect(await fs.readFile(to(), "utf8")).toBe("film");
  });

  it("beim Überschreiben ersetzt die Sicherung die neue Datei nicht", async () => {
    await fs.mkdir(path.dirname(to()));
    await fs.writeFile(to(), "alt");
    const result = await executeOperation({ from: from(), to: to(), action: "move" }, { conflict: "overwrite", onBytes });
    expect(result.status).toBe("done");
    expect(await fs.readFile(to(), "utf8")).toBe("film");
  });
});
