import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import * as zlib from "node:zlib";
import { msg, parse } from "@namarr/core";
import { createWatchFolder, type Db, DEFAULT_SETTINGS, getSettings, listJobs, openDatabase, type Settings, setSettings } from "@namarr/db";
import { DemoProvider } from "@namarr/providers";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { localizeIn } from "~/lib/i18n";
import { isAuthenticated, isPublicPath, loginThrottle, PEER_HEADER, tagPeer } from "~/server/auth.server";
import { browseFolder } from "~/server/commands.server";
import { assertSafeBinding, isTrustedProxy, readEnv } from "~/server/env.server";
import { EventBus, sseResponse } from "~/server/events.server";
import { inboxEntry, JobService } from "~/server/jobs.server";
import {
  afterExecution,
  afterInbox,
  checkLibrary,
  inboxLink,
  inboxText,
  notificationRequest,
  refreshRequest,
  summaryText,
} from "~/server/notify.server";
import { forbiddenFolder, hiddenInBrowser, pathsOutsideRoots } from "~/server/paths.server";
import { type Runtime, seedFolders } from "~/server/runtime.server";
import { accepts, compressAnswer, precompress, staticFiles } from "~/server/static.server";
import { isCandidate, WatchService } from "~/server/watch.server";

describe("Umgebung und Bindung", () => {
  it("liest Variablen mit sicheren Defaults", () => {
    const env = readEnv({ NAMARR_ROOTS: "/data, /media ", NAMARR_DEMO: "1" });
    expect(env).toMatchObject({ host: "127.0.0.1", port: 8420, roots: ["/data", "/media"], demo: true, token: undefined });
  });

  it("kein Token nötig: die Oberfläche fragt nach Benutzer und Passwort", () => {
    expect(() => assertSafeBinding(readEnv({ NAMARR_HOST: "0.0.0.0" }))).not.toThrow();
    expect(() => assertSafeBinding(readEnv({ NAMARR_HOST: "0.0.0.0", NAMARR_TOKEN: "x" }))).not.toThrow();
    expect(() => assertSafeBinding(readEnv({}))).not.toThrow();
  });

  it("Konto aus NAMARR_USER/NAMARR_PASSWORD nur vollständig und mit 8 Zeichen", () => {
    expect(readEnv({ NAMARR_USER: " tristan ", NAMARR_PASSWORD: "geheim123" }).initialUser).toEqual({
      name: "tristan",
      password: "geheim123",
    });
    const half = readEnv({ NAMARR_USER: "tristan" });
    expect(half.initialUser).toBeUndefined();
    expect(half.warnings).toEqual(["NAMARR_USER and NAMARR_PASSWORD only count together; ignored"]);
    const short = readEnv({ NAMARR_USER: "tristan", NAMARR_PASSWORD: "kurz" });
    expect(short.initialUser).toBeUndefined();
    expect(short.warnings).toEqual(["NAMARR_PASSWORD is shorter than 8 characters; ignored"]);
  });

  it("Pfad-Zuordnung am ersten Doppelpunkt, Unbrauchbares wird gemeldet; Port wird geprüft", () => {
    const env = readEnv({ NAMARR_PATH_MAP: "/downloads/:/data/downloads, /a:/b:c, kaputt, :/x" });
    expect(env.pathMap).toEqual([
      ["/downloads", "/data/downloads"],
      ["/a", "/b:c"],
    ]);
    expect(env.warnings).toEqual([
      'NAMARR_PATH_MAP: "kaputt" ignored, expected /from:/to',
      'NAMARR_PATH_MAP: ":/x" ignored, expected /from:/to',
    ]);
    expect(() => assertSafeBinding(readEnv({ NAMARR_PORT: "achtzig" }))).toThrow(/NAMARR_PORT/);
    expect(() => assertSafeBinding(readEnv({ NAMARR_PORT: "70000" }))).toThrow(/NAMARR_PORT/);
  });
});

