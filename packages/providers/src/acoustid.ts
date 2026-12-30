/**
 * Recognises a recording by its sound: `fpcalc` (Chromaprint, https://acoustid.org/chromaprint) makes a fingerprint,
 * AcoustID (https://acoustid.org/webservice) names the MusicBrainz recordings it knows for it. Only with both the
 * program and the keys; without them nothing happens. The service is free for non-commercial use, takes at most three
 * requests a second and asks for a pause when it is busy. From 2027 on a lookup needs the key of an application and
 * that of a user (https://acoustid.org/webservice#api_keys).
 */
import { execFile } from "node:child_process";
import * as path from "node:path";
import { msg } from "@namarr/core/i18n";
import Bottleneck from "bottleneck";
import { REPO_URL } from "./musicbrainz.ts";

export type Fingerprint = { duration: number; fingerprint: string };
export type AcoustIdMatch = { recordingId: string /** 0 to 1. */; score: number };

export type FpcalcOptions = {
  /** Path or name of the program. */
  fpcalc?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
};

export type AcoustIdOptions = FpcalcOptions & {
  /** Of the application: https://acoustid.org/new-application */
  apiKey: string;
  /** Of the user: https://acoustid.org/api-key */
  userKey: string;
  fetch?: typeof fetch;
  /** namarr's version for the User-Agent. */
  version?: string;
  /** Pause between two requests. Only tests lower it. */
  minTimeMs?: number;
  /** Pauses before the next tries when there were too many requests. Only tests lower them. */
  pausesMs?: number[];
};

/** `fingerprint`: only this file has none, or none the service takes; the next one may be fine. */
export type AcoustIdErrorCode = "fingerprint" | "key" | "userKey" | "rate" | "http" | "answer" | "timeout" | "unreachable";

export class AcoustIdError extends Error {
  constructor(
    readonly code: AcoustIdErrorCode,
    /** For the user, see `msg`. */
    message: string,
  ) {
    super(message);
    this.name = "AcoustIdError";
  }
}

/** Seconds of sound the fingerprint is made of, the default of fpcalc and what the service compares. */
const LENGTH = 120;
const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const URL_LOOKUP = "https://api.acoustid.org/v2/lookup";

/** Only what the program needs of namarr's environment. */
const cleanEnv = () =>
  Object.fromEntries(["PATH", "LANG", "LC_ALL", "LD_LIBRARY_PATH"].flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : [])));

/** The fingerprint of a file; `undefined`: there is no `fpcalc`. */
export function fingerprint(file: string, { fpcalc = "fpcalc", timeoutMs = 60_000, signal }: FpcalcOptions = {}) {
  return new Promise<Fingerprint | undefined>((resolve, reject) => {
    const failed = (why: string) => reject(new AcoustIdError("fingerprint", msg("providers_acoustid_fingerprint", { detail: why })));
    execFile(
      fpcalc,
      // An absolute path after "--" is never taken for an option
      ["-json", "-length", String(LENGTH), "--", path.resolve(file)],
      { timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 1 << 20, signal, env: cleanEnv() },
      (error, stdout) => {
        // 3: the file is damaged further on, but the fingerprint was made and printed
        if (error && error.code !== 3) {
          if ((error as NodeJS.ErrnoException).code === "ENOENT") return resolve(undefined);
          return failed(error.killed ? "stopped after the time limit" : `ended with ${error.code}`);
        }
        try {
          const found = JSON.parse(stdout) as { duration?: unknown; fingerprint?: unknown };
          if (typeof found.duration !== "number" || typeof found.fingerprint !== "string" || !found.fingerprint)
            return failed("no fingerprint");
          resolve({ duration: Math.round(found.duration), fingerprint: found.fingerprint });
        } catch {
          failed("unreadable answer");
        }
      },
    );
  });
}

/** Whether there is an `fpcalc` that starts. */
export const hasFpcalc = (fpcalc = "fpcalc") =>
  new Promise<boolean>((resolve) =>
    execFile(fpcalc, ["-version"], { timeout: 10_000, killSignal: "SIGKILL", env: cleanEnv() }, (error) => resolve(!error)),
  );

/** One queue for the process: server.ts and the Start bundle each carry a copy of this module. */
const holder = globalThis as { [key: symbol]: Bottleneck | undefined };
const LIMITER = Symbol.for("namarr.acoustid");

type Answer = {
  status?: string;
  error?: { code?: number };
  results?: { score?: number; recordings?: { id?: string }[] }[];
};

