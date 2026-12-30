import { createHash, randomBytes } from "node:crypto";
import { type Db, getSettings, listOAuthConnections, openDatabase, setSettings } from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  authMethod,
  changeAccountPassword,
  hashPassword,
  mayUseHook,
  mayUseLibrary,
  mayUseLookup,
  newApiToken,
  newSession,
  PEER_HEADER,
  SESSION_COOKIE,
} from "~/server/auth.server";
import { readEnv } from "~/server/env.server";
import { serveMcp } from "~/server/mcp.server";
import {
  connectorState,
  decideConsent,
  disconnect,
  inspectConsent,
  listConnections,
  oauthConfig,
  serveOAuth,
  setConnectors,
} from "~/server/oauth.server";
import { PlayLinks } from "~/server/play-links.server";
import type { Runtime } from "~/server/runtime.server";

vi.setConfig({ testTimeout: 20_000 });

const PUBLIC = "https://namarr.example";
const RESOURCE = `${PUBLIC}/api/mcp`;
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

let db: Db;
let rt: Runtime;
let logged: string;
let session: string;
let peers = 0;

function runtimeWith(env: Record<string, string> = {}): Runtime {
  const note = (...args: unknown[]) => {
    logged += JSON.stringify(args);
  };
  return { env: readEnv(env), db, links: new PlayLinks(), log: { info: note, warn: note, error: note } } as unknown as Runtime;
}

beforeEach(async () => {
  db = openDatabase(":memory:");
  logged = "";
  rt = runtimeWith();
  const { createUser } = await import("@namarr/db");
  createUser(db, "anna", await hashPassword("geheim123"));
  session = newSession(db);
  setSettings(db, { publicUrl: PUBLIC, connectors: true });
});

afterEach(() => {
  vi.useRealTimers();
  db.$client.close();
});

/** A request as the production server hands it on: with the client address. */
function request(path: string, init: RequestInit & { peer?: string } = {}): Request {
  const headers = new Headers(init.headers);
  headers.set(PEER_HEADER, init.peer ?? "10.0.0.1");
  return new Request(`http://127.0.0.1:8420${path}`, { ...init, headers });
}

/** A browser that is signed in, calling a server function of namarr's own page. */
const browser = (extra: Record<string, string> = {}, method = "POST") =>
  request("/_serverFn/x", { method, headers: { cookie: `${SESSION_COOKIE}=${session}`, "sec-fetch-site": "same-origin", ...extra } });

const oauth = async (path: string, init?: RequestInit & { peer?: string }) => {
  const answer = await serveOAuth(rt, request(path, init));
  if (!answer) throw new Error(`not an OAuth path: ${path}`);
  return answer;
};

const register = (body: unknown = {}, peer = `10.1.${Math.floor(peers / 250)}.${peers++ % 250}`) =>
  oauth("/api/oauth/register", {
    method: "POST",
    peer,
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      client_name: "Claude",
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
      ...(body as object),
    }),
  });

const token = (form: Record<string, string>) =>
  oauth("/api/oauth/token", {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams(form).toString(),
  });

const verifier = randomBytes(32).toString("base64url");
const query = (clientId: string, extra: Record<string, string> = {}) =>
  `?${new URLSearchParams({
    client_id: clientId,
    redirect_uri: CALLBACK,
    response_type: "code",
    state: "s1",
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    resource: RESOURCE,
    scope: "mcp",
    ...extra,
  })}`;

const exchange = (clientId: string, code: string, extra: Record<string, string> = {}) =>
  token({
    grant_type: "authorization_code",
    client_id: clientId,
    code,
    code_verifier: verifier,
    redirect_uri: CALLBACK,
    resource: RESOURCE,
    ...extra,
  });

const refresh = (clientId: string, refreshToken: string, resource = RESOURCE) =>
  token({ grant_type: "refresh_token", client_id: clientId, refresh_token: refreshToken, resource });

