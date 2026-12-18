/**
 * Desktop mode: namarr on the user's own Linux PC, started from the AppImage (`$APPIMAGE`) or with
 * `--desktop`. Listens on 127.0.0.1 only, keeps its data in `$XDG_DATA_HOME/namarr`, takes the next
 * free port, runs once per user (a second start opens the window of the running one) and logs the
 * window in with a token per run, passed in the address fragment (`#desktop=…`), never sent.
 */
import { randomBytes } from "node:crypto";
import * as fs from "node:fs";
import * as os from "node:os";
import * as path from "node:path";

export const DEFAULT_PORT = 8420;
/** Ports tried from the first one on, when it is taken. */
export const PORT_TRIES = 50;
export const APP_ID = "io.github.firsttris.namarr";
const INSTANCE = "instance.json";
const LOCK = "namarr.lock";
const AUTOSTART = "namarr.desktop";

type Vars = Record<string, string | undefined>;

export type DesktopArgs = {
  desktop: boolean;
  /** `--port N`: the first port to try. */
  port?: number;
  /** `--hidden`: no window (start at login). */
  hidden: boolean;
  help: boolean;
  version: boolean;
  errors: string[];
};

/** Desktop mode when started from an AppImage or with `--desktop`. */
export function parseArgs(argv: string[], vars: Vars = process.env): DesktopArgs {
  const out: DesktopArgs = { desktop: Boolean(vars.APPIMAGE), hidden: false, help: false, version: false, errors: [] };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--desktop") out.desktop = true;
    else if (arg === "--hidden") out.hidden = true;
    else if (arg === "--help" || arg === "-h") out.help = true;
    else if (arg === "--version" || arg === "-V") out.version = true;
    else if (arg === "--port" || arg.startsWith("--port=")) {
      const value = arg === "--port" ? argv[++i] : arg.slice("--port=".length);
      const port = Number(value);
      if (Number.isInteger(port) && port >= 1 && port <= 65535) out.port = port;
      else out.errors.push(`--port: "${value ?? ""}" is not a port number (1 to 65535)`);
    } else out.errors.push(`unknown option: ${arg}`);
  }
  return out;
}

export const HELP = `namarr: renames movies, series, anime and music

Usage: namarr [--port N] [--hidden]

  --port N    first port to try on 127.0.0.1 (default ${DEFAULT_PORT}; the next free one if taken)
  --hidden    start without opening the window (start at login)
  --desktop   desktop mode outside the AppImage (from the sources)
  --version   print the version
  --help      this text

Started again while running, namarr opens the window of the running instance.
Data: $XDG_DATA_HOME/namarr (~/.local/share/namarr). The NAMARR_* variables still apply.
`;

const home = (vars: Vars) => vars.HOME || os.homedir();
const xdg = (value: string | undefined, fallback: string) => (value && path.isAbsolute(value) ? value : fallback);

/** `$XDG_DATA_HOME/namarr`, else `~/.local/share/namarr`; `NAMARR_CONFIG_DIR` wins. */
export function dataDir(vars: Vars = process.env): string {
  if (vars.NAMARR_CONFIG_DIR) return path.resolve(vars.NAMARR_CONFIG_DIR);
  return path.join(xdg(vars.XDG_DATA_HOME, path.join(home(vars), ".local/share")), "namarr");
}

/** `$XDG_CONFIG_HOME/autostart/namarr.desktop`, else `~/.config/autostart/namarr.desktop`. */
export function autostartFile(vars: Vars = process.env): string {
  return path.join(xdg(vars.XDG_CONFIG_HOME, path.join(home(vars), ".config")), "autostart", AUTOSTART);
}

/** A folder only the user can enter. */
export function privateDir(dir: string): void {
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  fs.chmodSync(dir, 0o700);
}

/** A file only the user can read, also when it existed before with other rights. */
export function writePrivate(file: string, content: string): void {
  const tmp = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(tmp, content, { mode: 0o600 });
  fs.chmodSync(tmp, 0o600);
  fs.renameSync(tmp, file);
}

