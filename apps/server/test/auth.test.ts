import { localize } from "@namarr/core/i18n";
import { type Db, deleteApiToken, getUser, listApiTokens, openDatabase } from "@namarr/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { safeNext } from "~/lib/next";
import {
  type AttemptFrom,
  type AuthContext,
  authMethod,
  changeAccountPassword,
  createLoginThrottle,
  crossSiteRefusal,
  expiredSessionCookie,
  HTTPS_HEADER,
  isAuthenticated,
  loginThrottle,
  mayManageTokens,
  newApiToken,
  PEER_HEADER,
  SESSION_COOKIE,
  SESSION_MAX_AGE_S,
  sessionCookie,
  setupAccount,
  signIn,
  signInDesktop,
  signOut,
  tagPeer,
} from "~/server/auth.server";
import { readEnv } from "~/server/env.server";
import { announceSetupCode, ensureInitialUser } from "~/server/runtime.server";

// Password hashes are slow on purpose, and slower still next to other tests
vi.setConfig({ testTimeout: 20_000 });

/** The message key of a thrown server text (`msg(key)`), without rendering it. */
const keyOf = (err: unknown) => localize((err as Error).message, "en", (key) => key);

async function rejects(promise: Promise<unknown>): Promise<string> {
  try {
    await promise;
  } catch (err) {
    return keyOf(err);
  }
  throw new Error("expected a rejection");
}

let peers = 0;
/** A fresh client address per call: the throttle is per address and kept for the process. */
const client = (extra: Record<string, string> = {}, desktop = false): AttemptFrom => ({
  headers: new Headers({ [PEER_HEADER]: `10.9.${Math.floor(peers / 250)}.${(peers++ % 250) + 1}`, ...extra }),
  desktop,
  delayMs: 0,
});
const withSession = (token: string, extra: Record<string, string> = {}) => new Headers({ cookie: `${SESSION_COOKIE}=${token}`, ...extra });

/** The code from the log that a setup without NAMARR_TOKEN asks for. */
const CODE = "K7QM-2XRD-94TB";

