import { allowedRoots, getLibraryFileById, getSettings } from "@namarr/db";
import { createFileRoute } from "@tanstack/react-router";
import { runtime } from "~/server/runtime.server";

/** A secret link for an external player: no session, the token in the path is all it takes. */
function handle(request: Request): Promise<Response> {
  const rt = runtime();
  return rt.links.serve(request, (id) => getLibraryFileById(rt.db, id), allowedRoots(getSettings(rt.db)));
}

const handler = ({ request }: { request: Request }) => handle(request);

export const Route = createFileRoute("/play/$token/$name")({
  server: { handlers: { GET: handler, HEAD: handler, POST: handler, PUT: handler, PATCH: handler, DELETE: handler, OPTIONS: handler } },
});
