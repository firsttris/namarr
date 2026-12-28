import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { type ChecksumOptions, executeOperation, type FileReader, partialOf, replaceFile } from "@namarr/core";
import {
  type ChecksumSettings,
  createJob,
  type Db,
  getChecksum,
  getSettings,
  insertItems,
  insertOperation,
  listOperations,
  markUndone,
  OPEN,
  openDatabase,
  pruneLibraryFolder,
  removeLibraryFileByPath,
  saveChecksum,
  setOperation,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";
import { roundPlan, windowAt } from "~/lib/night";
import { ChecksumService, type Finding, type Pause } from "~/server/checksums.server";
import { moveNoted, redoNoted, undoNoted } from "~/server/decided.server";
import { EventBus } from "~/server/events.server";
import { JobService } from "~/server/jobs.server";
import { LibraryService } from "~/server/library.server";
import { libraryHealth, spareFiles } from "~/server/library-health.server";
import { afterDamage } from "~/server/notify.server";
import { PlayLinks } from "~/server/play-links.server";

const SEG = 64 * 1024;
const MB = 1024 * 1024;
const log = { info: () => {}, warn: () => {}, error: () => {} };

let tmp: string;
let lib: string;
let db: Db;
let clock: Date;
let busy: Pause | undefined;
let told: Finding[][];
let titleId: number;

beforeEach(async () => {
  tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-check-")));
  lib = path.join(tmp, "movies");
  await fs.mkdir(lib);
  db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: lib, name: "movies", kind: "movies" }] });
  titleId = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "movie", title: "Film", rootFolder: lib }).id;
  clock = at(1, "02:00");
  busy = undefined;
  told = [];
  enable();
});
afterEach(() => fs.rm(tmp, { recursive: true, force: true }));

const at = (day: number, time: string) => {
  const [h, m] = time.split(":").map(Number);
  return new Date(2026, 2, day, h, m);
};
const enable = (more: Partial<ChecksumSettings> = {}) =>
  setSettings(db, { checksums: { enabled: true, from: "01:00", to: "06:00", days: 1, ...more } });

const service = (more: { open?: ChecksumOptions["open"]; segment?: number } = {}) =>
  new ChecksumService({
    db,
    bus: new EventBus(),
    log,
    busy: () => busy,
    notify: async (f) => void told.push(f),
    now: () => clock,
    segment: SEG,
    pollMs: 5,
    ...more,
  });

const film = (name = "Film (2020).mkv") => path.join(lib, name);
const bytes = (n: number, seed = 1) => Uint8Array.from({ length: n }, (_, i) => (i * 31 + seed) % 251);

async function add(name = "Film (2020).mkv", size = 3 * SEG, seed = 1) {
  const file = film(name);
  await fs.writeFile(file, bytes(size, seed));
  await fs.utimes(file, 1_600_000_000, 1_600_000_000);
  return upsertLibraryFile(db, { titleId, path: file, size });
}

/** Bit rot: one bit, same size, same modification time. */
async function flip(file: string, offset = 100) {
  const st = await fs.stat(file);
  const handle = await fs.open(file, "r+");
  const byte = new Uint8Array(1);
  await handle.read(byte, 0, 1, offset);
  byte[0] = byte[0]! ^ 1;
  await handle.write(byte, 0, 1, offset);
  await handle.close();
  await fs.utimes(file, st.atimeMs / 1000, st.mtimeMs / 1000);
}

/** One night, `day` being its date. */
async function night(s: ChecksumService, day: number) {
  clock = at(day, "02:00");
  await s.tick();
}

const sum = (file: string) => getChecksum(db, file)!;

/** A disk that fails, or a cable that flips a bit on the first `times` readings. */
function faulty(fail: (position: number) => "eio" | "flip" | undefined): ChecksumOptions["open"] {
  return async (file): Promise<FileReader> => {
    const handle = await fs.open(file, "r");
    return {
      stat: () => handle.stat(),
      close: () => handle.close(),
      read: async (buffer, offset, length, position) => {
        const what = fail(position);
        if (what === "eio") throw Object.assign(new Error("EIO: i/o error, read"), { code: "EIO" });
        const got = await handle.read(buffer, offset, length, position);
        if (what === "flip") buffer[offset] = buffer[offset]! ^ 1;
        return got;
      },
    };
  };
}

/** Real files, with something to do before each piece. */
const watched =
  (before: (file: string, position: number) => void | Promise<void>): ChecksumOptions["open"] =>
  async (file): Promise<FileReader> => {
    const h = await fs.open(file, "r");
    return {
      stat: () => h.stat(),
      close: () => h.close(),
      read: async (buffer, offset, length, position) => {
        await before(file, position);
        return h.read(buffer, offset, length, position);
      },
    };
  };

describe("Zeitfenster und Runde", () => {
  it("gilt auch über Mitternacht, gleiche Zeiten sind der ganze Tag", () => {
    const night = { from: "23:00", to: "04:00" };
    expect(windowAt(at(2, "03:59"), night)).toEqual({ start: at(1, "23:00"), open: true });
    expect(windowAt(at(2, "04:00"), night).open).toBe(false);
    expect(windowAt(at(2, "12:00"), { from: "00:00", to: "00:00" }).open).toBe(true);
  });

  it("sagt, wie viel je Nacht zu lesen ist, und wenn das Fenster zu kurz ist", () => {
    const window = { from: "01:00", to: "02:00" };
    expect(roundPlan(36e9, 10, window, 10e6)).toMatchObject({ perNight: 3.6e9, seconds: 360, realDays: undefined });
    expect(roundPlan(360e9, 1, window, 10e6).realDays).toBe(10);
    expect(roundPlan(360e9, 1, window).realDays).toBeUndefined();
  });
});

