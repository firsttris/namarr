import { createFileRoute } from "@tanstack/react-router";
import { lookupMovies } from "~/server/arr-lookup.server";
import { mayUseLookup } from "~/server/auth.server";
import { runtime } from "~/server/runtime.server";

/** GET /api/v3/movie/lookup?term=... — Radarr-compatible lookup for Quasarr. */
export const Route = createFileRoute("/api/v3/movie/lookup")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const rt = runtime();
        if (!mayUseLookup(rt, request.headers)) return Response.json({ error: "Unauthorized" }, { status: 401 });
        const term = new URL(request.url).searchParams.get("term") ?? "";
        try {
          return Response.json(await lookupMovies(rt, term));
        } catch (err) {
          rt.log.error({ err, term }, "Arr movie lookup failed");
          return Response.json({ error: "Lookup failed" }, { status: 502 });
        }
      },
    },
  },
});
