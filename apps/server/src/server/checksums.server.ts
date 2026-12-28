/**
 * Notices files that change on their own: reads a part of the library every night, or one title on request, and
 * compares with what it read before. It only ever reads.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  algorithmOf,
  type ChecksumOptions,
  checksumFile,
  isDiskError,
  isInside,
  judge,
  type Known,
  msg,
  resolveInRoots,
  SEGMENT,
  type Verdict,
} from "@namarr/core";
import {
  allowedRoots,
  brokenDue,
  type ChecksumRow,
  type ChecksumRun,
  type ChecksumSettings,
  checksumCoverage,
  type Db,
  deleteChecksum,
  forgottenChecksums,
  getChecksum,
  getChecksumRun,
  getLibraryFileById,
  getLibraryFileByPath,
  getSettings,
  listLibraryFiles,
  markTold,
  nextDue,
  saveChecksum,
  setChecksumRun,
  untoldChecksums,
} from "@namarr/db";
import { windowAt } from "~/lib/night";
import type { EventBus } from "./events.server.ts";

export type Pause = "job" | "video";

export type Finding = { path: string; state: "damaged" | "unstable" | "unreadable" };

export type ChecksumLive = {
  /** A file is being read or waits to be. */
  running: boolean;
  paused?: Pause;
  /** The file being read. */
  file?: string;
  /** Of it, the bytes read and all of them. */
  done: number;
  bytes: number;
  /** A check of one title somebody asked for. */
  asked?: { titleId: number; done: number; total: number };
};

type Deps = {
  db: Db;
  bus: EventBus;
  log: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void };
  /** Why reading has to wait: a rename, copy or removal of tracks, or a converted video. */
  busy: () => Pause | undefined;
  /** `stopped`: folders the night gave up on. False: it could not be sent. */
  notify: (findings: Finding[], stopped: string[]) => Promise<unknown>;
  drop?: ChecksumOptions["drop"] | Promise<ChecksumOptions["drop"]>;
  now?: () => Date;
  segment?: number;
  open?: ChecksumOptions["open"];
  /** How often a waiting reader looks again. */
  pollMs?: number;
  /** After waiting this long, a night closes the file it holds open. */
  holdMs?: number;
};

/** A browser that plays a file says so this often at least (the player sends a sign every 30 s). */
const PLAYING_MS = 90_000;
const REPORT_MS = 1000;
/** From so much read on, the speed of the disk is worth noting. */
const RATE_BYTES = 16 * 1024 * 1024;
/** After so many read errors in a row a night leaves the folder alone: the drive is failing, not one file. */
const MAX_ERRORS = 3;
/** So many files are asked about at once when some are not there. */
const BATCH = 500;
/** A row whose file left the library and the disk is kept this long. */
const FORGET_MS = 90 * 86_400_000;

/** Not now: stopped, the window is over, or somebody asked for something else. */
class Later extends Error {}

export class ChecksumService {
  readonly live: ChecksumLive = { running: false, done: 0, bytes: 0 };
  private asked: string[] = [];
  private askedTitle: { titleId: number; total: number } | undefined;
  private cancelled = false;
  private work: Promise<void> | undefined;
  private stopped = false;
  /** By the monotonic clock: a wall clock that is set must not keep the check waiting. */
  private playedAt = Number.NEGATIVE_INFINITY;
  private reportedAt = 0;
  private run: ChecksumRun | undefined;
  /** Of this run of the process, for the speed of the disk. */
  private measured = { bytes: 0, ms: 0 };
  /** Files of this night that are not there: they are passed, not marked. */
  private missing = { night: 0, count: 0 };

  constructor(private readonly deps: Deps) {
    this.run = getChecksumRun(deps.db);
  }

  private now() {
    return this.deps.now?.() ?? new Date();
  }

  private settings(): ChecksumSettings | undefined {
    const s = getSettings(this.deps.db).checksums;
    return s?.enabled ? s : undefined;
  }

  /** Somebody watches a video through namarr. */
  playing(): void {
    this.playedAt = performance.now();
  }

  private waiting(): Pause | undefined {
    return this.deps.busy() ?? (performance.now() - this.playedAt < PLAYING_MS ? "video" : undefined);
  }

  /** Every minute: begins or goes on with what is due. Returns when there is nothing more to do for now. */
  tick(): Promise<void> {
    this.work ??= this.loop()
      .catch((err) => this.deps.log.warn({ err }, "The file check stopped"))
      .finally(() => {
        this.work = undefined;
        Object.assign(this.live, { running: false, paused: undefined, file: undefined, done: 0, bytes: 0 });
        // Asked for while this run was ending: the next one takes it
        if (!this.asked.length) this.askedTitle = this.live.asked = undefined;
      });
    return this.work;
  }

