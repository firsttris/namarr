/**
 * When intros, recaps and end credits run, from IntroDB's open data: downloaded on this server only when turned on, so
 * nobody is told what is in the library. No key. ODbL, IntroDB asks to be named; only the titles of the library are kept.
 * https://data.introdb.app/latest/manifest.json
 */
import { createHash } from "node:crypto";
import { promisify } from "node:util";
import { gunzip } from "node:zlib";
import { msg } from "@namarr/core/i18n";
import {
  type Db,
  getSettings,
  type IntroDbSegmentRow,
  listIntroDbTitles,
  listLibraryTitles,
  replaceIntroDbSegments,
  type Settings,
  setSettings,
} from "@namarr/db";
import { z } from "zod";
import { APP_VERSION } from "~/lib/version";
import { getHttps } from "./imdb.server.ts";
import type { FetchLike } from "./media-state.server.ts";
import { errorCode } from "./notify.server.ts";

export const MANIFEST_URL = "https://data.introdb.app/latest/manifest.json";
export const SEGMENTS_URL = "https://data.introdb.app/latest/segments.csv.gz";
const HEADER = "imdb_id,is_movie,season,episode,segment,start_ms,end_ms,confidence,submission_count,updated_at";
const SEGMENTS = new Set(["intro", "recap", "outro", "post_credits"]);
const DAY_MS = 24 * 3600_000;
const TIMEOUT_MS = 10 * 60_000;

/** The file is some 2 MB, 12 unpacked: far above that it is not the file. */
const MAX_MANIFEST = 100_000;
const MAX_BYTES = 50_000_000;
const MAX_UNPACKED = 500_000_000;

const manifestSchema = z.object({
  schema_version: z.literal(1),
  files: z.array(z.object({ name: z.string(), bytes: z.number().int().positive(), sha256: z.string().regex(/^[0-9a-f]{64}$/) })),
});

