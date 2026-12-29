/**
 * Production entry: one long-lived Bun process. Serves the built client assets, hands every
 * other request to TanStack Start, and starts the runtime (migrations, job worker, watch
 * folders) once at boot instead of on the first request. With `--desktop` or from the AppImage it
 * runs in desktop mode (desktop.server.ts): 127.0.0.1 only, own window, one instance per user.
 */
import { existsSync } from "node:fs";
import * as path from "node:path";
import { deleteSessions, getUser } from "@namarr/db";
import pkg from "../../package.json" with { type: "json" };
import { tagPeer } from "./src/server/auth.server.ts";
import {
  acquireLock,
  DEFAULT_PORT,
  dataDir,
  guardRequest,
  HELP,
  instanceUrl,
  launchCommand,
  newToken,
  parseArgs,
  privateDir,
  removeInstance,
  serveOnFreePort,
  setDesktop,
  waitForInstance,
  writeInstance,
} from "./src/server/desktop.server.ts";
import { assertSafeBinding, isPlaceholderToken, readEnv } from "./src/server/env.server.ts";
import { secured } from "./src/server/headers.server.ts";
import { applyUmask, dropPrivileges, readIds } from "./src/server/privileges.server.ts";
import { runtime } from "./src/server/runtime.server.ts";
import { compressAnswer, staticFiles } from "./src/server/static.server.ts";
import { openWindow } from "./src/server/window.server.ts";

const args = parseArgs(process.argv.slice(2));
if (args.help || args.version) {
  process.stdout.write(args.help ? HELP : `namarr ${pkg.version}\n`);
  process.exit(0);
}
if (args.errors.length) {
  process.stderr.write(`${args.errors.join("\n")}\n\n${HELP}`);
  process.exit(2);
}

// Desktop mode: settle data folder, lock and token before the runtime reads its environment.
const desktopDir = args.desktop ? dataDir() : undefined;
let release = () => {};
if (desktopDir) {
  privateDir(desktopDir);
  const lock = acquireLock(desktopDir);
  if (!lock) {
    // namarr runs already: open its window (unless hidden) and leave it running
    const running = await waitForInstance(desktopDir);
    if (!running) {
      process.stderr.write(
        `namarr is already running but does not answer. If it is not, remove ${path.join(desktopDir, "namarr.lock")}.\n`,
      );
      process.exit(1);
    }
    if (!args.hidden) await openWindow(instanceUrl(running), desktopDir, { info: () => {}, warn: (o, m) => console.warn(m, o) });
    process.exit(0);
  }
  release = () => {
    removeInstance(desktopDir);
    lock.release();
  };
  process.env.NAMARR_CONFIG_DIR = desktopDir;
  process.env.NAMARR_HOST = "127.0.0.1";
  // The window logs in with this token; a proxy header has no place on the desktop
  if (!process.env.NAMARR_TOKEN || isPlaceholderToken(process.env.NAMARR_TOKEN)) process.env.NAMARR_TOKEN = newToken();
  delete process.env.NAMARR_AUTH_HEADER;
  // No account on the desktop: the window is the only way in
  delete process.env.NAMARR_USER;
  delete process.env.NAMARR_PASSWORD;
}

const env = readEnv();
assertSafeBinding(env);
const umaskOk = desktopDir ? true : applyUmask();
const ids = desktopDir ? undefined : dropPrivileges(env.configDir);
const rt = runtime();
if (!umaskOk) rt.log.warn("UMASK ignored, expected an octal number such as 002");
if (!desktopDir && process.env.PUID && !readIds())
  rt.log.warn("PUID/PGID ignored, expected numbers such as 1000: namarr keeps running as the user it was started as");
