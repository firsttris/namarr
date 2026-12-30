import { createHash, randomBytes } from "node:crypto";
import { msg } from "@namarr/core/i18n";
import {
  deleteOAuthConnection,
  deleteOAuthGrants,
  getSettings,
  getUser,
  listOAuthConnections,
  setSettings,
  touchOAuthAccessToken,
} from "@namarr/db";
import { createMcpOAuth } from "@speicherstadt/mcp/oauth";
import { authMethod, crossSiteRefusal, hashSessionToken, mayManageTokens, PEER_HEADER, sessionToken } from "./auth.server.ts";
import { desktop } from "./desktop.server.ts";
import { inOAuthQueue, oauthState } from "./oauth-state.server.ts";
import { oauthStore } from "./oauth-store.server.ts";
import type { Runtime } from "./runtime.server.ts";

/**
 * OAuth for chat programs (Claude as a custom connector): discovery, registration and token endpoint, the access
 * token check of /api/mcp, and what the UI needs to ask for consent and to manage connections. The protocol is
 * @speicherstadt/mcp/oauth; here are HTTP, limits and who may decide. It exists only while {@link oauthConfig}
 * says so.
 */

export const OAUTH_SCOPE = "mcp";
/** The callbacks of Claude's apps; loopback (Claude Code) is always allowed by the library. */
const CALLBACKS = ["https://claude.ai/api/mcp/auth_callback", "https://claude.com/api/mcp/auth_callback"];
const MAX_BODY = 16 * 1024;
const CONSENT_MS = 10 * 60_000;
const MAX_PENDING = 20;

export type OAuthConfig = { issuer: string; resource: string };

/** The public address as issuer (no trailing slash): https only, without credentials, query or fragment. */
function publicBase(publicUrl: string | undefined): string | undefined {
  const value = publicUrl?.trim();
  if (!value || /[?#\s\\]/.test(value)) return undefined;
  const url = URL.parse(value);
  if (url?.protocol !== "https:" || url.username || url.password) return undefined;
  return url.origin + url.pathname.replace(/\/+$/, "");
}

export type ConnectorProblem = "desktop" | "mcpOff" | "noAddress";

function problem(rt: Runtime, isDesktop: boolean): ConnectorProblem | undefined {
  if (isDesktop) return "desktop";
  if (rt.env.mcp === "off") return "mcpOff";
  return publicBase(getSettings(rt.db).publicUrl) ? undefined : "noAddress";
}

/** Issuer and resource while chat programs may sign in. Only from the settings, never from the request. */
export function oauthConfig(rt: Runtime, isDesktop = Boolean(desktop())): OAuthConfig | undefined {
  if (!getSettings(rt.db).connectors || problem(rt, isDesktop)) return undefined;
  const issuer = publicBase(getSettings(rt.db).publicUrl)!;
  return { issuer, resource: `${issuer}/api/mcp` };
}

function oauthFor(rt: Runtime, { issuer, resource }: OAuthConfig) {
  return createMcpOAuth({
    issuer,
    resource,
    authorizationEndpoint: `${issuer}/connect`,
    registrationEndpoint: `${issuer}/api/oauth/register`,
    tokenEndpoint: `${issuer}/api/oauth/token`,
    redirectUris: CALLBACKS,
    scopes: [OAUTH_SCOPE],
    transaction: oauthStore(rt.db, (reason) => rt.log.warn({ reason }, "Chat program connection revoked")),
  });
}

// ---------- HTTP ----------

const DISCOVERY = /^\/\.well-known\/oauth-(protected-resource|authorization-server)(\/.*)?$/;
const ENDPOINT = /^\/api\/oauth\/(register|token)$/;

const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { "cache-control": "no-store", pragma: "no-cache", ...headers } });
const notFound = () => json({ error: "Not found" }, 404);

/** The body up to the limit; `undefined` when it is larger. */
async function limitedText(request: Request): Promise<string | undefined> {
  if (Number(request.headers.get("content-length") ?? 0) > MAX_BODY) return undefined;
  const reader = request.body?.getReader();
  if (!reader) return "";
  const chunks: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return Buffer.concat(chunks).toString("utf8");
    size += value.byteLength;
    if (size > MAX_BODY) {
      await reader.cancel();
      return undefined;
    }
    chunks.push(value);
  }
}