export const newToken = () => randomBytes(32).toString("base64url");

/**
 * Binds `serve` to the first free port from `start` on: tries the port itself instead of probing
 * first, so no other program can take it in between.
 */
export function serveOnFreePort<T>(start: number, serve: (port: number) => T, tries = PORT_TRIES): T {
  let last: unknown;
  for (let port = start; port < start + tries && port <= 65535; port++) {
    try {
      return serve(port);
    } catch (err) {
      if ((err as { code?: string }).code !== "EADDRINUSE") throw err;
      last = err;
    }
  }
  throw new Error(`No free port from ${start} to ${Math.min(start + tries - 1, 65535)} on 127.0.0.1 (${String(last)})`);
}

// ---------- one instance per user ----------

export type Instance = { pid: number; port: number; token: string };

export const instanceUrl = (i: Instance) => `http://127.0.0.1:${i.port}/#desktop=${i.token}`;

/** Whether `pid` is a running namarr in desktop mode (not a process that got its number later). */
export function isDesktopProcess(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    process.kill(pid, 0);
  } catch {
    // ESRCH: gone; EPERM: it runs, but as another user, so it is not ours
    return false;
  }
  try {
    const cmdline = fs.readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0");
    return cmdline.includes("--desktop");
  } catch {
    // No /proc: the process is alive, trust the lock
    return true;
  }
}

export type Lock = { release: () => void };

/**
 * The lock of the data folder: `undefined` when another namarr holds it. A lock left by a namarr
 * that ended without cleaning up is taken over.
 */
export function acquireLock(dir: string, isRunning: (pid: number) => boolean = isDesktopProcess): Lock | undefined {
  const file = path.join(dir, LOCK);
  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const fd = fs.openSync(file, "wx", 0o600);
      fs.writeSync(fd, String(process.pid));
      fs.closeSync(fd);
      return {
        release: () => {
          if (readPid(file) === process.pid) fs.rmSync(file, { force: true });
        },
      };
    } catch (err) {
      if ((err as { code?: string }).code !== "EEXIST") throw err;
      const pid = readPid(file);
      if (pid !== undefined && pid !== process.pid && isRunning(pid)) return undefined;
      fs.rmSync(file, { force: true });
    }
  }
  return undefined;
}

function readPid(file: string): number | undefined {
  try {
    const pid = Number(fs.readFileSync(file, "utf8").trim());
    return Number.isInteger(pid) && pid > 0 ? pid : undefined;
  } catch {
    return undefined;
  }
}

export function writeInstance(dir: string, instance: Instance): void {
  writePrivate(path.join(dir, INSTANCE), `${JSON.stringify(instance)}\n`);
}

export function readInstance(dir: string): Instance | undefined {
  try {
    const i = JSON.parse(fs.readFileSync(path.join(dir, INSTANCE), "utf8")) as Partial<Instance>;
    if (Number.isInteger(i.pid) && Number.isInteger(i.port) && typeof i.token === "string" && i.token) return i as Instance;
  } catch {
    // not there (yet) or half written
  }
  return undefined;
}

export function removeInstance(dir: string): void {
  const i = readInstance(dir);
  if (!i || i.pid === process.pid) fs.rmSync(path.join(dir, INSTANCE), { force: true });
}

/**
 * The running namarr, as soon as it answers: it may be starting (lock taken, no port yet).
 * `undefined` when it does not answer within `timeoutMs`.
 */
export async function waitForInstance(
  dir: string,
  opts: { timeoutMs?: number; fetch?: typeof fetch; sleep?: (ms: number) => Promise<unknown> } = {},
): Promise<Instance | undefined> {
  const { timeoutMs = 15_000, fetch: get = fetch, sleep = (ms: number) => new Promise((r) => setTimeout(r, ms)) } = opts;
  const until = Date.now() + timeoutMs;
  do {
    const i = readInstance(dir);
    // Left by a namarr that crashed: not the one holding the lock, whatever answers on its port
    const holder = readPid(path.join(dir, LOCK));
    if (i && (holder === undefined || holder === i.pid)) {
      const ok = await get(`http://127.0.0.1:${i.port}/api/health`, { signal: AbortSignal.timeout(2000) })
        .then((r) => r.ok)
        .catch(() => false);
      if (ok) return i;
    }
    await sleep(200);
  } while (Date.now() < until);
  return undefined;
}

