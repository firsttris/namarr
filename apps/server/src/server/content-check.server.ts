import * as fs from "node:fs/promises";
import * as path from "node:path";
import {
  BY_FINGERPRINT,
  BY_INNER_TITLE,
  type Claim,
  type ContentFile,
  type EpisodeInfo,
  entryParsed,
  extractIds,
  type FileIdentity,
  isNamed,
  isNewVersion,
  isParked,
  type Judgement,
  judgeContent,
  type MatchResult,
  type MediaCandidate,
  type MetadataProvider,
  matchAll,
  msg,
  normalizeTitle,
  onDisk,
  type Parsed,
  type ProbeInfo,
  parse,
  parseName,
  resolveEpisodes,
  resolveInRoots,
  SUGGEST_THRESHOLD,
  SURE_STRUCTURE,
  splitExtension,
  type Trace,
} from "@namarr/core";
import {
  allowedRoots,
  broughtBy,
  type Db,
  type DecidedMatch,
  getItem,
  getLibraryTitle,
  getSettings,
  type LibraryFileRow,
  type LibraryTitleRow,
  listLibraryEpisodes,
  listLibraryFiles,
  listOverrides,
  type Operation,
  placedByNamarr,
  resolveFormats,
  resolveTargets,
} from "@namarr/db";
import { movieHash } from "@namarr/providers";
import { episodesOf, isExtra } from "~/lib/library-copies";
import { CHOSEN, type JobServiceDeps } from "./job-common.server.ts";
import type { JobService } from "./jobs.server.ts";
import { longFiles, runningTimes } from "./library-health.server.ts";

// "Check the content": what the files of a title are by what speaks of them besides their names. It changes nothing;
// a suggestion only becomes a decision for the file in a preview job (`fix`).

/** As many as one job looks up (`job-evidence`): OpenSubtitles answers one a second. */
const MAX_LOOKUPS = 100;
/** Results are kept in memory until the next check of the title; of so many titles. */
const KEPT = 5;
export const BY_CHECK = msg("content_reason_decided");
const BUSY = msg("content_error_busy");
const OUTDATED = msg("content_error_outdated");

/** on: asked; off, nokey: not set up; limit, access, service: it refused; capped: more files than one check asks for. */
export type Lookups = "on" | "off" | "nokey" | "limit" | "access" | "service" | "capped";

export type Named = { title: string; code?: string; episodeTitle?: string };

export type ContentRow = Omit<Judgement, "target" | "needs" | "occupiedBy"> & {
  name: string;
  now: Named;
  /** The complete answer: series or film, and season, episode and episode title. */
  probably?: Named;
  /** Whether it can be handed to the preview. */
  fixable: boolean;
  needs: number[];
  /** How many episodes later (or, negative, earlier) than its name says, within this title. */
  off?: number;
  occupiedBy?: string[];
  /** What each trace says; `text`: the earlier name, the title inside. */
  traces: { kind: Trace["kind"]; says?: Named; text?: string }[];
  /** OpenSubtitles knows nothing about it, or was not asked about it. */
  hash?: "unknown" | "skipped";
  /** The metadata source did not answer for a name: something may be missing. */
  unanswered: boolean;
};

export type ContentState = {
  titleId: number;
  season?: number;
  state: "running" | "done" | "cancelled" | "failed";
  done: number;
  total: number;
  lookups: Lookups;
  error?: string;
  rows: ContentRow[];
};

type Found = {
  traces: { kind: Trace["kind"]; claim: Claim; text?: string }[];
  hash?: ContentRow["hash"];
  unanswered: boolean;
};

type Run = ContentState & { controller: AbortController; decisions: Map<number, { path: string; to: DecidedMatch }> };

type Deps = Pick<JobServiceDeps, "db" | "log" | "probe" | "identify"> & {
  provider: (choice?: { series?: LibraryTitleRow["provider"]; movies?: LibraryTitleRow["provider"] }) => MetadataProvider | undefined;
  jobs: Pick<JobService, "create">;
};

