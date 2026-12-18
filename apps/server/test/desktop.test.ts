import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  acquireLock,
  autostartEnabled,
  autostartEntry,
  autostartFile,
  DEFAULT_PORT,
  dataDir,
  execArg,
  guardRequest,
  instanceUrl,
  launchCommand,
  newToken,
  parseArgs,
  privateDir,
  readInstance,
  removeInstance,
  serveOnFreePort,
  setAutostart,
  waitForInstance,
  writeInstance,
} from "~/server/desktop.server";
import { readEnv } from "~/server/env.server";
import { dialogCommands, launcherPage, noBrowserText, SNAP, type System, windowCommand } from "~/server/window.server";

const tmp: string[] = [];
const tempDir = () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "namarr-desktop-"));
  tmp.push(dir);
  return dir;
};
afterEach(() => {
  for (const dir of tmp.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});
const mode = (p: string) => fs.statSync(p).mode & 0o777;

describe("Desktop-Modus: Erkennung und Optionen", () => {
  it("aus einem AppImage oder mit --desktop, sonst Server", () => {
    expect(parseArgs([], {}).desktop).toBe(false);
    expect(parseArgs([], { APPIMAGE: "/home/ana/namarr-x86_64.AppImage" }).desktop).toBe(true);
    expect(parseArgs(["--desktop"], {}).desktop).toBe(true);
  });

  it("--port, --port=, --hidden; Unbekanntes und falsche Ports werden gemeldet", () => {
    expect(parseArgs(["--port", "9000", "--hidden"], {})).toMatchObject({ port: 9000, hidden: true, errors: [] });
    expect(parseArgs(["--port=9001"], {}).port).toBe(9001);
    expect(parseArgs(["--port", "0"], {}).errors).toHaveLength(1);
    expect(parseArgs(["--port"], {}).errors).toHaveLength(1);
    expect(parseArgs(["--port", "70000"], {}).errors).toHaveLength(1);
    expect(parseArgs(["--fast"], {}).errors).toEqual(["unknown option: --fast"]);
    expect(parseArgs(["--help"], {}).help).toBe(true);
    expect(parseArgs(["--version"], {}).version).toBe(true);
  });
});

describe("Desktop-Modus: Pfade", () => {
  it("Daten in $XDG_DATA_HOME/namarr, sonst ~/.local/share/namarr; NAMARR_CONFIG_DIR gewinnt", () => {
    expect(dataDir({ HOME: "/home/ana" })).toBe("/home/ana/.local/share/namarr");
    expect(dataDir({ HOME: "/home/ana", XDG_DATA_HOME: "/data/xdg" })).toBe("/data/xdg/namarr");
    // Relative XDG paths are invalid by the spec and ignored
    expect(dataDir({ HOME: "/home/ana", XDG_DATA_HOME: "rel" })).toBe("/home/ana/.local/share/namarr");
    expect(dataDir({ HOME: "/home/ana", NAMARR_CONFIG_DIR: "/srv/namarr" })).toBe("/srv/namarr");
  });

  it("ffprobe aus NAMARR_FFPROBE (das AppImage bringt sein eigenes mit), sonst aus PATH", () => {
    expect(readEnv({}).ffprobe).toBe("ffprobe");
    expect(readEnv({ NAMARR_FFPROBE: "/tmp/.mount_x/usr/bin/ffprobe" }).ffprobe).toBe("/tmp/.mount_x/usr/bin/ffprobe");
  });

  it("Autostart in $XDG_CONFIG_HOME/autostart, sonst ~/.config/autostart", () => {
    expect(autostartFile({ HOME: "/home/ana" })).toBe("/home/ana/.config/autostart/namarr.desktop");
    expect(autostartFile({ HOME: "/home/ana", XDG_CONFIG_HOME: "/cfg" })).toBe("/cfg/autostart/namarr.desktop");
  });

  it("Datenordner und Instanzdatei kann nur der Nutzer lesen, auch wenn sie vorher offen waren", () => {
    const dir = path.join(tempDir(), "namarr");
    fs.mkdirSync(dir, { mode: 0o755 });
    fs.chmodSync(dir, 0o755);
    privateDir(dir);
    expect(mode(dir)).toBe(0o700);
    fs.writeFileSync(path.join(dir, "instance.json"), "{}", { mode: 0o644 });
    writeInstance(dir, { pid: 42, port: 8420, token: "t" });
    expect(mode(path.join(dir, "instance.json"))).toBe(0o600);
    expect(readInstance(dir)).toEqual({ pid: 42, port: 8420, token: "t" });
  });
});

describe("Desktop-Modus: Port", () => {
  const taken = (busy: number[]) => (port: number) => {
    if (busy.includes(port)) throw Object.assign(new Error(`Failed to start server. Is port ${port} in use?`), { code: "EADDRINUSE" });
    return port;
  };

  it("der gewünschte Port, sonst der nächste freie", () => {
    expect(serveOnFreePort(DEFAULT_PORT, taken([]))).toBe(8420);
    expect(serveOnFreePort(DEFAULT_PORT, taken([8420, 8421]))).toBe(8422);
  });

  it("andere Fehler brechen ab, und irgendwann ist Schluss", () => {
    expect(() =>
      serveOnFreePort(8420, () => {
        throw Object.assign(new Error("denied"), { code: "EACCES" });
      }),
    ).toThrow("denied");
    expect(() => serveOnFreePort(8420, taken([8420, 8421, 8422]), 3)).toThrow(/No free port from 8420 to 8422/);
  });

  it("mit echtem Bun.serve: belegter Port wird übersprungen", () => {
    const Bun = (globalThis as { Bun?: typeof import("bun") }).Bun;
    if (!Bun) return; // only under `bun --bun vitest`
    const first = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("first") });
    try {
      const second = serveOnFreePort(first.port!, (port) =>
        Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("second") }),
      );
      expect(second.port).not.toBe(first.port);
      second.stop(true);
    } finally {
      first.stop(true);
    }
  });
});