if (ids) rt.log.info(ids, "Running as PUID/PGID");
// The runtime has them; programs namarr starts (browser, hooks) do not need them
if (desktopDir) delete process.env.NAMARR_TOKEN;
delete process.env.NAMARR_PASSWORD;
// The window signs in anew on every start, like with the token of the run
if (desktopDir) deleteSessions(rt.db);
else if (!getUser(rt.db) && !env.authHeader) rt.log.info("No account yet: open namarr in the browser to create it");

// Next to the sources (bun run server.ts) or bundled into dist/ (Docker).
const dist = existsSync(path.join(import.meta.dir, "server/server.js")) ? import.meta.dir : path.join(import.meta.dir, "dist");
const { default: handler } = (await import(path.join(dist, "server/server.js"))) as {
  default: { fetch: (req: Request) => Promise<Response> };
};
const serveStatic = staticFiles(path.join(dist, "client"));
const warnedPeers = new Set<string>();

const serve = (port: number) =>
  Bun.serve({
    hostname: env.host,
    port,
    // SSE connections stay open; Bun's default idle timeout would cut them.
    idleTimeout: 0,
    async fetch(req, srv) {
      if (desktopDir) {
        const refused = guardRequest(req, srv.port ?? env.port);
        if (refused) return secured(refused);
      }
      // Read from the original request: Bun has no address for a rebuilt one.
      const peer = srv.requestIP(req)?.address;
      const tagged = tagPeer(req, peer, env);
      req = tagged.req;
      if (tagged.untrusted) {
        const from = peer ?? "unknown";
        if (!warnedPeers.has(from)) {
          warnedPeers.add(from);
          rt.log.warn({ peer: from, header: env.authHeader }, "Proxy header from an untrusted address ignored (NAMARR_TRUSTED_PROXIES)");
        }
      }
      const url = new URL(req.url);
      if (req.method === "GET" || req.method === "HEAD") {
        let file: string;
        try {
          file = decodeURIComponent(url.pathname);
        } catch {
          return secured(new Response("Bad request", { status: 400 }));
        }
        const asset = serveStatic(req, file);
        if (asset) return secured(asset);
      }
      return secured(compressAnswer(req, await handler.fetch(req)));
    },
    error(err) {
      rt.log.error({ err }, "Unhandled error");
      return secured(new Response("Internal error", { status: 500 }));
    },
  });

// On the desktop the next free port from the wanted one; a server keeps its port or fails.
let server: ReturnType<typeof serve>;
try {
  server = desktopDir ? serveOnFreePort(args.port ?? (process.env.NAMARR_PORT ? env.port : DEFAULT_PORT), serve) : serve(env.port);
} catch (err) {
  rt.log.error({ err }, "Could not listen");
  release();
  process.exit(1);
}
rt.env.port = server.port ?? env.port;
rt.log.info({ url: `http://${server.hostname}:${server.port}` }, "namarr running");

let stopping = false;
async function shutdown(signal: string) {
  if (stopping) return;
  stopping = true;
  rt.log.info({ signal }, "Stopping namarr");
  rt.transcoder.stop();
  rt.samples.stop();
  // Ends ffmpeg; the file it was converting is as it was
  await Promise.race([rt.convert.stop(), new Promise((r) => setTimeout(r, 5_000))]);
  rt.subsync.stop();
  rt.checksums.stop();
  await rt.watch.stop();
  // Let a running file operation finish; the queue stops between files.
  rt.intro.stop();
  rt.tracks.stop();
  rt.jobs.stop();
  await Promise.race([rt.jobs.idle(), new Promise((r) => setTimeout(r, 10_000))]);
  server.stop(true);
  rt.db.$client.close();
  release();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

if (desktopDir) {
  const instance = { pid: process.pid, port: rt.env.port, token: rt.env.token! };
  writeInstance(desktopDir, instance);
  setDesktop({ dataDir: desktopDir, command: launchCommand(), quit: () => void shutdown("quit") });
  rt.log.info({ dataDir: desktopDir }, "Desktop mode");
  if (!args.hidden) void openWindow(instanceUrl(instance), desktopDir, rt.log);
}
