import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { insertAlbum, listAlbums, listLibraryTitles, openDatabase } from "../src/index.ts";

/** A database as v0.6.1 left it (its last migration is 0023), with a library in it. */
const all = path.join(import.meta.dirname, "../drizzle");
let tmp: string;
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("Update von v0.6.1 mit Mediathek", () => {
  it("legt die Tabellen der Alben an, und Filme und Serien bleiben, wie sie waren", () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "namarr-upgrade-"));
    const before = path.join(tmp, "drizzle");
    fs.cpSync(all, before, { recursive: true });
    const journalFile = path.join(before, "meta/_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalFile, "utf8")) as { entries: { idx: number }[] };
    journal.entries = journal.entries.filter((e) => e.idx <= 23);
    fs.writeFileSync(journalFile, JSON.stringify(journal));
    const file = path.join(tmp, "namarr.sqlite");
    const old = openDatabase(file, { migrationsFolder: before });
    old.$client.exec(
      "INSERT INTO library_titles (provider, external_id, kind, title, root_folder) VALUES ('tmdb', '1', 'movie', 'Heat', '/movies')",
    );
    old.$client.close();

    const db = openDatabase(file);
    expect(listLibraryTitles(db)).toMatchObject([{ title: "Heat", kind: "movie" }]);
    insertAlbum(db, { key: "t:a|b|", rootFolder: "/music", title: "B" });
    expect(listAlbums(db, ["/music"])).toMatchObject([{ title: "B", songs: 0, sure: false, aliases: [] }]);
    db.$client.close();
  });
});