describe("Auth", () => {
  const db = openDatabase(":memory:");
  const h = (init: Record<string, string>) => new Headers(init);

  it("ohne Token und ohne Session ist nichts offen, auch nicht auf Loopback", () => {
    expect(isAuthenticated({ env: readEnv({}), db }, h({}))).toBe(false);
  });

  it("Ordner: nicht das ganze Dateisystem, keine Systemordner, nicht die eigene Datenbank", async () => {
    expect(await forbiddenFolder("/", "/config")).toBe(true);
    expect(await forbiddenFolder("/proc/self", "/config")).toBe(true);
    expect(await forbiddenFolder("/dev", "/config")).toBe(true);
    expect(await forbiddenFolder("/config", "/config")).toBe(true);
    expect(await forbiddenFolder("/srv", "/srv/namarr/config")).toBe(true);
    expect(await forbiddenFolder("/config/sub", "/config")).toBe(true);
    expect(await forbiddenFolder("/data", "/config")).toBe(false);
    expect(await forbiddenFolder("/devices", "/config")).toBe(false);
    // Browsing the whole disk: the system trees and the config are left out, its parents stay.
    expect(await hiddenInBrowser("/proc", "/srv/namarr/config")).toBe(true);
    expect(await hiddenInBrowser("/srv/namarr/config", "/srv/namarr/config")).toBe(true);
    expect(await hiddenInBrowser("/srv", "/srv/namarr/config")).toBe(false);
  });

  it("Login: nach 10 Fehlversuchen pro Minute und Adresse ist Pause", () => {
    const t = 1_000_000;
    for (let i = 0; i < 10; i++) loginThrottle.failed("10.0.0.9", t + i);
    expect(loginThrottle.blocked("10.0.0.9", t + 20)).toBe(true);
    // Other addresses are not affected; after a minute it is over.
    expect(loginThrottle.blocked("10.0.0.8", t + 20)).toBe(false);
    expect(loginThrottle.blocked("10.0.0.9", t + 61_000)).toBe(false);
    loginThrottle.failed("10.0.0.7", t);
    loginThrottle.succeeded("10.0.0.7");
    expect(loginThrottle.blocked("10.0.0.7", t)).toBe(false);
  });

  it("Proxy-Header nur von vertrauenswürdigen Adressen", () => {
    expect(readEnv({}).trustedProxies).toEqual(["127.0.0.1", "::1"]);
    const trusted = readEnv({ NAMARR_TRUSTED_PROXIES: "10.88.0.5, 172.16.0.0/12" }).trustedProxies;
    expect(isTrustedProxy("10.88.0.5", trusted)).toBe(true);
    expect(isTrustedProxy("::ffff:10.88.0.5", trusted)).toBe(true);
    expect(isTrustedProxy("172.20.1.2", trusted)).toBe(true);
    expect(isTrustedProxy("10.88.0.6", trusted)).toBe(false);
    expect(isTrustedProxy("192.168.1.10", trusted)).toBe(false);
    expect(isTrustedProxy(undefined, trusted)).toBe(false);
  });

  it("Vertrauenswürdige Proxys: IPv6 in jeder Schreibweise und als Bereich", () => {
    // The same address, written differently: upper case, leading zeros, written out in full.
    expect(isTrustedProxy("fd00::5", ["FD00::5"])).toBe(true);
    expect(isTrustedProxy("fd00::5", ["fd00:0:0:0:0:0:0:5"])).toBe(true);
    expect(isTrustedProxy("fd00::5", ["fd00:0000::0005"])).toBe(true);
    expect(isTrustedProxy("0:0:0:0:0:0:0:1", ["::1"])).toBe(true);
    expect(isTrustedProxy("fd00::6", ["fd00::5"])).toBe(false);
    // A link-local peer carries its interface.
    expect(isTrustedProxy("fe80::1%eth0", ["fe80::1"])).toBe(true);
    // Ranges.
    expect(isTrustedProxy("fd00:1::9", ["fd00::/8"])).toBe(true);
    expect(isTrustedProxy("fd12:3456:789a:1::9", ["fd12:3456:789a::/48"])).toBe(true);
    expect(isTrustedProxy("fd12:3456:789b:1::9", ["fd12:3456:789a::/48"])).toBe(false);
    expect(isTrustedProxy("fd00::5", ["fd00::5/128"])).toBe(true);
    expect(isTrustedProxy("fd00::6", ["fd00::5/128"])).toBe(false);
    // An IPv4 peer arrives mapped on a dual-stack socket, in either notation.
    expect(isTrustedProxy("::ffff:a58:5", ["10.88.0.5"])).toBe(true);
    expect(isTrustedProxy("10.88.0.5", ["::ffff:10.88.0.5"])).toBe(true);
    expect(isTrustedProxy("::ffff:10.88.3.4", ["::ffff:10.88.0.0/112"])).toBe(true);
    expect(isTrustedProxy("::ffff:10.89.3.4", ["::ffff:10.88.0.0/112"])).toBe(false);
    // The families stay apart, and nonsense trusts nobody.
    expect(isTrustedProxy("::1", ["0.0.0.1"])).toBe(false);
    expect(isTrustedProxy("10.0.0.1", ["::/0"])).toBe(false);
    expect(isTrustedProxy("fd00::5", ["0.0.0.0/0"])).toBe(false);
    expect(isTrustedProxy("10.0.0.1", ["0.0.0.0/0"])).toBe(true);
    expect(isTrustedProxy("fd00::5", ["::/0"])).toBe(true);
    for (const bad of [
      "fd00::5/129",
      "fd00::5/-1",
      "fd00::5/",
      "fd00::5/x",
      "fd00:::5",
      "fd00::5::1",
      "1:2:3:4:5:6:7:8:9",
      "g::1",
      "10.0.0.1/33",
      "10.0.0/8",
      "",
    ]) {
      expect(isTrustedProxy("fd00::5", [bad]), bad).toBe(false);
      expect(isTrustedProxy("10.0.0.1", [bad]), bad).toBe(false);
    }
    expect(isTrustedProxy("nonsense", ["nonsense"])).toBe(false);
  });

  it("Vertrauenswürdige Proxys: IPv4-Schreibweise nur in den letzten 32 Bit einer IPv6-Adresse", () => {
    // `1.2.3.4::` is no address; it must not be read as `102:304::`.
    expect(isTrustedProxy("102:304::", ["1.2.3.4::"])).toBe(false);
    expect(isTrustedProxy("102:304::5", ["1.2.3.4::5"])).toBe(false);
    expect(isTrustedProxy("102:ffff::1", ["1.2.3.4::/16"])).toBe(false);
    expect(isTrustedProxy("1.2.3.4::", ["102:304::"])).toBe(false);
    // At the end it stays valid, with and without `::`.
    expect(isTrustedProxy("::102:304", ["::1.2.3.4"])).toBe(true);
    expect(isTrustedProxy("1:2:3:4:5:6:102:304", ["1:2:3:4:5:6:1.2.3.4"])).toBe(true);
    expect(isTrustedProxy("10.88.0.5", ["0:0:0:0:0:ffff:10.88.0.5"])).toBe(true);
  });

  it("Vertrauenswürdige Proxys: ein Interface-Suffix gibt es nur an IPv6", () => {
    expect(isTrustedProxy("10.0.0.1", ["10.0.0.1%eth0"])).toBe(false);
    expect(isTrustedProxy("10.0.0.1%eth0", ["10.0.0.1"])).toBe(false);
    expect(isTrustedProxy("10.0.0.1", ["10.0.0.0%eth0/8"])).toBe(false);
    expect(isTrustedProxy("fe80::1%eth0", ["fe80::1%eth0"])).toBe(true);
  });

  it("Proxy-Header überlebt nur vom vertrauenswürdigen Peer", () => {
    const env = readEnv({ NAMARR_AUTH_HEADER: "Remote-User", NAMARR_TRUSTED_PROXIES: "10.88.0.5" });
    const incoming = () => new Request("http://namarr/", { headers: { "remote-user": "tristan", [PEER_HEADER]: "10.88.0.5" } });

    const fromProxy = tagPeer(incoming(), "10.88.0.5", env);
    expect(fromProxy.untrusted).toBe(false);
    expect(fromProxy.req.headers.get("remote-user")).toBe("tristan");
    expect(isAuthenticated({ env, db }, fromProxy.req.headers)).toBe(true);

    // The client's own peer header does not count, only the address of the connection.
    const direct = tagPeer(incoming(), "192.168.1.10", env);
    expect(direct.untrusted).toBe(true);
    expect(direct.req.headers.has("remote-user")).toBe(false);
    expect(direct.req.headers.get(PEER_HEADER)).toBe("192.168.1.10");
    expect(isAuthenticated({ env, db }, direct.req.headers)).toBe(false);

    // Without an address nothing is trusted, and that is reported too.
    const unknown = tagPeer(incoming(), undefined, env);
    expect(unknown.untrusted).toBe(true);
    expect(unknown.req.headers.get(PEER_HEADER)).toBe("unknown");

    expect(tagPeer(new Request("http://namarr/"), "192.168.1.10", env).untrusted).toBe(false);
  });

  it("Reverse-Proxy-Header", () => {
    const proxied = { env: readEnv({ NAMARR_AUTH_HEADER: "Remote-User" }), db };
    expect(isAuthenticated(proxied, h({ "remote-user": "tristan" }))).toBe(true);
    expect(isAuthenticated(proxied, h({}))).toBe(false);
  });

  it("öffentliche Pfade", () => {
    expect(isPublicPath("/login")).toBe(true);
    expect(isPublicPath("/api/health")).toBe(true);
    expect(isPublicPath("/api/events")).toBe(false);
    expect(isPublicPath("/rename")).toBe(false);
  });
});