describe("Desktop-Modus: eine Instanz", () => {
  it("der zweite Start bekommt die Sperre nicht, solange der erste läuft", () => {
    const dir = tempDir();
    const first = acquireLock(dir, () => true);
    expect(first).toBeDefined();
    fs.writeFileSync(path.join(dir, "namarr.lock"), "999999"); // as written by another process
    expect(acquireLock(dir, (pid) => pid === 999999)).toBeUndefined();
  });

  it("eine Sperre eines beendeten namarr wird übernommen und beim Ende freigegeben", () => {
    const dir = tempDir();
    fs.writeFileSync(path.join(dir, "namarr.lock"), "999999");
    const lock = acquireLock(dir, () => false);
    expect(lock).toBeDefined();
    expect(fs.readFileSync(path.join(dir, "namarr.lock"), "utf8")).toBe(String(process.pid));
    expect(mode(path.join(dir, "namarr.lock"))).toBe(0o600);
    lock!.release();
    expect(fs.existsSync(path.join(dir, "namarr.lock"))).toBe(false);
  });

  it("der zweite Start findet den laufenden über instance.json und /api/health", async () => {
    const dir = tempDir();
    writeInstance(dir, { pid: 4242, port: 8433, token: "abc" });
    const asked: string[] = [];
    const fetch = (async (url: string) => {
      asked.push(url);
      return new Response("{}", { status: 200 });
    }) as unknown as typeof globalThis.fetch;
    const running = await waitForInstance(dir, { fetch, sleep: async () => {} });
    expect(running).toEqual({ pid: 4242, port: 8433, token: "abc" });
    expect(asked).toEqual(["http://127.0.0.1:8433/api/health"]);
    expect(instanceUrl(running!)).toBe("http://127.0.0.1:8433/#desktop=abc");
  });

  it("antwortet der laufende nicht, gibt der zweite Start auf", async () => {
    const dir = tempDir();
    writeInstance(dir, { pid: 4242, port: 8433, token: "abc" });
    const fetch = (async () => {
      throw new Error("ECONNREFUSED");
    }) as unknown as typeof globalThis.fetch;
    expect(await waitForInstance(dir, { fetch, timeoutMs: 20, sleep: () => new Promise((r) => setTimeout(r, 5)) })).toBeUndefined();
  });

  it("eine instance.json einer abgestürzten Vorgängerin zählt nicht, auch wenn ihr Port antwortet", async () => {
    const dir = tempDir();
    // The namarr holding the lock is still starting; instance.json is left from one that crashed,
    // its port now answered by something else (another user's namarr, or this one in a moment)
    fs.writeFileSync(path.join(dir, "namarr.lock"), "5151");
    writeInstance(dir, { pid: 4242, port: 8433, token: "alt" });
    const fetch = (async () => new Response("{}", { status: 200 })) as unknown as typeof globalThis.fetch;
    expect(await waitForInstance(dir, { fetch, timeoutMs: 20, sleep: () => new Promise((r) => setTimeout(r, 5)) })).toBeUndefined();
    writeInstance(dir, { pid: 5151, port: 8434, token: "neu" });
    expect(await waitForInstance(dir, { fetch, sleep: async () => {} })).toEqual({ pid: 5151, port: 8434, token: "neu" });
  });

  it("nur die eigene instance.json wird beim Ende entfernt", () => {
    const dir = tempDir();
    writeInstance(dir, { pid: process.pid + 1, port: 1, token: "x" });
    removeInstance(dir);
    expect(readInstance(dir)).toBeDefined();
    writeInstance(dir, { pid: process.pid, port: 1, token: "x" });
    removeInstance(dir);
    expect(readInstance(dir)).toBeUndefined();
  });
});

