const BASE = "http://namarr.invalid";

/**
 * Only paths of this origin: never redirect elsewhere. Checked the way the browser reads it (a
 * backslash counts as a slash, tabs and line breaks are dropped), so `/\evil.example` is another host.
 */
export function safeNext(next?: string): string {
  if (!next?.startsWith("/")) return "/";
  try {
    return new URL(next, BASE).origin === BASE ? next : "/";
  } catch {
    return "/";
  }
}