describe("Benachrichtigungen und Library-Refresh", () => {
  it("Requests pro Dienst", () => {
    expect(notificationRequest({ kind: "ntfy", url: "https://ntfy.sh/t", token: "tk" }, "hi")).toEqual({
      url: "https://ntfy.sh/t",
      init: { method: "POST", body: "hi", headers: { title: "namarr", authorization: "Bearer tk" } },
    });
    expect(notificationRequest({ kind: "gotify", url: "https://g.example", token: "app" }, "hi").url).toBe(
      "https://g.example/message?token=app",
    );
    const tg = notificationRequest({ kind: "telegram", url: "https://api.telegram.org/botX/sendMessage?chat_id=42" }, "hi");
    expect(tg.url).toBe("https://api.telegram.org/botX/sendMessage");
    expect(JSON.parse(String(tg.init.body))).toEqual({ chat_id: "42", text: "hi" });
    expect(JSON.parse(String(notificationRequest({ kind: "discord", url: "https://d/w" }, "hi").init.body))).toEqual({ content: "hi" });
    expect(refreshRequest({ kind: "plex", url: "http://plex:32400", token: "p" }).url).toBe(
      "http://plex:32400/library/sections/all/refresh?X-Plex-Token=p",
    );
    expect(refreshRequest({ kind: "jellyfin", url: "http://jf:8096", token: "j" })).toEqual({
      url: "http://jf:8096/Library/Refresh",
      init: { method: "POST", headers: { authorization: 'MediaBrowser Token="j"' } },
    });
    expect(refreshRequest({ kind: "emby", url: "http://emby:8096", token: "e" }).init.headers).toEqual({ "X-Emby-Token": "e" });
  });

  it("Jellyfin-Token mit Leerraum aus der Zwischenablage ergibt gültigen Authorization-Header", () => {
    // Vorher normalisierte fetch den X-Emby-Token-Wert (Leerraum am Rand entfernt); im quotierten Wert bleibt er stehen.
    const headers = () => new Headers(refreshRequest({ kind: "jellyfin", url: "http://jf:8096", token: " j\n" }).init.headers);
    expect(headers).not.toThrow();
    expect(headers().get("authorization")).toBe('MediaBrowser Token="j"');
  });

  it("Text der Zusammenfassung", () => {
    expect(summaryText({ jobId: 7, done: 3, failed: 1, skipped: 0, source: "/dl" })).toBe(
      "namarr Job #7: 3 umbenannt, 1 fehlgeschlagen (/dl)",
    );
  });

  it("Fehler werden geloggt, nie geworfen", async () => {
    const settings: Settings = {
      language: "de-DE",
      folders: [],
      formats: [],
      defaultFormats: {},
      ruleSets: [],
      notifications: [{ kind: "webhook", url: "https://hook.example/x" }],
      subtitles: DEFAULT_SETTINGS.subtitles,
      libraryRefresh: [{ kind: "jellyfin", url: "http://jf:8096", token: "t" }],
    };
    const fetchImpl = vi.fn(async (url: string) => {
      if (url.includes("jf")) throw new Error("offline");
      return new Response("", { status: 500 });
    });
    const log = vi.fn();
    await afterExecution(settings, { jobId: 1, done: 1, failed: 0, skipped: 0, source: "/x" }, log, fetchImpl);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(log.mock.calls.map((c) => c[0])).toEqual(
      expect.arrayContaining(["Notification failed: jf:8096", "Notification failed: hook.example HTTP 500"]),
    );
  });

  it("Text für Dateien, die auf Freigabe warten", () => {
    const items = Array.from({ length: 7 }, (_, i) => ({
      itemId: i,
      file: `f${i}.mkv`,
      title: "Severance",
      year: 2022,
      episode: `S02E0${i + 1}`,
      reason: "unsicher",
    }));
    items[1] = { itemId: 1, file: "unbekannt.mkv", reason: "kein Treffer" } as (typeof items)[number];
    const text = inboxText({ jobId: 3, source: "/dl", items }, "en", "https://n.example/inbox");
    expect(text.split("\n")).toEqual([
      "namarr: 7 files waiting for approval (/dl)",
      "• Severance (2022) S02E01: unsicher",
      "• unbekannt.mkv: kein Treffer",
      "• Severance (2022) S02E03: unsicher",
      "• Severance (2022) S02E04: unsicher",
      "• Severance (2022) S02E05: unsicher",
      "… and 2 more",
      "https://n.example/inbox",
    ]);
    expect(inboxText({ jobId: 3, source: "/dl", items: items.slice(0, 1) }, "de")).toBe(
      "namarr: 1 Datei wartet auf Freigabe (/dl)\n• Severance (2022) S02E01: unsicher",
    );
  });

  it("Link zur Inbox aus der öffentlichen Adresse", () => {
    expect(inboxLink(undefined)).toBeUndefined();
    expect(inboxLink(" ")).toBeUndefined();
    expect(inboxLink("https://n.example")).toBe("https://n.example/inbox");
    expect(inboxLink("https://n.example/namarr/")).toBe("https://n.example/namarr/inbox");
    expect(inboxLink("https://n.example/namarr")).toBe("https://n.example/namarr/inbox");
  });

  it("Inbox-Benachrichtigung nur an Ziele, die sie wollen, mit Link und Daten", async () => {
    const settings: Settings = {
      language: "en-US",
      folders: [],
      formats: [],
      defaultFormats: {},
      ruleSets: [],
      publicUrl: "https://n.example",
      notifications: [
        { kind: "ntfy", url: "https://ntfy.sh/all" },
        { kind: "webhook", url: "https://hook.example/inbox", events: ["inbox"] },
        { kind: "discord", url: "https://d/jobs", events: ["job"] },
      ],
      subtitles: DEFAULT_SETTINGS.subtitles,
      libraryRefresh: [{ kind: "plex", url: "http://p", token: "t" }],
    };
    const fetchImpl = vi.fn(async (_url: string, _init: RequestInit) => new Response(""));
    const summary = {
      jobId: 4,
      source: "/dl",
      items: [{ itemId: 9, file: "a.mkv", title: "Dune", year: 2021, reason: msg("jobs_reason_belowThreshold") }],
    };
    await afterInbox(settings, summary, () => {}, fetchImpl);
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual(["https://ntfy.sh/all", "https://hook.example/inbox"]);
    const ntfy = fetchImpl.mock.calls[0]![1];
    expect((ntfy.headers as Record<string, string>).click).toBe("https://n.example/inbox");
    const hook = JSON.parse(String(fetchImpl.mock.calls[1]![1].body));
    expect(hook).toMatchObject({ source: "namarr", event: "inbox", link: "https://n.example/inbox", data: { jobId: 4 } });
    // The reason is rendered for the reader, not sent as a message key
    expect(hook.data.items[0].reason).not.toContain("\u0002");
    expect(hook.text).toContain("Dune (2021): ");

    fetchImpl.mockClear();
    await afterExecution(settings, { jobId: 1, done: 0, failed: 1, skipped: 0, source: "/x" }, () => {}, fetchImpl);
    expect(fetchImpl.mock.calls.map((c) => c[0])).toEqual(["https://ntfy.sh/all", "https://d/jobs"]);

    fetchImpl.mockClear();
    await afterInbox(settings, { ...summary, items: [] }, () => {}, fetchImpl);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("Inbox-Eintrag nennt die Episode aus dem Dateinamen, wenn der Anbieter sie nicht kennt", () => {
    const best = { id: "1", provider: "demo", kind: "series" as const, title: "Severance", year: 2022 };
    const reason = msg("matcher_reason_episodeNotFound");
    const entries = ["severance.s02e05.mkv", "severance.s02e06.mkv"].map((f, i) =>
      inboxEntry(
        {
          id: i,
          sourcePath: `/dl/${f}`,
          parsedJson: parse(f),
          matchJson: { best, episodes: [], alternatives: [], confidence: 0.4, reasons: [reason] },
        },
        reason,
      ),
    );
    expect(entries.map((e) => e.episode)).toEqual(["S02E05", "S02E06"]);
  });

  it("kein Library-Refresh, wenn nichts umbenannt wurde", async () => {
    const fetchImpl = vi.fn(async () => new Response(""));
    await afterExecution(
      {
        language: "de",
        folders: [],
        formats: [],
        defaultFormats: {},
        ruleSets: [],
        notifications: [],
        subtitles: DEFAULT_SETTINGS.subtitles,
        libraryRefresh: [{ kind: "plex", url: "http://p", token: "t" }],
      },
      { jobId: 1, done: 0, failed: 1, skipped: 0, source: "/x" },
      () => {},
      fetchImpl,
    );
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe("Server-Sent Events", () => {
  it("streamt Events und räumt beim Abbruch auf", async () => {
    const bus = new EventBus();
    const abort = new AbortController();
    const res = sseResponse(bus, abort.signal, { keepAliveMs: 60_000 });
    expect(res.headers.get("content-type")).toContain("text/event-stream");
    expect(res.headers.get("x-accel-buffering")).toBe("no");
    const reader = res.body!.getReader();
    const decoder = new TextDecoder();
    const first = decoder.decode((await reader.read()).value);
    expect(first).toContain(": connected");
    // At once and large enough for a proxy that collects the first bytes
    expect(first.length).toBeGreaterThan(2048);
    expect(bus.size).toBe(1);
    bus.emit({ type: "job.progress", jobId: 3, status: "matching", done: 1, total: 4 });
    const second = decoder.decode((await reader.read()).value);
    expect(second).toBe(`event: job.progress\ndata: {"type":"job.progress","jobId":3,"status":"matching","done":1,"total":4}\n\n`);
    abort.abort();
    expect(bus.size).toBe(0);
  });
});

describe("Server-Sent Events: Zugriff entzogen", () => {
  it("nach dem Entfernen des Tokens oder dem Abmelden kommt auch über die offene Verbindung nichts mehr", async () => {
    const bus = new EventBus();
    let allowed = true;
    const res = sseResponse(bus, new AbortController().signal, { allowed: () => allowed });
    const reader = res.body!.getReader();
    await reader.read();
    allowed = false;
    bus.emit({ type: "watch.detected", watchFolderId: 1, path: "/data/geheim.mkv" });
    expect(await reader.read()).toEqual({ done: true, value: undefined });
    expect(bus.size).toBe(0);
  });
});

describe("Statische Dateien", () => {
  const get = (url: string, headers: Record<string, string> = {}, method = "GET") => new Request(`http://x${url}`, { method, headers });

  it("liefert vorkomprimierte Varianten nach Accept-Encoding, HEAD und 304", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "namarr-static-"));
    await fs.mkdir(path.join(dir, "assets"));
    const js = "console.log('namarr');\n".repeat(200);
    await fs.writeFile(path.join(dir, "assets/app.js"), js);
    await fs.writeFile(path.join(dir, "favicon.svg"), "<svg/>");
    expect(await precompress(dir)).toBe(2);
    const serve = staticFiles(dir);

    const br = serve(get("/assets/app.js", { "accept-encoding": "gzip, deflate, br" }), "/assets/app.js")!;
    expect(br.headers.get("content-encoding")).toBe("br");
    expect(br.headers.get("vary")).toBe("accept-encoding");
    expect(br.headers.get("content-type")).toContain("javascript");
    expect(br.headers.get("cache-control")).toContain("immutable");
    expect(zlib.brotliDecompressSync(Buffer.from(await br.arrayBuffer())).toString()).toBe(js);

    const gz = serve(get("/assets/app.js", { "accept-encoding": "gzip, br;q=0" }), "/assets/app.js")!;
    expect(gz.headers.get("content-encoding")).toBe("gzip");
    const plain = serve(get("/assets/app.js"), "/assets/app.js")!;
    expect(plain.headers.get("content-encoding")).toBeNull();
    expect(await plain.text()).toBe(js);
    // too small to compress
    expect(serve(get("/favicon.svg", { "accept-encoding": "br" }), "/favicon.svg")!.headers.get("vary")).toBeNull();

    const head = serve(get("/assets/app.js", {}, "HEAD"), "/assets/app.js")!;
    expect(head.status).toBe(200);
    expect(head.headers.get("content-length")).toBe(String(js.length));
    expect(head.body).toBeNull();

    const etag = plain.headers.get("etag")!;
    expect(serve(get("/assets/app.js", { "if-none-match": etag }), "/assets/app.js")!.status).toBe(304);
    const lastModified = plain.headers.get("last-modified")!;
    expect(serve(get("/assets/app.js", { "if-modified-since": lastModified }), "/assets/app.js")!.status).toBe(304);
    expect(serve(get("/assets/app.js", { "if-none-match": 'W/"other"' }), "/assets/app.js")!.status).toBe(200);

    expect(serve(get("/assets/app.js.br"), "/assets/app.js.br")).toBeUndefined();
    expect(serve(get("/"), "/")).toBeUndefined();
    expect(serve(get("/../package.json"), "/../package.json")).toBeUndefined();
    await fs.rm(dir, { recursive: true, force: true });
  });

  it("wertet Accept-Encoding mit q-Werten aus", () => {
    const h = (v: string) => new Headers({ "accept-encoding": v });
    expect(accepts(h("gzip, br"), "br")).toBe(true);
    expect(accepts(h("gzip;q=1.0, br;q=0"), "br")).toBe(false);
    expect(accepts(h("*"), "gzip")).toBe(true);
    expect(accepts(h("*;q=0, gzip"), "br")).toBe(false);
    expect(accepts(new Headers(), "gzip")).toBe(false);
  });

  it("komprimiert die Antworten der Server-Funktionen", async () => {
    const items = Array.from({ length: 500 }, (_, id) => ({ id, sourcePath: `/data/downloads/${id}.mkv` }));
    const res = compressAnswer(get("/_serverFn/x", { "accept-encoding": "gzip" }), Response.json(items));
    expect(res.headers.get("content-encoding")).toBe("gzip");
    const body = Buffer.from(await res.arrayBuffer());
    expect(body.length).toBeLessThan(JSON.stringify(items).length / 5);
    expect(JSON.parse(zlib.gunzipSync(body).toString())).toEqual(items);
  });

  it("komprimiert SSR-HTML, aber weder SSE noch Antworten mit einem Geheimnis", async () => {
    const html = "<!doctype html><p>namarr</p>".repeat(50);
    const req = get("/", { "accept-encoding": "gzip" });
    const res = compressAnswer(req, new Response(html, { headers: { "content-type": "text/html; charset=utf-8" } }));
    expect(res.headers.get("content-encoding")).toBe("gzip");
    expect(res.headers.get("vary")).toBe("accept-encoding");
    expect(zlib.gunzipSync(Buffer.from(await res.arrayBuffer())).toString()).toBe(html);

    const sse = new Response("data: x\n\n", { headers: { "content-type": "text/event-stream; charset=utf-8" } });
    expect(compressAnswer(req, sse)).toBe(sse);
    for (const secret of [{ "set-cookie": "namarr=x" }, { "cache-control": "private, no-store" }] as Record<string, string>[]) {
      const res = Response.json({ token: "x" }, { headers: secret });
      expect(compressAnswer(req, res)).toBe(res);
    }
    const noGzip = new Response(html, { headers: { "content-type": "text/html" } });
    expect(compressAnswer(get("/"), noGzip)).toBe(noGzip);
  });
});

describe("Komprimierte Antworten", () => {
  const req = new Request("http://x/", { headers: { "accept-encoding": "gzip" } });
  it("bricht der Browser ab, endet auch die Quelle", async () => {
    let cancelled = false;
    let made = 0;
    const src = new ReadableStream({
      async pull(c) {
        await new Promise((r) => setTimeout(r, 5));
        made++;
        if (made > 60) return c.close();
        c.enqueue(new TextEncoder().encode(`${made}\n`));
      },
      cancel() {
        cancelled = true;
      },
    });
    const reader = compressAnswer(req, new Response(src, { headers: { "content-type": "application/x-ndjson" } })).body!.getReader();
    await reader.read();
    await reader.cancel().catch(() => {});
    await new Promise((r) => setTimeout(r, 100));
    expect(cancelled).toBe(true);
  });
  it("ein Fehler der Quelle kommt als Fehler an", async () => {
    const src = new ReadableStream({
      start(c) {
        c.enqueue(new TextEncoder().encode("{"));
        setTimeout(() => c.error(new Error("kaputt")), 20);
      },
    });
    const res = compressAnswer(req, new Response(src, { headers: { "content-type": "application/json" } }));
    await expect(res.text()).rejects.toThrow();
  });
  it("liest der Browser langsam, wartet auch die Quelle", async () => {
    let made = 0;
    const src = new ReadableStream({
      pull(c) {
        made++;
        if (made > 200) return c.close();
        // Random: gzip makes nothing smaller of it
        c.enqueue(crypto.getRandomValues(new Uint8Array(65_536)));
      },
    });
    const reader = compressAnswer(req, new Response(src, { headers: { "content-type": "application/json" } })).body!.getReader();
    await reader.read();
    await new Promise((r) => setTimeout(r, 200));
    expect(made).toBeLessThan(20);
    let bytes = 0;
    for (let next = await reader.read(); !next.done; next = await reader.read()) bytes += next.value.length;
    expect(bytes).toBeGreaterThan(190 * 65_536);
  });
});

describe("Watch-Folder", () => {
  let tmp: string | undefined;
  let watch: WatchService | undefined;
  afterEach(async () => {
    await watch?.stop();
    if (tmp) await fs.rm(tmp, { recursive: true, force: true });
  });

  it("ignoriert Temp-Dateien, Samples und Nicht-Videos", () => {
    expect(isCandidate("/dl/Show.S01E01.mkv")).toBe(true);
    expect(isCandidate("/dl/Show.S01E01.mkv.part")).toBe(false);
    expect(isCandidate("/dl/Show.S01E01.mkv.!qB")).toBe(false);
    expect(isCandidate("/dl/Show/Sample/sample.mkv")).toBe(false);
    expect(isCandidate("/dl/Show/.hidden.mkv")).toBe(false);
    expect(isCandidate("/dl/readme.nfo")).toBe(false);
  });

  it("fertige Dateien werden pro Release-Ordner zu einem Watch-Job", async () => {
    tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-watch-")));
    const dl = path.join(tmp, "dl");
    await fs.mkdir(dl, { recursive: true });
    const db: Db = openDatabase(":memory:");
    setSettings(db, { folders: [{ path: tmp, name: "root", kind: "folder" }] });
    const bus = new EventBus();
    const detected: string[] = [];
    bus.subscribe((e) => e.type === "watch.detected" && detected.push(path.basename(e.path)));
    const log = { info: () => {}, error: () => {} };
    const jobs = new JobService({ db, bus, provider: () => new DemoProvider(), log, notify: async () => {} });
    const folder = createWatchFolder(db, {
      name: "TV",
      path: dl,
      targets: { movie: path.join(tmp, "media"), series: path.join(tmp, "media") },
      options: { formats: { series: "plex" }, action: "copy" },
      stableSeconds: 1,
      autoThreshold: null,
    });
    watch = new WatchService({ db, bus, jobs, log }, 200);
    await watch.reload();
    await new Promise((r) => setTimeout(r, 300));

    const release = path.join(dl, "Severance.S02.German.DL.1080p.WEB-GRP");
    await fs.mkdir(release);
    await fs.writeFile(path.join(release, "severance.s02e01.mkv"), "a");
    await fs.writeFile(path.join(release, "severance.s02e02.mkv"), "b");
    await fs.writeFile(path.join(release, "severance.s02e03.mkv.part"), "c");

    await vi.waitFor(() => expect(listJobs(db)).toHaveLength(1), { timeout: 8000, interval: 200 });
    await jobs.idle();
    const [job] = listJobs(db);
    expect(job).toMatchObject({ kind: "watch", sourcePaths: [release], watchFolderId: folder.id });
    expect(job!.config).toMatchObject({
      action: "copy",
      formats: { series: "plex" },
      alwaysReview: true,
      targets: { movie: path.join(tmp, "media"), series: path.join(tmp, "media") },
    });
    expect(detected.sort()).toEqual(["severance.s02e01.mkv", "severance.s02e02.mkv"]);
  }, 15_000);
});

describe("NAMARR_ROOTS beim ersten Start", () => {
  it("übernimmt nur vorhandene Ordner, nur solange keine eingerichtet sind", async () => {
    const tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-seed-")));
    const db = openDatabase(":memory:");
    const log = { warn: vi.fn() };
    seedFolders(db, [tmp, "/does/not/exist"], log);
    expect(getSettings(db).folders).toEqual([{ path: tmp, name: path.basename(tmp), kind: "folder" }]);
    expect(log.warn).toHaveBeenCalledWith({ missing: ["/does/not/exist"] }, expect.any(String));

    // Folders set up in the settings are never touched again.
    setSettings(db, { folders: [{ path: "/movies", name: "Filme", kind: "movies", default: true }] });
    seedFolders(db, [tmp], log);
    expect(getSettings(db).folders).toEqual([{ path: "/movies", name: "Filme", kind: "movies", default: true }]);

    // Nothing that exists: nothing set up, the dashboard asks for folders.
    const empty = openDatabase(":memory:");
    seedFolders(empty, ["/does/not/exist"], log);
    expect(getSettings(empty).folders).toEqual([]);
    await fs.rm(tmp, { recursive: true, force: true });
  });
});

describe("Library-Refresh: Verbindung testen", () => {
  const json =
    (body: unknown, status = 200) =>
    async () =>
      new Response(JSON.stringify(body), { status });
  const de = (r: Awaited<ReturnType<typeof checkLibrary>>) => (r.ok ? r : localizeIn(r.reason, "de"));

  it("Jellyfin und Plex: Name und Version, ohne Refresh", async () => {
    const fetchImpl = vi.fn(json({ ServerName: "Wohnzimmer", Version: "10.10.3" }));
    expect(await checkLibrary({ kind: "jellyfin", url: "http://jf:8096", token: "t" }, fetchImpl)).toEqual({
      ok: true,
      name: "Wohnzimmer",
      version: "10.10.3",
    });
    expect(fetchImpl).toHaveBeenCalledWith(
      "http://jf:8096/System/Info",
      expect.objectContaining({ method: "GET", headers: { authorization: 'MediaBrowser Token="t"', accept: "application/json" } }),
    );

    const plex = vi.fn(json({ MediaContainer: { friendlyName: "NAS", version: "1.41.0" } }));
    expect(await checkLibrary({ kind: "plex", url: "http://plex:32400", token: "p" }, plex)).toEqual({
      ok: true,
      name: "NAS",
      version: "1.41.0",
    });
    expect(plex).toHaveBeenCalledWith("http://plex:32400/?X-Plex-Token=p", expect.anything());
  });

  it("verständliche Fehler", async () => {
    const target = { kind: "jellyfin" as const, url: "http://jf:8096", token: "t" };
    expect(de(await checkLibrary(target, json({}, 401)))).toBe("Der Server lehnt den Token ab (HTTP 401)");
    expect(de(await checkLibrary(target, json({}, 500)))).toBe("Der Server antwortet mit HTTP 500");
    expect(de(await checkLibrary(target, async () => new Response("<html>")))).toBe(
      "Der Server antwortet, aber nicht wie ein Jellyfin-Server. Typ und Adresse prüfen.",
    );
    const refused = async () => {
      throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNREFUSED" } });
    };
    expect(de(await checkLibrary(target, refused))).toContain("jf:8096 ist nicht erreichbar (ECONNREFUSED)");
    const bun = async () => {
      throw Object.assign(new Error("Unable to connect"), { code: "ConnectionRefused" });
    };
    expect(de(await checkLibrary(target, bun))).toContain("(ConnectionRefused)");
    expect(de(await checkLibrary({ ...target, url: "jf" }, json({})))).toBe("Ungültige URL, z. B. http://jellyfin:8096");
  });
});

describe("Folders named through a symlink alias (Fedora Atomic: /home → /var/home)", () => {
  let tmp: string;
  const db = openDatabase(":memory:");
  beforeEach(async () => {
    // tmp/home is an alias of tmp/var/home: one folder, two names.
    tmp = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-alias-")));
    await fs.mkdir(path.join(tmp, "var/home/config"), { recursive: true });
    await fs.mkdir(path.join(tmp, "var/home/media/tv"), { recursive: true });
    await fs.symlink(path.join(tmp, "var/home"), path.join(tmp, "home"));
  });
  afterEach(async () => {
    await fs.rm(tmp, { recursive: true, force: true });
  });

  it("namarr's own config stays forbidden and hidden under its other name", async () => {
    const config = path.join(tmp, "var/home/config");
    expect(await forbiddenFolder(path.join(tmp, "home/config"), config)).toBe(true);
    expect(await forbiddenFolder(path.join(tmp, "home"), config)).toBe(true);
    expect(await forbiddenFolder(path.join(tmp, "var/home"), path.join(tmp, "home/config"))).toBe(true);
    expect(await forbiddenFolder(path.join(tmp, "home/media"), config)).toBe(false);
    expect(await hiddenInBrowser(path.join(tmp, "home/config"), config)).toBe(true);
    expect(await hiddenInBrowser(path.join(tmp, "home/media"), config)).toBe(false);
  });

  it("watch folders under the real name stay inside roots named through the alias", async () => {
    const roots = [path.join(tmp, "home/media")];
    const tv = { name: "TV", path: path.join(tmp, "var/home/media/tv"), targets: { series: path.join(tmp, "var/home/media/tv") } };
    expect(await pathsOutsideRoots(roots, [tv])).toEqual([]);
    expect(await pathsOutsideRoots(roots, [{ ...tv, path: path.join(tmp, "var/home/config") }])).toEqual([
      { name: "TV", path: path.join(tmp, "var/home/config") },
    ]);
  });

  it("browsing stops at a root named through the alias", async () => {
    setSettings(db, { folders: [{ path: path.join(tmp, "home/media"), name: "media", kind: "folder" }] });
    const rt = { db, env: readEnv({}) } as unknown as Runtime;
    const top = await browseFolder(rt, { path: path.join(tmp, "home/media") });
    expect(top.parent).toBeNull();
    const tv = await browseFolder(rt, { path: path.join(tmp, "home/media/tv") });
    expect(tv.parent).toBe(path.join(tmp, "var/home/media"));
  });
});
