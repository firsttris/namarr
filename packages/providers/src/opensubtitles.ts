import * as fs from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import type { FileIdentity } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import { ProviderError, ProviderHttp, retryAfterMs } from "./http.ts";

// OpenSubtitles, REST API v1: https://opensubtitles.stoplight.io/docs/opensubtitles-api

const DOMAIN = "opensubtitles.com";
const API_HOST = `api.${DOMAIN}`;
/** Far more than a subtitle or a page of results needs, before and after unpacking. */
const MAX_BYTES = 5 * 1024 * 1024;
const MAX_REDIRECTS = 3;

/**
 * file: only this subtitle; limit: nothing more before `retryAt`; access: key or account refused; service: no usable
 * answer, later perhaps.
 */
export type SubtitleErrorScope = "file" | "limit" | "access" | "service";

/** Read `scope`, not `instanceof`: the server modules exist twice (see AGENTS.md). */
export class SubtitleError extends ProviderError {
  constructor(
    message: string,
    readonly scope: SubtitleErrorScope,
    readonly retryAt?: number,
    /** For `file` and `access`: it may work later, so this alone proves nothing. */
    readonly passing = false,
  ) {
    super(message);
  }
}

export type Subtitle = {
  fileId: number;
  language: string;
  /** Made for exactly this file. */
  hash: boolean;
  /** Translated by a machine or an AI. */
  machine: boolean;
  hearingImpaired: boolean;
  trusted: boolean;
  downloads: number;
};

/**
 * The IDs of a movie, or of the series with season and episode as the source of the ID counts them. `series` alone:
 * the episode is not certain, which is enough to refuse a wrong title but not to search.
 */
export type SubtitleTitle = { tmdb?: string; imdb?: string; series?: boolean; season?: number; episode?: number };

export type SubtitleDownload = { bytes: Uint8Array; remaining?: number; resetAt?: number };

export type OpenSubtitlesOptions = {
  apiKey: string;
  user: string;
  password: string;
  /** For the User-Agent the API asks for. */
  version: string;
  fetch?: typeof fetch;
  /** One login per second is the tightest limit of the API. */
  minTime?: number;
};

type Json = Record<string, unknown>;
const isJson = (v: unknown): v is Json => typeof v === "object" && v !== null && !Array.isArray(v);
const isId = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) > 0;

/** Only OpenSubtitles itself over https, whatever an answer says. */
function isOwn(address: string): boolean {
  if (!URL.canParse(address)) return false;
  const { protocol, hostname, port, username, password } = new URL(address);
  return protocol === "https:" && !port && !username && !password && (hostname === DOMAIN || hostname.endsWith(`.${DOMAIN}`));
}

const wrongAddress = () => new SubtitleError(msg("providers_opensubtitles_address"), "service");
const tooLarge = () => new SubtitleError(msg("providers_opensubtitles_tooLarge"), "file");

/** `fetch` that leaves neither OpenSubtitles nor the size limit. */
function guarded(fetchImpl: typeof fetch): typeof fetch {
  return (async (input: string, init?: RequestInit) => {
    let url = String(input);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!isOwn(url)) throw wrongAddress();
      const res = await fetchImpl(url, { ...init, redirect: "manual" });
      if (![301, 302, 303, 307, 308].includes(res.status)) {
        return new Response(await capped(res), { status: res.status, headers: res.headers });
      }
      await res.body?.cancel();
      const location = res.headers.get("location") ?? "";
      if ((init?.method ?? "GET") !== "GET" || !URL.canParse(location, url)) throw wrongAddress();
      url = String(new URL(location, url));
    }
    throw wrongAddress();
  }) as typeof fetch;
}

async function capped(res: Response): Promise<Uint8Array<ArrayBuffer> | null> {
  if (!res.body) return null;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body as unknown as AsyncIterable<Uint8Array>) {
    size += chunk.byteLength;
    if (size > MAX_BYTES) throw tooLarge();
    chunks.push(chunk);
  }
  return size ? new Uint8Array(Buffer.concat(chunks)) : null;
}

/** One client per account, one request at a time. */
export class OpenSubtitles {
  private readonly http: ProviderHttp;
  private session?: { token: string; host: string };