  /** Reads the files of one title now, at any time of day. */
  checkTitle(titleId: number): Promise<void> {
    const files = listLibraryFiles(this.deps.db, titleId).map((f) => f.path);
    if (this.askedTitle) throw new Error(msg("checksum_error_running"));
    this.asked = files;
    this.askedTitle = { titleId, total: files.length };
    this.cancelled = false;
    this.live.asked = { titleId, done: 0, total: files.length };
    this.live.running = true;
    this.emit(true);
    const running = this.work;
    // A night that runs gives way (`between`); one that is just ending gets a second look
    return running ? running.then(() => this.tick()) : this.tick();
  }

  cancel(): void {
    this.cancelled = true;
    this.asked = [];
  }

  stop(): void {
    this.stopped = true;
    this.cancel();
  }

  private emit(force = false): void {
    if (!force && Date.now() - this.reportedAt < REPORT_MS) return;
    this.reportedAt = Date.now();
    this.deps.bus.emit({ type: "checksums.progress" });
  }

  private async loop(): Promise<void> {
    let didSomething = false;
    while (!this.stopped) {
      const asked = this.asked[0];
      if (asked) {
        await this.check(asked, "asked");
        this.asked.shift();
        if (this.askedTitle) this.live.asked = { ...this.askedTitle, done: this.askedTitle.total - this.asked.length };
        didSomething = true;
        continue;
      }
      if (this.askedTitle) {
        this.askedTitle = undefined;
        this.live.asked = undefined;
        this.deps.bus.emit({ type: "library.updated" });
      }
      const next = await this.nextOfNight();
      if (!next) break;
      await this.check(next.file, next.kind);
      didSomething = true;
    }
    await this.tell();
    if (didSomething) this.emit(true);
  }

  /** The night that is open now, begun if it is new. */
  private night(): ChecksumRun | undefined {
    const settings = this.settings();
    if (!settings) return undefined;
    const now = this.now();
    const window = windowAt(now, settings);
    if (!window.open) return undefined;
    const night = window.start.getTime();
    if (this.run?.night !== night) {
      const { bytes } = checksumCoverage(this.deps.db, window.start, now);
      const quota = Math.ceil(bytes / settings.days);
      const last = this.run;
      // Missed nights are not caught up: the round takes longer, and the status says how much is covered
      const owed = Math.min(last?.owed ?? 0, 0) + quota;
      this.run = { night, owed, files: 0, bytes: 0, findings: 0, rate: last?.rate };
      setChecksumRun(this.deps.db, this.run);
    }
    return this.run;
  }

  /** The library folders, and whether each is there: a drive that is not mounted leaves an empty one, or none. */
  private rootOf(file: string): string | undefined {
    const roots = allowedRoots(getSettings(this.deps.db)).filter((root) => isInside(file, root));
    return roots.sort((a, b) => b.length - a.length)[0];
  }

  /** A file of a library folder that is not there: nothing can be said of it. */
  private async driveGone(file: string): Promise<boolean> {
    const root = this.rootOf(file);
    return root !== undefined && !(await isThere(root));
  }

  private async absentFolders(): Promise<string[]> {
    const folders = allowedRoots(getSettings(this.deps.db));
    const there = await Promise.all(folders.map(isThere));
    return folders.filter((_, i) => !there[i]);
  }

  /**
   * Rows of files that left the library long ago go, but not while their drive may just be away: a drive in a
   * subfolder leaves an empty one behind.
   */
  private async sweep(): Promise<void> {
    const now = this.now();
    for (const file of forgottenChecksums(this.deps.db, now, new Date(now.getTime() - FORGET_MS))) {
      const gone = await fs.stat(file).then(
        () => false,
        (e) => e.code === "ENOENT",
      );
      if (!gone || (await this.driveGone(file))) continue;
      let folder = path.dirname(file);
      while (folder !== path.dirname(folder) && !(await exists(folder))) folder = path.dirname(folder);
      if (await isThere(folder)) deleteChecksum(this.deps.db, file);
    }
  }