function context(vars: Record<string, string> = {}): AuthContext & { db: Db } {
  return { env: readEnv(vars), db: openDatabase(":memory:"), setupCode: CODE };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("Einrichtung", () => {
  it("ohne Token mit dem Code aus dem Log wie bei haul: erstes Konto anlegen, danach nie wieder", async () => {
    const ctx = context();
    const session = await setupAccount(ctx, { user: " tristan ", password: "geheim123", code: CODE }, client());
    expect(getUser(ctx.db)?.name).toBe("tristan");
    // Only the argon2id hash is stored
    expect(getUser(ctx.db)?.passwordHash).toMatch(/^\$argon2id\$/);
    expect(authMethod(ctx, withSession(session))).toBe("session");
    expect(await rejects(setupAccount(ctx, { user: "mallory", password: "geheim123", code: CODE }, client()))).toBe(
      "auth_error_userExists",
    );
    expect(getUser(ctx.db)?.name).toBe("tristan");
  });

  it("mit NAMARR_TOKEN nur mit dem Token: ein Fremder legt das Konto nicht zuerst an", async () => {
    const ctx = context({ NAMARR_TOKEN: "altes-token" });
    expect(await rejects(setupAccount(ctx, { user: "mallory", password: "geheim123", code: CODE }, client()))).toBe(
      "auth_error_wrongToken",
    );
    expect(await rejects(setupAccount(ctx, { user: "mallory", password: "geheim123", token: "falsch" }, client()))).toBe(
      "auth_error_wrongToken",
    );
    expect(getUser(ctx.db)).toBeUndefined();
    const session = await setupAccount(ctx, { user: "tristan", password: "geheim123", token: " altes-token " }, client());
    expect(getUser(ctx.db)?.name).toBe("tristan");
    expect(isAuthenticated(ctx, withSession(session))).toBe(true);
  });

  it("ohne Token und ohne den Code legt niemand das Konto an", async () => {
    const ctx = context();
    const mallory = { user: "mallory", password: "geheim123" };
    expect(await rejects(setupAccount(ctx, mallory, client()))).toBe("auth_error_wrongCode");
    expect(await rejects(setupAccount(ctx, { ...mallory, code: "AAAA-BBBB-CCCC" }, client()))).toBe("auth_error_wrongCode");
    // A token given where none is set does not help either
    expect(await rejects(setupAccount(ctx, { ...mallory, token: "irgendwas" }, client()))).toBe("auth_error_wrongCode");
    // Without a code in the log (should not happen) the setup stays closed
    expect(await rejects(setupAccount({ ...ctx, setupCode: undefined }, { ...mallory, code: "" }, client()))).toBe("auth_error_wrongCode");
    expect(getUser(ctx.db)).toBeUndefined();
    // Typed by hand: case, spaces and dashes do not matter
    await setupAccount(ctx, { user: "tristan", password: "geheim123", code: " k7qm 2xrd94tb " }, client());
    expect(getUser(ctx.db)?.name).toBe("tristan");
  });

  it("parallel geratene Codes zählen zur Sperre", async () => {
    const ctx = context();
    const attacker = client();
    const guess = (i: number) => rejects(setupAccount(ctx, { user: "x", password: "geheim123", code: `AAAA-${i}` }, attacker));
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => guess(i)));
    expect(results.filter((r) => r === "auth_error_wrongCode").length).toBeLessThanOrEqual(10);
    expect(await rejects(setupAccount(ctx, { user: "x", password: "geheim123", code: CODE }, attacker))).toBe("auth_error_tooManyAttempts");
  });

  it("mit NAMARR_TOKEN zählt der Code nicht", async () => {
    const ctx = context({ NAMARR_TOKEN: "altes-token" });
    expect(await rejects(setupAccount(ctx, { user: "mallory", password: "geheim123", code: CODE }, client()))).toBe(
      "auth_error_wrongToken",
    );
  });

  it("der Code steht nur im Log, solange er gebraucht wird", () => {
    const { db } = context();
    const announced: string[] = [];
    const code = announceSetupCode(db, readEnv({}), (text) => announced.push(text));
    expect(code).toMatch(/^([A-Z2-9]{4}-){2}[A-Z2-9]{4}$/);
    expect(announced).toEqual([expect.stringContaining(code!)]);
    expect(announceSetupCode(db, readEnv({}), () => {})).not.toBe(code);
    // The token or the proxy guards the setup already
    expect(announceSetupCode(db, readEnv({ NAMARR_TOKEN: "altes-token" }), (text) => announced.push(text))).toBeUndefined();
    expect(announceSetupCode(db, readEnv({ NAMARR_AUTH_HEADER: "Remote-User" }), (text) => announced.push(text))).toBeUndefined();
    // The account is there
    ensureInitialUser(db, readEnv({ NAMARR_USER: "tristan", NAMARR_PASSWORD: "geheim123" }), { info: () => {} });
    expect(announceSetupCode(db, readEnv({}), (text) => announced.push(text))).toBeUndefined();
    expect(announced).toHaveLength(1);
  });

  it("Passwort mit mindestens 8 Zeichen", async () => {
    const ctx = context();
    expect(await rejects(setupAccount(ctx, { user: "tristan", password: "1234567", code: CODE }, client()))).toBe(
      "auth_error_passwordTooShort",
    );
    expect(getUser(ctx.db)).toBeUndefined();
  });

  it("nur Proxy-Anmeldung ohne Token: Einrichtung nur über den Proxy", async () => {
    const ctx = context({ NAMARR_AUTH_HEADER: "Remote-User" });
    expect(await rejects(setupAccount(ctx, { user: "tristan", password: "geheim123", code: CODE }, client()))).toBe(
      "auth_error_setupViaProxy",
    );
    await setupAccount(ctx, { user: "tristan", password: "geheim123", code: CODE }, client({ "remote-user": "tristan" }));
    expect(getUser(ctx.db)?.name).toBe("tristan");
  });

  it("Konto aus NAMARR_USER/NAMARR_PASSWORD einmal, ändert ein vorhandenes nicht", async () => {
    const ctx = context({ NAMARR_USER: "tristan", NAMARR_PASSWORD: "geheim123" });
    const log = { info: vi.fn() };
    ensureInitialUser(ctx.db, ctx.env, log);
    expect(getUser(ctx.db)?.name).toBe("tristan");
    expect(log.info).toHaveBeenCalledOnce();
    await signIn(ctx, { user: "tristan", password: "geheim123" }, client());
    ensureInitialUser(ctx.db, readEnv({ NAMARR_USER: "anders", NAMARR_PASSWORD: "anders123" }), log);
    expect(getUser(ctx.db)?.name).toBe("tristan");
    expect(log.info).toHaveBeenCalledOnce();
  });
});

