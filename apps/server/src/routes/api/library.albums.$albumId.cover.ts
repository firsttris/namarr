import { createFileRoute } from "@tanstack/react-router";
import { isAuthenticated } from "~/server/auth.server";
import { albumCover } from "~/server/music-overview.server";
import { runtime } from "~/server/runtime.server";

async function handle(request: Request, param: string): Promise<Response> {
  const rt = runtime();
  if (!isAuthenticated(rt, request.headers)) return new Response("Unauthorized", { status: 401 });
  const id = Number(param);
  if (!Number.isInteger(id) || id <= 0) return new Response("Bad request", { status: 400 });
  const picture = await albumCover(rt.db, id);
  if (!picture) return new Response("Not found", { status: 404 });
  const headers = {
    "content-type": picture.type,
    etag: `"${picture.tag}"`,
    "cache-control": "private, max-age=86400",
    "x-content-type-options": "nosniff",
    "content-security-policy": "default-src 'none'",
  };
  if (request.headers.get("if-none-match") === headers.etag) return new Response(null, { status: 304, headers });
  return new Response(new Uint8Array(picture.data), { headers });
}

/** GET /api/library/albums/:albumId/cover: the picture of an album of the music library. */
export const Route = createFileRoute("/api/library/albums/$albumId/cover")({
  server: {
    handlers: {
      GET: ({ request, params }) => handle(request, params.albumId),
    },
  },
});