const two = (n: number) => String(n).padStart(2, "0");
const codeOf = (keys: string[]) => {
  const [first, ...more] = keys.map((k) => k.split("x").map(Number) as [number, number]);
  return first && `S${two(first[0])}E${two(first[1])}${more.map(([, e]) => `E${two(e)}`).join("")}`;
};
const keyOf = (e: Pick<EpisodeInfo, "season" | "episode">) => `${e.season}x${e.episode}`;

/** namarr's own moves of this very file, the last first; empty when it is not the one they put there. */
async function historyOf(db: Db, file: string, st: { size: number; mtimeMs: number }): Promise<Operation[]> {
  if (!placedByNamarr(db, file, st)) return [];
  const ops: Operation[] = [];
  let size: number | undefined = st.size;
  for (let op = broughtBy(db, file); op && op.action !== "download" && op.size === size; op = broughtBy(db, op.fromPath, op.id))
    // A new version is the same content: how large the old one was is noted, or its backup tells
    if (isNewVersion(op.action)) size = op.removed?.size ?? (op.backupPath ? (await lstatOf(op.backupPath))?.size : undefined);
    else ops.push(op);
  return ops;
}

const lstatOf = (f: string) => fs.lstat(f).catch(() => undefined);
const plain = (name: string) => normalizeTitle(splitExtension(path.basename(name)).stem);

export class ContentCheckService {
  private readonly runs = new Map<number, Run>();

  constructor(private readonly deps: Deps) {}

  get(titleId: number): ContentState | undefined {
    const run = this.runs.get(titleId);
    if (!run) return undefined;
    const { controller: _, decisions: __, ...state } = run;
    return state;
  }

  /** Stops a running check, puts away a finished one. */
  close(titleId: number): void {
    const run = this.runs.get(titleId);
    if (run?.state === "running") {
      run.controller.abort();
      run.state = "cancelled";
    } else this.runs.delete(titleId);
  }

  /** One at a time, they share the limits of the sources. Throws right away when it cannot begin; resolves when done. */
  start(titleId: number, season?: number): Promise<void> {
    if ([...this.runs.values()].some((r) => r.state === "running")) throw new Error(BUSY);
    const title = getLibraryTitle(this.deps.db, titleId);
    if (!title) throw new Error(msg("common_notFound"));
    const run: Run = {
      titleId,
      season,
      state: "running",
      done: 0,
      total: 0,
      lookups: "on",
      rows: [],
      controller: new AbortController(),
      decisions: new Map(),
    };
    this.runs.delete(titleId);
    this.runs.set(titleId, run);
    for (const old of [...this.runs.keys()].slice(0, -KEPT)) this.runs.delete(old);
    return this.check(run, title).then(
      () => {
        if (run.state === "running") run.state = "done";
      },
      (err) => {
        this.deps.log.error({ err, titleId }, "The content could not be checked");
        if (run.state !== "running") return;
        run.state = "failed";
        run.error = (err as Error).message;
      },
    );
  }

