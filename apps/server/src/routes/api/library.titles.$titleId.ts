import { createFileRoute } from "@tanstack/react-router";
import { mayUseLibrary } from "~/server/auth.server";
import { titleAnswer } from "~/server/library-api.server";
import { runtime } from "~/server/runtime.server";

/** GET /api/library/titles/:titleId: one title with its files, a series by seasons and episodes. */
export const Route = createFileRoute("/api/library/titles/$titleId")({
  server: {
    handlers: {
      GET: async ({ request, params }) => {
        const rt = runtime();
        if (!mayUseLibrary(rt, request.headers)) return Response.json({ error: "Unauthorized" }, { status: 401 });
        const id = Number(params.titleId);
        if (!Number.isInteger(id) || id <= 0) return Response.json({ error: "Bad request" }, { status: 400 });
        const title = await titleAnswer(rt.db, id);
        return title ? Response.json(title) : Response.json({ error: "Not found" }, { status: 404 });
      },
    },
  },
});
