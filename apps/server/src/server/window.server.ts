/**
 * The desktop window: the web UI in a Chromium browser's app mode (`--app=`: no address bar, no
 * tabs, its own taskbar entry), else a tab of the default browser (`xdg-open`), else a message box
 * that names the address. Any installed Chromium browser does, also as Flatpak or Snap; those
 * last, as under Wayland they show their own icon. The window has its own profile in the data
 * folder, apart from the user's browser. Closing it leaves namarr running.
 */
import { spawn, spawnSync } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { pathToFileURL } from "node:url";
import { privateDir, writePrivate } from "./desktop.server.ts";

/** Window class under X11 (`--class`), the same as `StartupWMClass` in the desktop file. */
export const WINDOW_CLASS = "namarr";

/** Chromium browsers installed from packages, best first. */
export const BROWSERS = [
  "/usr/bin/google-chrome-stable",
  "/usr/bin/google-chrome",
  "/opt/google/chrome/chrome",
  "/usr/bin/chromium",
  "/usr/bin/chromium-browser",
  "/usr/bin/chromium-freeworld",
  "/usr/bin/brave-browser",
  "/usr/bin/brave-browser-stable",
  "/usr/bin/brave",
  "/usr/bin/microsoft-edge-stable",
  "/usr/bin/microsoft-edge",
  "/usr/bin/vivaldi-stable",
  "/usr/bin/vivaldi",
];

/** Chromium browsers as Flatpak. */
export const FLATPAKS = [
  "com.google.Chrome",
  "org.chromium.Chromium",
  "com.brave.Browser",
  "com.microsoft.Edge",
  "com.vivaldi.Vivaldi",
  "io.github.ungoogled_software.ungoogled_chromium",
];

/** Chromium as Snap; Ubuntu's `/usr/bin/chromium-browser` is a script that starts it. */
export const SNAP = "/snap/bin/chromium";

const PROFILE = "window";
/** Profile of a Flatpak or Snap browser, in the one folder it may write to. */
const SANDBOX_PROFILE = "namarr-window";
/**
 * The page the window opens first: it goes on to the address with the token. Any local user can
 * read a process's command line (`ps`), only this user the page (0600).
 */
const LAUNCHER = "open.html";

export type System = {
  exists: (file: string) => boolean;
  isSnapWrapper: (file: string) => boolean;
  flatpaks: () => string[];
  home: string;
  /** `NAMARR_BROWSER`: this browser, whatever else is installed. */
  browser?: string;
};

export type WindowCommand = { program: string; args: string[]; launcher: { file: string; html: string } };

export function launcherPage(url: string): string {
  return `<!doctype html><meta charset="utf-8"><meta name="referrer" content="no-referrer"><title>namarr</title><script>location.replace(${JSON.stringify(url)})</script>\n`;
}

function appArgs(profile: string): string[] {
  return [
    // pathToFileURL, not encodeURI: a `#` or `?` in the folder must not end the path
    `--app=${pathToFileURL(path.join(profile, LAUNCHER)).href}`,
    `--user-data-dir=${profile}`,
    `--class=${WINDOW_CLASS}`,
    "--no-first-run",
    "--no-default-browser-check",
    "--window-size=1360,880",
    // Chrome for Testing would show its bar "only for automated tests"
    "--disable-infobars",
  ];
}

/** The app-mode window and its start page, or `undefined` when there is no Chromium browser. */
export function windowCommand(url: string, data: string, sys: System): WindowCommand | undefined {
  const at = (profile: string) => ({ file: path.join(profile, LAUNCHER), html: launcherPage(url) });
  const profile = path.join(data, PROFILE);
  if (sys.browser) return { program: sys.browser, args: appArgs(profile), launcher: at(profile) };
  const installed = BROWSERS.find((b) => sys.exists(b) && !sys.isSnapWrapper(b));
  if (installed) return { program: installed, args: appArgs(profile), launcher: at(profile) };
  const flatpaks = sys.flatpaks();
  const id = FLATPAKS.find((f) => flatpaks.includes(f));
  if (id) {
    const sandboxed = path.join(sys.home, ".var/app", id, "data", SANDBOX_PROFILE);
    return { program: "flatpak", args: ["run", id, ...appArgs(sandboxed)], launcher: at(sandboxed) };
  }
  if (sys.exists(SNAP)) {
    const sandboxed = path.join(sys.home, "snap/chromium/common", SANDBOX_PROFILE);
    return { program: SNAP, args: appArgs(sandboxed), launcher: at(sandboxed) };
  }
  return undefined;
}

