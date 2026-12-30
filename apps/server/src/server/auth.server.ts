import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { msg } from "@namarr/core/i18n";
import {
  createSession,
  createUser,
  type Db,
  deleteSession,
  deleteSessions,
  findApiTokenId,
  getUser,
  insertApiToken,
  sessionValid,
  setPasswordHash,
  type TokenScope,
  touchApiToken,
} from "@namarr/db";
import { createApiToken, hashApiToken } from "@speicherstadt/auth-security/api-token";
import { createClientIp } from "@speicherstadt/auth-security/client-ip";
import { parseNetwork, rateLimitKey } from "@speicherstadt/auth-security/ip";
import { createOriginCheck } from "@speicherstadt/auth-security/origin";
import { checkSetupCode } from "@speicherstadt/auth-security/setup-code";
import { type Env, isTrustedProxy } from "./env.server.ts";
import { endConnections } from "./oauth-state.server.ts";
import type { PlayLinks } from "./play-links.server.ts";

export const SESSION_COOKIE = "namarr_session";

/** How long a login holds, checked on the server (the cookie's Max-Age is only a hint). */
export const SESSION_MAX_AGE_S = 60 * 60 * 24 * 30;

/** Shortest password for the account (as in haul). */
export const PASSWORD_MIN = 8;

/** What a check needs: the settings of the process and the database with user and sessions. */
export type AuthContext = {
  env: Env;
  db: Db;
  /** The code in the log of this run, while a setup needs it (`announceSetupCode`). */
  setupCode?: string;
  /** The links for external players: they end with the session that made them. */
  links?: PlayLinks;
};

/** How a request is signed in: proxy header, browser session, or the API token. */
/** `jobs-token`: hook only; `lookup-token`: Arr-compatible metadata lookup only; `library-token`: the library API; see {@link authMethod}. */
export type AuthMethod = "proxy" | "session" | "token" | "jobs-token" | "lookup-token" | "library-token";

function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

/** Shows whose token it is, and lets secret scanners find one. */
const API_TOKEN_PREFIX = "nm_";

/** A new API token for one program: the token itself is only known now. */
export function newApiToken(db: Db, name: string, scope: TokenScope = "all") {
  const { token, hash, display } = createApiToken(API_TOKEN_PREFIX);
  return { ...insertApiToken(db, { name, tokenHash: hash, display, scope }), token };
}

/** `NAMARR_TOKEN`, or a token made in the settings. */
function tokenMethod({ env, db }: AuthContext, candidate: string, now: number): AuthMethod | undefined {
  if (checkToken(env, candidate)) return "token";
  if (!candidate.startsWith(API_TOKEN_PREFIX)) return undefined;
  const scope = touchApiToken(db, hashApiToken(candidate), new Date(now));
  if (scope === "all") return "token";
  if (scope === "jobs") return "jobs-token";
  if (scope === "lookup") return "lookup-token";
  if (scope === "library") return "library-token";
  return undefined;
}

/** The API token (`NAMARR_TOKEN`): scripts, download clients, MCP, the setup guard and the desktop window. */
export function checkToken(env: Pick<Env, "token">, candidate: string): boolean {
  return Boolean(env.token) && safeEqual(candidate, env.token!);
}

export const hashPassword = (password: string) => Bun.password.hash(password, { algorithm: "argon2id" });

export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  try {
    return await Bun.password.verify(password, hash);
  } catch {
    // A hash namarr cannot read signs nobody in
    return false;
  }
}

/** Only the hash of a session is stored: whoever reads the database cannot take one over. */
export const hashSessionToken = (token: string) => createHash("sha256").update(token).digest("hex");

/** A new session for this browser: the value for its cookie. */
export function newSession(db: Db, now = Date.now()): string {
  const token = randomBytes(32).toString("base64url");
  createSession(db, hashSessionToken(token), new Date(now + SESSION_MAX_AGE_S * 1000), new Date(now));
  return token;
}

