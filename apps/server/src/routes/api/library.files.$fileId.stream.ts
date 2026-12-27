import { inspectVideo, probeVerdict } from "@namarr/core";
import { getLibraryFileById } from "@namarr/db";
import { createFileRoute } from "@tanstack/react-router";
import { isAuthenticated } from "~/server/auth.server";
import { runtime } from "~/server/runtime.server";
import { streamMediaFile } from "~/server/stream.server";
import { CONVERTED_HEADERS, mediaOf, parseStart } from "~/server/transcode.server";

async function handle(request: Request, fileIdParam: string): Promise<Response> {
  const rt = runtime();
  if (!isAuthenticated(rt, request.headers)) return new Response("Unauthorized", { status: 401 });
  const fileId = Number(fileIdParam);
  if (!Number.isInteger(fileId) || fileId <= 0) return new Response("Bad request", { status: 400 });
  const row = getLibraryFileById(rt.db, fileId);
  if (!row) return new Response("Not found", { status: 404 });
  const query = new URL(request.url).searchParams;
  if (!query.has("audio")) return streamMediaFile(row.path, request);

  // ?audio=aac: the video copied, the audio converted live from `start` seconds on
  const start = parseStart(query.get("start"));
  const viewer = query.get("viewer") ?? undefined;
  if (query.get("audio") !== "aac" || start === undefined || (viewer !== undefined && !/^[\w-]{1,64}$/.test(viewer))) {
    return new Response("Bad request", { status: 400 });
  }
  // A browser goes on this way after a stream that broke off. There is nothing to go on with, only a new
  // conversion from the start, and it would ask again and again; after a refusal it reports the error.
  if (/^bytes=0*[1-9]/.test(request.headers.get("range") ?? "")) return new Response(null, { status: 409, headers: CONVERTED_HEADERS });
  const media = await mediaOf(row, (file) => inspectVideo(file, (f) => probeVerdict(f, rt.env.ffprobe)));
  if (!media) return new Response("Not found, or not readable with ffprobe", { status: 404 });
  if (request.method === "HEAD") return new Response(null, { headers: CONVERTED_HEADERS });
  return rt.transcoder.stream(row.path, { start, viewer, hevc: media.videoCodec === "H.265", signal: request.signal });
}

/**
 * GET/HEAD /api/library/files/:fileId/stream: authenticated HTTP Range stream for browser video preview;
 * with `?audio=aac&start=<seconds>` fragmented MP4 with the audio converted.
 */
export const Route = createFileRoute("/api/library/files/$fileId/stream")({
  server: {
    handlers: {
      GET: ({ request, params }) => handle(request, params.fileId),
      HEAD: ({ request, params }) => handle(request, params.fileId),
    },
  },
});
