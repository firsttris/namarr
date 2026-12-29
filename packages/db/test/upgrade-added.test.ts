import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listLibraryTitles, openDatabase } from "../src/index.ts";

/** A database as main left it before this change: its last migration is 0024. */

const all = path.join(import.meta.dirname, "../drizzle");
let tmp: string;
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("Update: wann ein Titel dazukam", () => {
  it("nimmt für vorhandene Titel das Datum ihrer ältesten bekannten Datei", () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "namarr-upgrade-"));
    const before = path.join(tmp, "drizzle");
    fs.cpSync(all, before, { recursive: true });
    const journalFile = path.join(before, "meta/_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalFile, "utf8")) as { entries: { idx: number }[] };
    journal.entries = journal.entries.filter((e) => e.idx <= 24);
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
    old.$client.close();

    const db = openDatabase(file);
    expect(Object.fromEntries(listLibraryTitles(db).map((t) => [t.title, t.addedAt?.getTime() ?? null]))).toEqual({
      Read: 1000,
      "Not looked into": null,
    });
    db.$client.close();
  });
});