describe("Desktop-Modus: Token und fremde Seiten", () => {
  const req = (url: string, headers: Record<string, string>, method = "GET") => new Request(url, { method, headers });
  const own = { host: "127.0.0.1:8420" };

  it("jeder Start bekommt einen neuen, langen Token", () => {
    const a = newToken();
    expect(a).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(newToken()).not.toBe(a);
  });

  it("das Fenster selbst und seine Anfragen gehen durch", () => {
    expect(guardRequest(req("http://127.0.0.1:8420/", own), 8420)).toBeUndefined();
    expect(guardRequest(req("http://localhost:8420/", { host: "localhost:8420" }), 8420)).toBeUndefined();
    const sameOrigin = { ...own, origin: "http://127.0.0.1:8420", "sec-fetch-site": "same-origin", "sec-fetch-mode": "cors" };
    expect(guardRequest(req("http://127.0.0.1:8420/_serverFn/x", sameOrigin, "POST"), 8420)).toBeUndefined();
    // The start page (file://) opens the address: a cross-site navigation
    const fromLauncher = { ...own, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document" };
    expect(guardRequest(req("http://127.0.0.1:8420/", fromLauncher), 8420)).toBeUndefined();
    // Scripts and MCP clients send neither Origin nor Sec-Fetch-*
    expect(guardRequest(req("http://127.0.0.1:8420/api/jobs", { ...own, authorization: "Bearer t" }, "POST"), 8420)).toBeUndefined();
  });

  it("DNS-Rebinding: ein fremder Hostname auf 127.0.0.1 wird abgewiesen", () => {
    expect(guardRequest(req("http://evil.example:8420/api/jobs", { host: "evil.example:8420" }), 8420)?.status).toBe(421);
    expect(guardRequest(req("http://127.0.0.1:8420/", { host: "127.0.0.1:9999" }), 8420)?.status).toBe(421);
  });

  it("eine fremde Seite kann die API nicht bedienen", () => {
    const foreign = { ...own, origin: "https://evil.example" };
    expect(guardRequest(req("http://127.0.0.1:8420/_serverFn/x", foreign, "POST"), 8420)?.status).toBe(403);
    expect(guardRequest(req("http://127.0.0.1:8420/api/jobs", foreign, "POST"), 8420)?.status).toBe(403);
    expect(guardRequest(req("http://127.0.0.1:8420/api/jobs", { ...own, origin: "null" }, "POST"), 8420)?.status).toBe(403);
    // Form posts and image/fetch requests in no-cors mode carry Sec-Fetch-Site
    const crossSite = { ...own, "sec-fetch-site": "cross-site", "sec-fetch-mode": "no-cors" };
    expect(guardRequest(req("http://127.0.0.1:8420/api/jobs", crossSite), 8420)?.status).toBe(403);
    const navigateToApi = { ...own, "sec-fetch-site": "cross-site", "sec-fetch-mode": "navigate" };
    expect(guardRequest(req("http://127.0.0.1:8420/_serverFn/x", navigateToApi), 8420)?.status).toBe(403);
    expect(guardRequest(req("http://127.0.0.1:8420/api/jobs", navigateToApi, "POST"), 8420)?.status).toBe(403);
  });
});

describe("Desktop-Modus: Start bei Anmeldung", () => {
  it("Exec= quotet nach der Desktop-Entry-Spezifikation", () => {
    expect(execArg("/home/ana/Apps/namarr-x86_64.AppImage")).toBe("/home/ana/Apps/namarr-x86_64.AppImage");
    expect(execArg("/home/ana/My Apps/namarr.AppImage")).toBe('"/home/ana/My Apps/namarr.AppImage"');
    expect(execArg('/a/"$x`')).toBe('"/a/\\\\"\\\\$x\\\\`"');
    expect(execArg("/a/100%")).toBe('"/a/100%%"');
    expect(autostartEntry(["/home/ana/My Apps/namarr.AppImage"])).toContain('Exec="/home/ana/My Apps/namarr.AppImage" --hidden\n');
  });

  it("startet das AppImage, sonst die Laufzeit mit dem Skript und --desktop", () => {
    expect(launchCommand({ APPIMAGE: "/home/ana/namarr.AppImage" }, ["bun", "/x/entry.js"])).toEqual(["/home/ana/namarr.AppImage"]);
    expect(launchCommand({}, ["bun", "/x/entry.js"])).toEqual([process.execPath, "/x/entry.js", "--desktop"]);
  });

  it("an und aus, standardmäßig aus", () => {
    const vars = { HOME: tempDir() };
    expect(autostartEnabled(vars)).toBe(false);
    setAutostart(true, ["/a/namarr.AppImage"], vars);
    expect(autostartEnabled(vars)).toBe(true);
    expect(fs.readFileSync(autostartFile(vars), "utf8")).toMatch(/^\[Desktop Entry\]\nType=Application\n/);
    setAutostart(false, ["/a/namarr.AppImage"], vars);
    expect(autostartEnabled(vars)).toBe(false);
  });
});

describe("Desktop-Modus: Fenster", () => {
  const URL_ = "http://127.0.0.1:8420/#desktop=0123456789abcdef";
  const sys = (over: Partial<System>): System => ({
    exists: () => false,
    isSnapWrapper: (f) => f === "/usr/bin/chromium-browser",
    flatpaks: () => [],
    home: "/home/ana",
    ...over,
  });

  it("installiertes Chrome im App-Modus mit eigenem Profil und Startseite", () => {
    const cmd = windowCommand(URL_, "/d", sys({ exists: (f) => f === "/usr/bin/google-chrome" }))!;
    expect(cmd.program).toBe("/usr/bin/google-chrome");
    expect(cmd.args).toContain("--app=file:///d/window/open.html");
    expect(cmd.args).toContain("--user-data-dir=/d/window");
    expect(cmd.args).toContain("--class=namarr");
    expect(cmd.launcher).toEqual({ file: "/d/window/open.html", html: launcherPage(URL_) });
    expect(cmd.launcher.html).toContain(`location.replace(${JSON.stringify(URL_)})`);
  });

  it("Brave als Flatpak bekommt sein Profil im eigenen Ordner; Ubuntus Snap-Wrapper wird übersprungen", () => {
    const flat = windowCommand(URL_, "/d", sys({ flatpaks: () => ["org.mozilla.firefox", "com.brave.Browser"] }))!;
    expect(flat.program).toBe("flatpak");
    expect(flat.args.slice(0, 2)).toEqual(["run", "com.brave.Browser"]);
    expect(flat.args).toContain("--user-data-dir=/home/ana/.var/app/com.brave.Browser/data/namarr-window");
    const snap = windowCommand(URL_, "/d", sys({ exists: (f) => f === "/usr/bin/chromium-browser" || f === SNAP }))!;
    expect(snap.program).toBe(SNAP);
  });

  it("NAMARR_BROWSER gewinnt; ohne Chromium gibt es keinen App-Fenster-Befehl", () => {
    expect(windowCommand(URL_, "/d", sys({ exists: () => true, browser: "/opt/pw/chrome" }))!.program).toBe("/opt/pw/chrome");
    expect(windowCommand(URL_, "/d", sys({ flatpaks: () => ["org.mozilla.firefox"] }))).toBeUndefined();
  });

  it("Startseite in einem Ordner mit # oder ? im Namen: die file://-Adresse zeigt auf die Datei", () => {
    const data = "/home/ana/Filme #1?/namarr";
    const cmd = windowCommand(URL_, data, sys({ exists: (f) => f === "/usr/bin/google-chrome" }))!;
    const app = cmd.args.find((a) => a.startsWith("--app="))!.slice("--app=".length);
    expect(new URL(app).hash).toBe("");
    expect(new URL(app).search).toBe("");
    expect(decodeURIComponent(new URL(app).pathname)).toBe(cmd.launcher.file);
  });

  it("der Token steht nie auf der Kommandozeile des Browsers", () => {
    for (const s of [
      sys({ exists: (f) => f === "/usr/bin/chromium" }),
      sys({ flatpaks: () => ["org.chromium.Chromium"] }),
      sys({ exists: (f) => f === SNAP }),
    ]) {
      expect(windowCommand(URL_, "/d", s)!.args.join(" ")).not.toContain("0123456789abcdef");
    }
  });

  it("ohne Browser: Meldung mit Adresse, ohne Token, in der Sprache des Systems", () => {
    expect(noBrowserText("http://127.0.0.1:8420/", "de_DE.UTF-8")).toContain("Öffne http://127.0.0.1:8420/");
    expect(noBrowserText("http://127.0.0.1:8420/", "C.UTF-8")).toContain("Open http://127.0.0.1:8420/ in a browser");
    expect(dialogCommands("x").map(([p]) => p)).toEqual(["zenity", "kdialog", "xmessage"]);
  });
});