  constructor(private readonly options: OpenSubtitlesOptions) {
    this.http = new ProviderHttp("opensubtitles", {
      fetch: guarded(options.fetch ?? fetch),
      minTime: options.minTime ?? 1000,
      maxConcurrent: 1,
      sharedLimit: options.minTime === undefined,
      // Who asks decides when to go on: a limit may last until tomorrow, and a repeated download may count twice
      retryStatuses: [],
      retries: 0,
    });
  }

  /** Subtitles made for exactly this file. Users enter the hashes: one filed under another title than `known` is wrong. */
  async byHash(hash: string, languages: string[], known: SubtitleTitle = {}): Promise<Subtitle[]> {
    const found = await this.search({ moviehash: hash, languages: [...languages].sort().join(",") });
    return found.flatMap((a) => (a.moviehash_match === true && fits(a.feature_details, known) ? toSubtitle(a) : []));
  }

  /** The title others have filed this very file under; undefined when nobody knows it or they do not agree. Needs only the key. */
  async identify(hash: string): Promise<FileIdentity | undefined> {
    const found = await this.search({ moviehash: hash });
    const titles = found.flatMap((a) => (a.moviehash_match === true ? [identityOf(a.feature_details)] : []));
    const [first] = titles;
    return first && titles.every((t) => JSON.stringify(t) === JSON.stringify(first)) ? first : undefined;
  }

  /** Subtitles of the title in one language: a page holds only the first 50, of all languages together. */
  async byId(title: SubtitleTitle, language: string): Promise<Subtitle[]> {
    const [id] = idsOf(title);
    const { season, episode } = title;
    if (!id || (isSeries(title) && (season === undefined || episode === undefined))) return [];
    const [key, value] = id;
    // The type too: TMDB numbers movies and series separately
    const wanted = isSeries(title)
      ? { [`parent_${key}`]: value, season_number: season, episode_number: episode, type: "episode" }
      : { [key]: value, type: "movie" };
    const found = await this.search({ ...wanted, languages: language });
    return found.filter((a) => fits(a.feature_details, title)).flatMap(toSubtitle);
  }

  /** Counts against the daily limit of the account. */
  async download(fileId: number): Promise<SubtitleDownload> {
    const ask = async () => {
      const { token, host } = await this.login();
      return this.api("POST", "/download", { host, token, body: { file_id: fileId, sub_format: "srt" } });
    };
    let res = await ask();
    if (res.status === 401) {
      // The login ran out
      this.session = undefined;
      res = await ask();
    }
    const answer = await this.json(res).catch(() => undefined);
    const resetAt = Date.parse(String(answer?.reset_time_utc)) || undefined;
    if (res.status === 406) throw new SubtitleError(msg("providers_opensubtitles_quota"), "limit", resetAt);
    // Its number is refused, not we
    if ([400, 404, 410, 422].includes(res.status)) throw noFile(res.status);
    this.refused(res);
    if (!answer) throw noAnswer(res.status);
    const bytes = subtitleBytes(unpacked(await this.file(String(answer.link ?? ""))));
    return { bytes, remaining: typeof answer.remaining === "number" ? answer.remaining : undefined, resetAt };
  }

  /** Whatever is wrong with one link says nothing about the others. */
  private async file(link: string): Promise<Uint8Array> {
    const res = await this.http.request(link, { headers: { "user-agent": this.agent } }).catch((e: Error & { scope?: string }) => {
      throw e.scope === "file" ? e : new SubtitleError(e.message, "file", undefined, e.scope === undefined);
    });
    if (res.status === 429) this.refused(res);
    if (!res.ok) throw noFile(res.status, res.status >= 500);
    return new Uint8Array(await res.arrayBuffer());
  }

  /** Signs in anew, as a test of key and account. */
  async check(): Promise<{ downloads?: number }> {
    this.session = undefined;
    const { downloads } = await this.login();
    return { downloads };
  }

  private get agent() {
    return `namarr v${this.options.version}`;
  }

