import { createFileRoute } from "@tanstack/react-router";
import { mayUseLibrary } from "~/server/auth.server";
import { titlesResponse } from "~/server/library-api.server";
import { runtime } from "~/server/runtime.server";

/** GET /api/library/titles: every film and series with files, with an ETag. */
export const Route = createFileRoute("/api/library/titles")({
  server: {
    handlers: {
      GET: ({ request }) => {
        const rt = runtime();
        if (!mayUseLibrary(rt, request.headers)) return Response.json({ error: "Unauthorized" }, { status: 401 });
        return titlesResponse(rt.db, request.headers);
      },
    },
  },
});