describe("Anmelden", () => {
  async function withAccount(vars: Record<string, string> = {}) {
    const ctx = context(vars);
    await setupAccount(ctx, { user: "tristan", password: "geheim123", token: vars.NAMARR_TOKEN, code: CODE }, client());
    return ctx;
  }

  it("Benutzer und Passwort geben eine Session; falsches Passwort oder falscher Name nicht", async () => {
    const ctx = await withAccount();
    const session = await signIn(ctx, { user: "tristan", password: "geheim123" }, client());
    expect(authMethod(ctx, withSession(session))).toBe("session");
    expect(await rejects(signIn(ctx, { user: "tristan", password: "falsch123" }, client()))).toBe("auth_error_wrongCredentials");
    expect(await rejects(signIn(ctx, { user: "Tristan", password: "geheim123" }, client()))).toBe("auth_error_wrongCredentials");
    // A cookie value nobody issued
    expect(authMethod(ctx, withSession("ausgedacht"))).toBeUndefined();
  });

  it("ohne Konto meldet sich niemand an", async () => {
    const ctx = context();
    expect(await rejects(signIn(ctx, { user: "tristan", password: "geheim123" }, client()))).toBe("auth_error_wrongCredentials");
  });

  it("nach 10 Fehlversuchen in einer Minute ist die Adresse gesperrt, auch für das richtige Passwort", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-20T12:00:00Z"));
    const ctx = await withAccount();
    const attacker = client();
    for (let i = 0; i < 10; i++)
      expect(await rejects(signIn(ctx, { user: "tristan", password: `falsch${i}xx` }, attacker))).toBe("auth_error_wrongCredentials");
    expect(await rejects(signIn(ctx, { user: "tristan", password: "geheim123" }, attacker))).toBe("auth_error_tooManyAttempts");
    // Another address is not locked out
    await signIn(ctx, { user: "tristan", password: "geheim123" }, client());
    // A minute later the address may try again
    vi.setSystemTime(new Date("2026-12-20T12:01:01Z"));
    await signIn(ctx, { user: "tristan", password: "geheim123" }, attacker);
  });

  it("der Setup-Token zählt auch zur Sperre", async () => {
    const ctx = context({ NAMARR_TOKEN: "altes-token" });
    const attacker = client();
    for (let i = 0; i < 10; i++) await rejects(setupAccount(ctx, { user: "x", password: "geheim123", token: `t${i}` }, attacker));
    expect(await rejects(setupAccount(ctx, { user: "x", password: "geheim123", token: "altes-token" }, attacker))).toBe(
      "auth_error_tooManyAttempts",
    );
    expect(getUser(ctx.db)).toBeUndefined();
  });

  it("Session läuft nach 30 Tagen ab, auf dem Server", async () => {
    const ctx = await withAccount();
    const now = Date.now();
    const session = await signIn(ctx, { user: "tristan", password: "geheim123" }, client());
    expect(isAuthenticated(ctx, withSession(session), now + (SESSION_MAX_AGE_S - 60) * 1000)).toBe(true);
    expect(isAuthenticated(ctx, withSession(session), now + (SESSION_MAX_AGE_S + 60) * 1000)).toBe(false);
  });

  it("Abmelden löscht die Session auf dem Server, andere Browser bleiben angemeldet", async () => {
    const ctx = await withAccount();
    const here = await signIn(ctx, { user: "tristan", password: "geheim123" }, client());
    const there = await signIn(ctx, { user: "tristan", password: "geheim123" }, client());
    signOut(ctx, withSession(here));
    expect(isAuthenticated(ctx, withSession(here))).toBe(false);
    expect(isAuthenticated(ctx, withSession(there))).toBe(true);
  });

  it("Cookie: HttpOnly, SameSite=Lax, 30 Tage, Secure hinter HTTPS", () => {
    const c = sessionCookie("wert", true);
    expect(c).toContain(`${SESSION_COOKIE}=wert`);
    expect(c).toContain("HttpOnly");
    expect(c).toContain("SameSite=Lax");
    expect(c).toContain(`Max-Age=${30 * 24 * 3600}`);
    expect(c).toContain("Secure");
    expect(sessionCookie("wert", false)).not.toContain("Secure");
    expect(expiredSessionCookie(false)).toContain("Max-Age=0");
  });

  it("Passwort ändern: altes Passwort nötig, andere Sessions enden, die eigene bleibt", async () => {
    const ctx = await withAccount();
    const here = await signIn(ctx, { user: "tristan", password: "geheim123" }, client());
    const there = await signIn(ctx, { user: "tristan", password: "geheim123" }, client());
    expect(
      await rejects(
        changeAccountPassword(ctx, { current: "falsch123", next: "neu-geheim" }, client({ cookie: `${SESSION_COOKIE}=${here}` })),
      ),
    ).toBe("auth_error_wrongPassword");
    expect(
      await rejects(changeAccountPassword(ctx, { current: "geheim123", next: "kurz" }, client({ cookie: `${SESSION_COOKIE}=${here}` }))),
    ).toBe("auth_error_passwordTooShort");
    await changeAccountPassword(ctx, { current: "geheim123", next: "neu-geheim" }, client({ cookie: `${SESSION_COOKIE}=${here}` }));
    expect(isAuthenticated(ctx, withSession(here))).toBe(true);
    expect(isAuthenticated(ctx, withSession(there))).toBe(false);
    expect(await rejects(signIn(ctx, { user: "tristan", password: "geheim123" }, client()))).toBe("auth_error_wrongCredentials");
    await signIn(ctx, { user: "tristan", password: "neu-geheim" }, client());
  });
});

