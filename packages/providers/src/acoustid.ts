/**
 * Recognises a recording by its sound: `fpcalc` (Chromaprint, https://acoustid.org/chromaprint) makes a fingerprint,
 * AcoustID (https://acoustid.org/webservice) names the MusicBrainz recordings it knows for it. Only with both the
 * program and an API key; without one of them nothing happens. The service is free for non-commercial use and takes
 * at most three requests a second.
 */
import { execFile } from "node:child_process";
import * as path from "node:path";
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
  apiKey: string;
  fetch?: typeof fetch;
  /** namarr's version for the User-Agent. */
  version?: string;
  /** Pause between two requests. Only tests lower it. */
  minTimeMs?: number;
};

export type AcoustIdErrorCode = "fingerprint" | "key" | "rate" | "http" | "answer" | "timeout" | "unreachable";

export class AcoustIdError extends Error {
  constructor(
    readonly code: AcoustIdErrorCode,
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

/** The fingerprint of a file; `undefined`: there is no `fpcalc`. */
export function fingerprint(file: string, { fpcalc = "fpcalc", timeoutMs = 60_000, signal }: FpcalcOptions = {}) {
  return new Promise<Fingerprint | undefined>((resolve, reject) => {
    const failed = (why: string) => reject(new AcoustIdError("fingerprint", `fpcalc: ${why}`));
    execFile(
      fpcalc,
      // An absolute path after "--" is never taken for an option
      ["-json", "-length", String(LENGTH), "--", path.resolve(file)],
      { timeout: timeoutMs, killSignal: "SIGKILL", maxBuffer: 1 << 20, signal },
      (error, stdout) => {
        if (error) {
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

/** One queue for the process: server.ts and the Start bundle each carry a copy of this module. */
const holder = globalThis as { [key: symbol]: Bottleneck | undefined };
const LIMITER = Symbol.for("namarr.acoustid");

type Answer = {
  status?: string;
  error?: { code?: number };
  results?: { score?: number; recordings?: { id?: string }[] }[];
};

/** The service's codes for an unknown API key and for too many requests. */
const BAD_KEY = 4;
const TOO_MANY = 14;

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

  /** The recordings this file may be; `undefined`: no key or no `fpcalc`, so nobody was asked. */
  async identify(file: string): Promise<AcoustIdMatch[] | undefined> {
    if (!this.options.apiKey) return undefined;
    const found = await fingerprint(file, this.options);
    return found && this.lookup(found);
  }

  /** Best first; a recording named by several results counts with its best one. */
  async lookup({ duration, fingerprint }: Fingerprint): Promise<AcoustIdMatch[]> {
    const form = new URLSearchParams({
      client: this.options.apiKey,
      duration: String(duration),
      fingerprint,
      meta: "recordingids",
      format: "json",
    });
    const { status, answer } = await this.limiter.schedule(() => this.send(form));
    if (status === 429 || status === 503 || answer.error?.code === TOO_MANY) throw new AcoustIdError("rate", "AcoustID: too many requests");
    if (answer.error?.code === BAD_KEY) throw new AcoustIdError("key", "AcoustID: the API key is not accepted");
    if (status !== 200 || answer.status !== "ok") throw new AcoustIdError("http", `AcoustID: HTTP ${status}`);
    if (!Array.isArray(answer.results)) throw new AcoustIdError("answer", "AcoustID: no results in the answer");
    const best = new Map<string, number>();
    for (const result of answer.results) {
      const score = result.score;
      if (typeof score !== "number" || !(score >= 0 && score <= 1)) continue;
      for (const { id } of result.recordings ?? []) if (id && MBID.test(id)) best.set(id, Math.max(score, best.get(id) ?? 0));
    }
    return [...best].map(([recordingId, score]) => ({ recordingId, score })).sort((a, b) => b.score - a.score);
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
      if ((e as Error).name === "TimeoutError") throw new AcoustIdError("timeout", "AcoustID: no answer in time");
      // Not the error itself, which may hold the request with the key
      throw new AcoustIdError("unreachable", "AcoustID: not reachable");
    }
  }
}