/** The documents of RFC 9728 and RFC 8414, at the root and with the path of the resource or the issuer. */
function discovery(rt: Runtime, config: OAuthConfig, kind: string, suffix: string): Response {
  const prefix = new URL(config.issuer).pathname.replace(/\/$/, "");
  const oauth = oauthFor(rt, config);
  if (kind === "protected-resource")
    return ["", "/api/mcp", `${prefix}/api/mcp`].includes(suffix) ? json(oauth.resourceMetadata) : notFound();
  return ["", prefix].includes(suffix) ? json(oauth.serverMetadata) : notFound();
}

async function endpoint(rt: Runtime, config: OAuthConfig, name: string, request: Request): Promise<Response> {
  const state = oauthState(rt.db);
  const throttle = name === "register" ? state.registrations : state.tokenRequests;
  const peer = request.headers.get(PEER_HEADER) ?? "local";
  if (throttle.blocked(peer)) return json({ error: "temporarily_unavailable" }, 429, { "retry-after": "60" });
  throttle.failed(peer);
  const body = await limitedText(request);
  if (body === undefined) return json({ error: "invalid_request" }, 413);
  const type = request.headers.get("content-type")?.split(";")[0]?.trim().toLowerCase();
  const oauth = oauthFor(rt, config);
  if (name === "register") {
    let data: unknown;
    try {
      data = type === "application/json" ? JSON.parse(body) : undefined;
    } catch {
      data = undefined;
    }
    const result = await oauth.register(data);
    return json(result, "error" in result ? 400 : 201);
  }
  if (type !== "application/x-www-form-urlencoded") return json({ error: "invalid_request" }, 400);
  const authorization = request.headers.get("authorization");
  const result = await oauth.token(new URLSearchParams(body), authorization);
  if (!("error" in result)) return json(result);
  if (result.error === "invalid_client" && authorization !== null) return json(result, 401, { "www-authenticate": 'Basic realm="namarr"' });
  return json(result, 400);
}

/**
 * Answers the OAuth paths, which need no sign-in; `undefined` for every other path. While OAuth does not exist they
 * are 404. No CORS headers: Claude asks from its servers, not from a browser.
 */
export function serveOAuth(rt: Runtime, request: Request): Promise<Response> | undefined {
  const { pathname } = new URL(request.url);
  const document = DISCOVERY.exec(pathname);
  const name = ENDPOINT.exec(pathname)?.[1];
  if (!document && !name) return undefined;
  return (async () => {
    try {
      const config = oauthConfig(rt);
      if (!config) return notFound();
      const method = request.method;
      if (document)
        return method === "GET" || method === "HEAD"
          ? discovery(rt, config, document[1]!, document[2] ?? "")
          : json({ error: "Method not allowed" }, 405, { allow: "GET, HEAD" });
      if (method !== "POST") return json({ error: "Method not allowed" }, 405, { allow: "POST" });
      return await endpoint(rt, config, name!, request);
    } catch (err) {
      // Never the request: it holds codes, verifiers and tokens
      rt.log.error({ path: pathname, err: err instanceof Error ? err.message : "unknown" }, "OAuth request failed");
      return json({ error: "server_error" }, 500);
    }
  })();
}

// ---------- /api/mcp ----------

/** Whether the request carries the current access token of a live connection for this namarr. */
export function hasAccessToken(rt: Runtime, config: OAuthConfig, headers: Headers): boolean {
  const bearer = /^Bearer (\S+)$/.exec(headers.get("authorization") ?? "")?.[1];
  if (!bearer) return false;
  const hash = createHash("sha256").update(bearer).digest("hex");
  return Boolean(touchOAuthAccessToken(rt.db, hash, config.resource));
}

/** The `WWW-Authenticate` of a 401 of /api/mcp: where to find out how to sign in. */
export function challenge(config: OAuthConfig, headers: Headers): string {
  const invalid = headers.get("authorization")?.startsWith("Bearer ") ? ', error="invalid_token"' : "";
  return `Bearer resource_metadata="${config.issuer}/.well-known/oauth-protected-resource/api/mcp", scope="${OAUTH_SCOPE}"${invalid}`;
}

// ---------- for the UI: consent and connections ----------

/** A person in namarr's own UI (session or proxy login, never a token), and not another site in their browser. */
function person(rt: Runtime, request: Request) {
  if (!mayManageTokens(rt, request.headers)) throw new Error(msg("connectors_error_onlyInUi"));
  const method = authMethod(rt, request.headers);
  if (crossSiteRefusal(request, method, () => getSettings(rt.db).publicUrl)) throw new Error(msg("connectors_error_crossSite"));
  const session = sessionToken(request.headers);
  const account = getUser(rt.db)?.name;
  const proxyUser = method === "proxy" ? request.headers.get(rt.env.authHeader!)! : undefined;
  const user = proxyUser ?? account!;
  return { user, account, owner: method === "proxy" ? `proxy:${user}` : hashSessionToken(session!) };
}