describe("Dateiprüfung in der Nacht", () => {
  it("ist aus, solange sie niemand einschaltet, und liest außerhalb des Fensters nichts", async () => {
    await add();
    setSettings(db, { checksums: undefined });
    await night(service(), 1);
    enable();
    clock = at(1, "12:00");
    await service().tick();
    expect(getChecksum(db, film())).toBeUndefined();
  });

  it("merkt sich in der ersten Nacht den Stand und meldet ein gekipptes Bit einmal, gesammelt", async () => {
    await add("a.mkv");
    await add("b.mkv", 3 * SEG, 2);
    const s = service();
    await night(s, 1);
    expect(sum(film("a.mkv"))).toMatchObject({ state: null, size: 3 * SEG, value: expect.stringMatching(/^[0-9a-f]{64}$/) });
    await flip(film("a.mkv"));
    await flip(film("b.mkv"), 2 * SEG);
    await night(s, 2);
    expect(sum(film("a.mkv")).state).toBe("damaged");
    expect(told).toEqual([
      [
        { path: film("a.mkv"), state: "damaged" },
        { path: film("b.mkv"), state: "damaged" },
      ],
    ]);
    // Nothing is touched, and the same damage is not told twice
    await night(s, 3);
    expect(told).toHaveLength(1);
    expect((await fs.readdir(lib)).sort()).toEqual(["a.mkv", "b.mkv"]);
  });

  it("verteilt die Bibliothek gleichmäßig auf die Nächte der Runde", async () => {
    for (let i = 0; i < 6; i++) await add(`${i}.mkv`, SEG, i);
    enable({ days: 3 });
    const s = service();
    const read = () => [0, 1, 2, 3, 4, 5].filter((i) => getChecksum(db, film(`${i}.mkv`))).length;
    for (const [day, expected] of [
      [1, 2],
      [2, 4],
      [3, 6],
    ] as const) {
      await night(s, day);
      // A second look in the same night reads nothing more
      await s.tick();
      expect(read()).toBe(expected);
    }
    expect(s.status().coverage).toMatchObject({ files: 6, covered: { files: 6 } });
  });

  it("lässt nach einer großen Datei die nächsten Nächte aus", async () => {
    await add("big.mkv", 8 * SEG);
    await add("small.mkv", SEG);
    enable({ days: 3 });
    const s = service();
    await night(s, 1);
    await night(s, 2);
    expect(getChecksum(db, film("small.mkv"))).toBeUndefined();
    await night(s, 3);
    await night(s, 4);
    expect(sum(film("small.mkv")).value).toBeTruthy();
  });

  it("eine von anderen geänderte Datei bekommt einen neuen Stand, ohne Alarm", async () => {
    await add();
    const s = service();
    await night(s, 1);
    const first = sum(film()).value;
    await fs.appendFile(film(), "new tags");
    await night(s, 2);
    expect(sum(film())).toMatchObject({ state: null, changedAt: at(2, "02:00") });
    expect(sum(film()).value).not.toBe(first);
    expect(told).toEqual([]);
  });

  it("aus der eigenen Sicherung zurückgeholt ist sie ohne Zutun wieder in Ordnung", async () => {
    await add();
    const backup = await fs.readFile(film());
    const s = service();
    await night(s, 1);
    await flip(film());
    await night(s, 2);
    expect(sum(film()).state).toBe("damaged");
    // Copied back without keeping the time, in a round that is not due for months
    enable({ days: 365 });
    await fs.writeFile(film(), backup);
    await night(s, 3);
    expect(sum(film())).toMatchObject({ state: null, found: null });
  });

  it("stimmt die zweite Lesung wieder, ist es eine wackelige Lesung und kein Schaden", async () => {
    await add();
    await night(service(), 1);
    let flips = 1;
    await night(service({ open: faulty((p) => (p === 0 && flips-- > 0 ? "flip" : undefined)) }), 2);
    expect(sum(film()).state).toBe("unstable");
    expect(told).toEqual([[{ path: film(), state: "unstable" }]]);
    await night(service(), 3);
    expect(sum(film()).state).toBeNull();
  });

  it("ein Lesefehler heißt: nicht lesbar", async () => {
    await add();
    const s = service();
    await night(s, 1);
    const value = sum(film()).value;
    await night(service({ open: faulty(() => "eio") }), 2);
    expect(sum(film())).toMatchObject({ state: "unreadable", value });
    expect(told).toEqual([[{ path: film(), state: "unreadable" }]]);
  });

  it("ein abgezogenes Laufwerk oder eine fehlende Datei gibt kein Urteil", async () => {
    await add();
    await night(service(), 1);
    const before = sum(film());
    // The read fails because the folder is gone under it
    let pulled = false;
    const gone = faulty(() => (pulled ? "eio" : undefined));
    await night(
      service({
        open: async (f) => {
          const reader = await gone!(f);
          pulled = true;
          await fs.rename(lib, `${lib}.away`);
          return reader;
        },
      }),
      2,
    );
    expect(sum(film())).toMatchObject({ state: null, value: before.value });
    await night(service(), 3);
    expect(sum(film())).toMatchObject({ state: null, value: before.value, checkedAt: before.checkedAt });
    expect(told).toEqual([]);
  });

  it("eine Datei, die beim Lesen umbenannt wird, hinterlässt nichts unter dem alten Namen", async () => {
    await add();
    let renamed = false;
    await night(
      service({
        open: async (f) => {
          const handle = await fs.open(f, "r");
          return {
            stat: () => handle.stat(),
            close: () => handle.close(),
            read: async (...args) => {
              if (!renamed) await fs.rename(f, `${f}.x`);
              renamed = true;
              return handle.read(...args);
            },
          };
        },
      }),
      1,
    );
    expect(sum(film()).value).toBeNull();
    expect(sum(film()).state).toBeNull();
  });

  it("wartet, solange namarr an Dateien arbeitet oder ein Video läuft", async () => {
    await add();
    busy = "job";
    const s = service();
    clock = at(1, "02:00");
    const run = s.tick();
    await Bun.sleep(30);
    expect(s.live.paused).toBe("job");
    expect(getChecksum(db, film())).toBeUndefined();
    busy = undefined;
    s.playing();
    await Bun.sleep(30);
    expect(s.live.paused).toBe("video");
    s.stop();
    await run;
    expect(getChecksum(db, film())).toBeUndefined();
  });

  it("wartet, solange ein externer Player über seinen Link liest", async () => {
    const row = await add();
    const s = service();
    const links = new PlayLinks(Date.now, () => s.playing());
    const url = (await links.create(row, [lib]))!;
    const res = await links.serve(new Request(`http://nas${url}`), () => row, [lib]);
    await res.arrayBuffer();
    const run = s.tick();
    await Bun.sleep(30);
    expect(s.live.paused).toBe("video");
    s.stop();
    await run;
    expect(getChecksum(db, film())).toBeUndefined();
  });

  it("liest nach einem Neustart beim letzten ganzen Abschnitt weiter", async () => {
    await add("big.mkv", 4 * 1024 * 1024);
    let s: ChecksumService;
    s = service({
      open: faulty((position) => {
        if (position >= 2 * 1024 * 1024) s.stop();
        return undefined;
      }),
    });
    await night(s, 1);
    expect(sum(film("big.mkv"))).toMatchObject({ value: null, partial: { digests: expect.any(Array) } });
    const kept = sum(film("big.mkv")).partial!.digests.length;
    expect(kept).toBeGreaterThan(0);
    const positions: number[] = [];
    await night(service({ open: faulty((p) => void positions.push(p)) }), 1);
    expect(positions[0]).toBe(kept * SEG);
    expect(sum(film("big.mkv")).value).toBeTruthy();
  });

  it("hält das eingestellte Tempo ein", async () => {
    await add("a.mkv", 3 * 1024 * 1024);
    enable({ mbPerSec: 20 });
    const started = performance.now();
    await night(service(), 1);
    expect(performance.now() - started).toBeGreaterThan(140);
  });
});

