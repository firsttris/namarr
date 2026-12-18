/**
 * Production entry: one long-lived Bun process. Serves the built client assets, hands every
 * other request to TanStack Start, and starts the runtime (migrations, job worker, watch
 * folders) once at boot instead of on the first request.
 */
import { existsSync } from "node:fs";
import * as path from "node:path";
import { tagPeer } from "./src/server/auth.server.ts";
import { assertSafeBinding, readEnv } from "./src/server/env.server.ts";
import { dropPrivileges } from "./src/server/privileges.server.ts";
import { runtime } from "./src/server/runtime.server.ts";
import { compressHtml, staticFiles } from "./src/server/static.server.ts";

const env = readEnv();
assertSafeBinding(env);
const ids = dropPrivileges(env.configDir);
const rt = runtime();
if (ids) rt.log.info(ids, "Running as PUID/PGID");

// Next to the sources (bun run server.ts) or bundled into dist/ (Docker).
const dist = existsSync(path.join(import.meta.dir, "server/server.js")) ? import.meta.dir : path.join(import.meta.dir, "dist");
const { default: handler } = (await import(path.join(dist, "server/server.js"))) as {
  default: { fetch: (req: Request) => Promise<Response> };
};
const serveStatic = staticFiles(path.join(dist, "client"));
const warnedPeers = new Set<string>();

const server = Bun.serve({
  hostname: env.host,
  port: env.port,
  // SSE connections stay open; Bun's default idle timeout would cut them.
  idleTimeout: 0,
  async fetch(req, srv) {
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

rt.log.info({ url: `http://${server.hostname}:${server.port}` }, "namarr running");

async function shutdown(signal: string) {
  rt.log.info({ signal }, "Stopping namarr");
  await rt.watch.stop();
  // Let a running file operation finish; the queue stops between files.
  await Promise.race([rt.jobs.idle(), new Promise((r) => setTimeout(r, 10_000))]);
  server.stop();
  rt.db.$client.close();
  process.exit(0);
}
process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
