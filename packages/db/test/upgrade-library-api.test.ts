import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { listLibraryEpisodes, listLibraryFileRefs, listLibraryTitles, openDatabase } from "../src/index.ts";

const all = path.join(import.meta.dirname, "../drizzle");
let tmp: string;
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("Update einer gefüllten Mediathek auf die Bibliotheks-API", () => {
  it("behält Titel, Dateien und Folgen und merkt vor, was noch nachzulesen ist", () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "namarr-upgrade-"));
    const before = path.join(tmp, "drizzle");
    fs.cpSync(all, before, { recursive: true });
    const journalFile = path.join(before, "meta/_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalFile, "utf8")) as { entries: { idx: number }[] };
    journal.entries = journal.entries.filter((e) => e.idx <= 27);
    fs.writeFileSync(journalFile, JSON.stringify(journal));
    const file = path.join(tmp, "namarr.sqlite");
    const old = openDatabase(file, { migrationsFolder: before });
    old.$client.exec(`
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 2000)
      INSERT INTO library_titles (id, provider, external_id, kind, title, root_folder, backdrop, info_at)
      SELECT i, 'tmdb', i, iif(i % 10 = 0, 'series', 'movie'), 'Title ' || i, '/media', iif(i = 1, 'https://image/chosen.jpg', NULL), 1 FROM n;
      WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 9000)
      INSERT INTO library_files (title_id, path, size) SELECT i % 2000 + 1, '/media/' || i || '.mkv', 1 FROM n;
      INSERT INTO library_episodes (title_id, season, episode, title, ignored) VALUES (10, 1, 1, 'Eins', 1);
    `);
    old.$client.close();

    const db = openDatabase(file);
    const titles = listLibraryTitles(db);
    expect([titles.length, listLibraryFileRefs(db).length]).toEqual([2000, 9000]);
    expect(titles.every((t) => t.infoVersion === null && t.episodesVersion === null)).toBe(true);
    expect(titles.find((t) => t.id === 1)!.backdrop).toBe("https://image/chosen.jpg");
    expect(listLibraryEpisodes(db, 10)).toMatchObject([{ title: "Eins", ignored: true, overview: null, still: null }]);
    db.$client.close();
  });
});
