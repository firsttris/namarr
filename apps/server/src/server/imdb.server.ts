/**
 * IMDb's ratings from the daily dataset title.ratings.tsv.gz, downloaded on this server only when turned on. No key.
 * IMDb allows personal and non-commercial use and asks to be named; only the titles of the library are kept.
 * https://developer.imdb.com/non-commercial-datasets/
 */
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { msg } from "@namarr/core/i18n";
import {
  type Db,
  getSettings,
  type ImdbRating,
  listImdbRatings,
  listLibraryTitles,
  replaceImdbRatings,
  type Settings,
  setSettings,
} from "@namarr/db";
import { APP_VERSION } from "~/lib/version";
import type { FetchLike } from "./media-state.server.ts";
import { errorCode } from "./notify.server.ts";

export const RATINGS_URL = "https://datasets.imdbws.com/title.ratings.tsv.gz";
const HEADER = "tconst\taverageRating\tnumVotes";
const DAY_MS = 24 * 3600_000;
const TIMEOUT_MS = 10 * 60_000;

type Deps = {
  db: Db;
  log: { info: (o: object, m?: string) => void; error: (o: object, m?: string) => void };
  fetch?: FetchLike;
  now?: () => number;
  /** Run before a download: the films need their IMDb IDs first. */
  before?: () => Promise<unknown>;
};

class Unusable extends Error {}

/** The dataset is some 30 MB unpacked, with lines of 30 bytes: far above that it is not the dataset. */
const MAX_BYTES = 500_000_000;
const MAX_LINE = 1000;

/** The rows of `wanted`; a file that is not the dataset, ends early or has no end throws. */
async function parseRatings(body: ReadableStream<Uint8Array>, wanted: Set<string>): Promise<Map<string, ImdbRating>> {
  const source = Readable.fromWeb(body as unknown as Parameters<typeof Readable.fromWeb>[0]);
  const unzipped = createGunzip();
  source.on("error", (e) => unzipped.destroy(e));
  source.pipe(unzipped).setEncoding("utf8");
  const found = new Map<string, ImdbRating>();
  let header = false;
  let rows = 0;
  let bytes = 0;
  let rest = "";
  const read = (line: string) => {
    if (!header) {
      if (line !== HEADER) throw new Unusable();
      header = true;
      return;
    }
    const [imdbId = "", rating = "", votes = ""] = line.split("\t");
    if (!/^tt\d+$/.test(imdbId)) return;
    rows++;
    // An empty field and \N are no value, never a zero
    if (!wanted.has(imdbId) || !/^\d+(\.\d+)?$/.test(rating) || !/^\d+$/.test(votes) || Number(rating) > 10) return;
    found.set(imdbId, { imdbId, rating: Number(rating), votes: Number(votes) });
  };
  try {
    for await (const chunk of unzipped as AsyncIterable<string>) {
      bytes += chunk.length;
      const lines = (rest + chunk).split("\n");
      rest = lines.pop()!;
      if (bytes > MAX_BYTES || rest.length > MAX_LINE) throw new Unusable();
      for (const line of lines) read(line.replace(/\r$/, ""));
    }
    if (rest) read(rest);
  } finally {
    source.destroy();
  }
  if (!rows) throw new Unusable();
  return found;
}

export class ImdbRatings {
  private running?: Promise<void>;

  constructor(private readonly deps: Deps) {}

  get busy() {
    return Boolean(this.running);
  }

  /** At most once a day, unless `now`. Says in the settings what came of it; never throws. */
  refresh(now = false): Promise<void> {
    this.running ??= this.run(now).finally(() => {
      this.running = undefined;
    });
    return this.running;
  }

  /** Redirects are followed to https only. */
  private async get(url: string, init: RequestInit): Promise<Response> {
    for (let hops = 0; ; hops++) {
      const res = await (this.deps.fetch ?? fetch)(url, { ...init, redirect: "manual" });
      const to = res.headers.get("location");
      if (res.status < 300 || res.status >= 400 || res.status === 304 || !to || hops >= 3) return res;
      const next = new URL(to, url);
      if (next.protocol !== "https:") return res;
      url = next.href;
    }
  }

  private note(values: Partial<NonNullable<Settings["imdb"]>>) {
    const imdb = getSettings(this.deps.db).imdb;
    if (imdb) setSettings(this.deps.db, { imdb: { ...imdb, ...values } });
  }

  private async run(forced: boolean): Promise<void> {
    const { db, log } = this.deps;
    const time = this.deps.now ?? Date.now;
    const state = getSettings(db).imdb;
    if (!state?.enabled || (!forced && state.checkedAt && time() - state.checkedAt < DAY_MS)) return;
    try {
      await this.deps.before?.();
      const wanted = new Set(listLibraryTitles(db).flatMap((t) => (t.kind === "movie" && t.imdbId ? [t.imdbId] : [])));
      if (!wanted.size) return;
      const before = listImdbRatings(db);
      const held = new Set(before.map((r) => r.imdbId));
      // Only what changed, unless a film is here that was not asked for last time
      const complete = [...wanted].every((id) => held.has(id));
      const headers: Record<string, string> = { "user-agent": `namarr/${APP_VERSION}` };
      if (complete && state.modified) headers["if-modified-since"] = state.modified;
      if (complete && state.etag) headers["if-none-match"] = state.etag;
      this.note({ checkedAt: time() });
      let res: Response;
      try {
        res = await this.get(RATINGS_URL, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
      } catch (e) {
        this.note({ error: msg("sort_imdb_unreachable", { detail: errorCode(e) }) });
        return;
      }
      if (res.status === 304) {
        this.note({ at: time(), error: undefined });
        return;
      }
      if (!res.ok || !res.body) {
        this.note({ error: msg("sort_imdb_http", { status: res.status }) });
        return;
      }
      const found = await parseRatings(res.body, wanted);
      // A file without a single one of the films rated so far is not the dataset
      const rated = before.filter((r) => r.rating !== null && wanted.has(r.imdbId));
      if (rated.length && !rated.some((r) => found.has(r.imdbId))) throw new Unusable();
      replaceImdbRatings(
        db,
        [...wanted].map((imdbId) => found.get(imdbId) ?? { imdbId, rating: null, votes: null }),
      );
      this.note({
        at: time(),
        modified: res.headers.get("last-modified") ?? undefined,
        etag: res.headers.get("etag") ?? undefined,
        error: undefined,
      });
      log.info({ wanted: wanted.size, found: found.size }, "IMDb ratings read");
    } catch (err) {
      log.error({ err }, "The IMDb ratings could not be read");
      this.note({ error: msg("sort_imdb_file") });
    }
  }
}