  private async nextOfNight(): Promise<{ file: string; kind: "due" | "broken" } | undefined> {
    const run = this.night();
    if (!run) return undefined;
    if (this.missing.night !== run.night) {
      this.missing = { night: run.night, count: 0 };
      await this.sweep();
    }
    const absent = await this.absentFolders();
    const night = { since: new Date(run.night), now: this.now(), skip: [...absent, ...(run.stopped ?? [])] };
    // Restored from a backup, or replaced: a broken file that looks different now is read before anything else
    for (const row of brokenDue(this.deps.db, night)) if (await looksDifferent(row)) return { file: row.path, kind: "broken" };
    // What was begun is finished, whatever the night may still begin
    for (const f of nextDue(this.deps.db, { ...night, begun: true, limit: BATCH }))
      if (await exists(f.path)) return { file: f.path, kind: "due" };
    while (run.owed > 0 && !this.stopped) {
      const batch = nextDue(this.deps.db, { ...night, limit: BATCH, offset: this.missing.count });
      if (!batch.length) break;
      // One that is there is the rule; only after a missing one are they asked about together
      const first = batch[0]!.path;
      if (await exists(first)) return { file: first, kind: "due" };
      const there = await Promise.all(batch.map((f) => exists(f.path)));
      const found = there.indexOf(true);
      this.missing.count += found < 0 ? batch.length : found;
      if (found >= 0) return { file: batch[found]!.path, kind: "due" };
    }
    return undefined;
  }

  /**
   * Waits while something else needs the disk; throws `Later` when this reading is not wanted any more. A night does
   * not hold a file open for a long wait: it goes on at the last finished segment.
   */
  private async gate(nightly: boolean, holding: boolean): Promise<boolean> {
    const from = performance.now();
    let waited = false;
    for (;;) {
      if (this.stopped || (!nightly && this.cancelled)) throw new Later();
      if (nightly) {
        const settings = this.settings();
        if (this.asked.length || !settings || !windowAt(this.now(), settings).open) throw new Later();
      }
      const why = this.waiting();
      if (why !== this.live.paused) {
        this.live.paused = why;
        this.emit(true);
      }
      if (!why) return waited;
      if (nightly && holding && performance.now() - from >= (this.deps.holdMs ?? 5 * 60_000)) throw new Later();
      waited = true;
      await Bun.sleep(this.deps.pollMs ?? 2000);
    }
  }

  /** `broken`: looked at out of turn, so it does not count against what the night may read. */
  private async check(file: string, kind: "asked" | "due" | "broken"): Promise<void> {
    const { db, log } = this.deps;
    const nightly = kind !== "asked";
    const segment = this.deps.segment ?? SEGMENT;
    const algorithm = algorithmOf(segment);
    const limit = nightly ? this.settings()?.mbPerSec : undefined;
    Object.assign(this.live, { running: true, file, done: 0, bytes: getLibraryFileByPath(db, file)?.size ?? 0 });

    // What an earlier reading left only counts while the file looks as it did then
    const kept = getChecksum(db, file)?.partial;
    if (kept) {
      const st = await fs.stat(file).catch(() => undefined);
      if (st && (st.size !== kept.size || Math.floor(st.mtimeMs) !== kept.mtime || kept.algorithm !== algorithm)) {
        // It changed since it was begun: what was read is worthless, and it waits for its turn like the others
        saveChecksum(db, file, { partial: null, triedAt: this.now() });
        if (nightly) return;
      }
    }
    const row = getChecksum(db, file);

    const read = async () => {
      const partial = getChecksum(db, file)?.partial ?? undefined;
      // The first reading is what the night has to get through; one more to be sure does not count
      const counted = kind === "due" && !partial?.first;
      let pace = { from: performance.now(), bytes: 0 };
      this.live.done = partial ? partial.digests.length * segment : 0;
      return checksumFile(file, {
        segment,
        resume: partial,
        open: this.deps.open,
        drop: await this.deps.drop,
        between: async (bytes, ms) => {
          this.account(bytes, ms, counted);
          // After a break the pace begins anew: it must not rush to make up for it
          if (await this.gate(nightly, true)) pace = { from: performance.now(), bytes: 0 };
          if (limit) {
            pace.bytes += bytes;
            const due = pace.from + pace.bytes / (limit * 1000);
            if (due > performance.now()) await Bun.sleep(due - performance.now());
          }
          this.emit();
        },
        onSegment: (next) => {
          // Renamed meanwhile: what was read belongs to no file at this name
          if (getLibraryFileByPath(db, file)) saveChecksum(db, file, { triedAt: this.now(), partial: { ...next, first: partial?.first } });
          if (nightly && this.run) setChecksumRun(db, this.run);
        },
      });
    };

    let verdict: Verdict | { kind: "unreadable" };
    for (let attempt = 1; ; attempt++) {
      try {
        await this.gate(nightly, false);
        await resolveInRoots(file, allowedRoots(getSettings(db)));
        verdict = await judge(row && known(row), algorithm, read, read, {
          first: getChecksum(db, file)?.partial?.first,
          keep: (first) => {
            const { value: _, resumed: __, ...state } = first;
            if (getLibraryFileByPath(db, file))
              saveChecksum(db, file, { triedAt: this.now(), partial: { ...state, algorithm, digests: [], first } });
          },
        });
        // It did not read at once: not to be trusted with more than that
        const confirmed = verdict.kind === "damaged" && row?.state === "damaged" && row.found?.value === verdict.read.value;
        if (attempt > 1 && verdict.kind === "damaged" && !confirmed) verdict = { ...verdict, kind: "unstable" };
      } catch (err) {
        if (err instanceof Later) {
          if (nightly && this.run) setChecksumRun(db, this.run);
          return;
        }
        // A drive that was pulled fails to read too: only while the folder is there is it the file
        if (isDiskError(err) && (await reachable(file))) {
          // A soft mount that timed out reads fine a moment later
          if (attempt === 1) {
            await Bun.sleep((this.deps.pollMs ?? 2000) * 5);
            continue;
          }
          verdict = { kind: "unreadable" };
        } else {
          // A drive that is not there would fill the log with every file on it
          if ((err as NodeJS.ErrnoException).code !== "ENOENT") log.warn({ err, file }, "File could not be checked");
          verdict = { kind: "none" };
        }
      }
      break;
    }
    // Without its drive nothing is known of the file, not even that it was tried
    if (verdict.kind === "none" && (await this.driveGone(file))) return;
    const st = verdict.kind === "unreadable" ? await fs.stat(file).catch(() => undefined) : undefined;
    this.note(file, row, verdict, algorithm, nightly, st && { size: st.size, mtime: Math.floor(st.mtimeMs), inode: st.ino });
  }