function cookie(header: string | null, name: string): string | undefined {
  if (!header) return undefined;
  for (const part of header.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) {
      try {
        return decodeURIComponent(v.join("="));
      } catch {
        return undefined;
      }
    }
  }
  return undefined;
}

/** The session value the browser sent, if any. */
export const sessionToken = (headers: Headers) => cookie(headers.get("cookie"), SESSION_COOKIE);

/**
 * One check for UI and API: a trusted reverse-proxy header, the session cookie (UI), or
 * `Authorization: Bearer <token>` / Basic Auth with the token as password (API, scripts): NAMARR_TOKEN
 * or a token from the settings. Arr-compatible lookup routes (`lookup`) also accept `X-Api-Key`.
 * Without a session or token nothing is open: on a server the account is set up first, the
 * desktop window signs in with the token of its run.
 * Scoped tokens (`jobs`, `lookup`, `library`) only count where the caller says so, so a new route is closed to them.
 */
export function authMethod(
  ctx: AuthContext,
  headers: Headers,
  now = Date.now(),
  options: { jobs?: boolean; lookup?: boolean; library?: boolean } = {},
): AuthMethod | undefined {
  const method = anyAuthMethod(ctx, headers, now, options);
  if (method === "jobs-token" && !options.jobs) return undefined;
  if (method === "lookup-token" && !options.lookup) return undefined;
  if (method === "library-token" && !options.library) return undefined;
  return method;
}

/** POST /api/jobs and GET /api/jobs/:id: what a token for the hook may do. */
export const isHookRequest = (method: string, pathname: string) =>
  (method === "POST" && pathname === "/api/jobs") || (method === "GET" && /^\/api\/jobs\/\d+$/.test(pathname));

/** The sign-in check of those two routes. */
export const mayUseHook = (ctx: AuthContext, headers: Headers) => authMethod(ctx, headers, Date.now(), { jobs: true }) !== undefined;

const LOOKUP_PATHS = new Set([
  "/api/v3/series/lookup",
  "/api/v3/movie/lookup",
  "/api/v3/movie/lookup/imdb",
  "/api/v3/wanted/missing",
  "/api/v3/wanted/cutoff",
]);

/** Arr-compatible v3 lookup routes used by Quasarr. */
export const isLookupRequest = (method: string, pathname: string) => method === "GET" && LOOKUP_PATHS.has(pathname);

/** The sign-in check of the Arr lookup routes (accepts `X-Api-Key` and `lookup`-scoped tokens). */
export const mayUseLookup = (ctx: AuthContext, headers: Headers) => authMethod(ctx, headers, Date.now(), { lookup: true }) !== undefined;

/**
 * The library API: GET /api/library/titles, /titles/:id, /titles/:id/theme (also HEAD), /lookup/:kind/:imdbId and
 * /progress, POST /api/library/files/:id/play and /subtitles, PUT /api/library/files/:id/progress. The lookup is let
 * through with any two segments: the route checks them and answers 400.
 */
export const isLibraryRequest = (method: string, pathname: string) =>
  (method === "GET" && /^\/api\/library\/(titles(\/\d+)?|lookup\/[^/]+\/[^/]+|progress)$/.test(pathname)) ||
  (method === "POST" && /^\/api\/library\/files\/\d+\/(play|subtitles)$/.test(pathname)) ||
  (method === "PUT" && /^\/api\/library\/files\/\d+\/progress$/.test(pathname)) ||
  ((method === "GET" || method === "HEAD") && /^\/api\/library\/titles\/\d+\/theme$/.test(pathname));

/** The sign-in check of the library API. */
export const mayUseLibrary = (ctx: AuthContext, headers: Headers) => authMethod(ctx, headers, Date.now(), { library: true }) !== undefined;

/** Whose the play links of a removed token are. */
export const apiTokenOwner = (id: number) => `token:${id}`;

/**
 * Whom a play link belongs to, so that it ends with that: the browser session, or the token from the settings. None
 * for a proxy login without a session and for `NAMARR_TOKEN`, which nothing ends while namarr runs.
 */
