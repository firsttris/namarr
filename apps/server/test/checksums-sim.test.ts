import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ChecksumOptions } from "@namarr/core";
import {
  type Db,
  getChecksum,
  insertOperation,
  listLibraryFiles,
  markUndone,
  openDatabase,
  removeLibraryFileByPath,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { describe, expect, it } from "vitest";
import { ChecksumService, type Finding } from "~/server/checksums.server";
import { EventBus } from "~/server/events.server";

/**
 * Many nights of a random library, a folder per film and per season, on three library folders and a drive mounted
 * below one of them. `SEEDS=500` runs that many, `FROM=17` begins at a seed, `TRACE=1` prints every night.
 */
const SEEDS = Number(process.env.SEEDS ?? 8);
const SEG = 4096;
const FROM = Number(process.env.FROM ?? 1);
const log = { info: () => {}, warn: () => {}, error: () => {} };

/** mulberry32: the same seed, the same library and the same nights. */
function random(seed: number) {
  let a = seed;
  const next = () => {
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  return Object.assign(next, {
    int: (from: number, to: number) => from + Math.floor(next() * (to - from + 1)),
    chance: (p: number) => next() < p,
  });
}

type File = {
  path: string;
  drive: number;
  pieces: number;
  rotten: boolean;
  /** Somebody writes to it every day. */
  changing: boolean;
  /** Quiet nights until it was found damaged. */
  found: number;
  since: number;
  worst: number;
};

async function simulate(seed: number) {
  const r = random(seed);
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-sim-")));
  const db: Db = openDatabase(":memory:");
  try {
    const folders = ["a", "b", "c"].map((f) => path.join(tmp, f));
    // The last one is a drive of its own, mounted in the first library folder
    const drives = [...folders, path.join(folders[0]!, "disk2")];
    for (const f of drives) await fs.mkdir(f);
    const days = r.int(2, 6);
    const from = r.int(0, 23);
    const hours = r.int(1, 3);
    const minutes = r.int(5, 20);
    const capacity = Math.max(1, Math.floor((hours * 60) / minutes));
    const at = (h: number) => `${String(h % 24).padStart(2, "0")}:00`;
    setSettings(db, {
      folders: folders.map((p, i) => ({ path: p, name: `f${i}`, kind: "movies" as const })),
      checksums: { enabled: true, from: at(from), to: at(from + hours), days },
    });
    const newTitle = () =>
      upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "movie", title: "F", rootFolder: folders[0]! }).id;
    // A title without files goes with them, and comes anew with the next one
    let title = newTitle();
    const files: File[] = [];
    const count = r.int(4, 14);
    for (let i = 0; i < count; i++) {
      const drive = r.int(0, 3);
      const folder = r.chance(0.5) ? `Film ${i}` : path.join(`Serie ${r.int(1, 2)}`, `Staffel ${r.int(1, 2)}`);
      const file = path.join(drives[drive]!, folder, `${i}.mkv`);
      await fs.mkdir(path.dirname(file), { recursive: true });
      // Some take several windows
      const size = r.int(1, r.chance(0.2) ? 60 : 4) * SEG - r.int(0, SEG - 1);
      await fs.writeFile(
        file,
        Uint8Array.from({ length: size }, (_, k) => (k * 31 + i + seed) % 251),
      );
      await fs.utimes(file, 1_600_000_000, 1_600_000_000);
      upsertLibraryFile(db, { titleId: title, path: file, size });
      const changing = i === 0 && r.chance(0.3);
      files.push({ path: file, drive, pieces: Math.ceil(size / SEG), rotten: false, changing, found: 0, since: 0, worst: 0 });
    }

    let clock = new Date(2026, 0, 1);
    const told: Finding[] = [];
    const failed = new Set<string>();
    let s: ChecksumService;
    /** Each piece takes a while; some fail once, and now and then namarr is stopped in the middle. */
    let pieces = 0;
    let faults = true;
    const open: ChecksumOptions["open"] = async (file) => {
      const h = await fs.open(file, "r");
      return {
        stat: () => h.stat(),
        close: () => h.close(),
        read: async (buffer, offset, length, position) => {
          clock = new Date(clock.getTime() + minutes * 60_000);
          pieces++;
          if (faults && !failed.has(file) && r.chance(0.02)) {
            failed.add(file);
            throw Object.assign(new Error("EIO once"), { code: "EIO" });
          }
          // What a share or a mount says at times
          if (faults && !failed.has(file) && r.chance(0.02)) {
            failed.add(file);
            const code = r.chance(0.5) ? "EACCES" : "ESTALE";
            throw Object.assign(new Error(code), { code });
          }
          if (faults && r.chance(0.01)) s.stop();
          return h.read(buffer, offset, length, position);
        },
      };
    };
    const start = () =>
      new ChecksumService({
        db,
        bus: new EventBus(),
        log,
        busy: () => undefined,
        notify: async (f) => {
          if (faults && r.chance(0.2)) return false;
          told.push(...f);
          return true;
        },
        now: () => clock,
        segment: SEG,
        pollMs: 0,
        open,
      });
    s = start();

    const readAt = (f: File) => getChecksum(db, f.path)?.readAt?.getTime() ?? 0;
    let missing = -1;
    // What a night gets through at least: the last piece of a window may be lost
    const each = Math.max(1, capacity - 1);
    const nightsFor = (f: File) => Math.ceil(f.pieces / each);
    // A round: the days of the setting, or what reading everything takes, twice for what will rot
    const round = Math.max(
      days,
      files.reduce((n, f) => n + 2 * nightsFor(f), 0),
    );
    /** From the last fault on: a round to come to the file, one to come to it again, and its two readings. */
    const bound = (f: File) => 2 * round + 2 * nightsFor(f) + 3;
    const faulty = 40;
    const quiet = Math.max(...files.map(bound)) + 5;
    const long: string[] = [];
    const lost: string[] = [];
    const undo: { id: number; f: File; from: string; to: string }[] = [];
    const size = async (file: string) => (await fs.stat(file)).size;

    for (let night = 0; night < faulty + quiet; night++) {
      // The last nights are quiet ones, so that the end can be judged
      faults = night < faulty;
      failed.clear();
      missing = faults && r.chance(0.25) ? r.int(0, 3) : -1;
      const away = missing < 0 ? [] : files.filter((f) => drives[missing] === drives[f.drive] || (missing === 0 && f.drive === 3));
      const had = away.filter((f) => getChecksum(db, f.path)?.value);
      if (missing >= 0) await fs.rename(drives[missing]!, path.join(tmp, "off"));
      // The empty mount point stays, and a scan meanwhile takes its files out of the library
      if (missing === 3) {
        await fs.mkdir(drives[3]!);
        for (const f of away) removeLibraryFileByPath(db, f.path);
      }
      const begin = new Date(2026, 0, 1 + night, from, 0);
      clock = begin;
      const before = files.map(readAt);
      pieces = 0;
      // A stopped one is started again within the same night
      for (let i = 0; i < 3; i++) {
        if (faults && r.chance(0.2)) s.stop();
        await s.tick();
        s = start();
      }
      if (pieces > capacity + 4 + 2) long.push(`night ${night}: ${pieces} pieces, the window holds ${capacity}`);
      if (missing === 3) await fs.rmdir(drives[3]!);
      if (missing >= 0) await fs.rename(path.join(tmp, "off"), drives[missing]!);
      for (const f of had) if (!getChecksum(db, f.path)?.value) lost.push(`night ${night}: ${f.path}`);
      if (missing === 3) title = newTitle();
      if (missing === 3) for (const f of away) upsertLibraryFile(db, { titleId: title, path: f.path, size: await size(f.path) });
      if (process.env.TRACE) {
        const run = s.status().run;
        const row = (f: File) => {
          const c = getChecksum(db, f.path);
          return `${path.basename(f.path)}[${Math.ceil((c?.size ?? 0) / SEG)}]${c?.partial ? `P${c.partial.digests.length}${c.partial.first ? "F" : ""}` : ""}:${f.since}${c?.state ?? ""}`;
        };
        process.stderr.write(
          `${night} f=${faults} miss=${missing} pieces=${pieces}/${capacity} owed=${Math.round((run?.owed ?? 0) / SEG)} ${files.map(row).join(" ")}\n`,
        );
      }
      for (const [i, f] of files.entries()) {
        if (!faults && !f.found && getChecksum(db, f.path)?.state === "damaged") f.found = night - faulty + 1;
        if (readAt(f) !== before[i]) f.since = 0;
        else if (!faults) f.since++;
        f.worst = Math.max(f.worst, f.since);
      }
      for (const f of files) if (f.changing) await fs.utimes(f.path, 1_600_000_000 + night * 86_400, 1_600_000_000 + night * 86_400);
      // By day: something rots, namarr renames something
      if (faults && r.chance(0.15)) {
        const f = files[r.int(0, files.length - 1)]!;
        if (!f.rotten && !f.changing && getChecksum(db, f.path)?.value) {
          const st = await fs.stat(f.path);
          const bytes = await fs.readFile(f.path);
          bytes[r.int(0, bytes.length - 1)]! ^= 1;
          await fs.writeFile(f.path, bytes);
          await fs.utimes(f.path, st.atimeMs / 1000, st.mtimeMs / 1000);
          f.rotten = true;
        }
      }
      if (faults && r.chance(0.15)) {
        const f = files[r.int(0, files.length - 1)]!;
        const to = `${f.path.slice(0, -4)}r.mkv`;
        const { size, ino } = await fs.stat(f.path);
        await fs.rename(f.path, to);
        const op = insertOperation(db, { action: "rename", fromPath: f.path, toPath: to, size, inode: ino, createdDirs: [] });
        removeLibraryFileByPath(db, f.path);
        title = newTitle();
        upsertLibraryFile(db, { titleId: title, path: to, size });
        undo.push({ id: op.id, f, from: f.path, to });
        f.path = to;
      }
      if (faults && undo.length && r.chance(0.1)) {
        const u = undo.pop()!;
        if (u.f.path === u.to) {
          const { size } = await fs.stat(u.to);
          await fs.rename(u.to, u.from);
          markUndone(db, [u.id]);
          removeLibraryFileByPath(db, u.to);
          title = newTitle();
          upsertLibraryFile(db, { titleId: title, path: u.from, size });
          u.f.path = u.from;
        }
      }
    }
    expect(listLibraryFiles(db, title)).toHaveLength(files.length);
    const name = (f: { path: string }) => path.relative(tmp, f.path).replace(/r+\.mkv$/, ".mkv");
    const rotten = files.filter((f) => f.rotten).map(name);
    const still = files.filter((f) => !f.changing);
    return {
      seed,
      starved: still.filter((f) => f.worst > bound(f)).map((f) => `${name(f)}: ${f.worst} nights, at most ${bound(f)}`),
      late: files.filter((f) => f.rotten && f.found > bound(f)).map((f) => `${name(f)}: ${f.found} nights, at most ${bound(f)}`),
      long,
      lost,
      twice: rotten.filter((n) => told.filter((t) => name(t) === n && t.state === "damaged").length > 1),
      missed: files.filter((f) => f.rotten && getChecksum(db, f.path)?.state !== "damaged").map(name),
      falseAlarm: [
        ...files.filter((f) => !f.rotten && getChecksum(db, f.path)?.state).map(name),
        ...told.filter((t) => t.state !== "unstable" && !rotten.includes(name(t))).map((t) => `told ${name(t)} ${t.state}`),
      ],
      unread: still.filter((f) => !getChecksum(db, f.path)?.value).map(name),
      untold: rotten.filter((n) => !told.some((t) => name(t) === n)),
      rotten: rotten.length,
    };
  } finally {
    await fs.rm(tmp, { recursive: true, force: true });
  }
}

describe("Viele Nächte mit Zufall", () => {
  it(
    `jede erreichbare Datei wird gelesen, jede verrottete gefunden, keine heile gemeldet (${SEEDS} Läufe)`,
    async () => {
      const bad = [];
      let rotten = 0;
      for (let seed = FROM; seed < FROM + SEEDS; seed++) {
        const { rotten: n, ...result } = await simulate(seed);
        rotten += n;
        if (Object.values(result).some((v) => Array.isArray(v) && v.length)) bad.push(result);
      }
      expect(bad).toEqual([]);
      // Otherwise the test says nothing
      expect(rotten).toBeGreaterThan(0);
    },
    Math.max(60_000, SEEDS * 5000),
  );
});
