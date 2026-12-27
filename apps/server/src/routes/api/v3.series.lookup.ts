import { createFileRoute } from "@tanstack/react-router";
import { lookupSeries } from "~/server/arr-lookup.server";
import { mayUseLookup } from "~/server/auth.server";
import { runtime } from "~/server/runtime.server";

/** GET /api/v3/series/lookup?term=... — Sonarr-compatible lookup for Quasarr. */
export const Route = createFileRoute("/api/v3/series/lookup")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const rt = runtime();
        if (!mayUseLookup(rt, request.headers)) return Response.json({ error: "Unauthorized" }, { status: 401 });
        const term = new URL(request.url).searchParams.get("term") ?? "";
        try {
          return Response.json(await lookupSeries(rt, term));
        } catch (err) {
          rt.log.error({ err, term }, "Arr series lookup failed");
          return Response.json({ error: "Lookup failed" }, { status: 502 });
        }
      },
    },
  },
});
