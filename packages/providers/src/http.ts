import { gunzipSync } from "node:zlib";
import type { AnswerListener } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import Bottleneck from "bottleneck";
import { MemoryCache, type ProviderCache } from "./cache.ts";

export class ProviderError extends Error {
  constructor(
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "ProviderError";
  }
}

export type HttpOptions = {
  cache?: ProviderCache;
  fetch?: typeof fetch;
  /** Minimum pause between two requests in milliseconds. */
  minTime: number;
  maxConcurrent?: number;
  /** Statuses that wait for `retry-after` and try again (up to three times). Default: 429. */
  retryStatuses?: number[];
  /** Tries after a server error (5xx) or a lost connection. Default 2; 0 for a source that bans who asks too often. */
  retries?: number;
  /** Pause before the first of them; it doubles each time, plus up to half of it at random. Only tests lower it. */
  retryDelayMs?: number;
  /** A request without an answer after this is given up: the jobs behind it wait too. */
  timeoutMs?: number;
  /** Asked right before each request leaves the queue; throws when none may be sent now. */
  guard?: () => Promise<void>;
  /** One limiter for every client of this source in the process: for a source that bans who asks too often. */
  sharedLimit?: boolean;
};

/** On globalThis: server.ts and the Start bundle each carry a copy of this module. */
const holder = globalThis as { [key: symbol]: Map<string, Bottleneck> | undefined };
const LIMITERS = Symbol.for("namarr.limiters");
holder[LIMITERS] ??= new Map();
const sharedLimiters = holder[LIMITERS];

const MISSING = { namarrMissing: true } as const;
const MISSING_TTL_S = 3600;
/** The longest pause between two tries, whatever `retry-after` says. */
const MAX_PAUSE_MS = 10_000;
const isMissing = (v: unknown) => typeof v === "object" && v !== null && (v as { namarrMissing?: boolean }).namarrMissing === true;

/** Rate limit, response cache and 429 retries, shared by the providers. */
export class ProviderHttp {
  private readonly limiter: Bottleneck;
  readonly cache: ProviderCache;
  private readonly fetchImpl: typeof fetch;
  private readonly retryStatuses: number[];
  private readonly minTime: number;
  private readonly retries: number;
  private readonly retryDelayMs: number;
  private readonly timeoutMs: number;
  private readonly guard?: () => Promise<void>;
  private readonly listeners = new Set<AnswerListener>();
  /** Requests on their way, by cache key: who asks for the same meanwhile gets the same answer. */
  private readonly loading = new Map<string, Promise<unknown>>();

  constructor(
    private readonly provider: string,
    options: HttpOptions,
  ) {
    const key = `${provider}|${options.minTime}`;
    this.limiter =
      (options.sharedLimit && sharedLimiters.get(key)) ||
      new Bottleneck({ maxConcurrent: options.maxConcurrent ?? 4, minTime: options.minTime });
    if (options.sharedLimit) sharedLimiters.set(key, this.limiter);
    this.cache = options.cache ?? new MemoryCache();
    this.fetchImpl = options.fetch ?? fetch;
    this.retryStatuses = options.retryStatuses ?? [429];
    this.minTime = options.minTime;
    this.retries = options.retries ?? 2;
    this.retryDelayMs = options.retryDelayMs ?? 500;
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.guard = options.guard;
  }

  /** See `MetadataProvider.onAnswer`. */
  readonly onAnswer = (listener: AnswerListener) => {
    this.listeners.add(listener);
    return () => void this.listeners.delete(listener);
  };

  private answered(waitMs = 0) {
    for (const listener of this.listeners) listener(waitMs);
  }

  /**
   * The cached value for `key`, or loads and caches it; the same key asked for twice at once is loaded once.
   * `load` answering undefined (404: no such translation, no such ID) is remembered too, for at most
   * an hour, so a missing translation is not asked for on every run.
   */
  cached<T>(key: string, ttlSeconds: number, load: () => Promise<T>, fresh = false): Promise<T> {
    // Who wants it fresh does not wait for one that may answer from the cache
    const waiting = fresh ? `fresh:${key}` : key;
    const running = this.loading.get(waiting);
    if (running) return running as Promise<T>;
    const promise = this.loadCached(key, ttlSeconds, load, fresh).finally(() => this.loading.delete(waiting));
    this.loading.set(waiting, promise);
    return promise;
  }

  private async loadCached<T>(key: string, ttlSeconds: number, load: () => Promise<T>, fresh: boolean): Promise<T> {
    const hit = fresh ? undefined : await this.cache.get(this.provider, key);
    if (isMissing(hit)) return undefined as T;
    if (hit !== undefined) return hit as T;
    const value = await load();
    if (value !== undefined) await this.cache.set(this.provider, key, value, ttlSeconds);
    else await this.cache.set(this.provider, key, MISSING, Math.min(ttlSeconds, MISSING_TTL_S));
    return value;
  }

