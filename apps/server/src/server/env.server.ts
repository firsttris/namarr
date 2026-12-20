import * as path from "node:path";

export const MCP_MODES = ["on", "readonly", "off"] as const;
export type McpMode = (typeof MCP_MODES)[number];

/** Process configuration from environment variables. */
export type Env = {
  configDir: string;
  host: string;
  port: number;
  /**
   * Host names a browser may reach namarr by besides IP addresses and local names (`nas`,
   * `*.home`, `*.ts.net`, …): `namarr.example.com`, `.example.com` with subdomains, `*` for any.
   */
  allowedHosts: string[];
  /** Allowed root paths seeded on first start (comma separated). */
  roots: string[];
  /** Path prefixes of other containers mapped to namarr's view: `/downloads:/data/downloads`. */
  pathMap: [from: string, to: string][];
  demo: boolean;
  /** MCP endpoint for AI agents (`/api/mcp`): all tools, only those that change no files, or none. */
  mcp: McpMode;
  logLevel: string;
  /** ffprobe for container metadata: `NAMARR_FFPROBE`, else from `PATH` (the AppImage brings its own). */
  ffprobe: string;
  /** Settings that were ignored, logged at startup. */
  warnings: string[];
};

export function readEnv(env: Record<string, string | undefined> = process.env): Env {
  const warnings: string[] = [];
  const pathMap: [string, string][] = [];
  for (const entry of (env.NAMARR_PATH_MAP ?? "")
    .split(",")
    .map((e) => e.trim())
    .filter(Boolean)) {
    // At the first colon: the target may contain one, the source rarely does.
    const colon = entry.indexOf(":");
    const from = colon > 0 ? entry.slice(0, colon).replace(/\/+$/, "") : "";
    const to = colon > 0 ? entry.slice(colon + 1).replace(/\/+$/, "") : "";
    if (from && to) pathMap.push([from, to]);
    else warnings.push(`NAMARR_PATH_MAP: "${entry}" ignored, expected /from:/to`);
  }
  // The login is gone: say so instead of letting a token look like protection.
  for (const name of ["NAMARR_TOKEN", "NAMARR_AUTH_HEADER", "NAMARR_TRUSTED_PROXIES"])
    if (env[name]) warnings.push(`${name} is no longer used: namarr has no login (see docs/installation.md#security)`);
  const mcp = (env.NAMARR_MCP ?? "on").trim().toLowerCase();
  // A typo must not open more than was meant: an unknown value turns the endpoint off.
  if (!MCP_MODES.includes(mcp as McpMode))
    warnings.push(`NAMARR_MCP: "${env.NAMARR_MCP}" unknown, expected on, readonly or off; MCP is off`);
  return {
    configDir: path.resolve(env.NAMARR_CONFIG_DIR ?? "./config"),
    host: env.NAMARR_HOST ?? "127.0.0.1",
    port: Number(env.NAMARR_PORT ?? env.PORT ?? 8420),
    allowedHosts: (env.NAMARR_ALLOWED_HOSTS ?? "")
      .split(",")
      .map((p) => p.trim())
      .filter(Boolean),
    pathMap,
    roots: (env.NAMARR_ROOTS ?? "")
      .split(",")
      .map((r) => r.trim())
      .filter(Boolean),
    demo: env.NAMARR_DEMO === "1" || env.NAMARR_DEMO === "true",
    mcp: MCP_MODES.includes(mcp as McpMode) ? (mcp as McpMode) : "off",
    logLevel: env.NAMARR_LOG_LEVEL ?? "info",
    ffprobe: env.NAMARR_FFPROBE || "ffprobe",
    warnings,
  };
}

/** A port number, checked before listening. */
export function assertValidPort(env: Env): void {
  if (!Number.isInteger(env.port) || env.port < 1 || env.port > 65535) {
    throw new Error(`NAMARR_PORT must be a port number from 1 to 65535 (got: ${env.port})`);
  }
}