  private account(bytes: number, ms: number, counted: boolean): void {
    this.live.done += bytes;
    this.measured.bytes += bytes;
    this.measured.ms += ms;
    if (!this.run) return;
    if (this.measured.bytes >= RATE_BYTES && this.measured.ms > 0) this.run.rate = (this.measured.bytes / this.measured.ms) * 1000;
    if (!counted) return;
    this.run.owed -= bytes;
    this.run.bytes += bytes;
    this.run.lastAt = this.now().getTime();
  }

  /** What a reading said, unless the file was renamed, rewritten or judged by someone else meanwhile. */
  private note(
    file: string,
    before: ChecksumRow | undefined,
    verdict: Verdict | { kind: "unreadable" },
    algorithm: string,
    nightly: boolean,
    stat?: { size: number; mtime: number; inode: number },
  ): void {
    const { db, log, bus } = this.deps;
    if (!getLibraryFileByPath(db, file)) return;
    const row = getChecksum(db, file);
    // A first reading may have noted segments on the way: what counts is what was known
    if ((row?.value ?? null) !== (before?.value ?? null) || (row?.state ?? null) !== (before?.state ?? null)) return;
    const now = this.now();
    const clear = { state: null, found: null, foundAt: null, untold: false } as const;
    const tried = { readAt: now, triedAt: now, partial: null };
    let finding: Finding["state"] | undefined;
    if (verdict.kind === "none") saveChecksum(db, file, { triedAt: now, partial: null });
    else if (verdict.kind === "unreadable") {
      if (row?.state !== "unreadable") finding = "unreadable";
      saveChecksum(db, file, { ...tried, state: "unreadable", foundAt: finding ? now : row?.foundAt, found: stat ?? null });
    } else {
      const { value, size, mtime, inode } = verdict.read;
      const seen = { size, mtime, inode };
      const content = { ...tried, ...clear, ...seen, algorithm, value, checkedAt: now };
      // A copy that was never read here keeps no date of a first reading: it is compared with its original
      if (verdict.kind === "ok") saveChecksum(db, file, content);
      else if (verdict.kind === "baseline") saveChecksum(db, file, { ...content, firstAt: now });
      else if (verdict.kind === "changed") saveChecksum(db, file, { ...content, firstAt: now, changedAt: now });
      else {
        const again = row?.state === verdict.kind && (verdict.kind === "unstable" || row.found?.value === value);
        if (!again) finding = verdict.kind;
        saveChecksum(db, file, {
          ...tried,
          state: verdict.kind,
          foundAt: again ? row?.foundAt : now,
          found: { ...seen, value },
        });
      }
    }
    if (finding) log.warn({ file, state: finding }, "A file is not as it was");
    if (nightly && this.run) {
      if (verdict.kind !== "none") {
        this.run.files++;
        this.countErrors(file, verdict.kind === "unreadable");
      }
      if (finding) {
        this.run.findings++;
        saveChecksum(db, file, { untold: true });
      }
      setChecksumRun(db, this.run);
    }
    // The library shows it, or no longer does
    if (finding || (row?.state && verdict.kind !== "none")) bus.emit({ type: "library.updated" });
    this.emit();
  }

