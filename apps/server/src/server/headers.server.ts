/**
 * Security headers for everything namarr serves (pages, assets, API). A reverse proxy can add HSTS
 * and its own policy on top. Only in the production server: Vite's dev server needs more freedom.
 *
 * - The theme script, TanStack's streamed data and React's style attributes are inline.
 * - Posters come from the metadata sources, some through changing mirrors: any https picture.
 * - `same-origin`, not `no-referrer` as in haul: the cross-site check falls back to the Referer
 *   where a browser sends neither Sec-Fetch-Site (plain http in the LAN) nor Origin.
 */
const HEADERS: Record<string, string> = {
  "content-security-policy": [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https:",
    "font-src 'self' data:",
    "connect-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    "frame-ancestors 'none'",
  ].join("; "),
  "x-content-type-options": "nosniff",
  "x-frame-options": "DENY",
  "referrer-policy": "same-origin",
  "permissions-policy": "camera=(), microphone=(), geolocation=()",
};

export function secured(res: Response): Response {
  for (const [name, value] of Object.entries(HEADERS)) res.headers.set(name, value);
  return res;
}
