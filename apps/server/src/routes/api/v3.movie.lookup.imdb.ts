import { createFileRoute } from "@tanstack/react-router";
import { lookupMovieByImdb } from "~/server/arr-lookup.server";
import { mayUseLookup } from "~/server/auth.server";
import { runtime } from "~/server/runtime.server";

/** GET /api/v3/movie/lookup/imdb?imdbId=... — Radarr-compatible IMDb lookup for Quasarr. */
export const Route = createFileRoute("/api/v3/movie/lookup/imdb")({
  server: {
    handlers: {
      GET: async ({ request }) => {
        const rt = runtime();
        if (!mayUseLookup(rt, request.headers)) return Response.json({ error: "Unauthorized" }, { status: 401 });
        const imdbId = new URL(request.url).searchParams.get("imdbId") ?? "";
        try {
          const movie = await lookupMovieByImdb(rt, imdbId);
          if (!movie) return Response.json({ error: "Not found" }, { status: 404 });
          return Response.json(movie);
        } catch (err) {
          rt.log.error({ err, imdbId }, "Arr movie IMDb lookup failed");
          return Response.json({ error: "Lookup failed" }, { status: 502 });
        }
      },
    },
  },
});