type Tokens = { access_token: string; refresh_token: string };

/** Register, consent and take the code. */
async function approved() {
  const { client_id } = (await (await register()).json()) as { client_id: string };
  const consent = await inspectConsent(rt, browser(), query(client_id));
  const { redirect } = await decideConsent(rt, browser(), consent.request, true);
  return { clientId: client_id, code: new URL(redirect).searchParams.get("code")!, redirect };
}

async function connected() {
  const { clientId, code } = await approved();
  const tokens = (await (await exchange(clientId, code)).json()) as Tokens;
  return { clientId, code, ...tokens };
}

const mcpRequest = (accessToken?: string, headers: Record<string, string> = {}) =>
  request("/api/mcp", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      ...(accessToken ? { authorization: `Bearer ${accessToken}` } : {}),
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
  });
const mcp = (accessToken?: string, headers?: Record<string, string>) => serveMcp(rt, mcpRequest(accessToken, headers));
const status = async (accessToken: string) => (await mcp(accessToken)).status;

const DISCOVERY = [
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/api/mcp",
  "/.well-known/oauth-authorization-server",
];

describe("Chat-Programme anmelden (OAuth)", () => {
  it("findet, registriert, fragt, tauscht, ruft MCP auf, erneuert und trennt", async () => {
    const metadata = await (await oauth(DISCOVERY[1]!)).json();
    expect(metadata).toEqual({ resource: RESOURCE, authorization_servers: [PUBLIC], scopes_supported: ["mcp"] });
    const server = await oauth(DISCOVERY[2]!);
    expect(server.headers.get("cache-control")).toBe("no-store");
    expect(await server.json()).toMatchObject({
      issuer: PUBLIC,
      authorization_endpoint: `${PUBLIC}/connect`,
      registration_endpoint: `${PUBLIC}/api/oauth/register`,
      token_endpoint: `${PUBLIC}/api/oauth/token`,
      code_challenge_methods_supported: ["S256"],
    });

    const registered = await register();
    expect(registered.status).toBe(201);
    const { client_id } = (await registered.json()) as { client_id: string };
    const consent = await inspectConsent(rt, browser(), query(client_id));
    expect(consent).toMatchObject({ clientName: "Claude", redirectHost: "claude.ai", user: "anna", canChange: true, canLoad: false });
    const { redirect } = await decideConsent(rt, browser(), consent.request, true);
    const back = new URL(redirect);
    expect(back.origin + back.pathname).toBe(CALLBACK);
    expect(back.searchParams.get("state")).toBe("s1");
    expect(back.searchParams.get("iss")).toBe(PUBLIC);

    const answer = await exchange(client_id, back.searchParams.get("code")!);
    expect(answer.status).toBe(200);
    expect(answer.headers.get("cache-control")).toBe("no-store");
    const first = (await answer.json()) as Tokens;
    expect(await status(first.access_token)).toBe(200);
    const [connection] = await listConnections(rt, browser({}, "GET"));
    expect(connection).toMatchObject({ name: "Claude", connectedAt: expect.any(Number), lastUsedAt: expect.any(Number) });

    const second = (await (await refresh(client_id, first.refresh_token)).json()) as Tokens;
    expect(await status(second.access_token)).toBe(200);
    expect(await status(first.access_token)).toBe(401);

    await disconnect(rt, browser(), connection!.id);
    expect(await status(second.access_token)).toBe(401);
    expect((await refresh(client_id, second.refresh_token)).status).toBe(400);
    expect(await listConnections(rt, browser({}, "GET"))).toEqual([]);
  });

  it("die Zustimmung sagt, was das Programm darf: ändern und laden nur, wenn namarr es zulässt", async () => {
    const { client_id } = (await (await register()).json()) as { client_id: string };
    const rights = async () => {
      const { canChange, canLoad } = await inspectConsent(rt, browser(), query(client_id));
      return { canChange, canLoad };
    };
    setSettings(db, { quasarr: { url: "http://quasarr:8080", apiKey: "k" } });
    expect(await rights()).toEqual({ canChange: true, canLoad: true });
    rt = runtimeWith({ NAMARR_MCP: "readonly" });
    expect(await rights()).toEqual({ canChange: false, canLoad: false });
  });

  it("hinter einem Proxy-Login ohne Konto nennt die Zustimmung keinen Namen", async () => {
    db.$client.exec("DELETE FROM users");
    rt = runtimeWith({ NAMARR_AUTH_HEADER: "remote-user" });
    const { client_id } = (await (await register()).json()) as { client_id: string };
    const proxy = request("/_serverFn/x", { method: "POST", headers: { "remote-user": "anna", "sec-fetch-site": "same-origin" } });
    const consent = await inspectConsent(rt, proxy, query(client_id));
    expect(consent.user).toBeUndefined();
    await expect(decideConsent(rt, proxy, consent.request, true)).resolves.toHaveProperty("redirect");
  });

  it("die 401 von /api/mcp nennt, wo die Beschreibung liegt", async () => {
    const none = await mcp();
    expect(none.status).toBe(401);
    expect(none.headers.get("www-authenticate")).toBe(
      `Bearer resource_metadata="${PUBLIC}/.well-known/oauth-protected-resource/api/mcp", scope="mcp"`,
    );
    expect((await mcp("nix")).headers.get("www-authenticate")).toContain('error="invalid_token"');
  });

  it("bestehende API-Token gehen weiter", async () => {
    expect(await status(newApiToken(db, "Agent").token)).toBe(200);
  });

  it("eine Adresse mit Pfad und Schrägstrich", async () => {
    setSettings(db, { publicUrl: "https://home.example/namarr/" });
    expect(oauthConfig(rt)).toMatchObject({ issuer: "https://home.example/namarr", resource: "https://home.example/namarr/api/mcp" });
    for (const path of [
      "/.well-known/oauth-protected-resource/namarr/api/mcp",
      "/.well-known/oauth-protected-resource/api/mcp",
      "/.well-known/oauth-authorization-server/namarr",
    ])
      expect((await oauth(path)).status, path).toBe(200);
    expect((await oauth("/.well-known/oauth-authorization-server/fremd")).status).toBe(404);
  });
});

