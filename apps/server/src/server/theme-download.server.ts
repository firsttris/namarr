/**
 * Fetches the theme songs that are missing, when turned on: the video ThemerrDB names for the TMDB ID, its sound
 * written as `theme.mp3` next to the title. One after the other with pauses, so many a day, and not at all for a while
 * once YouTube refuses. Never over a file, never a guess, noted in the history like a fetched subtitle.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { mapLimit, resolveInRoots, saveDownload } from "@namarr/core";
import {
  allowedRoots,
  type Db,
  dropOperation,
  getLibraryTitle,
  getSettings,
  insertOperation,
  type LibraryTitleRow,
  listLibraryFileRefs,
  listLibraryFiles,
  listLibraryTitles,
  setOperation,
  setThemeState,
} from "@namarr/db";
import { themerrTheme } from "@namarr/providers";
import { findTheme, themeFolders } from "./theme.server.ts";
import { themeFiles } from "./theme-files.server.ts";
import { type Fetched, fetchSound, type MissingTool, missingTool, type Tools } from "./ytdlp.server.ts";

export const THEMES_PER_DAY = 40;
const HOUR_MS = 3600_000;
const DAY_MS = 24 * HOUR_MS;
const BETWEEN_FETCHES_MS = 60_000;
const BETWEEN_LOOKUPS_MS = 3000;
/** YouTube said no. */
const REFUSED_MS = 12 * HOUR_MS;
/** So many failures in a row, and it is not the videos: YouTube changed, the disk is full. */
const MAX_FAILURES = 3;
const FAILING_MS = 6 * HOUR_MS;
const SOURCE_DOWN_MS = HOUR_MS;
/** When a title is asked about again. A fetched one never is: whoever removed the song did not want it. */
const AGAIN_MS = { none: 60 * DAY_MS, gone: 90 * DAY_MS, failed: 7 * DAY_MS, done: Number.POSITIVE_INFINITY };

export type ThemeStatus = {
  enabled: boolean;
  missingTool?: MissingTool;
  /** Titles with a theme song, without one, and of those without: fetching did not work. */
  have: number;
  missing: number;
  failed: number;
  busy: boolean;
  /** Waiting until then: YouTube or ThemerrDB would not answer. */
  pausedUntil?: number;
  /** The day's share is used up. */
  waiting: boolean;
};

type Deps = {
  db: Db;
  log: { info: (o: object, m?: string) => void; warn: (o: object, m?: string) => void };
  tools: Tools;
  /** Where downloads wait before they are next to the title. */
  work: string;
  inFileQueue: <T>(work: () => Promise<T>) => Promise<T>;
  settleFirst?: () => Promise<void>;
  theme?: typeof themerrTheme;
  fetch?: (videoId: string) => Promise<Fetched>;
  missing?: () => Promise<MissingTool | undefined>;
  pause?: (ms: number) => Promise<void>;
  now?: () => number;
};

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms).unref());

export class ThemeDownloads {
  private running?: Promise<void>;
  private pausedUntil = 0;
  private checked?: { at: number; missing: Promise<MissingTool | undefined> };

  constructor(private readonly deps: Deps) {}

  private now() {
    return (this.deps.now ?? Date.now)();
  }

  /** Asked anew once in a while: installing what is missing needs no restart. */
  private missing(): Promise<MissingTool | undefined> {
    if (!this.checked || this.now() - this.checked.at > 10 * 60_000) {
      const check = this.deps.missing ?? (() => missingTool(this.deps.tools, this.deps.work));
      this.checked = { at: this.now(), missing: check().catch(() => "ytdlp" as const) };
    }
    return this.checked.missing;
  }

  /** The titles the library shows. */
  private titles(): LibraryTitleRow[] {
    const filled = new Set(listLibraryFileRefs(this.deps.db).map((f) => f.titleId));
    return listLibraryTitles(this.deps.db).filter((t) => !t.ignored && filled.has(t.id));
  }

  private usedUp() {
    const since = this.now() - DAY_MS;
    const asked = listLibraryTitles(this.deps.db).filter(
      (t) => t.themeState && t.themeState !== "none" && t.themeAt && t.themeAt.getTime() > since,
    );
    return asked.length >= THEMES_PER_DAY;
  }

  async status(): Promise<ThemeStatus> {
    const titles = this.titles();
    const found = await mapLimit(titles, 8, async (t) => Boolean(await findTheme(this.deps.db, t.id)));
    const have = found.filter(Boolean).length;
    const failed = titles.filter((t, i) => !found[i] && (t.themeState === "failed" || t.themeState === "gone")).length;
    const enabled = Boolean(getSettings(this.deps.db).themeDownload);
    return {
      enabled,
      missingTool: await this.missing(),
      have,
      missing: titles.length - have - failed,
      failed,
      busy: Boolean(this.running),
      pausedUntil: this.pausedUntil > this.now() ? this.pausedUntil : undefined,
      waiting: enabled && this.usedUp(),
    };
  }