/** The service's error codes, from acoustid/api/errors.py of https://github.com/acoustid/acoustid-server. */
const ERRORS: Record<number, AcoustIdErrorCode> = {
  3: "fingerprint",
  4: "key",
  6: "userKey",
  8: "fingerprint",
  13: "rate",
  14: "rate",
  21: "userKey",
};
/** The track of the examples in the documentation. */
const KNOWN_TRACK = "9ff43b6a-4f16-427c-93c2-92307ca505e0";

function messageOf(code: AcoustIdErrorCode, status: number): string {
  if (code === "key") return msg("providers_acoustid_key");
  if (code === "userKey") return msg("providers_acoustid_userKey");
  if (code === "rate") return msg("providers_acoustid_rate");
  if (code === "fingerprint") return msg("providers_acoustid_fingerprint", { detail: "AcoustID" });
  return msg("providers_acoustid_http", { status });
}

export class AcoustId {
  private readonly fetchImpl: typeof fetch;
  private readonly limiter: Bottleneck;
  private readonly userAgent: string;

  constructor(private readonly options: AcoustIdOptions) {
    this.fetchImpl = options.fetch ?? fetch;
    const own = () => new Bottleneck({ maxConcurrent: 1, minTime: options.minTimeMs ?? 340 });
    if (options.minTimeMs === undefined) holder[LIMITER] ??= own();
    this.limiter = options.minTimeMs === undefined ? holder[LIMITER]! : own();
    this.userAgent = `namarr/${options.version ?? "dev"} ( ${REPO_URL} )`;
  }

  /** The recordings this file may be; `undefined`: a key or `fpcalc` is missing, so nobody was asked. */
  async identify(file: string): Promise<AcoustIdMatch[] | undefined> {
    if (!this.options.apiKey || !this.options.userKey) return undefined;
    const found = await fingerprint(file, this.options);
    return found && this.lookup(found);
  }

  /** Best first; a recording named by several results counts with its best one. */
  async lookup({ duration, fingerprint }: Fingerprint): Promise<AcoustIdMatch[]> {
    const answer = await this.ask({ duration: String(duration), fingerprint, meta: "recordingids" });
    if (!Array.isArray(answer.results)) throw new AcoustIdError("answer", msg("providers_acoustid_answer"));
    const best = new Map<string, number>();
    for (const result of answer.results) {
      const score = result.score;
      if (typeof score !== "number" || !(score >= 0 && score <= 1)) continue;
      for (const { id } of result.recordings ?? []) if (id && MBID.test(id)) best.set(id, Math.max(score, best.get(id) ?? 0));
    }
    return [...best].map(([recordingId, score]) => ({ recordingId, score })).sort((a, b) => b.score - a.score);
  }

  /** Throws when the service does not take the keys. */
  async check(): Promise<void> {
    await this.ask({ trackid: KNOWN_TRACK });
  }

  private async ask(what: Record<string, string>): Promise<Answer> {
    const { apiKey, userKey, pausesMs = [2000, 8000], signal } = this.options;
    const form = new URLSearchParams({ client: apiKey, user: userKey, ...what, format: "json" });
    // The pauses hold the queue: whoever comes next would hear the same
    return this.limiter.schedule(async () => {
      for (let tries = 0; ; tries++) {
        const { status, answer } = await this.send(form);
        if (status === 200 && answer.status === "ok") return answer;
        const code = ERRORS[answer.error?.code ?? 0] ?? (status === 429 || status === 503 ? "rate" : "http");
        const pause = code === "rate" ? pausesMs[tries] : undefined;
        if (pause === undefined || signal?.aborted) throw new AcoustIdError(code, messageOf(code, status));
        await new Promise((r) => setTimeout(r, pause));
      }
    });
  }

  private async send(body: URLSearchParams): Promise<{ status: number; answer: Answer }> {
    try {
      // POST: a fingerprint is long, and the key stays out of addresses and logs
      const res = await this.fetchImpl(URL_LOOKUP, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", "user-agent": this.userAgent },
        body: body.toString(),
        redirect: "error",
        signal: AbortSignal.any([AbortSignal.timeout(30_000), ...(this.options.signal ? [this.options.signal] : [])]),
      });
      const answer = (await res.json().catch(() => ({}))) as Answer | null;
      return { status: res.status, answer: answer ?? {} };
    } catch (e) {
      if ((e as Error).name === "TimeoutError") throw new AcoustIdError("timeout", msg("providers_acoustid_timeout"));
      // Not the error itself, which may hold the request with the key
      throw new AcoustIdError("unreachable", msg("providers_acoustid_unreachable"));
    }
  }
}