describe("Jetzt prüfen und „ist in Ordnung“", () => {
  it("prüft einen Titel auch am Tag und bei ausgeschalteter Prüfung, ohne Benachrichtigung", async () => {
    await add();
    setSettings(db, { checksums: undefined });
    clock = at(1, "14:00");
    const s = service();
    await s.checkTitle(titleId);
    await flip(film());
    await s.checkTitle(titleId);
    expect(sum(film()).state).toBe("damaged");
    expect(told).toEqual([]);
  });

  it("übernimmt den jetzigen Inhalt als neuen Stand", async () => {
    const row = await add();
    const s = service();
    await s.checkTitle(titleId);
    await flip(film());
    await s.checkTitle(titleId);
    const found = sum(film()).found!.value;
    await s.accept(row.id);
    expect(sum(film())).toMatchObject({ state: null, value: found });
    await s.checkTitle(titleId);
    expect(sum(film()).state).toBeNull();
  });

  it("die Mediathek zeigt Schaden beim Titel und bei der Datei", async () => {
    await add();
    const s = service();
    await s.checkTitle(titleId);
    await flip(film());
    await s.checkTitle(titleId);
    const library = new LibraryService({ db, bus: new EventBus(), jobs: undefined as never, provider: () => undefined, log });
    expect(library.listOverview()[0]!.health.damaged).toBe(1);
    expect(library.getTitleDetail(titleId)!.files[0]!.check).toMatchObject({ state: "damaged", checkedAt: expect.any(Number) });
  });

  it("benachrichtigt in der Titelsprache, mit Namen und Link", async () => {
    let body = "";
    const settings = { ...getSettings(db), publicUrl: "https://nas/namarr", notifications: [{ kind: "ntfy", url: "https://ntfy.sh/x" }] };
    await afterDamage(
      settings as never,
      [{ path: "/m/Film.mkv", state: "damaged" }],
      () => {},
      async (_, init) => {
        body = String(init.body);
        return new Response();
      },
    );
    expect(body).toContain("Film.mkv: vermutlich beschädigt");
    expect(body).toContain("https://nas/namarr/library?health=damaged");
  });

  it("eine beschädigte Datei zählt als defekt und ersetzt keine heile Kopie", async () => {
    const good = await add("good.mkv", SEG);
    const bad = await add("bad.mkv", 2 * SEG);
    const broken = new Set([bad.path]);
    const title = { id: titleId, kind: "movie", runtime: null } as never;
    expect(libraryHealth(title, [good, bad], new Set(), [], broken).damaged).toBe(1);
    expect([...spareFiles([good, bad], new Map(), broken)]).toEqual([bad]);
  });
});

