import { spawn } from "node:child_process";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, expect, it } from "vitest";
import { openDatabase } from "../src/index.ts";

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "namarr-locked-"));
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

it("wartet beim Öffnen kurz, wenn ein anderer Prozess die Datenbank gerade sperrt", { timeout: 20_000 }, async () => {
  const file = path.join(dir, "namarr.sqlite");
  // Another process holds the file for half a second, as one that is just closing it does
  const script = `
    const { Database } = require("bun:sqlite");
    const db = new Database(${JSON.stringify(file)}, { create: true });
    db.exec("CREATE TABLE other (id INTEGER); BEGIN EXCLUSIVE;");
    console.log("locked");
    setTimeout(() => { db.exec("COMMIT"); db.close(); }, 500);`;
  const other = spawn("bun", ["-e", script], { stdio: ["ignore", "pipe", "inherit"] });
  await new Promise((resolve) => other.stdout.once("data", resolve));
  const db = openDatabase(file);
  expect(db.$client.query("PRAGMA journal_mode").get()).toEqual({ journal_mode: "wal" });
  db.$client.close();
});
