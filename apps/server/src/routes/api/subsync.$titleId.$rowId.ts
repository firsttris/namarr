import { createFileRoute } from "@tanstack/react-router";
import { isAuthenticated } from "~/server/auth.server";
import { runtime } from "~/server/runtime.server";

/**
 * GET /api/subsync/:titleId/:rowId?offset=&scale=&from=: a subtitle file of a finished check with another shift, as
 * WebVTT for the player. `from`: seconds at which the played stream begins. Nothing is written.
 */
function handle(request: Request, { titleId, rowId }: { titleId: string; rowId: string }): Response {
  const rt = runtime();
  if (!isAuthenticated(rt, request.headers)) return new Response("Unauthorized", { status: 401 });
  const query = new URL(request.url).searchParams;
  // As the browser writes numbers, however many decimals a frame rate or a position has
  const number = (name: string, fallback: number) => {
    const value = query.get(name);
    return value === null ? fallback : value.trim() ? Number(value) : Number.NaN;
  };
  const [offsetMs, scale, from] = [number("offset", 0), number("scale", 1), number("from", 0)];
  if (!(Math.abs(offsetMs) <= 3_600_000 && scale > 0.5 && scale < 2 && from >= 0 && from <= 1_000_000))
    return new Response("Bad request", { status: 400 });
  const vtt = rt.subsync.preview(Number(titleId), Number(rowId), { offsetMs, scale }, from);
  if (vtt === undefined) return new Response("Not found", { status: 404 });
  return new Response(vtt, { headers: { "content-type": "text/vtt; charset=utf-8", "cache-control": "private, no-store" } });
}

export const Route = createFileRoute("/api/subsync/$titleId/$rowId")({
  server: { handlers: { GET: ({ request, params }) => handle(request, params) } },
});