describe("Die Prüfsumme geht mit der Datei", () => {
  let jobs: JobService;
  beforeEach(() => {
    jobs = new JobService({ db, bus: new EventBus(), provider: () => new DemoProvider(), log });
  });

  async function taken() {
    await add();
    await service().checkTitle(titleId);
    return sum(film()).value!;
  }
  const move = (from: string, to: string, more: Partial<Parameters<typeof insertOperation>[1]> = {}) =>
    insertOperation(db, { action: "move", fromPath: from, toPath: to, size: 3 * SEG, inode: 1, createdDirs: [], ...more });

  it("beim Umbenennen und beim Rückgängigmachen", async () => {
    const value = await taken();
    const to = film("Renamed (2020).mkv");
    await fs.rename(film(), to);
    const op = move(film(), to, { inode: (await fs.stat(to)).ino });
    expect(getChecksum(db, film())).toBeUndefined();
    expect(sum(to).value).toBe(value);
    await jobs.undo({ operationIds: [op.id] });
    expect(sum(film()).value).toBe(value);
    expect(getChecksum(db, to)).toBeUndefined();
  });

  it("bei zwei Namen, die getauscht werden", async () => {
    const one = await taken();
    await add("other.mkv", 3 * SEG, 9);
    await service().checkTitle(titleId);
    const two = sum(film("other.mkv")).value;
    const [a, b, parked] = [film(), film("other.mkv"), film("namarr-swap-1.mkv")];
    for (const [from, to] of [
      [a, parked],
      [b, a],
      [parked, b],
    ] as const) {
      await fs.rename(from, to);
      move(from, to);
    }
    expect([sum(a).value, sum(b).value]).toEqual([two, one]);
  });

  it("bei einem vorgemerkten Umbenennen erst, wenn es geschehen ist, auch rückwärts", async () => {
    const value = await taken();
    const to = film("Noted.mkv");
    const result = await moveNoted(db, { jobId: null as never, itemId: null as never }, { from: film(), to, action: "move" });
    expect(result.status).toBe("done");
    expect(sum(to).value).toBe(value);
    const op = listOperations(db)[0]!;
    await undoNoted(db, { ...op, jobId: 0 });
    expect(sum(film()).value).toBe(value);
  });

  it("beim Ersetzen: die alte bleibt bei der Sicherung und kommt mit ihr zurück", async () => {
    const old = await taken();
    const incoming = path.join(tmp, "new.mkv");
    await fs.writeFile(incoming, bytes(SEG, 7));
    const backup = `${film()}.namarr-bak-1`;
    await fs.rename(film(), backup);
    await fs.rename(incoming, film());
    const op = move(incoming, film(), { backupPath: backup, size: SEG, inode: (await fs.stat(film())).ino });
    expect(sum(backup).value).toBe(old);
    expect(getChecksum(db, film())).toBeUndefined();
    await jobs.undo({ operationIds: [op.id] });
    expect(sum(film()).value).toBe(old);
    expect(getChecksum(db, backup)).toBeUndefined();
  });

  it("entfernte Tonspuren: neuer Stand ohne Alarm, rückgängig gilt wieder der alte", async () => {
    const old = await taken();
    await fs.writeFile(partialOf(film()), "the smaller version");
    const record = await replaceFile(film(), partialOf(film()));
    const { from, to, backup, mtime, ...rest } = record;
    const op = insertOperation(db, { ...rest, fromPath: from, toPath: to, backupPath: backup, mtime: Math.floor(mtime!) });
    expect(getChecksum(db, film())).toBeUndefined();
    expect(sum(backup!).value).toBe(old);
    await service().checkTitle(titleId);
    expect(sum(film()).state).toBeNull();
    await jobs.undo({ operationIds: [op.id] });
    expect(sum(film()).value).toBe(old);
  });

  it("eine Kopie wird mit dem Original verglichen", async () => {
    const value = await taken();
    const to = film("copy.mkv");
    await fs.copyFile(film(), to);
    // As namarr copies: with the time of the original
    await fs.utimes(to, 1_600_000_000, 1_600_000_000);
    upsertLibraryFile(db, { titleId, path: to, size: 3 * SEG });
    insertOperation(db, { action: "copy", fromPath: film(), toPath: to, size: 3 * SEG, inode: 1, createdDirs: [] });
    expect(sum(to).value).toBe(value);
    await flip(to);
    await service().checkTitle(titleId);
    expect(sum(to).state).toBe("damaged");
    expect(sum(film()).state).toBeNull();
  });

  it("der Stand der Prüfung steht nicht in den Einstellungen", async () => {
    await add();
    await night(service(), 1);
    expect(Object.keys(getSettings(db))).not.toContain("checksumRun");
  });
});

describe("Reihenfolge der Nächte", () => {
  it.each([4, 6])("eine beschädigte Datei, die %i Stunden Lesen braucht, bekommt im Fenster von fünf ein Urteil", async (hours) => {
    await add("big.mkv", hours * MB);
    await add("small.mkv", SEG, 7);
    await night(service({ segment: MB }), 1);
    expect(sum(film("small.mkv")).value).toBeTruthy();
    await flip(film("big.mkv"));
    // Each piece of 1 MiB takes an hour
    const slow = watched((file) => {
      if (file.endsWith("big.mkv")) clock = new Date(clock.getTime() + 3_600_000);
    });
    const s = service({ open: slow, segment: MB });
    for (let day = 2; day < 22; day++) {
      clock = at(day, "01:00");
      await s.tick();
    }
    expect.soft(sum(film("big.mkv")).state, "nach 20 Nächten").toBe("damaged");
    expect.soft(sum(film("small.mkv")).readAt!.getTime(), "die andere wurde wieder gelesen").toBeGreaterThan(at(2, "00:00").getTime());
  });

  it("eine große Datei auf einem Laufwerk ohne feste Inodes (sshfs, rclone) wird trotzdem fertig", async () => {
    await add("big.mkv", 6 * MB);
    await add("small.mkv", SEG, 7);
    const s = service({
      segment: MB,
      open: watched((file) => {
        if (file.endsWith("big.mkv")) clock = new Date(clock.getTime() + 3_600_000);
      }),
    });
    for (let day = 1; day < 21; day++) {
      clock = at(day, "01:00");
      await s.tick();
      // Same content, size and time under a new inode
      await fs.copyFile(film("big.mkv"), film("big.tmp"));
      await fs.utimes(film("big.tmp"), 1_600_000_000, 1_600_000_000);
      await fs.rename(film("big.tmp"), film("big.mkv"));
    }
    expect.soft(getChecksum(db, film("big.mkv"))?.value ?? null, "nach 20 Nächten").not.toBeNull();
    expect.soft(getChecksum(db, film("small.mkv"))?.value ?? null, "die andere").not.toBeNull();
  });

  it("fehlt das Laufwerk ab und zu eine Nacht, kommt trotzdem jede Datei an die Reihe", async () => {
    for (let i = 0; i < 6; i++) await add(`${i}.mkv`, SEG, i);
    await night(service(), 1);
    await flip(film("5.mkv"));
    // Two files a night: a round is three nights. Every third night the drive is off
    enable({ days: 3 });
    const s = service();
    for (let day = 2; day < 26; day++) {
      const off = day % 3 === 2;
      if (off) await fs.rename(lib, `${lib}.off`);
      await night(s, day);
      if (off) await fs.rename(`${lib}.off`, lib);
    }
    expect(sum(film("5.mkv")).state).toBe("damaged");
  });

  it("eine Datei, in die ständig geschrieben wird, hält die anderen nicht auf", async () => {
    await add("a.mkv", SEG, 1);
    await add("b.mkv", SEG, 2);
    await add("recording.mkv", 4 * SEG, 3);
    const s = service({ open: watched((file) => (file.endsWith("recording.mkv") ? fs.appendFile(file, "x") : undefined)) });
    await night(s, 1);
    await flip(film("a.mkv"));
    enable({ days: 2 });
    for (let day = 2; day < 22; day++) await night(s, day);
    expect(sum(film("a.mkv")).state).toBe("damaged");
  });

  it("ein Laufwerk mit lauter Lesefehlern wird nicht in einer Nacht ganz durchprobiert", async () => {
    for (let i = 0; i < 30; i++) await add(`${i}.mkv`, SEG, i);
    enable({ days: 30 });
    const s = service({
      open: watched(() => {
        throw Object.assign(new Error("EIO"), { code: "EIO" });
      }),
    });
    await night(s, 1);
    expect(s.status().run!.files).toBeLessThan(10);
  });
});