describe("API mit Token", () => {
  it("Bearer und Basic mit NAMARR_TOKEN, unabhängig vom Konto", () => {
    const ctx = context({ NAMARR_TOKEN: "geheim" });
    const h = (authorization: string) => new Headers({ authorization });
    expect(authMethod(ctx, h("Bearer geheim"))).toBe("token");
    expect(authMethod(ctx, h("Bearer nein"))).toBeUndefined();
    expect(authMethod(ctx, h(`Basic ${btoa("user:geheim")}`))).toBe("token");
    expect(authMethod(ctx, h(`Basic ${btoa("user:nein")}`))).toBeUndefined();
    expect(authMethod(ctx, new Headers())).toBeUndefined();
  });

  it("ohne NAMARR_TOKEN geht die API nur mit Session", async () => {
    const ctx = context();
    expect(authMethod(ctx, new Headers({ authorization: "Bearer " }))).toBeUndefined();
    expect(authMethod(ctx, new Headers({ authorization: "Bearer irgendwas" }))).toBeUndefined();
    const session = await setupAccount(ctx, { user: "tristan", password: "geheim123", code: CODE }, client());
    expect(authMethod(ctx, withSession(session))).toBe("session");
  });

  it("fremde Seiten kommen mit der Session nicht an die API, Skripte mit Token schon", async () => {
    const post = (headers: Record<string, string>) => new Request("http://namarr.lan:8420/api/jobs", { method: "POST", headers });
    expect(crossSiteRefusal(post({ "sec-fetch-site": "same-site" }), "session")).toBeDefined();
    expect(crossSiteRefusal(post({ origin: "https://evil.example" }), "session")).toBeDefined();
    expect(crossSiteRefusal(post({ "sec-fetch-site": "same-origin" }), "session")).toBeUndefined();
    expect(crossSiteRefusal(post({ origin: "http://namarr.lan:8420" }), "session")).toBeUndefined();
    // Behind a proxy the browser's origin is the public address
    expect(crossSiteRefusal(post({ origin: "https://namarr.example" }), "session", () => "https://namarr.example/")).toBeUndefined();
    // curl, download clients: no browser headers; the token is never sent by a browser on its own
    expect(crossSiteRefusal(post({}), "session")).toBeUndefined();
    expect(crossSiteRefusal(post({ "sec-fetch-site": "cross-site" }), "token")).toBeUndefined();
    expect(
      crossSiteRefusal(new Request("http://namarr.lan:8420/api/jobs/1", { headers: { "sec-fetch-site": "cross-site" } }), "session"),
    ).toBeUndefined();
  });
});

