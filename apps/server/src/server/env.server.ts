import * as path from "node:path";

export const MCP_MODES = ["on", "readonly", "off"] as const;
export type McpMode = (typeof MCP_MODES)[number];

/** Process configuration from environment variables. */
export type Env = {
  configDir: string;
  host: string;
  port: number;
  /**
   * API token (`Authorization: Bearer …`) for scripts, download clients and MCP; while no account
   * exists, the setup asks for it instead of the code in the log. The UI signs in with user and password.
   */
  token?: string;
  /** Account created on the first start instead of the setup page (`NAMARR_USER`/`NAMARR_PASSWORD`). */
  initialUser?: { name: string; password: string };
  /** Trusted reverse-proxy header carrying the user (e.g. `Remote-User`). */
  authHeader?: string;
  /** Where that header may come from: IPs or IPv4 CIDR; loopback unless set. */
  trustedProxies: string[];
  /** Allowed root paths seeded on first start (comma separated). */
  roots: string[];
  /** Path prefixes of other containers mapped to namarr's view: `/downloads:/data/downloads`. */
  pathMap: [from: string, to: string][];
  demo: boolean;
  /** MCP endpoint for AI agents (`/api/mcp`): all tools, only those that change no files and start no download, or none. */
  mcp: McpMode;
  logLevel: string;
  /** ffprobe for container metadata: `NAMARR_FFPROBE`, else from `PATH` (the AppImage brings its own). */
  ffprobe: string;
  /** ffmpeg for converting audio in the video preview: `NAMARR_FFMPEG`, else from `PATH`. */
  ffmpeg: string;
  /** yt-dlp for fetching theme songs: `NAMARR_YTDLP`, else from `PATH` (the image brings its own). */
  ytdlp: string;
  /** QuickJS, a JavaScript runtime yt-dlp needs for YouTube: `NAMARR_QJS`, else `qjs` from `PATH`. Deno works too. */
  qjs: string;
  /** Chromaprint's fpcalc for recognising music by its sound: `NAMARR_FPCALC`, else from `PATH` (the image brings its own). */
  fpcalc: string;
  /** 7-Zip for archives: `NAMARR_7ZIP`, else `7zz` or `7z` from `PATH`. */
  sevenZip?: string;
  /** Settings that were ignored, logged at startup. */
  warnings: string[];
};

/** Shorter tokens get a warning at the start: guessing one only meets the login throttle. */
const TOKEN_ADVISED = 24;

/** The value of earlier compose examples: known to everyone, so it opens nothing. */
export const isPlaceholderToken = (token: string | undefined) => /^\s*change-?me\s*$/i.test(token ?? "");

export function readEnv(env: Record<string, string | undefined> = process.env): Env {
  const warnings: string[] = [];
  const pathMap: [string, string][] = [];
  for (const entry of (env.NAMARR_PATH_MAP ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean)) {
    // At the first colon: the target may contain one, the source rarely does.
    const colon = entry.indexOf(":");
    const from = colon > 0 ? entry.slice(0, colon).replace(/\/+$/, "") : "";
    const to = colon > 0 ? entry.slice(colon + 1).replace(/\/+$/, "") : "";
    if (from && to) pathMap.push([from, to]);
    else warnings.push(`NAMARR_PATH_MAP: "${entry}" ignored, expected /from:/to`);
  }
  const token = isPlaceholderToken(env.NAMARR_TOKEN) ? undefined : env.NAMARR_TOKEN || undefined;
  if (env.NAMARR_TOKEN && !token)
    warnings.push(
      "NAMARR_TOKEN is the placeholder of the example and is ignored: use a long random one (openssl rand -hex 32), or remove it",
    );
  if (token && token.length < TOKEN_ADVISED)
    warnings.push(
      `NAMARR_TOKEN is shorter than ${TOKEN_ADVISED} characters; it guards the setup and the API, use a long random one (openssl rand -hex 32)`,
    );
  const userName = env.NAMARR_USER?.trim();
  const password = env.NAMARR_PASSWORD;
  if (Boolean(userName) !== Boolean(password)) warnings.push("NAMARR_USER and NAMARR_PASSWORD only count together; ignored");
  else if (password && password.length < 8) warnings.push("NAMARR_PASSWORD is shorter than 8 characters; ignored");
  const initialUser = userName && password && password.length >= 8 ? { name: userName, password } : undefined;
  const mcp = (env.NAMARR_MCP ?? "on").trim().toLowerCase();
  // A typo must not open more than was meant: an unknown value turns the endpoint off.
  if (!MCP_MODES.includes(mcp as McpMode))
    warnings.push(`NAMARR_MCP: "${env.NAMARR_MCP}" unknown, expected on, readonly or off; MCP is off`);
  return {
    configDir: path.resolve(env.NAMARR_CONFIG_DIR ?? "./config"),
    host: env.NAMARR_HOST ?? "127.0.0.1",
    port: Number(env.NAMARR_PORT ?? env.PORT ?? 8420),
    token,
    initialUser,
    authHeader: env.NAMARR_AUTH_HEADER || undefined,
    trustedProxies: (env.NAMARR_TRUSTED_PROXIES ?? "127.0.0.1,::1")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean),
    pathMap,
    roots: (env.NAMARR_ROOTS ?? "")
      .split(",")
      .map((r) => r.trim())
      .filter(Boolean),
    demo: env.NAMARR_DEMO === "1" || env.NAMARR_DEMO === "true",
    mcp: MCP_MODES.includes(mcp as McpMode) ? (mcp as McpMode) : "off",
    logLevel: env.NAMARR_LOG_LEVEL ?? "info",
    ffprobe: env.NAMARR_FFPROBE || "ffprobe",
    ffmpeg: env.NAMARR_FFMPEG || "ffmpeg",
    ytdlp: env.NAMARR_YTDLP || "yt-dlp",
    qjs: env.NAMARR_QJS || "qjs",
    fpcalc: env.NAMARR_FPCALC || "fpcalc",
    sevenZip: env.NAMARR_7ZIP || undefined,
    warnings,
  };
}

