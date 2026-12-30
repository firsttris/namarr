/**
 * The sound of one YouTube video, fetched with yt-dlp as an MP3. Only a video ID goes in; no setting of yt-dlp from
 * the machine is read; time, length and size have a limit.
 * https://github.com/yt-dlp/yt-dlp#usage-and-options, https://github.com/yt-dlp/yt-dlp/wiki/EJS
 */
import { spawn } from "node:child_process";
import * as fs from "node:fs/promises";
import * as path from "node:path";

export type Tools = { ytdlp: string; ffmpeg: string; qjs: string };

/** The first version that takes `--js-runtimes`. */
const OLDEST = "2025.11.12";
const CHECK_MS = 60_000;
const FETCH_MS = 10 * 60_000;
const MAX_SECONDS = 15 * 60;
const MAX_BYTES = 30 * 1024 * 1024;

type Ran = { code: number | null; out: string; err: string; missing: boolean; late: boolean };

/** Nothing of the user's: no configuration, no cache; only what reaching the network needs. */
function cleanEnv(work: string): NodeJS.ProcessEnv {
  const keep = [
    "PATH",
    "LANG",
    "LC_ALL",
    "HTTP_PROXY",
    "HTTPS_PROXY",
    "NO_PROXY",
    "http_proxy",
    "https_proxy",
    "no_proxy",
    "SSL_CERT_FILE",
  ];
  return {
    ...Object.fromEntries(keep.flatMap((k) => (process.env[k] ? [[k, process.env[k]]] : []))),
    HOME: work,
    XDG_CONFIG_HOME: work,
    XDG_CACHE_HOME: work,
    TMPDIR: work,
  };
}

/** Runs a program in its own process group, so that the time limit ends what it started as well (ffmpeg). */
function run(command: string, args: string[], work: string, timeout: number): Promise<Ran> {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    let late = false;
    let missing = false;
    const child = spawn(command, args, { cwd: work, env: cleanEnv(work), stdio: ["ignore", "pipe", "pipe"], detached: true });
    const kill = () => {
      late = true;
      try {
        process.kill(-child.pid!, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    };
    const timer = setTimeout(kill, timeout);
    child.stdout.on("data", (d) => {
      out = (out + d).slice(-4000);
    });
    child.stderr.on("data", (d) => {
      err = (err + d).slice(-4000);
    });
    child.on("error", (e: NodeJS.ErrnoException) => {
      missing = e.code === "ENOENT" || e.code === "EACCES";
      err += e.message;
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, out, err, missing, late });
    });
  });
}

/** What keeps theme songs from being fetched, or undefined. */
export type MissingTool = "ytdlp" | "ytdlp-old" | "ffmpeg" | "runtime";

export async function missingTool(tools: Tools, work: string): Promise<MissingTool | undefined> {
  await fs.mkdir(work, { recursive: true });
  const ytdlp = await run(tools.ytdlp, ["--ignore-config", "--version"], work, CHECK_MS);
  if (ytdlp.code !== 0) return "ytdlp";
  if (ytdlp.out.trim() < OLDEST) return "ytdlp-old";
  if ((await run(tools.ffmpeg, ["-version"], work, CHECK_MS)).code !== 0) return "ffmpeg";
  // qjs knows no `--version` and ends with 1: that it starts is enough
  if (!(await run(tools.qjs, ["--help"], work, CHECK_MS)).missing) return undefined;
  return (await run("deno", ["--version"], work, CHECK_MS)).code === 0 ? undefined : "runtime";
}

export function fetchArgs(tools: Tools, videoId: string): string[] {
  return [
    "--ignore-config",
    "--no-plugin-dirs",
    "--no-cache-dir",
    "--no-update",
    "--use-extractors",
    "youtube",
    "--no-playlist",
    "--js-runtimes",
    `quickjs:${tools.qjs}`,
    // A name alone is found on PATH by yt-dlp itself
    ...(tools.ffmpeg.includes("/") ? ["--ffmpeg-location", tools.ffmpeg] : []),
    "--format",
    "bestaudio",
    "--extract-audio",
    "--audio-format",
    "mp3",
    "--audio-quality",
    "4",
    "--match-filters",
    `!is_live & duration<=?${MAX_SECONDS}`,
    "--max-filesize",
    String(MAX_BYTES),
    "--socket-timeout",
    "30",
    "--retries",
    "2",
    "--no-progress",
    "--no-mtime",
    "--output",
    "theme.%(ext)s",
    "--",
    `https://www.youtube.com/watch?v=${videoId}`,
  ];
}

export type Fetched =
  | { ok: true; data: Buffer }
  /** `refused`: YouTube does not want to be asked now; `gone`: this video cannot be had. */
  | { ok: false; why: "refused" | "gone" | "failed"; message: string };

const AGE = /confirm your age|age.restricted|inappropriate for some users/i;
const REFUSED = /not a bot|HTTP Error 429|HTTP Error 403|too many requests|rate.?limit|content isn't available, try again later/i;
const GONE =
  /video unavailable|private video|has been removed|no longer available|account .*terminated|not available in your country|blocked it|copyright|members.only|This video is not available/i;

export function whyNot(stderr: string): "refused" | "gone" | "failed" {
  if (AGE.test(stderr)) return "gone";
  if (REFUSED.test(stderr)) return "refused";
  return GONE.test(stderr) ? "gone" : "failed";
}

/** Fetches into a folder of its own below `work`, which is gone again afterwards. */
export async function fetchSound(tools: Tools, videoId: string, work: string, timeout = FETCH_MS): Promise<Fetched> {
  if (!/^[\w-]{11}$/.test(videoId)) return { ok: false, why: "failed", message: "Not a video ID" };
  await fs.mkdir(work, { recursive: true });
  const dir = await fs.mkdtemp(path.join(work, "fetch-"));
  try {
    const ran = await run(tools.ytdlp, fetchArgs(tools, videoId), dir, timeout);
    const message = (ran.err.match(/ERROR:.*$/m)?.[0] ?? ran.err.trim().split("\n").at(-1) ?? "").slice(0, 300);
    if (ran.late) return { ok: false, why: "failed", message: "Took too long" };
    if (ran.code !== 0) return { ok: false, why: whyNot(ran.err), message };
    const file = path.join(dir, "theme.mp3");
    const size = await fs.stat(file).then(
      (s) => (s.isFile() ? s.size : 0),
      () => 0,
    );
    // Also a video that was left out for its length or size: yt-dlp ends with 0 then
    if (!size || size > MAX_BYTES) return { ok: false, why: "failed", message: message || "No sound within the limits" };
    return { ok: true, data: await fs.readFile(file) };
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
}