describe("Verdikte", () => {
  it("ein einzelner Lesefehler, der sich nicht wiederholt, heißt nicht „nicht lesbar“", async () => {
    await add("a.mkv");
    await night(service(), 1);
    let once = true;
    const s = service({
      open: watched(() => {
        if (once) {
          once = false;
          throw Object.assign(new Error("EIO: soft mount timed out"), { code: "EIO" });
        }
      }),
    });
    await night(s, 2);
    expect(sum(film("a.mkv")).state).not.toBe("unreadable");
  });

  it("eine nicht lesbare Datei, die aus der Sicherung zurück ist, wird in der nächsten Nacht zuerst gelesen", async () => {
    await add("a.mkv");
    await add("b.mkv", SEG, 3);
    await night(service(), 1);
    await night(
      service({
        open: watched((f) => {
          if (f.endsWith("a.mkv")) throw Object.assign(new Error("EIO"), { code: "EIO" });
        }),
      }),
      2,
    );
    expect(sum(film("a.mkv")).state).toBe("unreadable");
    enable({ days: 365 });
    const backup = await fs.readFile(film("a.mkv"));
    await fs.rm(film("a.mkv"));
    await fs.writeFile(film("a.mkv"), backup);
    for (let day = 3; day < 9; day++) await night(service(), day);
    expect(sum(film("a.mkv")).state).toBeNull();
  });

  it("eine Kopie, die auf dem Weg beschädigt wurde, gilt nicht als von außen geändert", async () => {
    await add("a.mkv");
    // What a file system with nanoseconds holds
    await fs.utimes(film("a.mkv"), 1_600_000_000.1237, 1_600_000_000.1237);
    await service().checkTitle(titleId);
    const result = await executeOperation({ from: film("a.mkv"), to: film("copy.mkv"), action: "copy" });
    if (result.status !== "done") throw new Error("copy");
    const { from, to, inode, size } = result.record;
    insertOperation(db, { action: "copy", fromPath: from, toPath: to, inode, size, createdDirs: [] });
    upsertLibraryFile(db, { titleId, path: to, size });
    await flip(to);
    await service().checkTitle(titleId);
    expect(sum(to).state).toBe("damaged");
  });

  it("eine Uhr, die einmal weit vorging, nimmt keine Datei auf Jahre aus der Prüfung", async () => {
    await add("a.mkv");
    clock = new Date(2036, 1, 1, 2, 0);
    await service().tick();
    await flip(film("a.mkv"));
    for (let day = 1; day < 5; day++) await night(service(), day);
    expect(sum(film("a.mkv")).state).toBe("damaged");
  });
});

describe("Die Prüfsumme geht mit der Datei", () => {
  it("geht wieder mit, wenn ein Rückgängig seinerseits zurückgenommen wird", async () => {
    await add("a.mkv");
    await service().checkTitle(titleId);
    const { value } = sum(film("a.mkv"));
    const to = film("b.mkv");
    const job = createJob(db, { kind: "manual", sourcePaths: [film("a.mkv")], config: { action: "move" } } as never);
    const [item] = insertItems(db, [{ jobId: job.id, sourcePath: film("a.mkv") } as never]);
    await moveNoted(db, { jobId: job.id, itemId: item!.id }, { from: film("a.mkv"), to, action: "move" });
    expect(sum(to).value).toBe(value);
    const op = listOperations(db)[0]!;
    await undoNoted(db, op);
    expect(sum(film("a.mkv")).value).toBe(value);
    await redoNoted(db, op);
    expect(await fs.readdir(lib)).toEqual(["b.mkv"]);
    expect(getChecksum(db, to)?.value).toBe(value);
  });

  it("eine nie gelesene Kopie zählt nicht als gelesen", async () => {
    await add("a.mkv");
    const s = service();
    await s.checkTitle(titleId);
    await fs.copyFile(film("a.mkv"), film("copy.mkv"));
    upsertLibraryFile(db, { titleId, path: film("copy.mkv"), size: SEG });
    insertOperation(db, { action: "copy", fromPath: film("a.mkv"), toPath: film("copy.mkv"), size: SEG, inode: 1, createdDirs: [] });
    expect(s.status().coverage.covered.files).toBe(1);
  });
});

describe("Benachrichtigung", () => {
  it("nennt auch eine Datei, die nach dem Fund in derselben Nacht umbenannt wurde", async () => {
    await add("a.mkv");
    await add("b.mkv", SEG, 2);
    await night(service(), 1);
    await flip(film("a.mkv"));
    const s = service({
      open: watched(async (file) => {
        if (!file.endsWith("b.mkv") || !(await fs.stat(film("a.mkv")).catch(() => undefined))) return;
        await fs.rename(film("a.mkv"), film("renamed.mkv"));
        insertOperation(db, {
          action: "rename",
          fromPath: film("a.mkv"),
          toPath: film("renamed.mkv"),
          size: SEG,
          inode: 1,
          createdDirs: [],
        });
        upsertLibraryFile(db, { titleId, path: film("renamed.mkv"), size: SEG });
      }),
    });
    await night(s, 2);
    expect(sum(film("renamed.mkv")).state).toBe("damaged");
    expect(told.flat()).toEqual([{ path: film("renamed.mkv"), state: "damaged" }]);
  });
});

describe("Zeitfenster", () => {
  it("endet auch am Tag der Umstellung auf Sommerzeit um sechs", () => {
    const was = process.env.TZ;
    process.env.TZ = "Europe/Berlin";
    try {
      const window = { from: "01:00", to: "06:00" };
      expect(new Date(2026, 2, 29, 6, 30).getTimezoneOffset()).toBe(-120);
      expect.soft(windowAt(new Date(2026, 2, 29, 6, 30), window).open).toBe(false);
      expect.soft(windowAt(new Date(2026, 9, 25, 5, 30), window).open).toBe(true);
    } finally {
      process.env.TZ = was;
    }
  });
});

