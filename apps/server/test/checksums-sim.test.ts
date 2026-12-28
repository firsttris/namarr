import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import type { ChecksumOptions } from "@namarr/core";
import {
  type Db,
  getChecksum,
  insertOperation,
  listLibraryFiles,
  openDatabase,
  removeLibraryFileByPath,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { describe, expect, it } from "vitest";
import { ChecksumService, type Finding } from "~/server/checksums.server";
import { EventBus } from "~/server/events.server";

/** Many nights of a random library. `SEEDS=500` runs that many of them. */
const SEEDS = Number(process.env.SEEDS ?? 8);
const SEG = 4096;
const NIGHTS = 40;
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

type File = { path: string; folder: number; rotten: boolean; since: number; worst: number };

async function simulate(seed: number) {
  const r = random(seed);
  const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-sim-")));
  const db: Db = openDatabase(":memory:");
  try {
    const folders = [path.join(tmp, "a"), path.join(tmp, "b")];
    for (const f of folders) await fs.mkdir(f);
    const days = r.int(2, 6);
    const from = r.int(0, 23);
    const hours = r.int(5, 8);
    const at = (h: number) => `${String(h % 24).padStart(2, "0")}:00`;
    setSettings(db, {
      folders: folders.map((p, i) => ({ path: p, name: `f${i}`, kind: "movies" as const })),
      checksums: { enabled: true, from: at(from), to: at(from + hours), days },
    });
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "movie", title: "F", rootFolder: folders[0]! }).id;
    const files: File[] = [];
    const count = r.int(4, 14);
    for (let i = 0; i < count; i++) {
      const folder = r.int(0, 1);
      const file = path.join(folders[folder]!, `${i}.mkv`);
      // Some take several nights, one now and then most of a window
      const size = r.int(1, r.chance(0.2) ? 30 : 4) * SEG - r.int(0, SEG - 1);
      await fs.writeFile(
        file,
        Uint8Array.from({ length: size }, (_, k) => (k * 31 + i + seed) % 251),
      );
      await fs.utimes(file, 1_600_000_000, 1_600_000_000);
      upsertLibraryFile(db, { titleId: title, path: file, size });
      files.push({ path: file, folder, rotten: false, since: 0, worst: 0 });
    }

    let clock = new Date(2026, 0, 1);
    const told: Finding[] = [];
    const failed = new Set<string>();
    let s: ChecksumService;
    /** Each piece takes a while; some fail once, and now and then namarr is stopped in the middle. */
    const minutes = r.int(1, 6);
    let faults = true;
    const open: ChecksumOptions["open"] = async (file) => {
      const h = await fs.open(file, "r");
      return {
        stat: () => h.stat(),
        close: () => h.close(),
        read: async (buffer, offset, length, position) => {
          clock = new Date(clock.getTime() + minutes * 60_000);
          if (faults && !failed.has(file) && r.chance(0.02)) {
            failed.add(file);
            throw Object.assign(new Error("EIO once"), { code: "EIO" });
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
    for (let night = 0; night < NIGHTS; night++) {
      // The last nights are quiet ones, so that the end can be judged
      faults = night < NIGHTS - 4 * days - 8;
      failed.clear();
      missing = faults && r.chance(0.25) ? r.int(0, 1) : -1;
      if (missing >= 0) await fs.rename(folders[missing]!, `${folders[missing]}.off`);
      const begin = new Date(2026, 0, 1 + night, from, 0);
      clock = begin;
      const before = files.map(readAt);
      // A stopped one is started again within the same night
      for (let i = 0; i < 3; i++) {
        if (faults && r.chance(0.2)) s.stop();
        await s.tick();
        s = start();
      }
      if (missing >= 0) await fs.rename(`${folders[missing]}.off`, folders[missing]!);
      for (const [i, f] of files.entries()) {
        if (readAt(f) !== before[i]) f.since = 0;
        else if (f.folder !== missing) f.since++;
        f.worst = Math.max(f.worst, f.since);
      }
      // By day: something rots, namarr renames something
      if (faults && r.chance(0.15)) {
        const f = files[r.int(0, files.length - 1)]!;
        if (!f.rotten && getChecksum(db, f.path)?.value) {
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
        insertOperation(db, { action: "rename", fromPath: f.path, toPath: to, size, inode: ino, createdDirs: [] });
        removeLibraryFileByPath(db, f.path);
        upsertLibraryFile(db, { titleId: title, path: to, size });
        f.path = to;
      }
    }
    expect(listLibraryFiles(db, title)).toHaveLength(files.length);
    const name = (f: { path: string }) => path.relative(tmp, f.path).replace(/r+\.mkv$/, ".mkv");
    const rotten = files.filter((f) => f.rotten).map(name);
    return {
      seed,
      // A round, the nights it takes to come to a large file twice, and what was lost to faults
      starved: files.filter((f) => f.worst > 3 * days + 8).map((f) => `${name(f)}: ${f.worst} nights (round ${days})`),
      missed: files.filter((f) => f.rotten && getChecksum(db, f.path)?.state !== "damaged").map(name),
      falseAlarm: [
        ...files.filter((f) => !f.rotten && getChecksum(db, f.path)?.state).map(name),
        ...told.filter((t) => t.state !== "unstable" && !rotten.includes(name(t))).map((t) => `told ${name(t)} ${t.state}`),
      ],
      unread: files.filter((f) => !getChecksum(db, f.path)?.value).map(name),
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
      for (let seed = 1; seed <= SEEDS; seed++) {
        const { rotten: n, ...result } = await simulate(seed);
        rotten += n;
        if (result.starved.length || result.missed.length || result.falseAlarm.length || result.unread.length || result.untold.length)
          bad.push(result);
      }
      expect(bad).toEqual([]);
      // Otherwise the test says nothing
      expect(rotten).toBeGreaterThan(0);
    },
    Math.max(60_000, SEEDS * 5000),
  );
});