describe("Eigener API-Token pro Programm", () => {
  const bearer = (token: string) => new Headers({ authorization: `Bearer ${token}` });

  it("jeder Token gilt für sich: einer wird entfernt, die anderen und NAMARR_TOKEN bleiben", () => {
    const ctx = context({ NAMARR_TOKEN: "geheim" });
    const client1 = newApiToken(ctx.db, "qBittorrent");
    const agent = newApiToken(ctx.db, "Agent");
    expect(client1.token).toMatch(/^nm_[\w-]{43}$/);
    expect(authMethod(ctx, bearer(client1.token))).toBe("token");
    expect(authMethod(ctx, new Headers({ authorization: `Basic ${btoa(`x:${agent.token}`)}` }))).toBe("token");
    expect(authMethod(ctx, bearer(`${client1.token}x`))).toBeUndefined();
    expect(authMethod(ctx, bearer(client1.display))).toBeUndefined();

    deleteApiToken(ctx.db, agent.id);
    expect(authMethod(ctx, bearer(agent.token))).toBeUndefined();
    expect(authMethod(ctx, bearer(client1.token))).toBe("token");
    expect(authMethod(ctx, bearer("geheim"))).toBe("token");
  });

  it("der Token selbst steht weder in der Datenbank noch in der Liste", () => {
    const ctx = context();
    const { token, id } = newApiToken(ctx.db, "Skript");
    const stored = JSON.stringify(ctx.db.$client.query("select * from api_tokens").all());
    expect(stored).not.toContain(token);
    expect(authMethod(ctx, bearer(JSON.parse(stored)[0].token_hash))).toBeUndefined();
    const [listed] = listApiTokens(ctx.db);
    expect(listed).toMatchObject({ id, name: "Skript", display: token.slice(0, 7), lastUsedAt: null });
    expect(Object.keys(listed!)).not.toContain("tokenHash");
  });

  it("zuletzt benutzt, höchstens einmal je Minute geschrieben", () => {
    const ctx = context();
    const { token } = newApiToken(ctx.db, "Skript");
    const at = (ms: number) => {
      authMethod(ctx, bearer(token), ms);
      return listApiTokens(ctx.db)[0]!.lastUsedAt?.getTime();
    };
    const start = Date.parse("2026-12-20T12:00:00Z");
    expect(at(start)).toBe(start);
    expect(at(start + 59_000)).toBe(start);
    expect(at(start + 60_000)).toBe(start + 60_000);
  });

  it("Token verwaltet nur ein Mensch: ein Programm mit Token macht sich keinen weiteren", async () => {
    const ctx = context({ NAMARR_TOKEN: "geheim", NAMARR_AUTH_HEADER: "Remote-User" });
    const session = await setupAccount(ctx, { user: "tristan", password: "geheim123", token: "geheim" }, client());
    expect(mayManageTokens(ctx, withSession(session))).toBe(true);
    expect(mayManageTokens(ctx, new Headers({ "remote-user": "tristan" }))).toBe(true);
    expect(mayManageTokens(ctx, bearer("geheim"))).toBe(false);
    expect(mayManageTokens(ctx, bearer(newApiToken(ctx.db, "Skript").token))).toBe(false);
    expect(mayManageTokens(ctx, new Headers())).toBe(false);
  });
});

describe("Desktop-Modus", () => {
  it("kein Konto: keine Einrichtung, kein Passwort-Login, das Fenster meldet sich mit dem Token an", async () => {
    const ctx = context({ NAMARR_TOKEN: "start-token" });
    expect(await rejects(setupAccount(ctx, { user: "x", password: "geheim123", token: "start-token" }, client({}, true)))).toBe(
      "auth_error_desktopNoUser",
    );
    expect(await rejects(signIn(ctx, { user: "x", password: "geheim123" }, client({}, true)))).toBe("auth_error_desktopNoUser");
    expect(await rejects(signInDesktop(ctx, "falsch", client({}, true)))).toBe("auth_error_wrongToken");
    const session = await signInDesktop(ctx, "start-token", client({}, true));
    expect(authMethod(ctx, withSession(session))).toBe("session");
    expect(getUser(ctx.db)).toBeUndefined();
    // On a server the start token does not open a session
    expect(await rejects(signInDesktop(ctx, "start-token", client()))).toBe("auth_error_notSignedIn");
  });
});

describe("Client-Adresse und HTTPS hinter dem Proxy", () => {
  const env = readEnv({ NAMARR_TRUSTED_PROXIES: "10.88.0.5, kaputt" });
  const req = (headers: Record<string, string>) => new Request("http://namarr/", { headers });

  it("X-Forwarded-For zählt nur vom vertrauenswürdigen Proxy", () => {
    const forwarded = { "x-forwarded-for": "203.0.113.7", [PEER_HEADER]: "1.1.1.1" };
    expect(tagPeer(req(forwarded), "10.88.0.5", env).req.headers.get(PEER_HEADER)).toBe("203.0.113.7");
    // Reaching the port directly, the client's own header does not count
    expect(tagPeer(req(forwarded), "192.168.1.10", env).req.headers.get(PEER_HEADER)).toBe("192.168.1.10");
    // One IPv6 network is one client
    expect(tagPeer(req({}), "2001:db8:1:2::5", env).req.headers.get(PEER_HEADER)).toBe("2001:db8:1:2::/64");
    expect(tagPeer(req({}), "::ffff:10.0.0.3", env).req.headers.get(PEER_HEADER)).toBe("10.0.0.3");
  });

  it("ein Client im vertrauten Netz kann hinter dem Proxy keine fremde Adresse vorschieben", () => {
    // Trusted too broadly: the whole LAN, the client 192.168.1.50 included
    const lan = readEnv({ NAMARR_TRUSTED_PROXIES: "192.168.0.0/16" });
    const peerOf = (forwardedFor: string) =>
      tagPeer(req({ "x-forwarded-for": forwardedFor }), "192.168.1.1", lan).req.headers.get(PEER_HEADER);
    // The proxy appends the address it saw; what the client wrote before it does not count
    expect(peerOf("203.0.113.1, 192.168.1.50")).toBe("192.168.1.50");
    expect(peerOf("203.0.113.2, 192.168.1.50")).toBe("192.168.1.50");
    expect(peerOf("203.0.113.7")).toBe("203.0.113.7");
  });

  it("HTTPS nur, wenn der vertrauenswürdige Proxy es sagt; ein eigener Wert des Clients fällt weg", () => {
    expect(tagPeer(req({ "x-forwarded-proto": "https" }), "10.88.0.5", env).req.headers.get(HTTPS_HEADER)).toBe("1");
    expect(tagPeer(req({ "x-forwarded-proto": "https" }), "192.168.1.10", env).req.headers.has(HTTPS_HEADER)).toBe(false);
    expect(tagPeer(req({ [HTTPS_HEADER]: "1" }), "192.168.1.10", env).req.headers.has(HTTPS_HEADER)).toBe(false);
  });
});