describe("Große Mediathek", () => {
  it("40.000 Dateien: Stand und nächste Datei halten den Server nicht spürbar auf", () => {
    db.transaction(() => {
      for (let i = 0; i < 40_000; i++) {
        const file = film(`${"Serie mit langem Namen/Staffel 01/"}${i}.mkv`);
        upsertLibraryFile(db, { titleId, path: file, size: 1e9 });
        saveChecksum(db, file, { value: "a".repeat(64), checkedAt: clock, readAt: new Date(clock.getTime() - i * 1000) });
      }
    });
    const s = service();
    s.status();
    const times = [1, 2, 3, 4, 5].map(() => {
      const t = performance.now();
      s.status();
      return performance.now() - t;
    });
    expect(Math.min(...times)).toBeLessThan(50);
  }, 120_000);

  it.each([
    ["ein fehlendes Laufwerk", false],
    ["ein fehlender Unterordner, etwa eine zweite Platte darin", true],
  ])(
    "%s mit 40.000 Dateien beschäftigt den Server keine Minuten",
    async (_, nested) => {
      db.transaction(() => {
        for (let i = 0; i < 40_000; i++) upsertLibraryFile(db, { titleId, path: film(`gone/${i}.mkv`), size: 1e9 });
      });
      if (nested) await add("here.mkv");
      const s = service();
      const started = performance.now();
      await s.tick();
      expect(performance.now() - started).toBeLessThan(30_000);
      // None of the missing ones counts as read or even tried
      expect(s.status().run!.files).toBe(nested ? 1 : 0);
      expect(getChecksum(db, film("gone/1.mkv"))).toBeUndefined();
    },
    300_000,
  );
});

describe("Was eine Nacht sonst noch tut", () => {
  const broken = () =>
    watched(() => {
      throw Object.assign(new Error("EIO"), { code: "EIO" });
    });

  it("gibt einen Ordner nach drei Lesefehlern in Folge auf und sagt es einmal", async () => {
    for (let i = 0; i < 6; i++) await add(`${i}.mkv`, SEG, i);
    enable({ days: 1 });
    const stopped: string[][] = [];
    const s = new ChecksumService({
      db,
      bus: new EventBus(),
      log,
      busy: () => undefined,
      notify: async (_, folders) => void stopped.push(folders),
      now: () => clock,
      segment: SEG,
      pollMs: 0,
      open: broken(),
    });
    await night(s, 1);
    await s.tick();
    expect(s.status().run).toMatchObject({ files: 3, stopped: [lib] });
    expect(stopped).toEqual([[lib]]);
  });

  it("meldet in der nächsten Nacht noch einmal, was nicht gesendet werden konnte", async () => {
    await add();
    await night(service(), 1);
    await flip(film());
    let works = false;
    const sent: Finding[][] = [];
    const s = new ChecksumService({
      db,
      bus: new EventBus(),
      log,
      busy: () => undefined,
      notify: async (f) => {
        sent.push(f);
        return works;
      },
      now: () => clock,
      segment: SEG,
    });
    await night(s, 2);
    await s.tick();
    expect(sent).toHaveLength(1);
    works = true;
    await night(s, 3);
    await night(s, 4);
    expect(sent).toHaveLength(2);
  });

  it("schließt die Datei, wenn es länger warten muss, und macht danach weiter", async () => {
    await add("big.mkv", 3 * SEG);
    let closed = 0;
    let waits: Pause | undefined;
    const s = new ChecksumService({
      db,
      bus: new EventBus(),
      log,
      busy: () => waits,
      notify: async () => {},
      now: () => clock,
      segment: SEG,
      pollMs: 2,
      holdMs: 10,
      open: async (file) => {
        const reader = await watched(() => {
          if (!closed) waits = "job";
        })!(file);
        return {
          ...reader,
          close: () => {
            closed++;
            return reader.close();
          },
        };
      },
    });
    const run = s.tick();
    await Bun.sleep(80);
    expect(closed).toBe(1);
    waits = undefined;
    await run;
    expect(sum(film("big.mkv")).value).toBeTruthy();
  });

  it("räumt Zeilen weg, deren Datei seit Monaten fort ist, aber nicht, solange ihr Laufwerk fehlt", async () => {
    await add();
    const gone = film("gone.mkv");
    const away = path.join(tmp, "away/x.mkv");
    for (const file of [gone, away]) saveChecksum(db, file, { value: "a".repeat(64), readAt: new Date(2025, 0, 1) });
    setSettings(db, {
      folders: [
        { path: lib, name: "movies", kind: "movies" },
        { path: path.join(tmp, "away"), name: "away", kind: "movies" },
      ],
    });
    await night(service(), 1);
    // Only now has it been noticed to be gone
    expect(getChecksum(db, gone)).toBeDefined();
    await night(service(), 100);
    expect(getChecksum(db, gone)).toBeUndefined();
    expect(getChecksum(db, away)).toBeDefined();
  });

  it("sagt, wenn „Ist in Ordnung“ die Datei nicht erreicht", async () => {
    const row = await add();
    const s = service();
    await s.checkTitle(titleId);
    await flip(film());
    await s.checkTitle(titleId);
    await fs.rm(film());
    await expect(s.accept(row.id)).rejects.toThrow("checksum_error_unreachable");
    expect(sum(film()).state).toBe("damaged");
  });
});

/** Each MiB of a file whose name begins with `big` takes an hour. */
const hourly = () =>
  watched((file) => {
    if (path.basename(file).startsWith("big")) clock = new Date(clock.getTime() + 3_600_000);
  });