export function linkOwner(ctx: AuthContext, headers: Headers): string | undefined {
  const method = authMethod(ctx, headers, Date.now(), { library: true });
  // Behind a proxy login a browser may have a session too: signing out ends what it played
  const session = sessionToken(headers);
  if (session && (method === "session" || method === "proxy")) return hashSessionToken(session);
  if (method !== "token" && method !== "library-token") return undefined;
  const candidate = presentedToken(headers);
  const id = candidate === undefined ? undefined : findApiTokenId(ctx.db, hashApiToken(candidate));
  return id === undefined ? undefined : apiTokenOwner(id);
}

/** The token of `Authorization: Bearer`, or the password of Basic auth. */
function presentedToken(headers: Headers): string | undefined {
  const auth = headers.get("authorization") ?? "";
  if (auth.startsWith("Bearer ")) return auth.slice(7).trim();
  if (!auth.startsWith("Basic ")) return undefined;
  const decoded = Buffer.from(auth.slice(6), "base64").toString("utf8");
  return decoded.slice(decoded.indexOf(":") + 1);
}

function anyAuthMethod(ctx: AuthContext, headers: Headers, now: number, options: { lookup?: boolean } = {}): AuthMethod | undefined {
  const { env, db } = ctx;
  if (env.authHeader && headers.get(env.authHeader)) return "proxy";
  const session = sessionToken(headers);
  if (session && sessionValid(db, hashSessionToken(session), new Date(now))) return "session";
  const presented = presentedToken(headers);
  if (presented !== undefined) return tokenMethod(ctx, presented, now);
  if (options.lookup) {
    const apiKey = headers.get("x-api-key")?.trim();
    if (apiKey) return tokenMethod(ctx, apiKey, now);
  }
  return undefined;
}

export const isAuthenticated = (ctx: AuthContext, headers: Headers, now = Date.now()) => authMethod(ctx, headers, now) !== undefined;

/** API tokens are made and removed by a person (browser session or proxy login), never by a token. */
export const mayManageTokens = (ctx: AuthContext, headers: Headers): boolean => {
  const method = authMethod(ctx, headers);
  return method === "session" || method === "proxy";
};

