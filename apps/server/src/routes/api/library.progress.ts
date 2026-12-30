import { createFileRoute } from "@tanstack/react-router";
import { mayUseLibrary } from "~/server/auth.server";
import { progressResponse } from "~/server/library-api.server";
import { runtime } from "~/server/runtime.server";

/** GET /api/library/progress: how far films and episodes were watched, with an ETag. */
export const Route = createFileRoute("/api/library/progress")({
  server: {
    handlers: {
      GET: ({ request }) => {
        const rt = runtime();
        if (!mayUseLibrary(rt, request.headers)) return Response.json({ error: "Unauthorized" }, { status: 401 });
        return progressResponse(rt.db, request.headers);
      },
    },
  },
});