describe("Review: parallele Versuche und Proxy-CSRF", () => {
  async function withAccount() {
    const ctx = context();
    await setupAccount(ctx, { user: "tristan", password: "geheim123", code: CODE }, client());
    return ctx;
  }

  it("parallele Fehlversuche umgehen die Sperre nicht: höchstens 10 Passwörter werden geprüft", async () => {
    const ctx = await withAccount();
    const attacker = client();
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => rejects(signIn(ctx, { user: "tristan", password: `falsch${i}xx` }, attacker))),
    );
    expect(results.filter((r) => r === "auth_error_wrongCredentials").length).toBeLessThanOrEqual(10);
    expect(await rejects(signIn(ctx, { user: "tristan", password: "geheim123" }, attacker))).toBe("auth_error_tooManyAttempts");
  });

  it("parallele Versuche beim Passwortändern umgehen die Sperre nicht", async () => {
    const ctx = await withAccount();
    const attacker = client();
    const results = await Promise.all(
      Array.from({ length: 20 }, (_, i) => rejects(changeAccountPassword(ctx, { current: `falsch${i}xx`, next: "neu-geheim" }, attacker))),
    );
    expect(results.filter((r) => r === "auth_error_wrongPassword").length).toBeLessThanOrEqual(10);
  });

  it("zwei gleichzeitige Einrichtungen legen genau ein Konto an", async () => {
    const ctx = context();
    const results = await Promise.allSettled([
      setupAccount(ctx, { user: "tristan", password: "geheim123", code: CODE }, client()),
      setupAccount(ctx, { user: "mallory", password: "geheim456", code: CODE }, client()),
    ]);
    expect(results.filter((r) => r.status === "fulfilled")).toHaveLength(1);
    const winner = results[0]!.status === "fulfilled" ? "tristan" : "mallory";
    expect(getUser(ctx.db)?.name).toBe(winner);
  });

  it("fremde Seiten kommen auch mit der Proxy-Anmeldung nicht an die API, Skripte schon", () => {
    const post = (headers: Record<string, string>) => new Request("http://namarr.lan:8420/api/jobs", { method: "POST", headers });
    expect(crossSiteRefusal(post({ "sec-fetch-site": "cross-site" }), "proxy")).toBeDefined();
    expect(crossSiteRefusal(post({ origin: "https://evil.example" }), "proxy")).toBeDefined();
    expect(crossSiteRefusal(post({ "sec-fetch-site": "same-origin" }), "proxy")).toBeUndefined();
    expect(crossSiteRefusal(post({}), "proxy")).toBeUndefined();
  });
});

describe("Weiterleitung nach dem Login", () => {
  const base = "http://namarr.test";
  /** What the browser makes of the target: the expected value comes from the URL parser, not from safeNext. */
  const sameOrigin = (next: string) => {
    try {
      return new URL(next, base).origin === base;
    } catch {
      return false;
    }
  };

  it("nur Pfade derselben Origin, alles andere führt zur Startseite", () => {
    const targets = [
      "/library?tab=movies#top",
      "/settings?tab=folders",
      "/%2F%2Fevil.example",
      "//evil.example",
      "/\\evil.example",
      "/\\\\evil.example",
      "\\/evil.example",
      "\\\\evil.example",
      "/\t/evil.example",
      "/\n/evil.example",
      "/\r\n/evil.example",
      "\t//evil.example",
      "/..//evil.example",
      "/a/..//evil.example",
      "javascript:alert(1)",
      "https://evil.example/",
      "",
    ];
    for (const next of targets) {
      const result = safeNext(next);
      if (!(next.startsWith("/") && sameOrigin(next))) expect(result, JSON.stringify(next)).toBe("/");
      else {
        // Kept: it lands at the same place
        expect(new URL(result, base).href, JSON.stringify(next)).toBe(new URL(next, base).href);
        expect(sameOrigin(result) && result.startsWith("/"), JSON.stringify(result)).toBe(true);
      }
    }
    expect(safeNext(undefined)).toBe("/");
    expect(safeNext("/library?tab=movies#top")).toBe("/library?tab=movies#top");
  });
});