// ---------- the state the UI asks for ----------

export type DesktopState = {
  dataDir: string;
  /** The command that starts namarr again, for the start at login. */
  command: string[];
  quit: () => void;
};

const KEY = Symbol.for("namarr.desktop");
type Holder = { [KEY]?: DesktopState };

/** Set once by the server entry; the server functions (another bundle) read it from here. */
export function setDesktop(state: DesktopState | undefined): void {
  (globalThis as Holder)[KEY] = state;
}

export function desktop(): DesktopState | undefined {
  return (globalThis as Holder)[KEY];
}

/** How namarr starts itself again: the AppImage file, else the runtime with its script. */
export function launchCommand(vars: Vars = process.env, argv = process.argv): string[] {
  if (vars.APPIMAGE) return [vars.APPIMAGE];
  return [process.execPath, ...(argv[1] ? [path.resolve(argv[1])] : []), "--desktop"];
}

// ---------- start at login ----------

/**
 * One argument of `Exec=` (Desktop Entry spec): plain, or in double quotes with `"`, `` ` ``, `$`
 * and `\` escaped; then the string escaping of the file (`\` doubled) and `%` as `%%`.
 */
export function execArg(arg: string): string {
  const quoted = /^[A-Za-z0-9_\-./=+,:@]+$/.test(arg) ? arg : `"${arg.replace(/(["`$\\])/g, "\\$1")}"`;
  return quoted.replace(/\\/g, "\\\\").replace(/%/g, "%%");
}

export function autostartEntry(command: string[]): string {
  return [
    "[Desktop Entry]",
    "Type=Application",
    "Name=namarr",
    "Comment=Starts namarr at login, without a window",
    "Comment[de]=Startet namarr bei der Anmeldung, ohne Fenster",
    `Exec=${[...command, "--hidden"].map(execArg).join(" ")}`,
    "Icon=namarr",
    "Terminal=false",
    "X-GNOME-Autostart-enabled=true",
    "",
  ].join("\n");
}

export function autostartEnabled(vars: Vars = process.env): boolean {
  return fs.existsSync(autostartFile(vars));
}

export function setAutostart(on: boolean, command: string[], vars: Vars = process.env): void {
  const file = autostartFile(vars);
  if (!on) return void fs.rmSync(file, { force: true });
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, autostartEntry(command), { mode: 0o644 });
}

// ---------- requests from other sites ----------

/**
 * In desktop mode the server listens on 127.0.0.1, which every web page in the user's browser can
 * reach. Refused: another host name (DNS rebinding: a foreign domain resolving to 127.0.0.1), an
 * `Origin` of another site, and cross-site requests apart from opening a page (a link or the
 * window's start page). The session cookie alone would not stop a page from sending one.
 */
export function guardRequest(req: Request, port: number): Response | undefined {
  const own = [`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`];
  const host = (req.headers.get("host") ?? "").toLowerCase();
  if (!own.includes(host)) return new Response("Misdirected request", { status: 421 });
  const origin = req.headers.get("origin");
  if (origin !== null && !own.some((h) => origin.toLowerCase() === `http://${h}`)) {
    return new Response("Cross-origin request refused", { status: 403 });
  }
  const site = req.headers.get("sec-fetch-site");
  if (site === "cross-site" || site === "same-site") {
    const pathname = new URL(req.url).pathname;
    const navigation =
      (req.method === "GET" || req.method === "HEAD") &&
      req.headers.get("sec-fetch-mode") === "navigate" &&
      !pathname.startsWith("/api/") &&
      !pathname.startsWith("/_serverFn/");
    if (!navigation) return new Response("Cross-site request refused", { status: 403 });
  }
  return undefined;
}
