import { createFileRoute } from "@tanstack/react-router";
import { emptyWantedPage } from "~/server/arr-lookup.server";
import { mayUseLookup } from "~/server/auth.server";
import { runtime } from "~/server/runtime.server";

/** GET /api/v3/wanted/missing — empty page for Quasarr feed checks. */
export const Route = createFileRoute("/api/v3/wanted/missing")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const rt = runtime();
        if (!mayUseLookup(rt, request.headers)) return Response.json({ error: "Unauthorized" }, { status: 401 });
        return Response.json(emptyWantedPage(new URL(request.url)));
      },
    },
  },
});
