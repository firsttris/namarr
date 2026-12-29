import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listLibraryTitles, openDatabase } from "../src/index.ts";

/** Databases as main (last migration 0024) and v0.6.1 (0023) left them. */

const all = path.join(import.meta.dirname, "../drizzle");
let tmp: string;
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("Update: wann ein Titel dazukam", () => {
  it.each([
    ["main", 24],
    ["v0.6.1", 23],
  ])("nimmt für vorhandene Titel das Datum ihrer ältesten bekannten Datei (%s)", (_, last) => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "namarr-upgrade-"));
    const before = path.join(tmp, "drizzle");
    fs.cpSync(all, before, { recursive: true });
    const journalFile = path.join(before, "meta/_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalFile, "utf8")) as { entries: { idx: number }[] };
    journal.entries = journal.entries.filter((e) => e.idx <= last);
    fs.writeFileSync(journalFile, JSON.stringify(journal));
    const file = path.join(tmp, "namarr.sqlite");
    const old = openDatabase(file, { migrationsFolder: before });
    const title = (id: number, name: string) =>
      old.$client.run(
        `insert into library_titles (id, provider, external_id, kind, title, root_folder) values (${id}, 'tmdb', '${id}', 'movie', '${name}', '/m')`,
      );
    const held = (titleId: number, name: string, media: string | null) =>
      old.$client.run("insert into library_files (title_id, path, media_json) values (?, ?, ?)", [titleId, name, media]);
    title(1, "Read");
    held(1, "/m/a.mkv", '{"mtime":3000}');
    held(1, "/m/b.mkv", '{"mtime":1000}');
    title(2, "Not looked into");
    held(2, "/m/c.mkv", null);
    title(3, "Damaged entry");
    held(3, "/m/d.mkv", "{not json");
    held(3, "/m/e.mkv", '{"mtime":2000}');
    title(4, "No file");
    old.$client.close();

    const db = openDatabase(file);
    expect(Object.fromEntries(listLibraryTitles(db).map((t) => [t.title, t.addedAt?.getTime() ?? null]))).toEqual({
      "Damaged entry": 2000,
      "No file": null,
      "Not looked into": null,
      Read: 1000,
    });
    db.$client.close();
  });
});