  /** A drive with nothing but errors is not tried file by file, and what could not be read counts as the night's work. */
  private countErrors(file: string, failed: boolean): void {
    const run = this.run!;
    const folder = this.rootOf(file) ?? path.dirname(file);
    run.errors = { ...run.errors, [folder]: failed ? (run.errors?.[folder] ?? 0) + 1 : 0 };
    if (!failed) return;
    run.owed -= getLibraryFileByPath(this.deps.db, file)?.size ?? 0;
    if (run.errors[folder]! < MAX_ERRORS || run.stopped?.includes(folder)) return;
    run.stopped = [...(run.stopped ?? []), folder];
    this.deps.log.warn({ folder }, "Too many read errors in a row: the folder is left alone tonight");
  }

  /** One message for all the nights found and have not told, once a night has nothing more to read. */
  private async tell(): Promise<void> {
    const run = this.run;
    if (this.stopped || !run || run.toldAt) return;
    const findings = untoldChecksums(this.deps.db);
    if (!findings.length) return;
    run.toldAt = this.now().getTime();
    setChecksumRun(this.deps.db, run);
    // Not sent: the mark stays, and the next night tries again
    const sent = await this.deps.notify(
      findings.map(({ path, state }) => ({ path, state })),
      run.stopped ?? [],
    );
    if (sent !== false)
      markTold(
        this.deps.db,
        findings.map((f) => f.id),
      );
  }

  /** "It is all right": what the file holds now is the content from here on. */
  async accept(fileId: number): Promise<void> {
    const { db, bus } = this.deps;
    const file = getLibraryFileById(db, fileId)?.path;
    const row = file ? getChecksum(db, file) : undefined;
    if (!file || !row?.state || row.state === "unreadable") return;
    const st = await fs.stat(file).catch(() => {
      throw new Error(msg("checksum_error_unreachable", { file: path.basename(file) }));
    });
    const found = row.found;
    const clear = { state: null, found: null, foundAt: null, untold: false, partial: null } as const;
    // A shaky read leaves the content as it was confirmed
    if (row.state === "unstable") saveChecksum(db, file, clear);
    else if (found?.value && st.size === found.size && Math.floor(st.mtimeMs) === found.mtime) {
      const now = this.now();
      const { value, size, mtime, inode } = found;
      saveChecksum(db, file, { ...clear, value, size, mtime, inode, firstAt: now, checkedAt: now });
    } else deleteChecksum(db, file);
    bus.emit({ type: "library.updated" });
  }

  /** For the settings: what the round covers, and the night that was last. */
  status() {
    const settings = getSettings(this.deps.db).checksums;
    const days = settings?.days ?? 90;
    const now = this.now();
    const coverage = checksumCoverage(this.deps.db, new Date(now.getTime() - days * 86_400_000), now);
    return { coverage, run: this.run, live: { ...this.live, file: this.live.file && path.basename(this.live.file) } };
  }
}

const known = (row: ChecksumRow): Known => ({
  value: row.value,
  algorithm: row.algorithm,
  size: row.size,
  mtime: row.mtime,
  state: row.state,
  found: row.found?.value ?? null,
});

const exists = (file: string) =>
  fs.stat(file).then(
    () => true,
    (e) => e.code !== "ENOENT" && e.code !== "ENOTDIR",
  );

/** A folder with something in it; reading one entry is enough. */
async function isThere(folder: string): Promise<boolean> {
  try {
    const dir = await fs.opendir(folder);
    try {
      return (await dir.read()) !== null;
    } finally {
      await dir.close();
    }
  } catch {
    return false;
  }
}

/** Changed since it was found broken: restored, or replaced. Some mounts change the inode by themselves. */
async function looksDifferent(row: ChecksumRow): Promise<boolean> {
  const st = await fs.stat(row.path).catch(() => undefined);
  if (!st) return false;
  const was = row.found ?? row;
  if (st.size !== was.size || Math.floor(st.mtimeMs) !== was.mtime) return true;
  return st.ino !== was.inode && st.ctimeMs > (row.readAt?.getTime() ?? 0);
}

const reachable = (file: string) =>
  fs.readdir(path.dirname(file)).then(
    () => true,
    () => false,
  );
