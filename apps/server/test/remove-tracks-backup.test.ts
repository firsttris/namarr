import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { partialOf, replaceFile } from "@namarr/core";
import { createJob, insertItems, insertOperation, listItems, listOperations, openDatabase, setSettings } from "@namarr/db";
import { expect, it } from "vitest";
import { listBackups } from "~/server/backups.server";

it("nach dem Umbenennen durch einen Auftrag lässt sich die alte Fassung noch löschen", async () => {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-review-backup-")));
  const db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: dir, name: "movies", kind: "movies" }] });
  const [from, to] = [path.join(dir, "film.mkv"), path.join(dir, "Film (2020).mkv")];
  await fs.writeFile(from, "old version");
  await fs.writeFile(partialOf(from), "new");
  const r = await replaceFile(from, partialOf(from));
  const base = { createdDirs: [], executedAt: new Date() };
  insertOperation(db, { ...base, action: "tracks", fromPath: from, toPath: from, size: r.size, inode: r.inode, backupPath: r.backup });
  expect(await listBackups(db)).toMatchObject([{ replaced: true }]);
  const job = createJob(db, { sourcePaths: [from], config: { mode: "media", action: "rename", conflictPolicy: "skip" } });
  const best = { provider: "tmdb", kind: "movie", id: "1", title: "Film" };
  insertItems(db, [{ jobId: job.id, sourcePath: from, targetPath: to, state: "done", matchJson: { best, episodes: [] } as never }]);
  const [item] = listItems(db, job.id).items;
  await fs.rename(from, to);
  insertOperation(db, {
    ...base,
    action: "rename",
    fromPath: from,
    toPath: to,
    size: r.size,
    inode: r.inode,
    jobId: job.id,
    jobItemId: item!.id,
  });
  expect(listOperations(db)).toHaveLength(2);
  expect(await listBackups(db)).toMatchObject([{ replaced: true }]);
  await fs.rm(dir, { recursive: true });
});