  private async check(run: Run, title: LibraryTitleRow): Promise<void> {
    const { db, log, probe } = this.deps;
    const settings = getSettings(db);
    const language = settings.language;
    const provider = this.deps.provider({ series: title.provider, movies: title.provider });
    if (!provider) throw new Error(msg("jobs_error_noProvider"));
    const series = title.kind === "series";
    const keyed = (kind: string, id: string) => `${kind}:${id}`;
    const own = keyed(title.kind, title.externalId);

    /** Every title a trace speaks of, with its episodes as the source counts them. */
    const known = new Map<string, Promise<{ best: MediaCandidate; episodes: EpisodeInfo[] }>>();
    const titleAt = (kind: "movie" | "series", id: string, found?: MediaCandidate) => {
      const key = keyed(kind, id);
      let entry = known.get(key);
      if (!entry) {
        entry = (async () => ({
          best: found ?? (await provider.details(kind, id, { language })),
          episodes: kind === "series" ? await provider.episodes(id, { language, order: title.order }) : [],
        }))();
        known.set(key, entry);
      }
      return entry;
    };
    const self = await titleAt(title.kind, title.externalId);
    const overrides = listOverrides(db);

    const named = (claim: Claim, titles: Map<string, { best?: MediaCandidate; episodes: EpisodeInfo[] }>): Named => {
      const found = titles.get(claim.title);
      const best = found?.best;
      const names = claim.episodes.flatMap((k) => found?.episodes.find((e) => keyOf(e) === k)?.title ?? []);
      return {
        title: best ? (best.year ? `${best.title} (${best.year})` : best.title) : "?",
        code: codeOf(claim.episodes),
        episodeTitle: names.join(" / ") || undefined,
      };
    };

    /** What a name says, read by the parser and the matcher. `direct`: it names this title itself. */
    const claimOf = async (parsed: Parsed): Promise<{ claim: Claim; direct: boolean } | undefined> => {
      if (!parsed.title) return undefined;
      const isSelf =
        isNamed(parsed.title, self.best) &&
        (parsed.year === undefined || self.best.year === undefined || Math.abs(parsed.year - self.best.year) <= 1) &&
        (series || !parsed.episodes.length);
      if (isSelf) {
        if (!series) return { claim: { title: own, episodes: [] }, direct: true };
        const episodes = resolveEpisodes(entryParsed(self.best, parsed), self.episodes);
        return episodes.length ? { claim: { title: own, episodes: episodes.map(keyOf) }, direct: true } : undefined;
      }
      let failed: unknown;
      const results = await matchAll([{ key: "file", parsed }], provider, {
        language,
        order: title.order,
        overrides,
        onError: (e) => {
          failed = e;
        },
      });
      const match = results.get("file")!;
      if (failed || match.sourceFailed) throw failed ?? new Error("source");
      const { best, confidence, episodes } = match;
      if (!best || best.kind === "album" || confidence < SUGGEST_THRESHOLD) return undefined;
      if (best.kind === "series" && !episodes.length) return undefined;
      await titleAt(best.kind, best.id, best);
      return { claim: { title: keyed(best.kind, best.id), episodes: best.kind === "series" ? episodes.map(keyOf) : [] }, direct: false };
    };

    /** OpenSubtitles counts as aired: another order of the title is found by the episode's title. */
    let aired: Promise<EpisodeInfo[]> | undefined;
    const inOrder = async (season: number, episode: number, of: number | null): Promise<string | undefined> => {
      // A season that is an entry of its own counts from 1; which season this entry is, the file says
      if (self.best.seasonsAsEntries) return season === (of ?? 1) ? `1x${episode}` : undefined;
      if (title.order === "aired") return `${season}x${episode}`;
      aired ??= provider.episodes(title.externalId, { language, order: "aired" });
      const name = (await aired).find((e) => e.season === season && e.episode === episode)?.title;
      const there = self.episodes.filter((e) => name && e.title === name);
      return there.length === 1 ? keyOf(there[0]!) : undefined;
    };

    const claimByHash = async ({ kind, ids, season, episode }: FileIdentity, of: number | null): Promise<Claim | undefined> => {
      if (kind === "series" && (season === undefined || episode === undefined)) return undefined;
      const tmdb = title.provider === "tmdb" ? title.externalId : title.tmdbId;
      const isSelf = kind === title.kind && ((ids.tmdb && ids.tmdb === tmdb) || (ids.imdb && ids.imdb === title.imdbId));
      if (!isSelf && !(tmdb && ids.tmdb) && !(title.imdbId && ids.imdb) && !provider.findById) return undefined;
      const found = isSelf ? self.best : await provider.findById?.(kind, ids, { language });
      const numbers = kind === "series" ? [`${season}x${episode}`] : [];
      // Another one the source cannot find by that number: it still contradicts
      if (!found) return { title: `${kind}:unknown:${ids.imdb ?? ids.tmdb}`, episodes: numbers };
      await titleAt(kind, found.id, found);
      if (keyed(kind, found.id) !== own || kind === "movie") return { title: keyed(kind, found.id), episodes: numbers };
      const key = await inOrder(season!, episode!, of);
      return key ? { title: own, episodes: [key] } : undefined;
    };

    const files = listLibraryFiles(db, title.id).filter((f) => series || !isExtra(f.path));
    // What the name says: a row whose name does not match may still hold what the file was renamed to before an undo
    const presentOf = (f: LibraryFileRow): Claim => {
      if (!series) return { title: own, episodes: [] };
      const rows = episodesOf(f);
      const read =
        f.wrongTarget && f.wrongTarget !== f.path
          ? resolveEpisodes(
              entryParsed(self.best, parse(path.join(path.basename(path.dirname(f.path)), path.basename(f.path)))),
              self.episodes,
            )
          : [];
      if (read.length) return { title: own, episodes: read.map(keyOf) };
      const entry = self.best.seasonsAsEntries && (f.season ?? 0) > 1;
      return { title: own, episodes: entry ? rows.map((k) => k.replace(/^\d+x/, "1x")) : rows };
    };
    /** Under the season the file's name has: a season that is an entry of its own counts as season 1 at the source. */
    const inNames = (claim: Claim, f: LibraryFileRow): Claim =>
      self.best.seasonsAsEntries && claim.title === own && (f.season ?? 0) > 1
        ? { ...claim, episodes: claim.episodes.map((k) => k.replace(/^1x/, `${f.season}x`)) }
        : claim;
    const inSeason = (f: LibraryFileRow) => run.season === undefined || episodesOf(f).some((e) => e.startsWith(`${run.season}x`));
    const checked = files.filter(inSeason);
    run.total = checked.length;

    const times = runningTimes(title, files, longFiles(files, listLibraryEpisodes(db, title.id)));
    const { subtitles } = settings;
    run.lookups = !subtitles.apiKey ? "nokey" : subtitles.identify ? "on" : "off";
    const source = run.lookups === "on" ? this.deps.identify?.(subtitles) : undefined;
    if (!source && run.lookups === "on") run.lookups = "off";
    let asked = 0;

    const extra = new Map<number, Found>();
    const input: ContentFile[] = [];
    for (const f of files) {
      const present = presentOf(f);
      const content: ContentFile = { id: f.id, present, variant: `${f.part ?? ""}|${f.edition ?? ""}`, checked: false, traces: [] };
      input.push(content);
      if (!inSeason(f)) continue;
      if (run.controller.signal.aborted) return;
      content.checked = true;
      const info: Found = { traces: [], unanswered: false };
      extra.set(f.id, info);
      const tried = async <T>(work: () => Promise<T>): Promise<T | undefined> =>
        work().catch((err) => {
          log.error({ err, titleId: title.id }, "What speaks of a file could not be asked");
          info.unanswered = true;
          return undefined;
        });
      const add = (trace: Trace, text?: string) => {
        content.traces.push(trace);
        info.traces.push({ kind: trace.kind, text, claim: trace.claim });
      };
      const agrees = (c: Claim) => c.title === present.title && c.episodes.join() === present.episodes.join();

      const st = await fs.stat(onDisk(f.path)).catch(() => undefined);
      if (st) {
        const ops = await historyOf(db, f.path, st);
        const items = ops.flatMap((op) => (op.jobItemId ? (getItem(db, op.jobItemId) ?? []) : []));
        const reasons = items.flatMap((i) => [...i.reasons, ...((i.matchJson as MatchResult | null)?.reasons ?? [])]);
        const decided =
          reasons.some((r) => r === CHOSEN || r === BY_CHECK) ||
          items.some((i) => i.approved || i.overrideTarget || (i.matchJson as MatchResult | null)?.overridden);
        const names = ops.flatMap((op) => [op.fromPath, op.toPath]).filter((p) => !isParked(p));

        const original = ops.at(-1)?.fromPath;
        if (original) {
          const parsed = parse(path.join(path.basename(path.dirname(original)), path.basename(original)));
          const read = await tried(() => claimOf(parsed));
          // What the user chose stands: the name from before is no evidence against it, and it proves nothing for it either
          if (read && !(decided && !agrees(read.claim))) {
            const clear =
              read.direct &&
              !parsed.fromFolder &&
              !parsed.folderGuess &&
              (series ? parsed.episodes.length > 0 && parsed.kind.confidence >= SURE_STRUCTURE : parsed.year !== undefined);
            const solo = clear && !decided && items.length > 0;
            add({ kind: "history", claim: read.claim, source: "history", echo: agrees(read.claim), solo }, path.basename(original));
          }
        }

        const tags: ProbeInfo | undefined = await probe?.(f.path);
        const inner = tags?.tags?.title?.replace(/[\r\n/\\]+/g, " ").slice(0, 300);
        // Many programs write the present name there: that says nothing
        if (inner && normalizeTitle(inner) && !plain(f.path).includes(normalizeTitle(inner))) {
          const parsed = parseName(`${extractIds(inner).rest}.mkv`);
          const read = !parsed.extra && !parsed.sample ? await tried(() => claimOf(parsed)) : undefined;
          if (read) {
            const text = normalizeTitle(inner);
            const fromName = names.some((n) => plain(n) === text || (plain(n).length > 0 && text === plain(n)));
            const echo = reasons.includes(BY_INNER_TITLE) && agrees(read.claim);
            add({ kind: "inner", claim: read.claim, source: fromName ? "history" : "inner", echo }, inner);
          }
        }

        if (source && run.lookups === "on" && asked >= MAX_LOOKUPS) run.lookups = "capped";
        if (run.controller.signal.aborted) return;
        const hash = source && run.lookups === "on" ? await movieHash(f.path).catch(() => undefined) : undefined;
        if (!hash) info.hash = run.lookups === "on" || run.lookups === "off" || run.lookups === "nokey" ? undefined : "skipped";
        else {
          asked++;
          const identity = await source!.identify(hash).catch((err) => {
            log.error({ err, titleId: title.id }, "OpenSubtitles did not say what a file is");
            const scope = (err as { scope?: string }).scope;
            run.lookups = scope === "limit" || scope === "access" ? scope : "service";
            info.hash = "skipped";
            return undefined;
          });
          const claim = identity && (await tried(() => claimByHash(identity, f.season)));
          if (claim) add({ kind: "hash", claim, source: "hash", echo: reasons.includes(BY_FINGERPRINT) && agrees(claim) });
          else if (!info.hash) info.hash = "unknown";
        }

        const expected = times.get(f);
        const duration = f.media?.duration ?? tags?.duration;
        if (expected && duration) {
          const per = expected / episodesOf(f).length;
          content.fitsTime = (claim) => {
            // Of another film or series nobody said how long it runs
            if (claim.title !== own) return true;
            const want = per * Math.max(1, claim.episodes.length);
            return duration >= want * 0.7 && duration <= want / 0.7;
          };
        }
      }
      run.done++;
    }
    if (run.controller.signal.aborted) return;

    const titles = new Map<string, { best: MediaCandidate; episodes: EpisodeInfo[] }>();
    for (const [key, entry] of known) titles.set(key, await entry);
    const order = self.episodes
      .filter((e) => e.season > 0)
      .sort((a, b) => a.season - b.season || a.episode - b.episode)
      .map(keyOf);
    const indexOf = (c: Claim) => (c.title === own && c.episodes.length === 1 ? order.indexOf(c.episodes[0]!) : -1);
    const results = judgeContent(input, series ? { title: own, order } : undefined);
    const byId = new Map(files.map((f) => [f.id, f]));
    // The episode titles by the source's numbers, the code by the file's season
    const label = (claim: Claim, f: LibraryFileRow): Named => ({ ...named(claim, titles), code: codeOf(inNames(claim, f).episodes) });
    const nameOf = (id: number) => path.basename(byId.get(id)!.path);
    run.rows = results.map(({ target, occupiedBy, ...result }) => {
      const file = byId.get(result.id)!;
      const info = extra.get(result.id)!;
      const [kind, id, unknown] = target?.title.split(":") ?? [];
      const fixable = result.verdict === "other" && !occupiedBy && !unknown;
      if (fixable && target) {
        const episodes = target.episodes.map((k) => {
          const [season, episode] = k.split("x").map(Number) as [number, number];
          return { season, episode };
        });
        const to: DecidedMatch = { provider: title.provider, kind: kind as "movie" | "series", id: id!, episodes };
        run.decisions.set(result.id, { path: file.path, to });
      }
      const [from, to] = [indexOf(presentOf(file)), target ? indexOf(target) : -1];
      return {
        ...result,
        off: from >= 0 && to >= 0 && from !== to ? to - from : undefined,
        name: path.basename(file.path),
        now: label(presentOf(file), file),
        probably: target && label(target, file),
        fixable,
        occupiedBy: occupiedBy?.map(nameOf),
        traces: info.traces.map(({ claim, ...t }) => ({ ...t, says: label(claim, file) })),
        hash: info.hash,
        unanswered: info.unanswered,
      };
    });
  }