/** A program's own name, without control or direction characters that would make it read as something else. */
const shownName = (name: string) => name.replace(/[\p{Cc}\p{Cf}]/gu, "");

function available(rt: Runtime) {
  const config = oauthConfig(rt);
  if (!config) throw new Error(msg("connectors_error_unavailable"));
  return config;
}

export type ConsentRequest = {
  /** What to approve or deny; holds for ten minutes, once, for this sign-in. */
  request: string;
  /** What the program calls itself: untrusted, show as plain text. */
  clientName: string;
  /** The host the answer goes back to (`claude.ai`; `localhost` for a program on this computer). */
  redirectHost: string;
  /** The account that is signed in; none behind a proxy login without one. */
  user?: string;
  /** Whether the program may change files, and load releases (not with NAMARR_MCP=readonly; loading needs Quasarr). */
  canChange: boolean;
  canLoad: boolean;
};

/** What the consent page shows for the query of an authorization request. */
export async function inspectConsent(rt: Runtime, request: Request, query: string): Promise<ConsentRequest> {
  const who = person(rt, request);
  const checked = await oauthFor(rt, available(rt)).inspect(new URLSearchParams(query));
  if (checked.error !== undefined) throw new Error(msg("connectors_error_invalid", { error: checked.error }));
  const { pending } = oauthState(rt.db);
  const id = randomBytes(18).toString("base64url");
  if (pending.size >= MAX_PENDING) pending.delete(pending.keys().next().value!);
  pending.set(id, { query, owner: who.owner, expiresAt: Date.now() + CONSENT_MS });
  return {
    request: id,
    clientName: shownName(checked.clientName),
    redirectHost: new URL(checked.redirectUri).hostname,
    user: who.account,
    canChange: rt.env.mcp === "on",
    canLoad: rt.env.mcp === "on" && Boolean(getSettings(rt.db).quasarr?.url),
  };
}

/** Approves or denies exactly the inspected request; returns where the browser goes back to. */
export async function decideConsent(rt: Runtime, request: Request, id: string, approve: boolean): Promise<{ redirect: string }> {
  const who = person(rt, request);
  const config = available(rt);
  const { pending } = oauthState(rt.db);
  const asked = pending.get(id);
  if (!asked || asked.owner !== who.owner || asked.expiresAt <= Date.now()) throw new Error(msg("connectors_error_request"));
  pending.delete(id);
  const result = await oauthFor(rt, config).authorize(
    new URLSearchParams(asked.query),
    approve ? { subject: who.user, scopes: [OAUTH_SCOPE] } : null,
  );
  if (!("redirect" in result)) throw new Error(msg("connectors_error_invalid", { error: result.error }));
  rt.log.info({ approved: approve }, "Chat program sign-in decided");
  return { redirect: result.redirect };
}

export async function listConnections(rt: Runtime, request: Request) {
  person(rt, request);
  return listOAuthConnections(rt.db).map((c) => ({ ...c, name: shownName(c.name) }));
}

export async function disconnect(rt: Runtime, request: Request, id: number): Promise<void> {
  person(rt, request);
  await inOAuthQueue(rt.db, () => deleteOAuthConnection(rt.db, id));
  rt.log.info({ id }, "Chat program disconnected");
}

export type ConnectorState = {
  enabled: boolean;
  /** Why chat programs cannot sign in even with the switch on. */
  problem: ConnectorProblem | null;
  /** What to enter in the chat program, while the address allows it. */
  url: string | null;
};

export async function connectorState(rt: Runtime, request: Request): Promise<ConnectorState> {
  person(rt, request);
  const why = problem(rt, Boolean(desktop()));
  const base = publicBase(getSettings(rt.db).publicUrl);
  return { enabled: Boolean(getSettings(rt.db).connectors), problem: why ?? null, url: why || !base ? null : `${base}/api/mcp` };
}

/** The switch. Off ends every connection. */
export async function setConnectors(rt: Runtime, request: Request, enabled: boolean): Promise<ConnectorState> {
  person(rt, request);
  await inOAuthQueue(rt.db, () => {
    setSettings(rt.db, { connectors: enabled });
    if (!enabled) {
      oauthState(rt.db).pending.clear();
      deleteOAuthGrants(rt.db);
    }
  });
  rt.log.info({ enabled }, "Sign-in of chat programs switched");
  return connectorState(rt, request);
}
