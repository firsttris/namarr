import * as os from "node:os";
import * as path from "node:path";
import { insertOperation, openDatabase, setSettings } from "@namarr/db";
import { expect, it, vi } from "vitest";

/** What happens to the disk while the first file is deleted. */
let meanwhile: (() => Promise<void>) | undefined;
vi.mock("node:fs/promises", async (original) => {
  const real = await original<typeof import("node:fs/promises")>();
  return {
    ...real,
    unlink: async (file: string) => {
      await real.unlink(file);
      const run = meanwhile;
      meanwhile = undefined;
      await run?.();
    },
  };
});

const fs = await import("node:fs/promises");
const { deleteBackups } = await import("~/server/backups.server");

it("fragt vor jeder Datei noch einmal: was inzwischen die letzte Kopie ist, bleibt", async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-trash-race-")));
  const db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: dir, name: "movies", kind: "movies" }] });
  const replaced = async (name: string) => {
    const to = path.join(dir, name);
    await fs.writeFile(to, "new");
    await fs.writeFile(`${to}.namarr-bak-1`, "old");
    const st = await fs.lstat(to);
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "move",
      fromPath: path.join(dir, `dl-${name}`),
      toPath: to,
      size: st.size,
      inode: st.ino,
      backupPath: `${to}.namarr-bak-1`,
      createdDirs: [],
      executedAt: new Date(),
    });
    return to;
  };
  await replaced("a.mkv");
  const second = await replaced("b.mkv");
  // While the first one goes, somebody removes the file that replaced the second
  meanwhile = () => fs.rm(second);
  expect(await deleteBackups(db, { operationIds: [1, 2] })).toMatchObject({ deleted: 1, kept: 1 });
  expect(await fs.readFile(`${second}.namarr-bak-1`, "utf8")).toBe("old");
  await fs.rm(dir, { recursive: true, force: true });
});
