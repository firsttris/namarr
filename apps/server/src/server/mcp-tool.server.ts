/** What the MCP tools of every file share: the tool's shape, paging, and texts that come from outside. */
import { getSettings } from "@namarr/db";
import { toolError } from "@speicherstadt/mcp";
import { z } from "zod";
import { localizeIn } from "~/lib/i18n";
import type { Runtime } from "./runtime.server.ts";

/**
 * What a tool may change: nothing, only namarr's own previews, a download (no file changes at once, but it costs one
 * and ends in a rename), or files on disk. `NAMARR_MCP=readonly` leaves out the last two.
 */
export type Effect = "read" | "preview" | "download" | "files";

export type Tool<S extends z.ZodObject = z.ZodObject> = {
  name: string;
  title: string;
  description: string;
  input: S;
  effect: Effect;
  /** Talks to a metadata source or Quasarr. */
  external?: boolean;
  run: (rt: Runtime, args: z.infer<S>) => Promise<unknown> | unknown;
};

export const tool = <S extends z.ZodObject>(t: Tool<S>) => t as unknown as Tool;

export const en = (text: string | null | undefined) => localizeIn(text, "en");
export const pad = (n: number) => String(n).padStart(2, "0");
export const gb = (bytes: number | null | undefined) => (bytes == null ? undefined : Math.round(bytes / 1e7) / 100);

// ---------- paging ----------

export const paging = (max: number, fallback = Math.min(25, max)) => ({
  offset: z.number().int().min(0).optional().describe("Where to start, from nextOffset of the last answer."),
  limit: z.number().int().min(1).max(max).optional().describe(`How many at once (default ${fallback}, at most ${max}).`),
});

/** One page of a list, saying how much is left out. */
export function page<T>(all: T[], { offset = 0, limit }: { offset?: number; limit?: number }, fallback = 25) {
  const rows = all.slice(offset, offset + (limit ?? fallback));
  const more = Math.max(0, all.length - offset - rows.length);
  return { total: all.length, offset, returned: rows.length, more, ...(more ? { nextOffset: offset + rows.length } : {}), rows };
}

/** Numbers as ranges: `1-3, 7`, capped, with how many are left out. */
export function ranges(numbers: number[], most = 40): string {
  const sorted = [...new Set(numbers)].sort((a, b) => a - b);
  const parts: [number, number][] = [];
  for (const n of sorted) {
    const last = parts.at(-1);
    if (last && n === last[1] + 1) last[1] = n;
    else parts.push([n, n]);
  }
  const shown = parts.slice(0, most).map(([a, b]) => (a === b ? `${a}` : `${a}-${b}`));
  const left = parts.slice(most).reduce((n, [a, b]) => n + b - a + 1, 0);
  return shown.join(", ") + (left ? `, and ${left} more` : "");
}

// ---------- texts from outside ----------

/**
 * A text somebody else wrote (a release name, a title, an error of Quasarr): no address, key or password in it, and
 * no longer than it needs to be. It is only ever the value of a field.
 */
export function scrub(rt: Pick<Runtime, "db">, text: string | null | undefined, most = 300): string | undefined {
  if (!text) return undefined;
  const key = getSettings(rt.db).quasarr?.apiKey?.trim();
  let out = key ? text.split(key).join("[key]") : text;
  out = out
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[address]")
    .replace(/\b(api[_-]?key|token|passwor[dt]|pass|pwd|secret|auth)(=|:\s*)[^\s&;,]+/gi, "$1$2[hidden]");
  return out.length > most ? `${out.slice(0, most)}…` : out;
}

// ---------- Quasarr ----------

const QUASARR_MISSING = "Quasarr is not set up. The user adds its address and API key in namarr under Settings (Quasarr), then this works.";

export function needsQuasarr(rt: Pick<Runtime, "quasarr">) {
  if (!rt.quasarr.isConfigured()) throw toolError(QUASARR_MISSING);
}

/**
 * Runs a call to Quasarr. What goes wrong there is said plainly and without waiting longer than its own time limit;
 * Quasarr's words go into a field of the answer, never into the sentence.
 */
export async function atQuasarr<T>(rt: Runtime, run: () => Promise<T>): Promise<T> {
  needsQuasarr(rt);
  try {
    return await run();
  } catch (err) {
    const error = err as Error;
    // A text of namarr's own, as for the pages
    if (error.message.includes("\u0002") || error.message === "Download not found" || error.message === "Film not found") throw err;
    const timedOut = error.name === "TimeoutError" || error.name === "AbortError";
    const unreachable = !timedOut && (error instanceof TypeError || /ECONN|ENOTFOUND|fetch failed|unable to connect/i.test(error.message));
    rt.log.warn({ err }, "MCP: Quasarr call failed");
    throw toolError(
      JSON.stringify({
        error: timedOut ? "Quasarr did not answer in time" : unreachable ? "Quasarr cannot be reached" : "Quasarr refused the request",
        detail: timedOut || unreachable ? undefined : scrub(rt, error.message),
      }),
    );
  }
}
