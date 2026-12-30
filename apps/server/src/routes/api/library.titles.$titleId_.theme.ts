import { createFileRoute } from "@tanstack/react-router";
import { mayUseLibrary } from "~/server/auth.server";
import { themeResponse } from "~/server/library-api.server";
import { runtime } from "~/server/runtime.server";

async function handle(request: Request, param: string): Promise<Response> {
  const rt = runtime();
  if (!mayUseLibrary(rt, request.headers)) return Response.json({ error: "Unauthorized" }, { status: 401 });
  const id = Number(param);
  if (!Number.isInteger(id) || id <= 0) return Response.json({ error: "Bad request" }, { status: 400 });
  return themeResponse(rt.db, id, request);
}

/** GET/HEAD /api/library/titles/:titleId/theme: the theme song of a film or series, with `Range`. */
export const Route = createFileRoute("/api/library/titles/$titleId_/theme")({
  server: {
    handlers: {
      GET: ({ request, params }) => handle(request, params.titleId),
      HEAD: ({ request, params }) => handle(request, params.titleId),
    },
  },
});