describe("Fehlversuche: der Speicher bleibt begrenzt", () => {
  const now = 1_000_000;

  it("abgelaufene Einträge anderer Adressen werden aufgeräumt", () => {
    const throttle = createLoginThrottle({ maxTracked: 100 });
    for (let i = 0; i < 50; i++) throttle.failed(`10.1.0.${i}`, now + i);
    expect(throttle.size()).toBe(50);
    // A minute later another address tries: the old ones go, although none of them came back
    throttle.failed("10.2.0.1", now + 61_000);
    expect(throttle.size()).toBe(1);
  });

  it("nie mehr Adressen als die Obergrenze, und eine laufende Sperre bleibt", () => {
    const throttle = createLoginThrottle({ maxTracked: 5 });
    for (let i = 0; i < 10; i++) throttle.failed("10.3.0.1", now);
    for (let i = 0; i < 1000; i++) throttle.failed(`10.4.${i >> 8}.${i & 255}`, now + 1);
    // The limit plus one shared entry for the overflow
    expect(throttle.size()).toBeLessThanOrEqual(6);
    expect(throttle.blocked("10.3.0.1", now + 2)).toBe(true);
  });

  it("bei voller Tabelle teilen sich neue Adressen eine Sperre, bis die Minute um ist", () => {
    const throttle = createLoginThrottle({ maxTracked: 3 });
    for (const peer of ["10.5.0.1", "10.5.0.2", "10.5.0.3"]) throttle.failed(peer, now);
    // Each new address tries once: alone none would be locked
    for (let i = 0; i < 10; i++) {
      expect(throttle.blocked(`10.6.0.${i}`, now + 1)).toBe(false);
      throttle.failed(`10.6.0.${i}`, now + 1);
    }
    expect(throttle.blocked("10.6.0.200", now + 2)).toBe(true);
    // The tracked addresses keep their own count
    expect(throttle.blocked("10.5.0.1", now + 2)).toBe(false);
    // Signing in from a new address does not clear the shared lock
    throttle.succeeded("10.6.0.201");
    expect(throttle.blocked("10.6.0.202", now + 3)).toBe(true);
    expect(throttle.blocked("10.6.0.203", now + 62_000)).toBe(false);
    expect(throttle.size()).toBe(0);
  });
});

describe("Kurzes NAMARR_TOKEN", () => {
  it("beim Start eine Warnung, wenn das Token kürzer als 24 Zeichen ist", () => {
    const tokenWarnings = (vars: Record<string, string>) => readEnv(vars).warnings.filter((w) => w.includes("NAMARR_TOKEN"));
    expect(tokenWarnings({ NAMARR_TOKEN: "kurz" })).toEqual([expect.stringContaining("openssl rand -hex 32")]);
    expect(tokenWarnings({ NAMARR_TOKEN: "a".repeat(23) })).toHaveLength(1);
    expect(tokenWarnings({ NAMARR_TOKEN: "a".repeat(24) })).toEqual([]);
    expect(tokenWarnings({})).toEqual([]);
    // Still used: the warning only advises
    expect(readEnv({ NAMARR_TOKEN: "kurz" }).token).toBe("kurz");
  });

  it("der Platzhalter aus dem früheren Compose-Beispiel ist kein Token", () => {
    for (const placeholder of ["change-me", "CHANGE-ME", "changeme", " change-me "]) {
      const ctx = context({ NAMARR_TOKEN: placeholder });
      expect(ctx.env.token, placeholder).toBeUndefined();
      expect(ctx.env.warnings, placeholder).toEqual([expect.stringContaining("NAMARR_TOKEN is the placeholder")]);
      expect(authMethod(ctx, new Headers({ authorization: `Bearer ${placeholder}` })), placeholder).toBeUndefined();
      expect(authMethod(ctx, new Headers({ authorization: `Basic ${btoa(`x:${placeholder}`)}` })), placeholder).toBeUndefined();
    }
  });
});

