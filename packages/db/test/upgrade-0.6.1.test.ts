import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { addConversion, getSettings, listConversions, openDatabase, setSettings } from "../src/index.ts";

/** A database as v0.6.1 left it: its last migration is 0023. */

const all = path.join(import.meta.dirname, "../drizzle");
let tmp: string;
afterEach(() => fs.rmSync(tmp, { recursive: true, force: true }));

describe("Update von v0.6.1", () => {
  it("legt die Warteschlange an und lässt die Daten, wie sie waren", () => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "namarr-upgrade-"));
    const before = path.join(tmp, "drizzle");
    fs.cpSync(all, before, { recursive: true });
    const journalFile = path.join(before, "meta/_journal.json");
    const journal = JSON.parse(fs.readFileSync(journalFile, "utf8")) as { entries: { idx: number }[] };
    journal.entries = journal.entries.filter((e) => e.idx <= 23);
    fs.writeFileSync(journalFile, JSON.stringify(journal));
    const file = path.join(tmp, "namarr.sqlite");
    const old = openDatabase(file, { migrationsFolder: before });
    setSettings(old, { keepLanguages: ["de"] });
    old.$client.close();

    const db = openDatabase(file);
    expect(getSettings(db).keepLanguages).toEqual(["de"]);
    addConversion(db, { fileId: 1, path: "/a.mkv", size: 1, mtime: 1, format: "h265", quality: "balanced" });
    expect(listConversions(db)).toMatchObject([{ state: "queued", progress: 0, step: null }]);
    db.$client.close();
  });
});