describe("Zweite Prüfung: Reihenfolge", () => {
  it("eine beschädigte Datei über mehrere Fenster bekommt ihr Urteil in einer Runde", async () => {
    // 90 days, 94 MiB: a good MiB a night. The window holds two hours, the big file takes four, twice
    enable({ to: "03:00" });
    await add("big.mkv", 4 * MB);
    for (let i = 0; i < 90; i++) await add(`${i}.mkv`, MB, i + 2);
    await service({ segment: MB }).checkTitle(titleId);
    await flip(film("big.mkv"));
    enable({ to: "03:00", days: 90 });
    const s = service({ segment: MB, open: hourly() });
    let verdict = 0;
    let begun = 0;
    for (let n = 1; n <= 400 && !verdict; n++) {
      clock = new Date(2026, 2, 1 + n, 1, 0);
      await s.tick();
      if (!begun && sum(film("big.mkv")).partial) begun = n;
      if (sum(film("big.mkv")).state === "damaged") verdict = n;
    }
    expect(begun).toBeGreaterThan(0);
    // Four windows of reading, the round is 90 nights
    expect(verdict || Number.POSITIVE_INFINITY, `begonnen in Nacht ${begun}`).toBeLessThanOrEqual(begun + 90);
  }, 120_000);

  it("eine Datei, die länger als ein Fenster braucht und sich jeden Tag ändert, hält die anderen nicht auf", async () => {
    enable({ to: "03:00" });
    await add("big.mkv", 6 * MB);
    await add("small.mkv", SEG, 7);
    const s = service({ segment: MB, open: hourly() });
    for (let n = 1; n <= 60; n++) {
      clock = new Date(2026, 2, n, 1, 0);
      await s.tick();
      // By day somebody writes to it
      await fs.utimes(film("big.mkv"), 1_600_000_000 + n * 86_400, 1_600_000_000 + n * 86_400);
    }
    expect(getChecksum(db, film("small.mkv"))?.value ?? null, "nach 60 Nächten").not.toBeNull();
  });
});

describe("Zweite Prüfung: Filme in eigenen Ordnern", () => {
  const inFolders = async (n: number) => {
    for (let i = 0; i < n; i++) {
      await fs.mkdir(film(`Film ${i}`));
      await add(`Film ${i}/film.mkv`, SEG, i);
    }
  };

  it("auch dann bleibt ein Laufwerk nach drei Lesefehlern in Folge in Ruhe", async () => {
    await inFolders(8);
    const s = service({ open: faulty(() => "eio") });
    await night(s, 1);
    expect(s.status().run).toMatchObject({ files: 3, stopped: [lib] });
  });

  it("ein Ordner, in den namarr nicht sehen darf, macht die Nacht nicht endlos", async () => {
    await inFolders(3);
    // Like EACCES, which root never gets: the path cannot be looked up, and it is not ENOENT
    await fs.rm(film("Film 0"), { recursive: true });
    await fs.symlink(film("Film 0"), film("Film 0"));
    let tries = 0;
    const s = new ChecksumService({
      db,
      bus: new EventBus(),
      log: { info: () => {}, warn: () => void tries++ },
      busy: () => undefined,
      notify: async () => {},
      now: () => clock,
      segment: SEG,
      pollMs: 0,
    });
    const run = s.tick();
    await Promise.race([run, Bun.sleep(1500)]);
    const endless = s.live.running;
    s.stop();
    await run;
    expect.soft(endless).toBe(false);
    expect.soft(tries).toBeLessThan(5);
    expect(getChecksum(db, film("Film 1/film.mkv"))?.value ?? null).not.toBeNull();
  });

  it("die Zeile eines gelöschten Films geht Monate nach seinem Verschwinden, auch wenn sein Ordner mit ihm ging", async () => {
    await inFolders(2);
    await service().checkTitle(titleId);
    await fs.rm(film("Film 0"), { recursive: true });
    removeLibraryFileByPath(db, film("Film 0/film.mkv"));
    // The next night notices that it left, however long ago it was read
    clock = new Date(2026, 6, 1, 2, 0);
    await service().tick();
    expect(getChecksum(db, film("Film 0/film.mkv"))).toBeDefined();
    clock = new Date(2026, 9, 1, 2, 0);
    await service().tick();
    expect(getChecksum(db, film("Film 0/film.mkv"))).toBeUndefined();
  });
});

describe("Zweite Prüfung: Urteil und Nachricht", () => {
  it("ein vorübergehender Lesefehler macht aus einer sicher beschädigten Datei keine wackelige", async () => {
    await add();
    await night(service(), 1);
    await flip(film());
    await night(service(), 2);
    expect(sum(film()).state).toBe("damaged");
    let once = true;
    const hiccup = faulty(() => {
      if (!once) return undefined;
      once = false;
      return "eio";
    });
    // The same wrong content as before, after one hiccup
    await night(service({ open: hiccup }), 3);
    expect.soft(sum(film()).state).toBe("damaged");
    await night(service(), 4);
    expect(told.flat().filter((f) => f.state === "damaged")).toHaveLength(1);
  });

  it("eine Datei, die während des Sendens umbenannt wird, wird nicht noch einmal gemeldet", async () => {
    await add("a.mkv");
    await night(service(), 1);
    await flip(film("a.mkv"));
    const sent: Finding[][] = [];
    const s = new ChecksumService({
      db,
      bus: new EventBus(),
      log,
      busy: () => undefined,
      notify: async (f) => {
        sent.push(f);
        if (sent.length > 1) return true;
        const { size, ino } = await fs.stat(film("a.mkv"));
        await fs.rename(film("a.mkv"), film("b.mkv"));
        insertOperation(db, { action: "rename", fromPath: film("a.mkv"), toPath: film("b.mkv"), size, inode: ino, createdDirs: [] });
        upsertLibraryFile(db, { titleId, path: film("b.mkv"), size });
        removeLibraryFileByPath(db, film("a.mkv"));
        return true;
      },
      now: () => clock,
      segment: SEG,
      pollMs: 0,
    });
    for (let day = 2; day < 6; day++) await night(s, day);
    expect(sent.map((f) => f.map((x) => path.basename(x.path)))).toEqual([["a.mkv"]]);
  });
});

describe("Zweite Prüfung: Aufräumen und Pause", () => {
  it("eine zweite Platte in einem Unterordner, die eine Nacht fehlt, kostet nicht ihre Prüfsummen", async () => {
    await add("here.mkv");
    await fs.mkdir(film("disk2"));
    const file = film("disk2/a.mkv");
    await add("disk2/a.mkv", SEG, 3);
    enable({ days: 365 });
    await service().checkTitle(titleId);
    // In a round of a year, 120 days without a turn are nothing special
    const later = (n: number) => new Date(2026, 6, n, 2, 0);
    await fs.rename(film("disk2"), path.join(tmp, "off"));
    // The mount point stays, empty; the library is scanned again
    await fs.mkdir(film("disk2"));
    pruneLibraryFolder(db, lib, new Set([film("here.mkv")]));
    clock = later(1);
    const s = service();
    await s.tick();
    await fs.rmdir(film("disk2"));
    await fs.rename(path.join(tmp, "off"), film("disk2"));
    upsertLibraryFile(db, { titleId, path: file, size: SEG });
    await flip(file);
    await s.checkTitle(titleId);
    expect(getChecksum(db, file)?.state ?? null).toBe("damaged");
  });

  it("die Pause nach dem Abspielen misst eine Uhr, die niemand verstellt", async () => {
    await add();
    const s = service();
    const real = Date.now();
    const wall = vi.spyOn(Date, "now").mockReturnValue(real + 365 * 86_400_000);
    s.playing();
    wall.mockRestore();
    // 100 s later by the monotonic clock
    const later = performance.now() + 100_000;
    const spy = vi.spyOn(performance, "now").mockReturnValue(later);
    onTestFinished(() => spy.mockRestore());
    const run = s.tick();
    await Promise.race([run, Bun.sleep(1500)]);
    const { paused } = s.live;
    s.stop();
    await run;
    expect(paused).toBeUndefined();
  });
});