describe("Review #79: Proxy-Kette, Überlauf, Weiterleitung", () => {
  const req = (headers: Record<string, string>) => new Request("http://namarr/", { headers });

  it("zwei einzeln eingetragene Proxys (Tunnel vor Caddy): jeder Client behält seine Adresse", () => {
    const chain = readEnv({ NAMARR_TRUSTED_PROXIES: "10.88.0.5, 10.88.0.6" });
    const peerOf = (forwardedFor: string) =>
      tagPeer(req({ "x-forwarded-for": forwardedFor }), "10.88.0.5", chain).req.headers.get(PEER_HEADER);
    // The tunnel 10.88.0.6 appends the client, Caddy 10.88.0.5 appends the tunnel
    expect(peerOf("203.0.113.9, 10.88.0.6")).toBe("203.0.113.9");
    expect(peerOf("198.51.100.4, 10.88.0.6")).toBe("198.51.100.4");
    // What the client wrote itself in front of that still does not count
    expect(peerOf("1.2.3.4, 10.88.0.6, 203.0.113.9, 10.88.0.6")).toBe("203.0.113.9");
    // A range stays one hop: a LAN client cannot pass itself off as a further proxy
    const lan = readEnv({ NAMARR_TRUSTED_PROXIES: "10.88.0.5, 192.168.0.0/16" });
    expect(tagPeer(req({ "x-forwarded-for": "203.0.113.1, 192.168.1.50" }), "10.88.0.5", lan).req.headers.get(PEER_HEADER)).toBe(
      "192.168.1.50",
    );
  });

  async function withFullThrottle(run: (ctx: AuthContext) => Promise<void>) {
    const ctx = context();
    await setupAccount(ctx, { user: "tristan", password: "geheim123", code: CODE }, client());
    const now = Date.now();
    // Exactly full: earlier tests left addresses of their own, the shared count stays empty
    for (let i = 0; loginThrottle.size() < 10_000; i++) loginThrottle.failed(`10.70.${i >> 8}.${i & 255}`, now);
    try {
      await run(ctx);
    } finally {
      // A minute later everything is swept: later tests start with an empty table
      loginThrottle.blocked("cleanup", Date.now() + 61_000);
    }
  }

  it("bei voller Tabelle verbrauchen gelungene Anmeldungen neuer Adressen die gemeinsame Sperre nicht", async () => {
    await withFullThrottle(async (ctx) => {
      for (let i = 0; i < 12; i++) {
        const session = await signIn(ctx, { user: "tristan", password: "geheim123" }, client());
        expect(authMethod(ctx, withSession(session))).toBe("session");
      }
    });
  });

  it("bei voller Tabelle umgehen parallele Fehlversuche neuer Adressen die gemeinsame Sperre nicht", async () => {
    await withFullThrottle(async (ctx) => {
      const results = await Promise.all(
        Array.from({ length: 20 }, (_, i) => rejects(signIn(ctx, { user: "tristan", password: `falsch${i}xx` }, client()))),
      );
      expect(results.filter((r) => r === "auth_error_wrongCredentials").length).toBeLessThanOrEqual(10);
      expect(await rejects(signIn(ctx, { user: "tristan", password: "geheim123" }, client()))).toBe("auth_error_tooManyAttempts");
    });
  });

  it("weitere Umgehungen der Weiterleitung führen zur Startseite oder bleiben auf derselben Origin", () => {
    const base = "http://namarr.test";
    for (const next of ["//evil.example", "/\\evil.example", "/\t/evil.example", "\u0000//evil.example"])
      expect(safeNext(next), JSON.stringify(next)).toBe("/");
    for (const next of [
      "/／evil.example",
      "/∕evil.example",
      "/%5C%5Cevil.example",
      "/%2F%2Fevil.example",
      "/%09/evil.example",
      // Only tab and line breaks are dropped, a vertical tab stays in the path
      "/\u000b/evil.example",
      "/.%2e//evil.example",
      "/%2e%2e//evil.example",
      `/${"a".repeat(100_000)}`,
      "/JAVASCRIPT:alert(1)",
    ]) {
      const result = safeNext(next);
      expect(result.startsWith("/") && new URL(result, base).origin === base, JSON.stringify(next)).toBe(true);
    }
    for (const next of ["JAVASCRIPT:alert(1)", "HTTPS://evil.example", "Https:evil.example", " /x", "\\/evil.example"])
      expect(safeNext(next), JSON.stringify(next)).toBe("/");
  });

  it("die Warnung zum kurzen Token verrät das Token nicht", () => {
    const token = "kurz-geheim-42";
    const warnings = readEnv({ NAMARR_TOKEN: token }).warnings.join("\n");
    expect(warnings).toContain("NAMARR_TOKEN");
    expect(warnings).not.toContain(token);
    expect(warnings).not.toContain("kurz");
  });
});