  /** The ticked suggestions as decisions of a preview job, like "correct names": nothing moves before the user runs it. */
  async fix(titleId: number, fileIds: number[]): Promise<{ jobId: number }> {
    const { db, jobs } = this.deps;
    const run = this.runs.get(titleId);
    const title = getLibraryTitle(db, titleId);
    if (!title || run?.state !== "done") throw new Error(OUTDATED);
    const files = new Map(listLibraryFiles(db, titleId).map((f) => [f.id, f]));
    const decided: Record<string, DecidedMatch> = {};
    for (const id of fileIds) {
      const decision = run.decisions.get(id);
      if (!decision || files.get(id)?.path !== decision.path) throw new Error(OUTDATED);
      const stat = await fs.lstat(decision.path).catch(() => undefined);
      if (!stat) throw new Error(OUTDATED);
      decided[decision.path] = { ...decision.to, file: { size: stat.size, mtime: Math.floor(stat.mtimeMs), inode: stat.ino } };
    }
    if (!Object.keys(decided).length) throw new Error(OUTDATED);
    const settings = getSettings(db);
    const root = await resolveInRoots(title.rootFolder, allowedRoots(settings));
    const formats = resolveFormats(settings, {});
    // A film that is found among the files of a series belongs to the films
    const movies = title.kind === "movie" ? undefined : resolveTargets(settings).movie;
    const job = await jobs.create({
      paths: [root],
      config: {
        mode: "media",
        media: "video",
        template: { movie: formats.movie.template, episode: formats.series.template, album: formats.album.template },
        formats: { movie: formats.movie.id, series: formats.series.id, album: formats.album.id },
        rules: [],
        action: "test",
        conflictPolicy: "skip",
        targets: { movie: movies ?? root, series: root },
        files: Object.keys(decided),
        decided,
        provider: title.kind === "series" ? title.provider : undefined,
        order: title.order,
      },
    });
    return { jobId: job.id };
  }
}

