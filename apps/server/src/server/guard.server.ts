/**
 * namarr has no login: whoever reaches the port may use it. What stays refused are requests a web
 * page of another site makes from the user's browser: a cross-site form or fetch (CSRF) and a
 * foreign domain resolving to namarr's address (DNS rebinding). Programs (hooks, scripts, MCP
 * agents) send neither `Origin` nor `Sec-Fetch-*` and pass.
 */
import { isIP } from "node:net";

export type GuardPolicy = {
  /** Whether a `Host` header (`name:port`) is one of namarr's own names. */
  host: (host: string) => boolean;
  /** Whether a page of this origin host (`name:port`) may send requests, besides namarr's own (`Host`). */
  origin: (host: string) => boolean;
  /** Check `Host` for every request, not only for those a browser makes. */
  anyClient?: boolean;
};

/**
 * Names that only a local resolver answers (no public domain can be them): a page of the user's
 * browser cannot be on such a name unless the user's own network serves it.
 */
const LOCAL_SUFFIXES = [
  ".localhost",
  ".local",
  ".lan",
  ".home",
  ".home.arpa",
  ".internal",
  ".intranet",
  ".private",
  ".corp",
  ".fritz.box",
  ".ts.net",
];

/** The name of a `Host` header without port and trailing dot, lower case: `[::1]:8420` → `::1`. */
export function hostName(host: string): string {
  const h = host.trim().toLowerCase();
  const name = h.startsWith("[") ? h.slice(1, h.indexOf("]") > 0 ? h.indexOf("]") : undefined) : h.replace(/:\d*$/, "");
  return name.replace(/\.$/, "");
}

/** An IP address, a name without dots (`localhost`, `nas`, a container) or under a local suffix. */
export function isLocalName(name: string): boolean {
  if (!name) return false;
  if (isIP(name)) return true;
  if (!/^[a-z0-9._-]+$/.test(name)) return false;
  return !name.includes(".") || LOCAL_SUFFIXES.some((s) => name.endsWith(s));
}

/** `NAMARR_ALLOWED_HOSTS` entries: a name, `.example.com` for it and its subdomains, `*` for any. */
export function listedHost(name: string, allowed: string[]): boolean {
  return allowed.some((entry) => {
    const a = entry.trim().toLowerCase().replace(/\.$/, "");
    if (a === "*") return true;
    if (a.startsWith(".")) return name === a.slice(1) || name.endsWith(a);
    return a !== "" && name === a;
  });
}

/** The server: local names and the listed ones are namarr's own; other sites' pages only when listed. */
export function serverPolicy(allowedHosts: string[]): GuardPolicy {
  return {
    host: (host) => {
      const name = hostName(host);
      return isLocalName(name) || listedHost(name, allowedHosts);
    },
    origin: (host) => listedHost(hostName(host), allowedHosts),
  };
}

function originHost(origin: string): string | undefined {
  try {
    const url = new URL(origin);
    return url.protocol === "http:" || url.protocol === "https:" ? url.host.toLowerCase() : undefined;
  } catch {
    return undefined;
  }
}

/**
 * `undefined` when the request may pass, else the refusal:
 * - 421 for a browser request to a foreign host name (DNS rebinding),
 * - 403 for an `Origin` of another site (also `null`),
 * - 403 for `Sec-Fetch-Site: cross-site`/`same-site`, apart from opening a page (a link, a bookmark).
 */
export function checkRequest(req: Request, policy: GuardPolicy): Response | undefined {
  const host = (req.headers.get("host") ?? "").toLowerCase();
  const origin = req.headers.get("origin");
  const site = req.headers.get("sec-fetch-site");
  const browser = origin !== null || site !== null;
  if ((browser || policy.anyClient) && !policy.host(host)) return new Response("Misdirected request", { status: 421 });
  if (origin !== null) {
    const from = originHost(origin);
    if (!from || (from !== host && !policy.origin(from))) return new Response("Cross-origin request refused", { status: 403 });
  }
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