describe("Zweite Prüfung: was sonst halten muss", () => {
  it("eine begonnene Datei geht vor, auch wenn die Nacht nichts Neues mehr anfangen dürfte", async () => {
    enable({ to: "03:00", days: 90 });
    await add("big.mkv", 4 * MB);
    const s = service({ segment: MB, open: hourly() });
    clock = at(1, "01:00");
    await s.tick();
    const begun = sum(film("big.mkv")).partial!.digests.length;
    // One MiB read, far more than a ninetieth: the night owes. A file that was never read is added
    await add("new.mkv", MB, 9);
    clock = at(2, "01:00");
    await s.tick();
    expect(sum(film("big.mkv")).partial!.digests.length).toBeGreaterThan(begun);
    expect(getChecksum(db, film("new.mkv"))).toBeUndefined();
  });

  it("ein Ordner, den es nicht gibt und auch nicht nicht gibt, wird ausgelassen", async () => {
    // A library folder that is a link to itself: every look at a file fails, and not with ENOENT
    const loop = path.join(tmp, "loop");
    await fs.symlink(loop, loop);
    setSettings(db, { folders: [{ path: loop, name: "loop", kind: "movies" }] });
    upsertLibraryFile(db, { titleId, path: path.join(loop, "Film/a.mkv"), size: SEG });
    const s = service();
    const run = s.tick();
    await Promise.race([run, Bun.sleep(1500)]);
    const endless = s.live.running;
    s.stop();
    await run;
    expect(endless).toBe(false);
    expect(getChecksum(db, path.join(loop, "Film/a.mkv"))).toBeUndefined();
  });

  it("verschwindet der Ordner beim Lesen, zählt die Datei nicht als versucht", async () => {
    await add();
    let pulled = false;
    const reader = watched(async () => {
      if (pulled) return;
      pulled = true;
      await fs.rename(lib, `${lib}.off`);
      throw Object.assign(new Error("ESTALE"), { code: "ESTALE" });
    });
    await night(service({ open: reader }), 1);
    expect(getChecksum(db, film())).toBeUndefined();
  });

  it("was nicht zu lesen war, zählt mit seiner Größe gegen die Nacht", async () => {
    for (let i = 0; i < 4; i++) await add(`${i}.mkv`, SEG, i);
    enable({ days: 2 });
    const s = service({ open: faulty(() => "eio") });
    await night(s, 1);
    // Half of the library is the night's share: two files, not the three that would stop the folder
    expect(s.status().run!.files).toBe(2);
  });

  it("nach einem Lesefehler gilt ein neuer Schaden nur als wackelig", async () => {
    await add();
    await night(service(), 1);
    await flip(film());
    let reads = 0;
    await night(service({ open: faulty(() => (reads++ ? undefined : "eio")) }), 2);
    expect(sum(film()).state).toBe("unstable");
  });

  it("eine Kopie, deren Zeit um eine Sekunde abweicht, wird trotzdem verglichen", async () => {
    await add("a.mkv");
    await service().checkTitle(titleId);
    const to = film("b.mkv");
    await fs.copyFile(film("a.mkv"), to);
    await fs.utimes(to, 1_600_000_001, 1_600_000_001);
    insertOperation(db, { action: "copy", fromPath: film("a.mkv"), toPath: to, size: 3 * SEG, inode: 1, createdDirs: [] });
    upsertLibraryFile(db, { titleId, path: to, size: 3 * SEG });
    await flip(to);
    await service().checkTitle(titleId);
    expect(sum(to).state).toBe("damaged");
  });
});

describe("Prüfsumme und „Kann weg“", () => {
  const row = { algorithm: "xxh3", value: "alt", size: SEG, mtime: 1, inode: 1 };

  it("geht mit der gelöschten Datei in die Sicherung und beim Zurückholen wieder mit zurück", () => {
    const [from, backup] = [path.join(lib, "a.mkv"), path.join(lib, "a.mkv.namarr-backup")];
    saveChecksum(db, from, { ...row, state: "damaged" });
    // Noted before it happens, as "Can go" does it: until then nothing moves
    const noted = { action: "delete" as const, fromPath: from, toPath: backup, backupPath: backup, size: SEG, inode: 1, createdDirs: [] };
    const { id } = insertOperation(db, { ...noted, executedAt: OPEN, undoneAt: OPEN });
    expect(getChecksum(db, from)?.value).toBe("alt");
    setOperation(db, id, { executedAt: new Date(), undoneAt: null });
    expect(getChecksum(db, from)).toBeUndefined();
    expect(getChecksum(db, backup)).toMatchObject({ value: "alt", state: "damaged" });
    markUndone(db, [id]);
    expect(getChecksum(db, from)).toMatchObject({ value: "alt", state: "damaged" });
    expect(getChecksum(db, backup)).toBeUndefined();
  });

  it("gibt einer neuen Datei an derselben Stelle nicht die Prüfsumme der gelöschten", () => {
    const [from, backup] = [path.join(lib, "a.mkv"), path.join(lib, "a.mkv.namarr-backup")];
    saveChecksum(db, from, row);
    insertOperation(db, { action: "delete", fromPath: from, toPath: backup, backupPath: backup, size: SEG, inode: 1, createdDirs: [] });
    expect(getChecksum(db, from)).toBeUndefined();
  });
});