type Deps = {
  db: Db;
  log: { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
  fetch?: FetchLike;
  now?: () => number;
  /** Run before a download: the films need their IMDb IDs first. */
  before?: () => Promise<unknown>;
};

class Unusable extends Error {}
class Refused extends Error {
  constructor(readonly status: number) {
    super(`HTTP ${status}`);
  }
}

/** The whole body, never more than `max` bytes of it. */
async function bytesOf(res: Response, max: number): Promise<Buffer> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.length;
    if (size > max) throw new Unusable();
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

const number = (value: string | undefined) => (value && /^\d{1,9}$/.test(value) ? Number(value) : undefined);

/** The rows of the titles in `wanted`; a text that is not the file throws. */
function parseSegments(csv: string, wanted: Set<string>): IntroDbSegmentRow[] {
  const lines = csv.split("\n").map((line) => line.replace(/\r$/, ""));
  if (lines[0] !== HEADER) throw new Unusable();
  const found: IntroDbSegmentRow[] = [];
  let rows = 0;
  for (const line of lines.slice(1)) {
    const [imdbId = "", movie, season, episode, segment = "", start, end] = line.split(",");
    if (!/^tt\d+$/.test(imdbId)) continue;
    rows++;
    const startMs = number(start);
    // An unknown segment is for a later version; an empty end is no end, never a zero
    if (!wanted.has(imdbId) || !SEGMENTS.has(segment) || startMs === undefined) continue;
    const at = movie === "t" ? { season: -1, episode: -1 } : { season: number(season), episode: number(episode) };
    if (at.season === undefined || at.episode === undefined) continue;
    found.push({ imdbId, season: at.season, episode: at.episode, segment, startMs, endMs: number(end) ?? null });
  }
  if (!rows) throw new Unusable();
  return found;
}

export class IntroDb {
  private running?: Promise<void>;

  constructor(private readonly deps: Deps) {}

  status() {
    const state = getSettings(this.deps.db).introdb;
    return { enabled: Boolean(state?.enabled), at: state?.at, error: state?.error, busy: Boolean(this.running) };
  }

  /** Turning it on downloads at once; turning it off deletes the times held. */
  setEnabled(enabled: boolean): void {
    const state = getSettings(this.deps.db).introdb;
    setSettings(this.deps.db, { introdb: enabled ? { ...state, enabled, error: undefined } : { enabled } });
    if (!enabled) replaceIntroDbSegments(this.deps.db, []);
    else void this.refresh(true);
  }

  /** At most once a day, unless `now` or a title is new. Says in the settings what came of it; never throws. */
  refresh(now = false): Promise<void> {
    this.running ??= this.run(now).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  private note(values: Partial<NonNullable<Settings["introdb"]>>) {
    const introdb = getSettings(this.deps.db).introdb;
    if (introdb?.enabled) setSettings(this.deps.db, { introdb: { ...introdb, ...values } });
  }

  private async get(url: string): Promise<Response> {
    const res = await getHttps(this.deps.fetch ?? fetch, url, {
      headers: { "user-agent": `namarr/${APP_VERSION}` },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!res.ok || !res.body) throw new Refused(res.status);
    return res;
  }

  private async run(forced: boolean): Promise<void> {
    const { db, log } = this.deps;
    const time = this.deps.now ?? Date.now;
    const state = getSettings(db).introdb;
    if (!state?.enabled) return;
    const wantedNow = () => new Set(listLibraryTitles(db).flatMap((t) => (t.imdbId ? [t.imdbId] : [])));
    // Read anew each time: turned off and on while this waits, nothing is held any more
    const holdsAll = (wanted: Set<string>) => {
      const held = new Set(listIntroDbTitles(db));
      return [...wanted].every((id) => held.has(id));
    };
    const recent = !forced && state.checkedAt && time() - state.checkedAt < DAY_MS;
    // A new title does not wait a day; after an error everything does
    if (recent && (state.error || holdsAll(wantedNow()))) return;
    try {
      await this.deps.before?.();
      const wanted = wantedNow();
      if (!wanted.size) return;
      this.note({ checkedAt: time() });
      const manifest = manifestSchema.parse(JSON.parse((await bytesOf(await this.get(MANIFEST_URL), MAX_MANIFEST)).toString("utf8")));
      const file = manifest.files.find((f) => f.name === "segments.csv.gz");
      if (!file || file.bytes > MAX_BYTES) throw new Unusable();
      if (holdsAll(wanted) && file.sha256 === getSettings(db).introdb?.sha256) {
        this.note({ at: time(), error: undefined });
        return;
      }
      const data = await bytesOf(await this.get(SEGMENTS_URL), file.bytes);
      if (createHash("sha256").update(data).digest("hex") !== file.sha256) throw new Unusable();
      const csv = await promisify(gunzip)(data, { maxOutputLength: MAX_UNPACKED });
      const found = parseSegments(csv.toString("utf8"), wanted);
      // Turned off meanwhile
      if (!getSettings(db).introdb?.enabled) return;
      const known = new Set(found.map((r) => r.imdbId));
      const nothing = [...wanted].filter((id) => !known.has(id));
      replaceIntroDbSegments(db, [
        ...found,
        ...nothing.map((imdbId) => ({ imdbId, season: -1, episode: -1, segment: "", startMs: 0, endMs: null })),
      ]);
      this.note({ at: time(), sha256: file.sha256, error: undefined });
      log.info({ wanted: wanted.size, found: known.size }, "IntroDB times read");
    } catch (err) {
      log.error({ err }, "IntroDB's times could not be read");
      const code = (err as { code?: unknown }).code;
      const unreachable = typeof code === "string" && !code.startsWith("ERR_") && !code.startsWith("Z_");
      this.note({
        error:
          err instanceof Refused
            ? msg("segments_error_http", { status: err.status })
            : unreachable || (err as Error).name === "TimeoutError"
              ? msg("segments_error_unreachable", { detail: errorCode(err) })
              : msg("segments_error_file"),
      });
    }
  }
}
