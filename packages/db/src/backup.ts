import type { Database } from "bun:sqlite";
import * as fs from "node:fs";
import * as path from "node:path";

/** How many copies of each kind stay. */
const KEEP = { daily: 7, update: 3 };
const NAME = /^namarr-(daily|update)-(\d{8}-\d{6})\.db$/;

export const backupDir = (file: string) => path.join(path.dirname(file), "backups");

const stamp = (d: Date) => d.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");

function list(dir: string, kind: keyof typeof KEEP): string[] {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((n) => NAME.exec(n)?.[1] === kind)
    .sort()
    .reverse();
}

/**
 * A complete copy of the database next to it (`backups/`), also while it is written to. It holds the same keys and
 * tokens, so only the owner may read it. The copy gets its name when it is complete; older ones beyond `KEEP` go.
 */
export function backupDatabase(sqlite: Database, file: string, kind: keyof typeof KEEP, now = new Date()): string {
  const dir = backupDir(file);
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  const target = path.join(dir, `namarr-${kind}-${stamp(now)}.db`);
  const part = `${target}.part`;
  // Left by a crash in the middle of a copy
  for (const n of fs.readdirSync(dir)) if (/^namarr-.*\.db\.part$/.test(n)) fs.rmSync(path.join(dir, n), { force: true });
  // SQLite only writes into an empty file: made here, so that nobody else can read it for a moment either
  fs.closeSync(fs.openSync(part, "wx", 0o600));
  try {
    sqlite.query("VACUUM INTO ?").run(part);
    fs.renameSync(part, target);
  } catch (e) {
    fs.rmSync(part, { force: true });
    throw e;
  }
  for (const old of list(dir, kind).slice(KEEP[kind])) fs.rmSync(path.join(dir, old), { force: true });
  return target;
}

/** One copy a day. */
export function dailyBackup(sqlite: Database, file: string, now = new Date()): string | undefined {
  if (list(backupDir(file), "daily").some((n) => NAME.exec(n)![2]!.slice(0, 8) === stamp(now).slice(0, 8))) return undefined;
  return backupDatabase(sqlite, file, "daily", now);
}