  /** Goes through what is due; a call while it runs joins it. */
  run(): Promise<void> {
    this.running ??= this.pass()
      .catch((err) => this.deps.log.warn({ err }, "Theme songs could not be fetched"))
      .finally(() => {
        this.running = undefined;
      });
    return this.running;
  }

  private stopped() {
    return !getSettings(this.deps.db).themeDownload || this.now() < this.pausedUntil || this.usedUp();
  }

  private async pass(): Promise<void> {
    if (this.stopped() || (await this.missing())) return;
    const { db, log } = this.deps;
    const pause = this.deps.pause ?? sleep;
    let fetched = false;
    let failures = 0;
    for (const { id } of this.titles()) {
      if (this.stopped()) return;
      // Read again: a run takes hours
      const title = getLibraryTitle(db, id);
      if (!title?.tmdbId || title.ignored) continue;
      if (title.themeState && this.now() - (title.themeAt?.getTime() ?? 0) < AGAIN_MS[title.themeState]) continue;
      if (!(await this.wanted(title))) continue;
      let link: string | undefined;
      try {
        link = await (this.deps.theme ?? themerrTheme)(title.kind, title.tmdbId);
      } catch (err) {
        this.pausedUntil = this.now() + SOURCE_DOWN_MS;
        log.warn({ err }, "ThemerrDB does not answer, theme songs wait");
        return;
      }
      const videoId = link && new URL(link).searchParams.get("v");
      if (!videoId) {
        setThemeState(db, id, "none", new Date(this.now()));
        await pause(BETWEEN_LOOKUPS_MS);
        continue;
      }
      if (fetched) await pause(BETWEEN_FETCHES_MS);
      if (this.stopped()) return;
      fetched = true;
      const sound = await (this.deps.fetch ?? ((v) => fetchSound(this.deps.tools, v, this.deps.work)))(videoId);
      if (!sound.ok && sound.why === "refused") {
        this.pausedUntil = this.now() + REFUSED_MS;
        log.warn({ reason: sound.message }, "YouTube refuses, theme songs wait");
        return;
      }
      const problem = sound.ok ? await this.save(id, videoId, sound.data) : sound.message;
      const gone = !sound.ok && sound.why === "gone";
      setThemeState(db, id, problem === undefined ? "done" : gone ? "gone" : "failed", new Date(this.now()));
      if (problem === undefined) log.info({ title: title.title }, "Theme song fetched");
      else log.warn({ title: title.title, reason: problem }, "Theme song not fetched");
      failures = problem === undefined || gone ? 0 : failures + 1;
      if (failures >= MAX_FAILURES) {
        this.pausedUntil = this.now() + FAILING_MS;
        return;
      }
    }
  }

  /** Where the song of this title would go: a folder of its own that has none, with its videos there. */
  private async wanted(title: LibraryTitleRow): Promise<string | undefined> {
    const roots = allowedRoots(getSettings(this.deps.db));
    let target: string | undefined;
    for await (const folder of themeFolders(this.deps.db, title, roots, { withSong: false })) {
      // One in any of its folders is enough, whatever it sounds like
      if ((await themeFiles(folder, { links: true })).length) return undefined;
      target ??= folder;
    }
    if (!target) return undefined;
    // A drive that is not there leaves an empty folder, or none
    for (const file of listLibraryFiles(this.deps.db, title.id)) {
      if (!file.path.startsWith(target + path.sep)) continue;
      if (
        await fs.stat(file.path).then(
          (s) => s.isFile(),
          () => false,
        )
      )
        return target;
    }
    return undefined;
  }

  /** Writes it next to the title, if that still wants one. Returns what went wrong. */
  private save(titleId: number, videoId: string, data: Buffer): Promise<string | undefined> {
    const { db } = this.deps;
    return this.deps.inFileQueue(async () => {
      await this.deps.settleFirst?.();
      const title = getLibraryTitle(db, titleId);
      const folder = title && (await this.wanted(title));
      if (!folder) return "The title has changed meanwhile";
      const to = await resolveInRoots(path.join(folder, "theme.mp3"), allowedRoots(getSettings(db)));
      let noted: number | undefined;
      const result = await saveDownload(`youtube.com/watch?v=${videoId}`, to, data, (step) => {
        noted = insertOperation(db, {
          jobId: null,
          jobItemId: null,
          action: "download",
          fromPath: step.from,
          toPath: step.to,
          size: data.byteLength,
          inode: 0,
          digest: step.digest,
          createdDirs: [],
          executedAt: new Date(this.now()),
        }).id;
      });
      if (result.status === "done") {
        setOperation(db, noted!, { inode: result.record.inode, mtime: Math.floor(result.record.mtime!) });
        return undefined;
      }
      if (noted !== undefined) dropOperation(db, noted);
      return result.status === "failed" ? result.error : "A file of that name is there";
    });
  }
}