describe("Angriff: OAuth gibt es nur, wenn alles dafür da ist", () => {
  it.each([
    ["Schalter aus", () => setSettings(db, { connectors: false }), {}],
    ["Schalter nie gesetzt", () => setSettings(db, { connectors: undefined }), {}],
    ["keine Adresse", () => setSettings(db, { publicUrl: undefined }), {}],
    ["Adresse mit http", () => setSettings(db, { publicUrl: "http://namarr.example" }), {}],
    ["Adresse mit Anmeldedaten", () => setSettings(db, { publicUrl: "https://a:b@namarr.example" }), {}],
    ["Adresse mit Abfrage", () => setSettings(db, { publicUrl: "https://namarr.example/?x=1" }), {}],
    ["NAMARR_MCP=off", () => {}, { NAMARR_MCP: "off" }],
  ] as [string, () => void, Record<string, string>][])("%s: 404 und /api/mcp wie bisher", async (_, change, env) => {
    const { access_token, clientId, refresh_token } = await connected();
    change();
    rt = runtimeWith(env);
    expect(oauthConfig(rt)).toBeUndefined();
    for (const path of DISCOVERY) expect((await oauth(path)).status, path).toBe(404);
    expect((await register()).status).toBe(404);
    expect((await refresh(clientId, refresh_token)).status).toBe(404);
    const answer = await mcp(access_token);
    expect(answer.status).toBe(env.NAMARR_MCP ? 404 : 401);
    if (!env.NAMARR_MCP) expect(answer.headers.get("www-authenticate")).toBe('Bearer realm="namarr"');
    await expect(inspectConsent(rt, browser(), query(clientId))).rejects.toThrow();
  });

  it("im Desktop-Modus", async () => {
    expect(oauthConfig(rt, true)).toBeUndefined();
  });

  it("Schalter aus beendet jede Verbindung, auch wenn er wieder an geht", async () => {
    const { access_token, clientId, refresh_token } = await connected();
    const code = await approved();
    await setConnectors(rt, browser(), false);
    await setConnectors(rt, browser(), true);
    expect(await status(access_token)).toBe(401);
    expect((await refresh(clientId, refresh_token)).status).toBe(400);
    expect((await exchange(code.clientId, code.code)).status).toBe(400);
  });

  it("ein neues Passwort beendet jede Verbindung", async () => {
    const { access_token, clientId, refresh_token } = await connected();
    await changeAccountPassword(
      rt,
      { current: "geheim123", next: "anderes123" },
      { headers: browser().headers, desktop: false, delayMs: 0 },
    );
    expect(await status(access_token)).toBe(401);
    expect((await refresh(clientId, refresh_token)).status).toBe(400);
  });

  it("ein gefälschter Host ändert weder Aussteller noch Ressource", async () => {
    const forged = await serveOAuth(
      rt,
      new Request("http://evil.example/.well-known/oauth-authorization-server", {
        headers: { host: "evil.example", "x-forwarded-host": "evil.example", "x-forwarded-proto": "https" },
      }),
    );
    const text = await forged!.text();
    expect(text).not.toContain("evil");
    expect(JSON.parse(text).issuer).toBe(PUBLIC);
    const answer = await mcp(undefined, { host: "evil.example", "x-forwarded-host": "evil.example" });
    expect(answer.headers.get("www-authenticate")).not.toContain("evil");
  });

  it("nur genau die Pfade von OAuth, nichts daneben", () => {
    for (const path of ["/api/oauth", "/api/oauth/token/", "/api/oauth/tokens", "/api/oauth/register/../jobs", "/api/jobs", "/connect"])
      expect(serveOAuth(rt, request(path)), path).toBeUndefined();
  });
});

