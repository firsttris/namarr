import { createFileRoute } from "@tanstack/react-router";
import { mayUseLibrary } from "~/server/auth.server";
import { progressInput, setProgress } from "~/server/library-api.server";
import { runtime } from "~/server/runtime.server";

/** PUT /api/library/files/:fileId/progress: where a player is, or a mark as watched or not. */
export const Route = createFileRoute("/api/library/files/$fileId/progress")({
  server: {
    handlers: {
      PUT: async ({ request, params }) => {
        const rt = runtime();
        const input = progressInput.safeParse(await request.json().catch(() => undefined));
        // Not before the body is there: a token removed while it was on its way is worth nothing
        if (!mayUseLibrary(rt, request.headers)) return Response.json({ error: "Unauthorized" }, { status: 401 });
        const id = Number(params.fileId);
        if (!Number.isInteger(id) || id <= 0 || !input.success) return Response.json({ error: "Bad request" }, { status: 400 });
        const result = setProgress(rt.db, id, input.data);
        if (result === "missing") return Response.json({ error: "Not found" }, { status: 404 });
        if (result === "untracked") return Response.json({ error: "not-tracked" }, { status: 422 });
        return Response.json(result);
      },
    },
  },
});