/** The matches of the files a job was told about (`config.decided`), by the key of the input. */
export async function decidedMatches(
  deps: Pick<JobServiceDeps, "provider">,
  settings: ReturnType<typeof getSettings>,
  inputs: { key: string; file: string }[],
  decided: Record<string, DecidedMatch>,
  options: { language: string; order?: "aired" | "dvd" | "absolute" },
): Promise<Map<string, MatchResult>> {
  const results = new Map<string, MatchResult>();
  const lists = new Map<string, Promise<[MediaCandidate, EpisodeInfo[]]>>();
  for (const { key, file } of inputs) {
    const to = decided[file];
    if (!to) continue;
    let list = lists.get(`${to.provider} ${to.kind} ${to.id}`);
    if (!list) {
      const provider = deps.provider(settings, { series: to.provider, movies: to.provider as "tmdb" });
      if (!provider) throw new Error(msg("jobs_error_noProvider"));
      list = Promise.all([
        provider.details(to.kind, to.id, { language: options.language }),
        to.kind === "series" ? provider.episodes(to.id, options) : [],
      ]);
      lists.set(`${to.provider} ${to.kind} ${to.id}`, list);
    }
    const [best, all] = await list;
    const episodes = to.episodes.map((e) => all.find((a) => a.season === e.season && a.episode === e.episode) ?? e);
    results.set(key, { best, episodes, alternatives: [], confidence: 1, reasons: [BY_CHECK], overridden: true });
  }
  return results;
}
