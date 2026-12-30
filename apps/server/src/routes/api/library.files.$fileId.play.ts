import { createFileRoute } from "@tanstack/react-router";
import { mayUseLibrary } from "~/server/auth.server";
import { playLink } from "~/server/library-api.server";
import { runtime } from "~/server/runtime.server";

/** POST /api/library/files/:fileId/play: a short-lived link for a player to the file (play-links.server.ts). */
export const Route = createFileRoute("/api/library/files/$fileId/play")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const rt = runtime();
        if (!mayUseLibrary(rt, request.headers)) return Response.json({ error: "Unauthorized" }, { status: 401 });
        const id = Number(params.fileId);
        if (!Number.isInteger(id) || id <= 0) return Response.json({ error: "Bad request" }, { status: 400 });
        // The answer holds secrets: not to be compressed with what a client chose (BREACH), nor kept
        const headers = { "cache-control": "no-store" };
        const link = await playLink(rt, request.headers, id);
        return link ? Response.json(link, { headers }) : Response.json({ error: "Not found" }, { status: 404, headers });
      },
    },
  },
});
