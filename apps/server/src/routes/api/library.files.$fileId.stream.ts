import { getLibraryFileById } from "@namarr/db";
import { createFileRoute } from "@tanstack/react-router";
import { isAuthenticated } from "~/server/auth.server";
import { runtime } from "~/server/runtime.server";
import { streamMediaFile } from "~/server/stream.server";

async function handle(request: Request, fileIdParam: string): Promise<Response> {
  const rt = runtime();
  if (!isAuthenticated(rt, request.headers)) return new Response("Unauthorized", { status: 401 });
  const fileId = Number(fileIdParam);
  if (!Number.isInteger(fileId) || fileId <= 0) return new Response("Bad request", { status: 400 });
  const row = getLibraryFileById(rt.db, fileId);
  if (!row) return new Response("Not found", { status: 404 });
  return streamMediaFile(row.path, request);
}

/** GET/HEAD /api/library/files/:fileId/stream: authenticated HTTP Range stream for browser video preview. */
export const Route = createFileRoute("/api/library/files/$fileId/stream")({
  server: {
    handlers: {
      GET: ({ request, params }) => handle(request, params.fileId),
      HEAD: ({ request, params }) => handle(request, params.fileId),
    },
  },
});