const cookieFlags = (secure: boolean) => `Path=/; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;

export function sessionCookie(token: string, secure: boolean): string {
  return `${SESSION_COOKIE}=${token}; ${cookieFlags(secure)}; Max-Age=${SESSION_MAX_AGE_S}`;
}

export const expiredSessionCookie = (secure: boolean) => `${SESSION_COOKIE}=; ${cookieFlags(secure)}; Max-Age=0`;

/** Set by the production server to the client address (for the login throttle); a client's own value is replaced. */
export const PEER_HEADER = "x-namarr-peer";
/** Set by the production server when the browser reached namarr over HTTPS (also behind a trusted proxy). */
export const HTTPS_HEADER = "x-namarr-https";

/** Whether the session cookie gets `Secure`: HTTPS directly, or reported by a trusted proxy. */
export const isHttps = (req: Request) => req.headers.get(HTTPS_HEADER) === "1" || new URL(req.url).protocol === "https:";

const clientIps = new WeakMap<string[], ReturnType<typeof createClientIp>>();

/**
 * The client's address behind trusted proxies (`X-Forwarded-For` only as far as they wrote it),
 * an IPv6 client by its /64: whoever has an IPv6 network can pick a fresh address per request.
 * From a proxy in a trusted range only its own entry is read; proxies entered by their own
 * address (a tunnel in front of Caddy) are followed further, as before.
 * Entries of NAMARR_TRUSTED_PROXIES that cannot be read trust nobody, as for the proxy header.
 */
function clientAddress(headers: Headers, peer: string | undefined, trusted: string[]): string {
  let clientIp = clientIps.get(trusted);
  if (!clientIp) {
    const readable = trusted.filter((entry) => {
      try {
        parseNetwork(entry);
        return true;
      } catch {
        return false;
      }
    });
    // The entry of the proxy in front is the client, even from a trusted network (a LAN client
    // behind the proxy could otherwise prepend any address and count as another proxy) ...
    const first = createClientIp({ trustedProxies: readable, maxProxies: 1 });
    // ... unless it is a proxy entered by its own address: then the chain goes on through those
    const further = createClientIp({ trustedProxies: readable.filter((entry) => !entry.includes("/")) });
    clientIp = (headers, remote) => {
      const ip = first(headers, remote);
      const chain = (headers.get("x-forwarded-for") ?? "").split(",").filter((entry) => entry.trim());
      if (!ip || !chain.length || !isTrustedProxy(remote ?? undefined, readable)) return ip;
      return further(new Headers({ "x-forwarded-for": chain.slice(0, -1).join(",") }), ip);
    };
    clientIps.set(trusted, clientIp);
  }
  const ip = clientIp(headers, peer);
  return (ip && rateLimitKey(ip)) ?? peer ?? "unknown";
}

/**
 * Tags a request with the client address (for the login throttle; never what the client claims)
 * and whether it came over HTTPS, and drops the proxy's user header unless it comes from a trusted
 * proxy: whoever reaches the port directly could set it themselves. `untrusted` says that a header
 * was dropped.
 *
 * The peer is passed in because Bun only knows it for the original request, not for a rebuilt one.
 */
export function tagPeer(
  req: Request,
  peer: string | undefined,
  env: Pick<Env, "authHeader" | "trustedProxies">,
): { req: Request; untrusted: boolean } {
  const headers = new Headers(req.headers);
  const fromProxy = isTrustedProxy(peer, env.trustedProxies);
  headers.set(PEER_HEADER, clientAddress(req.headers, peer, env.trustedProxies));
  const forwardedProto = (req.headers.get("x-forwarded-proto") ?? "").split(",")[0]!.trim().toLowerCase();
  if (fromProxy && forwardedProto === "https") headers.set(HTTPS_HEADER, "1");
  else headers.delete(HTTPS_HEADER);
  const untrusted = Boolean(env.authHeader && headers.has(env.authHeader) && !fromProxy);
  if (untrusted) headers.delete(env.authHeader!);
  return { req: new Request(req, { headers }), untrusted };
}

const LOGIN_WINDOW_MS = 60_000;
const LOGIN_MAX_FAILURES = 10;
/** Addresses with failures the throttle keeps apart; beyond that new ones share one count. */
const LOGIN_MAX_TRACKED = 10_000;
/** The shared count of new addresses while the table is full (no address looks like this). */
const OVERFLOW = "(overflow)";

/** How long the throttle keeps failures, how many lock an address, how many addresses it tracks. */
export type LoginThrottleOptions = { windowMs?: number; maxFailures?: number; maxTracked?: number };
/** An attempt as `failed` counted it: under its own address or the shared count, and when. */
export type CountedAttempt = { key: string; at: number };

/**
 * Failed sign-ins per client address (login, setup, desktop window): after 10 within a minute,
 * the next attempts are refused at once. The delay on a wrong password alone does not stop
 * parallel guessing.
 *
 * The memory stays bounded without letting a running lock go: expired entries are dropped on
 * every call (the table is ordered by the last failure, so they are at the front), and while the
 * table is full of running counts, new addresses share one count, so many addresses guess no
 * more than one.
 */
export function createLoginThrottle({
  windowMs = LOGIN_WINDOW_MS,
  maxFailures = LOGIN_MAX_FAILURES,
  maxTracked = LOGIN_MAX_TRACKED,
}: LoginThrottleOptions = {}) {
  const failures = new Map<string, number[]>();
  const sweep = (now: number) => {
    for (const [peer, times] of failures) {
      if (now - times.at(-1)! < windowMs) break;
      failures.delete(peer);
    }
  };
  const key = (peer: string) => (failures.has(peer) || failures.size < maxTracked ? peer : OVERFLOW);
  return {
    blocked(peer: string, now = Date.now()): boolean {
      sweep(now);
      const k = key(peer);
      const recent = (failures.get(k) ?? []).filter((t) => now - t < windowMs);
      if (recent.length) failures.set(k, recent);
      else failures.delete(k);
      return recent.length >= maxFailures;
    },
    /** Counts an attempt; `succeeded` takes it back from the shared count. */
    failed(peer: string, now = Date.now()): CountedAttempt {
      sweep(now);
      const k = key(peer);
      const recent = [...(failures.get(k) ?? []).filter((t) => now - t < windowMs), now].slice(-maxFailures);
      // To the end: the table stays ordered by the last failure
      failures.delete(k);
      failures.set(k, recent);
      return { key: k, at: now };
    },
    /**
     * Clears the address's own count; from the shared one only this attempt: a sign-in that
     * succeeded is no guess, and must not lock out other new addresses.
     */
    succeeded(peer: string, counted?: CountedAttempt) {
      failures.delete(peer);
      if (counted?.key !== OVERFLOW) return;
      const shared = failures.get(OVERFLOW);
      const i = shared?.lastIndexOf(counted.at) ?? -1;
      if (i >= 0) shared!.splice(i, 1);
      if (shared && !shared.length) failures.delete(OVERFLOW);
    },
    /** Tracked addresses (tests). */
    size: () => failures.size,
  };
}

export const loginThrottle = createLoginThrottle();

/** Paths reachable without login. Server functions check auth themselves (middleware). */
export function isPublicPath(pathname: string): boolean {
  return (
    pathname === "/login" ||
    pathname === "/api/health" ||
    pathname.startsWith("/assets/") ||
    pathname.startsWith("/_serverFn/") ||
    // A secret link for an external player: the route checks its token. Any other shape of path needs the
    // session like every page
    /^\/play\/[\w-]+\/[^/]+$/.test(pathname) ||
    pathname.startsWith("/@") ||
    pathname.startsWith("/node_modules/") ||
    pathname.startsWith("/src/") ||
    pathname === "/favicon.svg"
  );
}

const SAFE_METHODS = new Set(["GET", "HEAD", "OPTIONS"]);

/**
 * Cross-site requests to the API with the browser's session (CSRF): the cookie is SameSite=Lax,
 * which a sibling subdomain still counts as the same site. For a session and a proxy login (its
 * cookie lives at the proxy); not for the API token, which a browser never sends on its own. Server functions have TanStack's check (start.ts).
 */
export function crossSiteRefusal(
  req: Request,
  method: AuthMethod | undefined,
  publicUrl: () => string | undefined = () => undefined,
): string | undefined {
  // Only what a browser sends on its own can be abused from another page
  if ((method !== "session" && method !== "proxy") || SAFE_METHODS.has(req.method)) return undefined;
  const allowed = [new URL(req.url).origin];
  const own = publicUrl();
  if (own) {
    try {
      allowed.push(new URL(own).origin);
    } catch {
      // an address that cannot be read allows nothing more
    }
  }
  const result = createOriginCheck({ allowed })(req);
  return result.ok ? undefined : result.reason;
}

// ---------- account: setup, sign-in, sign-out, password ----------

/**
 * How the setup is guarded while there is no account, so that whoever only reaches the port cannot
 * create it first: with NAMARR_TOKEN it asks for the token; with only a proxy login it opens through
 * the proxy; else it asks for the code from the log, as in haul.
 */
export type SetupGuard = "token" | "proxy" | "code";
export const setupGuard = (env: Pick<Env, "token" | "authHeader">): SetupGuard => (env.token ? "token" : env.authHeader ? "proxy" : "code");

/** Where an attempt comes from: its headers (client address, cookie, proxy header) and the mode. */
export type AttemptFrom = {
  headers: Headers;
  /** Desktop mode: no account, the window signs in with the token of the run. */
  desktop: boolean;
  /** Wait after a failure (slows down guessing; the throttle stops it). */
  delayMs?: number;
};

/** A sign-in attempt: refused at once after too many failures from this client; a failure waits and throws `error` (a `msg`). */
async function attempt(from: AttemptFrom, check: () => boolean | Promise<boolean>, error: string): Promise<void> {
  const peer = from.headers.get(PEER_HEADER) ?? "local";
  if (loginThrottle.blocked(peer)) throw new Error(msg("auth_error_tooManyAttempts"));
  // Counted before the check: while argon2 runs, parallel attempts would all pass `blocked`
  const counted = loginThrottle.failed(peer);
  if (!(await check())) {
    await new Promise((r) => setTimeout(r, from.delayMs ?? 500));
    throw new Error(error);
  }
  loginThrottle.succeeded(peer, counted);
}

/** The first start: creates the one account. Returns the new session's value. */
export async function setupAccount(
  ctx: AuthContext,
  data: { user: string; password: string; token?: string; code?: string },
  from: AttemptFrom,
): Promise<string> {
  if (from.desktop) throw new Error(msg("auth_error_desktopNoUser"));
  if (getUser(ctx.db)) throw new Error(msg("auth_error_userExists"));
  const guard = setupGuard(ctx.env);
  if (guard === "proxy" && authMethod(ctx, from.headers) !== "proxy") throw new Error(msg("auth_error_setupViaProxy"));
  if (guard === "token") await attempt(from, () => checkToken(ctx.env, data.token?.trim() ?? ""), msg("auth_error_wrongToken"));
  if (guard === "code") await attempt(from, () => checkSetupCode(data.code, ctx.setupCode ?? ""), msg("auth_error_wrongCode"));
  const name = data.user.trim();
  if (!name) throw new Error(msg("auth_error_wrongCredentials"));
  if (data.password.length < PASSWORD_MIN) throw new Error(msg("auth_error_passwordTooShort", { min: PASSWORD_MIN }));
  if (!createUser(ctx.db, name, await hashPassword(data.password))) throw new Error(msg("auth_error_userExists"));
  return newSession(ctx.db);
}

/** User and password: returns the new session's value. */
export async function signIn(ctx: AuthContext, data: { user: string; password: string }, from: AttemptFrom): Promise<string> {
  if (from.desktop) throw new Error(msg("auth_error_desktopNoUser"));
  await attempt(
    from,
    async () => {
      const user = getUser(ctx.db);
      // The password is checked whatever the name: the time taken does not tell a right name
      const passwordOk = user ? await verifyPassword(data.password, user.passwordHash) : false;
      return Boolean(user && user.name === data.user.trim() && passwordOk);
    },
    msg("auth_error_wrongCredentials"),
  );
  return newSession(ctx.db);
}

/** Desktop mode only: the window signs in with the token of this run. Returns the new session's value. */
export async function signInDesktop(ctx: AuthContext, token: string, from: AttemptFrom): Promise<string> {
  if (!from.desktop) throw new Error(msg("auth_error_notSignedIn"));
  await attempt(from, () => checkToken(ctx.env, token), msg("auth_error_wrongToken"));
  return newSession(ctx.db);
}

/** Ends this browser's session on the server: a copied cookie no longer works either. */
export function signOut(ctx: AuthContext, headers: Headers): void {
  const token = sessionToken(headers);
  if (!token) return;
  deleteSession(ctx.db, hashSessionToken(token));
  ctx.links?.revokeSession(hashSessionToken(token));
}

/** A new password for the account; every other browser is signed out. */
export async function changeAccountPassword(ctx: AuthContext, data: { current: string; next: string }, from: AttemptFrom): Promise<void> {
  if (from.desktop) throw new Error(msg("auth_error_desktopNoUser"));
  const user = getUser(ctx.db);
  if (!user) throw new Error(msg("auth_error_noAccount"));
  await attempt(from, () => verifyPassword(data.current, user.passwordHash), msg("auth_error_wrongPassword"));
  if (data.next.length < PASSWORD_MIN) throw new Error(msg("auth_error_passwordTooShort", { min: PASSWORD_MIN }));
  setPasswordHash(ctx.db, user.id, await hashPassword(data.next));
  const token = sessionToken(from.headers);
  deleteSessions(ctx.db, token ? hashSessionToken(token) : undefined);
  ctx.links?.revokeAll();
  // Connected chat programs sign in anew, like the other browsers
  await endConnections(ctx.db);
}