  /**
   * A rate-limited request. A retry status (429) waits for `retry-after` up to three times, a server error or
   * a lost connection is tried again after a short pause. `timeoutMs` for an answer that is large.
   */
  request(url: string, init: RequestInit = {}, timeoutMs = this.timeoutMs): Promise<Response> {
    return this.limiter.schedule(async () => {
      await this.guard?.();
      return this.send(url, init, timeoutMs, 0);
    });
  }

  private async send(url: string, init: RequestInit, timeoutMs: number, attempt: number): Promise<Response> {
    let res: Response;
    try {
      const answer = await this.fetchImpl(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
      // Read here: a body that stalls or breaks off is the same failure as no answer.
      const body = await answer.arrayBuffer();
      res = new Response(body.byteLength ? body : null, { status: answer.status, headers: answer.headers });
    } catch (e) {
      // The `fetch` of a source refused the answer: that is its own message
      if (e instanceof ProviderError) throw e;
      // Asking a silent server again only doubles the wait.
      if ((e as Error).name === "TimeoutError") {
        throw new ProviderError(
          msg("providers_timeout", { source: msg(`providers_${this.provider}`), seconds: Math.round(timeoutMs / 1000) }),
        );
      }
      // Not the error itself: Bun writes the whole address with the API key into it.
      if (attempt >= this.retries) {
        throw new ProviderError(msg("providers_unreachable", { source: msg(`providers_${this.provider}`), code: networkCode(e) }));
      }
      await this.backoff(attempt);
      return this.send(url, init, timeoutMs, attempt + 1);
    }
    if (this.retryStatuses.includes(res.status) && attempt < 3) {
      // The queue counts this as one request, so the source's own pause is kept here.
      const asked = retryAfterMs(res.headers.get("retry-after"));
      const pause = Math.max(this.minTime, Math.min(asked, MAX_PAUSE_MS));
      // Asked to come back in an hour: that is no answer anybody can wait for
      if (asked <= MAX_PAUSE_MS) this.answered(pause);
      await sleep(pause);
      return this.send(url, init, timeoutMs, attempt + 1);
    }
    if (res.status >= 500 && !this.retryStatuses.includes(res.status) && attempt < this.retries) {
      await this.backoff(attempt);
      return this.send(url, init, timeoutMs, attempt + 1);
    }
    if (res.status < 500 && !this.retryStatuses.includes(res.status)) this.answered();
    return res;
  }

  private backoff(attempt: number) {
    const pause = this.retryDelayMs * 2 ** attempt;
    return sleep(pause + (Math.random() * pause) / 2);
  }
}

/** `ConnectionRefused`, `ECONNRESET`: only the code, never the text with the address. */
function networkCode(e: unknown): string {
  const { code, cause } = e as { code?: unknown; cause?: { code?: unknown } };
  const found = [code, cause?.code].find((c) => typeof c === "string" && /^\w+$/.test(c));
  return found ? String(found) : "network error";
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** `retry-after` is a number of seconds or a date; without it a second. */
export function retryAfterMs(header: string | null, now = Date.now()): number {
  if (!header?.trim()) return 1000;
  const seconds = Number(header);
  const ms = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(header) - now;
  return Number.isFinite(ms) ? Math.max(0, ms) : 1000;
}

/** Body as text; gzip is unpacked even when the server did not say so (AniDB). */
export async function textOf(res: Response): Promise<string> {
  const bytes = new Uint8Array(await res.arrayBuffer());
  const raw = bytes[0] === 0x1f && bytes[1] === 0x8b ? gunzipSync(bytes) : bytes;
  return new TextDecoder().decode(raw);
}

/** de-DE → deu, as TheTVDB names languages. */
const ISO_639_2: Record<string, string> = {
  de: "deu",
  en: "eng",
  fr: "fra",
  es: "spa",
  it: "ita",
  ja: "jpn",
  nl: "nld",
  pt: "por",
  pl: "pol",
  sv: "swe",
  da: "dan",
  fi: "fin",
  no: "nor",
  ru: "rus",
  tr: "tur",
  cs: "ces",
  hu: "hun",
  ko: "kor",
  zh: "zho",
};

export const lang2 = (language?: string) => (language ?? "en").slice(0, 2).toLowerCase();
/** The country whose age ratings go with a title language: de-DE → DE, en → US. */
export function regionOf(language?: string): string {
  const [lang = "en", region] = (language ?? "en-US").split("-");
  return (region ?? COUNTRY_OF[lang.toLowerCase()] ?? lang).toUpperCase();
}
const COUNTRY_OF: Record<string, string> = { en: "us", ja: "jp", sv: "se", da: "dk", cs: "cz", ko: "kr", zh: "cn" };

/** Languages TMDB is asked for videos in when there is none in the wanted one or in English: it has no "any". */
export const VIDEO_LANGUAGES = [...Object.keys(ISO_639_2), "ar", "el", "he", "hi", "id", "th", "uk", "ro", "cn"];

export const lang3 = (language?: string) => ISO_639_2[lang2(language)] ?? "eng";
export const yearOf = (date?: string | null) => (date && /^\d{4}/.test(date) ? Number(date.slice(0, 4)) : undefined);