  private async login(): Promise<{ token: string; host: string; downloads?: number }> {
    if (this.session) return this.session;
    const { user, password } = this.options;
    const res = await this.api("POST", "/login", { body: { username: user, password } });
    if (res.status === 401) throw new SubtitleError(msg("providers_opensubtitles_login"), "access");
    this.refused(res);
    const answer = await this.json(res);
    if (typeof answer.token !== "string" || !answer.token) throw noAnswer(res.status);
    // Paying accounts get a server of their own
    const base = `https://${String(answer.base_url ?? "").replace(/^https:\/\//, "")}`;
    const host = isOwn(base) ? new URL(base).hostname : API_HOST;
    this.session = { token: answer.token, host };
    const allowed = isJson(answer.user) ? answer.user.allowed_downloads : undefined;
    return { ...this.session, downloads: typeof allowed === "number" ? allowed : undefined };
  }

  private async search(query: Json): Promise<Json[]> {
    // In alphabetical order: the API redirects any other
    const params = Object.entries({ machine_translated: "include", ...query }).sort(([a], [b]) => (a < b ? -1 : 1));
    const res = await this.api("GET", `/subtitles?${new URLSearchParams(params.map(([k, v]) => [k, String(v)]))}`);
    this.refused(res);
    const { data } = await this.json(res);
    if (!Array.isArray(data)) throw noAnswer(res.status);
    return data.flatMap((d) => (isJson(d) && isJson(d.attributes) ? [d.attributes] : []));
  }

