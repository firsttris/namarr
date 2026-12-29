/**
 * Front covers from the Cover Art Archive, by MusicBrainz release ID: https://musicbrainz.org/doc/Cover_Art_Archive/API.
 * No key. It answers with redirects to the Internet Archive, which holds the pictures; only those hosts are followed.
 * Nothing is saved here.
 */
import Bottleneck from "bottleneck";
import { retryAfterMs } from "./http.ts";
import { REPO_URL } from "./musicbrainz.ts";

export type CoverArtOptions = {
  fetch?: typeof fetch;
  /** namarr's version for the User-Agent. */
  version?: string;
  /** Pause between two covers. The archive names no limit; one a second is polite. Only tests lower it. */
  minTimeMs?: number;
  /** For one cover, redirects included. */
  timeoutMs?: number;
  maxBytes?: number;
};

export type Cover = { bytes: Uint8Array; type: "image/jpeg" | "image/png" };

export type CoverArtErrorCode = "id" | "redirect" | "too-large" | "not-an-image" | "http" | "timeout" | "unreachable";

export class CoverArtError extends Error {
  constructor(
    readonly code: CoverArtErrorCode,
    message: string,
    readonly status?: number,
  ) {
    super(message);
    this.name = "CoverArtError";
  }
}

const MBID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** 1200 pixels: enough for any screen, and bounded, which the originals are not. */
const SIZE = 1200;
const MAX_BYTES = 10 * 1024 * 1024;
const MAX_REDIRECTS = 5;
const MAX_PAUSE_MS = 10_000;

/** The archive itself and where it keeps its files (`ia800505.us.archive.org`), over TLS. */
const allowed = (url: URL) =>
  url.protocol === "https:" &&
  !url.username &&
  !url.password &&
  !url.port &&
  (url.hostname === "coverartarchive.org" || url.hostname === "archive.org" || url.hostname.endsWith(".archive.org"));

const startsWith = (bytes: Uint8Array, magic: number[]) => magic.every((b, i) => bytes[i] === b);

/** By content, never by what the server calls it; a picture cut off has no end mark. */
function typeOf(bytes: Uint8Array): Cover["type"] | undefined {
  const data = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (startsWith(data, [0xff, 0xd8, 0xff]) && data.lastIndexOf(Buffer.from([0xff, 0xd9])) > 2) return "image/jpeg";
  if (startsWith(data, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]) && data.includes("IEND", 8, "latin1")) return "image/png";
  return undefined;
}

/** The body, given up as soon as it is larger than `max`. */
async function bodyOf(res: Response, max: number): Promise<Uint8Array> {
  const large = () => new CoverArtError("too-large", `The cover is larger than ${max} bytes`);
  const announced = Number(res.headers.get("content-length"));
  if (announced > max) {
    await res.body?.cancel();
    throw large();
  }
  const parts: Uint8Array[] = [];
  let length = 0;
  const reader = res.body?.getReader();
  while (reader) {
    const { done, value } = await reader.read();
    if (done) break;
    length += value.length;
    if (length > max) {
      await reader.cancel();
      throw large();
    }
    parts.push(value);
  }
  return new Uint8Array(Buffer.concat(parts));
}

export class CoverArtProvider {
  private readonly fetchImpl: typeof fetch;
  private readonly limiter: Bottleneck;
  private readonly timeoutMs: number;
  private readonly maxBytes: number;
  private readonly userAgent: string;

  constructor(options: CoverArtOptions = {}) {
    this.fetchImpl = options.fetch ?? fetch;
    this.limiter = new Bottleneck({ maxConcurrent: 1, minTime: options.minTimeMs ?? 1000 });
    this.timeoutMs = options.timeoutMs ?? 30_000;
    this.maxBytes = options.maxBytes ?? MAX_BYTES;
    this.userAgent = `namarr/${options.version ?? "dev"} ( ${REPO_URL} )`;
  }

  /** The front cover of a release; `undefined`: it has none. */
  async front(releaseId: string): Promise<Cover | undefined> {
    if (!MBID.test(releaseId)) throw new CoverArtError("id", "Not a MusicBrainz release ID");
    const url = `https://coverartarchive.org/release/${releaseId.toLowerCase()}/front-${SIZE}`;
    return this.limiter.schedule(() => this.load(new URL(url)));
  }

  private async load(start: URL): Promise<Cover | undefined> {
    const signal = AbortSignal.timeout(this.timeoutMs);
    let url = start;
    let retried = false;
    try {
      for (let hops = 0; hops <= MAX_REDIRECTS; ) {
        const res = await this.fetchImpl(url, { headers: { "user-agent": this.userAgent }, redirect: "manual", signal });
        if (res.status >= 300 && res.status < 400) {
          await res.body?.cancel();
          const location = res.headers.get("location");
          const next = location ? new URL(location, url) : undefined;
          // The archive has named its own files with http; asked over TLS all the same
          if (next?.protocol === "http:" && !next.port) next.protocol = "https:";
          if (!next || !allowed(next)) throw new CoverArtError("redirect", `Redirect to ${next?.host ?? "nowhere"} not followed`);
          url = next;
          hops++;
          continue;
        }
        if (res.status === 503 && !retried) {
          retried = true;
          await res.body?.cancel();
          await new Promise((r) => setTimeout(r, Math.min(retryAfterMs(res.headers.get("retry-after")), MAX_PAUSE_MS)));
          continue;
        }
        if (res.status !== 200) {
          await res.body?.cancel();
          if (res.status === 404) return undefined;
          throw new CoverArtError("http", `Cover Art Archive: HTTP ${res.status}`, res.status);
        }
        const bytes = await bodyOf(res, this.maxBytes);
        const type = typeOf(bytes);
        if (!type) throw new CoverArtError("not-an-image", "The answer is no JPEG or PNG picture");
        return { bytes, type };
      }
      throw new CoverArtError("redirect", "Too many redirects");
    } catch (e) {
      if (e instanceof CoverArtError) throw e;
      if ((e as Error).name === "TimeoutError") throw new CoverArtError("timeout", "Cover Art Archive: no answer in time");
      // Not the error itself, which may hold the address and more
      const code = (e as { code?: unknown }).code;
      throw new CoverArtError("unreachable", `Cover Art Archive: not reachable (${typeof code === "string" ? code : "network error"})`);
    }
  }
}

/** For the demo, which asks nobody: a grey dot as every album's cover. */
export const demoCoverArt: Pick<CoverArtProvider, "front"> = {
  front: async () => ({
    bytes: Buffer.from(
      "/9j/4AAQSkZJRgABAQEASABIAAD/2wBDAP//////////////////////////////////////////////////////////////////////////////////////wgALCAABAAEBAREA/8QAFBABAAAAAAAAAAAAAAAAAAAAAP/aAAgBAQABPxA=",
      "base64",
    ),
    type: "image/jpeg",
  }),
};
