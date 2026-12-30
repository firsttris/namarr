import { createFileRoute } from "@tanstack/react-router";
import { mayUseLibrary } from "~/server/auth.server";
import { lookupResponse } from "~/server/library-lookup.server";
import { runtime } from "~/server/runtime.server";

/** GET /api/library/lookup/:kind/:imdbId: a film or series by its IMDb ID, also one the library does not have. */
export const Route = createFileRoute("/api/library/lookup/$kind/$imdbId")({
  server: {
    handlers: {
      GET: ({ request, params }) => {
        const rt = runtime();
        if (!mayUseLibrary(rt, request.headers)) return Response.json({ error: "Unauthorized" }, { status: 401 });
        return lookupResponse(rt, request.headers, params.kind, params.imdbId);
      },
    },
  },
});
