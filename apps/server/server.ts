/**
 * Production entry: one long-lived Bun process. Serves the built client assets, hands every
 * other request to TanStack Start, and starts the runtime (migrations, job worker, watch
 * folders) once at boot instead of on the first request. With `--desktop` or from the AppImage it
 * runs in desktop mode (desktop.server.ts): 127.0.0.1 only, own window, one instance per user.
 */
import { existsSync } from "node:fs";
import * as path from "node:path";
import pkg from "../../package.json" with { type: "json" };
import {
  acquireLock,
  DEFAULT_PORT,
  dataDir,
  guardRequest,
  HELP,
  instanceUrl,
  launchCommand,
  parseArgs,
  privateDir,
  removeInstance,
  serveOnFreePort,
  setDesktop,
  waitForInstance,
  writeInstance,
} from "./src/server/desktop.server.ts";
import { assertValidPort, readEnv } from "./src/server/env.server.ts";
import { dropPrivileges } from "./src/server/privileges.server.ts";
import { runtime } from "./src/server/runtime.server.ts";
import { compressHtml, staticFiles } from "./src/server/static.server.ts";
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

// Desktop mode: settle data folder and lock before the runtime reads its environment.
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
}

const env = readEnv();
assertValidPort(env);
const ids = desktopDir ? undefined : dropPrivileges(env.configDir);
const rt = runtime();
if (ids) rt.log.info(ids, "Running as PUID/PGID");

// Next to the sources (bun run server.ts) or bundled into dist/ (Docker).
const dist = existsSync(path.join(import.meta.dir, "server/server.js")) ? import.meta.dir : path.join(import.meta.dir, "dist");
const { default: handler } = (await import(path.join(dist, "server/server.js"))) as {
  default: { fetch: (req: Request) => Promise<Response> };
};
const serveStatic = staticFiles(path.join(dist, "client"));

const serve = (port: number) =>
  Bun.serve({
    hostname: env.host,
    port,
    // SSE connections stay open; Bun's default idle timeout would cut them.
    idleTimeout: 0,
    async fetch(req, srv) {
      if (desktopDir) {
        const refused = guardRequest(req, srv.port ?? env.port);
        if (refused) return refused;
      }
      const url = new URL(req.url);
      if (req.method === "GET" || req.method === "HEAD") {
        const asset = serveStatic(req, decodeURIComponent(url.pathname));
        if (asset) return asset;
      }
      return compressHtml(req, await handler.fetch(req));
    },
    error(err) {
      rt.log.error({ err }, "Unhandled error");
      return new Response("Internal error", { status: 500 });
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
  await rt.watch.stop();
  // Let a running file operation finish; the queue stops between files.
  await Promise.race([rt.jobs.idle(), new Promise((r) => setTimeout(r, 10_000))]);
  server.stop(true);
  rt.db.$client.close();
  release();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));

if (desktopDir) {
  const instance = { pid: process.pid, port: rt.env.port };
  writeInstance(desktopDir, instance);
  setDesktop({ dataDir: desktopDir, command: launchCommand(), quit: () => void shutdown("quit") });
  rt.log.info({ dataDir: desktopDir }, "Desktop mode");
  if (!args.hidden) void openWindow(instanceUrl(instance), desktopDir, rt.log);
}
