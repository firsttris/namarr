import { createFileRoute } from "@tanstack/react-router";
import { mayUseLibrary } from "~/server/auth.server";
import { fetchSubtitle, subtitleInput } from "~/server/library-api.server";
import { runtime } from "~/server/runtime.server";

/** POST /api/library/files/:fileId/subtitles: fetches a missing subtitle now and links to it. */
export const Route = createFileRoute("/api/library/files/$fileId/subtitles")({
  server: {
    handlers: {
      POST: async ({ request, params }) => {
        const rt = runtime();
        const body: unknown = await request.json().catch(() => undefined);
        // Not before the body is there: a token removed while it was on its way is worth nothing, and gets no link
        if (!mayUseLibrary(rt, request.headers)) return Response.json({ error: "Unauthorized" }, { status: 401 });
        const id = Number(params.fileId);
        if (!Number.isInteger(id) || id <= 0 || typeof body !== "object" || body === null)
          return Response.json({ error: "Bad request" }, { status: 400 });
        const input = subtitleInput.safeParse(body);
        if (!input.success) return Response.json({ error: "invalid-language" }, { status: 400 });
        return fetchSubtitle(rt, request.headers, id, input.data.language);
      },
    },
  },
});