const ipv4 = (ip: string): bigint | undefined => {
  const parts = ip.split(".");
  if (parts.length !== 4 || !parts.every((p) => /^\d{1,3}$/.test(p) && Number(p) <= 255)) return undefined;
  return parts.reduce((acc, p) => acc * 256n + BigInt(p), 0n);
};

const ipv6 = (ip: string): bigint | undefined => {
  const halves = ip.split("::");
  if (halves.length > 2) return undefined;
  const groups = (half: string, last: boolean): bigint[] | undefined => {
    if (half === "") return [];
    const out: bigint[] = [];
    const parts = half.split(":");
    for (const [i, part] of parts.entries()) {
      // The last 32 bits may be written as IPv4: `::ffff:10.88.0.5`.
      if (last && i === parts.length - 1 && part.includes(".")) {
        const v4 = ipv4(part);
        if (v4 === undefined) return undefined;
        out.push(v4 >> 16n, v4 & 0xffffn);
      } else if (/^[0-9a-f]{1,4}$/i.test(part)) out.push(BigInt(`0x${part}`));
      else return undefined;
    }
    return out;
  };
  const head = groups(halves[0]!, halves.length === 1);
  const tail = halves.length === 2 ? groups(halves[1]!, true) : [];
  if (!head || !tail) return undefined;
  const missing = 8 - head.length - tail.length;
  // `::` stands for at least one group of zeros; without it all eight must be there.
  if (halves.length === 2 ? missing < 1 : missing !== 0) return undefined;
  return [...head, ...Array<bigint>(missing).fill(0n), ...tail].reduce((acc, g) => (acc << 16n) | g, 0n);
};

const MAPPED = 0xffffn;

/**
 * An address as a number with its width, so that two spellings of one address compare equal.
 * An IPv4-mapped IPv6 address (`::ffff:10.88.0.5`, as seen on a dual-stack socket) counts as IPv4.
 */
function parseIp(text: string): { bits: 32 | 128; value: bigint; mapped: boolean } | undefined {
  const ip = text.trim();
  if (!ip.includes(":")) {
    const value = ipv4(ip);
    return value === undefined ? undefined : { bits: 32, value, mapped: false };
  }
  // A link-local peer carries its interface: `fe80::1%eth0`.
  const value = ipv6(ip.replace(/%.*$/, ""));
  if (value === undefined) return undefined;
  if (value >> 32n === MAPPED) return { bits: 32, value: value & 0xffffffffn, mapped: true };
  return { bits: 128, value, mapped: false };
}

/**
 * Whether a peer address is one of the trusted proxies: an address or a range, IPv4 or IPv6
 * (`10.88.0.5`, `10.88.0.0/16`, `::1`, `fd00::/8`). An entry that cannot be read trusts nobody.
 */
export function isTrustedProxy(address: string | undefined, trusted: string[]): boolean {
  const peer = address ? parseIp(address) : undefined;
  if (!peer) return false;
  return trusted.some((entry) => {
    const [net, prefix, ...rest] = entry.split("/");
    const range = parseIp(net!);
    if (!range || range.bits !== peer.bits || rest.length > 0) return false;
    let n: number = range.bits;
    if (prefix !== undefined) {
      if (!/^\d{1,3}$/.test(prefix)) return false;
      // The prefix of a mapped range counts in IPv6 bits: `::ffff:10.88.0.0/112` is `10.88.0.0/16`.
      n = Number(prefix) - (range.mapped ? 96 : 0);
      if (n < 0 || n > range.bits) return false;
    }
    const shift = BigInt(range.bits - n);
    return peer.value >> shift === range.value >> shift;
  });
}

/** A port namarr can listen on. Outside loopback no token is needed: the setup asks for the code in the log, then the UI for user and password. */
export function assertSafeBinding(env: Env): void {
  if (!Number.isInteger(env.port) || env.port < 1 || env.port > 65535) {
    throw new Error(`NAMARR_PORT must be a port number from 1 to 65535 (got: ${env.port})`);
  }
}