  private api(method: "GET" | "POST", path: string, { host = API_HOST, token, body }: { host?: string; token?: string; body?: Json } = {}) {
    return this.http.request(`https://${host}/api/v1${path}`, {
      method,
      headers: {
        accept: "application/json",
        "api-key": this.options.apiKey,
        "user-agent": this.agent,
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(body ? { "content-type": "application/json" } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
  }

  /** What an answer that is none means. Never its text: it may repeat what was sent. */
  private refused(res: Response) {
    if (res.ok) return;
    if (res.status === 429) {
      throw new SubtitleError(
        msg("providers_opensubtitles_tooMany"),
        "limit",
        Date.now() + retryAfterMs(res.headers.get("retry-after") ?? "60"),
      );
    }
    // 403 also comes from the protection in front of the service
    if (res.status === 401 || res.status === 403)
      throw new SubtitleError(msg("providers_opensubtitles_key"), "access", undefined, res.status === 403);
    throw noAnswer(res.status);
  }

  private async json(res: Response): Promise<Json> {
    const value = await res.json().catch(() => undefined);
    if (!isJson(value)) throw noAnswer(res.status);
    return value;
  }
}

const noAnswer = (status: number) => new SubtitleError(msg("providers_opensubtitles_http", { status }), "service");

const noFile = (status: number, passing = false) =>
  new SubtitleError(msg("providers_opensubtitles_http", { status }), "file", undefined, passing);

const isSeries = (t: SubtitleTitle) => t.series === true || t.season !== undefined;
const idsOf = ({ tmdb, imdb }: SubtitleTitle): [key: string, value: number][] =>
  [["tmdb_id", Number(tmdb)] as [string, number], ["imdb_id", Number(imdb?.replace(/^tt/, ""))] as [string, number]].filter(([, v]) =>
    isId(v),
  );

function identityOf(feature: unknown): FileIdentity | undefined {
  if (!isJson(feature)) return undefined;
  const type = String(feature.feature_type).toLowerCase();
  if (type !== "movie" && type !== "episode") return undefined;
  const of = type === "movie" ? "" : "parent_";
  const [tmdb, imdb] = [feature[`${of}tmdb_id`], feature[`${of}imdb_id`]];
  const ids = { ...(isId(tmdb) ? { tmdb: String(tmdb) } : {}), ...(isId(imdb) ? { imdb: `tt${String(imdb).padStart(7, "0")}` } : {}) };
  if (!isId(tmdb) && !isId(imdb)) return undefined;
  if (type === "movie") return { kind: "movie", ids };
  const { season_number: season, episode_number: episode } = feature;
  return { kind: "series", ids, ...(Number.isSafeInteger(season) && isId(episode) ? { season: season as number, episode } : {}) };
}

/** What an answer says about its title must not contradict what is known. */
function fits(feature: unknown, title: SubtitleTitle): boolean {
  const ids = idsOf(title);
  if (!isJson(feature) || !ids.length) return true;
  const series = isSeries(title);
  const same = (key: string, v: unknown) => (feature[key] === undefined || feature[key] === null ? undefined : feature[key] === v);
  if (typeof feature.feature_type === "string" && (feature.feature_type.toLowerCase() === "movie") === series) return false;
  if (same("season_number", title.season ?? feature.season_number) === false) return false;
  if (same("episode_number", title.episode ?? feature.episode_number) === false) return false;
  const known = ids.map(([key, v]) => same(series ? `parent_${key}` : key, v)).filter((s) => s !== undefined);
  return !known.length || known.includes(true);
}

/** Not those with only the foreign parts, nor those split over several files. */
function toSubtitle(a: Json): Subtitle[] {
  const [file, ...more] = Array.isArray(a.files) ? a.files : [];
  if (!isJson(file) || more.length || !isId(file.file_id) || typeof a.language !== "string" || a.foreign_parts_only === true) return [];
  return [
    {
      fileId: file.file_id,
      language: a.language.toLowerCase(),
      hash: a.moviehash_match === true,
      machine: a.machine_translated === true || a.ai_translated === true,
      hearingImpaired: a.hearing_impaired === true,
      trusted: a.from_trusted === true,
      downloads: Number(a.download_count) || 0,
    },
  ];
}

/** Those in a language, the best first: for this very file, by a human, without notes for the deaf, then what others trusted and took. */
export function ranked(found: Subtitle[], language: string): Subtitle[] {
  const rank = (s: Subtitle) => [s.hash, !s.machine, !s.hearingImpaired, s.trusted, s.downloads].map(Number);
  return found
    .filter((s) => s.language === language)
    .sort((a, b) => {
      const [x, y] = [rank(a), rank(b)];
      const i = x.findIndex((v, k) => v !== y[k]);
      return i < 0 ? 0 : y[i]! - x[i]!;
    });
}

function unpacked(bytes: Uint8Array): Uint8Array {
  if (bytes[0] !== 0x1f || bytes[1] !== 0x8b) return bytes;
  try {
    return gunzipSync(bytes, { maxOutputLength: MAX_BYTES });
  } catch (e) {
    if ((e as { code?: string }).code === "ERR_BUFFER_TOO_LARGE") throw tooLarge();
    throw noSubtitle();
  }
}

const noSubtitle = () => new SubtitleError(msg("providers_opensubtitles_noSubtitle"), "file");
const TIMING = /^\s*\d{1,3}:\d\d:\d\d[,.]\d{1,3}\s*-->\s*\d{1,3}:\d\d:\d\d/;
/** Line by line: over a whole text, `^\s*` takes minutes for a file of line breaks. */
const hasTiming = (text: string) => text.split(/\r\n?|\n/).some((line) => TIMING.test(line));

const decoded = (bytes: Uint8Array, encoding: "utf-8" | "utf-16le" | "utf-16be") => {
  try {
    return new TextDecoder(encoding, { fatal: true }).decode(bytes);
  } catch {
    return undefined;
  }
};

/** An SRT file as UTF-8 where its encoding is certain, else its bytes as they are; throws when it is none. */
export function subtitleBytes(bytes: Uint8Array): Uint8Array {
  const mark = `${bytes[0]} ${bytes[1]}`;
  const text = decoded(bytes, mark === "255 254" ? "utf-16le" : mark === "254 255" ? "utf-16be" : "utf-8");
  const readable = text ?? Buffer.from(bytes).toString("latin1");
  if (readable.includes("\0") || !hasTiming(readable)) throw noSubtitle();
  return text === undefined ? bytes : new TextEncoder().encode(text);
}

const BLOCK = 64 * 1024;

/** OpenSubtitles' hash: the size plus the first and last 64 KiB, added up as 64-bit numbers. Undefined for a smaller file. */
export async function movieHash(file: string): Promise<string | undefined> {
  const handle = await fs.open(file, "r");
  try {
    const { size } = await handle.stat();
    if (size < 2 * BLOCK) return undefined;
    let sum = BigInt(size);
    for (const at of [0, size - BLOCK]) {
      const block = Buffer.alloc(BLOCK);
      for (let done = 0; done < BLOCK; ) {
        const { bytesRead } = await handle.read(block, done, BLOCK - done, at + done);
        if (!bytesRead) return undefined;
        done += bytesRead;
      }
      for (let i = 0; i < BLOCK; i += 8) sum += block.readBigUInt64LE(i);
    }
    return BigInt.asUintN(64, sum).toString(16).padStart(16, "0");
  } finally {
    await handle.close();
  }
}