describe("Angriff: Weiterleitung, Zustimmung und wer fragt", () => {
  it.each([
    "https://evil.example/api/mcp/auth_callback",
    "https://claude.ai.evil.example/api/mcp/auth_callback",
    "https://claude.ai/api/mcp/auth_callback/x",
    "http://claude.ai/api/mcp/auth_callback",
    "http://192.168.1.2/callback",
  ])("registriert keine fremde Weiterleitung: %s", async (uri) => {
    const answer = await register({ redirect_uris: [uri] });
    expect(answer.status).toBe(400);
    expect(await answer.json()).toEqual({ error: "invalid_redirect_uri" });
  });

  it.each(["https://claude.com/api/mcp/auth_callback", "http://localhost:3118/callback", "http://127.0.0.1:5000/callback"])(
    "erlaubt die von Claude: %s",
    async (uri) => {
      expect((await register({ redirect_uris: [uri] })).status).toBe(201);
    },
  );

  it("fragt nicht für eine Weiterleitung, die nicht registriert ist", async () => {
    const { client_id } = (await (await register()).json()) as { client_id: string };
    const bad = query(client_id, { redirect_uri: "https://claude.com/api/mcp/auth_callback" });
    await expect(inspectConsent(rt, browser(), bad)).rejects.toThrow();
  });

  it("Zustimmung von einer anderen Seite", async () => {
    const { client_id } = (await (await register()).json()) as { client_id: string };
    const consent = await inspectConsent(rt, browser(), query(client_id));
    for (const site of [
      { "sec-fetch-site": "cross-site", origin: "https://evil.example" },
      { "sec-fetch-site": "same-site", origin: "https://other.namarr.example" },
    ])
      await expect(decideConsent(rt, browser(site), consent.request, true)).rejects.toThrow("connectors_error_crossSite");
  });

  it("mit einem API-Token geht nichts davon", async () => {
    const { client_id } = (await (await register()).json()) as { client_id: string };
    const consent = await inspectConsent(rt, browser(), query(client_id));
    for (const value of [newApiToken(db, "Agent").token, "env-token-env-token-env-token"]) {
      rt = runtimeWith({ NAMARR_TOKEN: "env-token-env-token-env-token" });
      const program = request("/_serverFn/x", { method: "POST", headers: { authorization: `Bearer ${value}` } });
      for (const call of [
        () => inspectConsent(rt, program, query(client_id)),
        () => decideConsent(rt, program, consent.request, true),
        () => listConnections(rt, program),
        () => disconnect(rt, program, 1),
        () => connectorState(rt, program),
        () => setConnectors(rt, program, false),
      ])
        await expect(call()).rejects.toThrow("connectors_error_onlyInUi");
    }
    expect(getSettings(db).connectors).toBe(true);
  });

  it("Zustimmung gilt nur für die geprüfte Anfrage, einmal, und nur in derselben Sitzung", async () => {
    const { client_id } = (await (await register()).json()) as { client_id: string };
    await expect(decideConsent(rt, browser(), "erfunden", true)).rejects.toThrow("connectors_error_request");
    const consent = await inspectConsent(rt, browser(), query(client_id));
    const other = browser({ cookie: `${SESSION_COOKIE}=${newSession(db)}` });
    await expect(decideConsent(rt, other, consent.request, true)).rejects.toThrow("connectors_error_request");
    await decideConsent(rt, browser(), consent.request, true);
    await expect(decideConsent(rt, browser(), consent.request, true)).rejects.toThrow("connectors_error_request");
  });

  it("eine alte Anfrage verfällt", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { client_id } = (await (await register()).json()) as { client_id: string };
    const consent = await inspectConsent(rt, browser(), query(client_id));
    vi.advanceTimersByTime(11 * 60_000);
    await expect(decideConsent(rt, browser(), consent.request, true)).rejects.toThrow("connectors_error_request");
  });

  it("Ablehnen gibt keinen Code", async () => {
    const { client_id } = (await (await register()).json()) as { client_id: string };
    const consent = await inspectConsent(rt, browser(), query(client_id));
    const back = new URL((await decideConsent(rt, browser(), consent.request, false)).redirect);
    expect(back.searchParams.get("error")).toBe("access_denied");
    expect(back.searchParams.has("code")).toBe(false);
  });

  it("der Name des Programms kommt ohne Steuer- und Richtungszeichen an", async () => {
    const { client_id } = (await (await register({ client_name: "Cla\u202Eude\n<b>" })).json()) as { client_id: string };
    const consent = await inspectConsent(rt, browser(), query(client_id));
    expect(consent.clientName).toBe("Claude<b>");
    const { redirect } = await decideConsent(rt, browser(), consent.request, true);
    await exchange(client_id, new URL(redirect).searchParams.get("code")!);
    expect((await listConnections(rt, browser({}, "GET")))[0]!.name).toBe("Claude<b>");
  });
});