/** The message when no browser opens: in German for a German system, else in English. */
export function noBrowserText(address: string, lang = process.env.LC_ALL || process.env.LC_MESSAGES || process.env.LANG || ""): string {
  return lang.startsWith("de")
    ? `namarr läuft, aber kein Browser ließ sich öffnen.\n\nÖffne ${address} in einem Browser auf diesem Computer.`
    : `namarr is running, but no browser could be opened.\n\nOpen ${address} in a browser on this computer.`;
}

/** Message boxes, tried in this order when no browser starts. */
export function dialogCommands(text: string): [string, string[]][] {
  return [
    ["zenity", ["--info", "--title=namarr", `--text=${text}`]],
    ["kdialog", ["--title", "namarr", "--msgbox", text]],
    ["xmessage", ["-center", text]],
  ];
}

function onPath(program: string): string | undefined {
  if (program.includes("/")) return fs.existsSync(program) ? program : undefined;
  for (const dir of (process.env.PATH ?? "").split(":")) {
    const file = path.join(dir || ".", program);
    try {
      fs.accessSync(file, fs.constants.X_OK);
      return file;
    } catch {
      // next
    }
  }
  return undefined;
}

function isSnapWrapper(file: string): boolean {
  try {
    const head = fs
      .readFileSync(file)
      .subarray(0, 64 * 1024)
      .toString("utf8");
    return head.startsWith("#!") && (head.includes("/snap/bin/") || head.includes("snap run"));
  } catch {
    return false;
  }
}

function installedFlatpaks(): string[] {
  if (!onPath("flatpak")) return [];
  const out = spawnSync("flatpak", ["list", "--app", "--columns=application"], { encoding: "utf8", timeout: 5000 });
  return out.status === 0 ? out.stdout.split("\n").map((l) => l.trim()) : [];
}

type Log = { info: (obj: object, msg: string) => void; warn: (obj: object, msg: string) => void };

/**
 * Starts a program apart from namarr (own process group, no terminal). Resolves `null` when it
 * could not start; with `wait`, with its exit code, or 0 when it still runs after 5 s (xdg-open
 * may wait for the browser it started).
 */
function launch(program: string, args: string[], wait = false): Promise<number | null> {
  return new Promise((resolve) => {
    const child = spawn(program, args, { detached: true, stdio: "ignore" });
    child.once("error", () => resolve(null));
    child.once("spawn", () => {
      child.unref();
      if (!wait) resolve(0);
      else setTimeout(() => resolve(0), 5000).unref();
    });
    if (wait) child.once("exit", (code) => resolve(code ?? 1));
  });
}

export type Opened = "window" | "browser" | "dialog" | "none";

/**
 * Opens the UI: as a window when there is a Chromium browser, else in the default browser, else a
 * message box with the address (never the token). Logged, never thrown: namarr keeps running.
 */
export async function openWindow(url: string, data: string, log: Log): Promise<Opened> {
  const address = url.split("#")[0]!;
  const cmd = windowCommand(url, data, {
    exists: (f) => fs.statSync(f, { throwIfNoEntry: false })?.isFile() ?? false,
    isSnapWrapper,
    flatpaks: installedFlatpaks,
    home: process.env.HOME ?? "",
    browser: process.env.NAMARR_BROWSER || undefined,
  });
  if (cmd) {
    try {
      privateDir(path.dirname(cmd.launcher.file));
      writePrivate(cmd.launcher.file, cmd.launcher.html);
      if ((await launch(cmd.program, cmd.args)) !== null) {
        log.info({ browser: cmd.program }, "Window opened");
        return "window";
      }
    } catch (err) {
      log.warn({ err }, "Could not write the window's start page");
    }
  }
  if (onPath("xdg-open") && (await launch("xdg-open", [url], true)) === 0) {
    log.info({}, "Opened in the default browser");
    return "browser";
  }
  const text = noBrowserText(address);
  for (const [program, args] of dialogCommands(text)) {
    if (onPath(program) && (await launch(program, args)) !== null) {
      log.warn({ address }, "No browser found: shown in a message box");
      return "dialog";
    }
  }
  log.warn({ address }, "No browser found: open the address yourself");
  process.stderr.write(`\n${text}\n\n`);
  return "none";
}

/** Opens a file with the program the desktop has for it (no shell). False when there is none. */
export async function openFile(file: string): Promise<boolean> {
  return onPath("xdg-open") !== undefined && (await launch("xdg-open", [file], true)) === 0;
}