describe("Angriff: Token", () => {
  it("öffnet nur /api/mcp", async () => {
    const { access_token } = await connected();
    const headers = new Headers({ authorization: `Bearer ${access_token}` });
    expect(authMethod(rt, headers)).toBeUndefined();
    // /api/jobs, the Arr lookup, the library API and (through `authed`) every server function
    expect(mayUseHook(rt, headers)).toBe(false);
    expect(mayUseLookup(rt, headers)).toBe(false);
    expect(mayUseLibrary(rt, headers)).toBe(false);
    const basic = new Headers({ authorization: `Basic ${Buffer.from(`x:${access_token}`).toString("base64")}` });
    expect((await serveMcp(rt, mcpRequest(undefined, Object.fromEntries(basic)))).status).toBe(401);
  });

  it("abgelaufen", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const { access_token, clientId, refresh_token } = await connected();
    vi.advanceTimersByTime(3601_000);
    expect(await status(access_token)).toBe(401);
    vi.advanceTimersByTime(31 * 86_400_000);
    expect((await refresh(clientId, refresh_token)).status).toBe(400);
    expect(listOAuthConnections(db)).toEqual([]);
  });

  it("ein verbrauchtes Refresh-Token beendet die Verbindung", async () => {
    const first = await connected();
    const second = (await (await refresh(first.clientId, first.refresh_token)).json()) as Tokens;
    const again = await refresh(first.clientId, first.refresh_token);
    expect(await again.json()).toEqual({ error: "invalid_grant" });
    expect(await status(second.access_token)).toBe(401);
    expect((await refresh(first.clientId, second.refresh_token)).status).toBe(400);
  });

  it("ein zweites Mal derselbe Code beendet die Verbindung", async () => {
    const { clientId, code, access_token } = await connected();
    expect((await exchange(clientId, code)).status).toBe(400);
    expect(await status(access_token)).toBe(401);
  });

  it("gleichzeitig zweimal derselbe Code: einer gewinnt nie dauerhaft", async () => {
    const { clientId, code } = await approved();
    const both = await Promise.all([exchange(clientId, code), exchange(clientId, code)]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 400]);
    const winner = (await both.find((r) => r.status === 200)!.json()) as Tokens;
    expect(await status(winner.access_token)).toBe(401);
  });

  it("falsche Ressource", async () => {
    const { client_id } = (await (await register()).json()) as { client_id: string };
    await expect(inspectConsent(rt, browser(), query(client_id, { resource: "https://evil.example/api/mcp" }))).rejects.toThrow();
    const { clientId, code } = await approved();
    expect((await exchange(clientId, code, { resource: "https://evil.example/api/mcp" })).status).toBe(400);
    const tokens = await connected();
    expect((await refresh(tokens.clientId, tokens.refresh_token, `${PUBLIC}/api`)).status).toBe(400);
    // The address changes: a token for the old one opens nothing
    setSettings(db, { publicUrl: "https://neu.example" });
    expect(await status(tokens.access_token)).toBe(401);
  });

  it("nur Hashes in der Datenbank, keine Geheimnisse im Log", async () => {
    const { clientId, code, access_token, refresh_token } = await connected();
    await exchange(clientId, code);
    const dump = JSON.stringify(
      ["oauth_clients", "oauth_grants", "oauth_refresh_tokens"].map((t) => db.$client.query(`SELECT * FROM ${t}`).all()),
    );
    for (const secret of [code, access_token, refresh_token, verifier]) {
      expect(dump).not.toContain(secret);
      expect(logged).not.toContain(secret);
    }
  });
});

describe("Angriff: Überlastung", () => {
  it("zu großer Body", async () => {
    const big = "x".repeat(20_000);
    expect((await register({ client_name: big })).status).toBe(413);
    expect((await token({ grant_type: big })).status).toBe(413);
  });

  it("viele Registrierungen von einer Adresse", async () => {
    const answers: number[] = [];
    for (let i = 0; i < 12; i++) answers.push((await register({}, "10.9.9.9")).status);
    expect(answers.slice(0, 10)).toEqual(Array(10).fill(201));
    expect(answers.slice(10)).toEqual([429, 429]);
  });

  it("viele Registrierungen von vielen Adressen: die Zahl bleibt begrenzt, Verbindungen bleiben", async () => {
    const { access_token } = await connected();
    for (let i = 0; i < 80; i++) await register();
    expect((db.$client.query("SELECT count(*) AS n FROM oauth_clients").get() as { n: number }).n).toBeLessThanOrEqual(51);
    expect(await status(access_token)).toBe(200);
  });
});
