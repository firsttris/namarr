import * as fs from "node:fs/promises";
import * as path from "node:path";

const VIDEO_MIME: Record<string, string> = {
  ".mp4": "video/mp4",
  ".m4v": "video/mp4",
  ".webm": "video/webm",
  ".mkv": "video/x-matroska",
  ".mov": "video/quicktime",
  ".ogv": "video/ogg",
  ".avi": "video/x-msvideo",
  ".ts": "video/mp2t",
  ".m2ts": "video/mp2t",
};

/**
 * Streams a local media file with HTTP Range (206 Partial Content) support for native browser
 * `<video>` playback. Callers must verify authentication and ensure `filePath` comes from a
 * trusted database record before invoking this helper.
 */
export async function streamMediaFile(filePath: string, request: Request): Promise<Response> {
  let stat: Awaited<ReturnType<typeof fs.stat>>;
  try {
    stat = await fs.stat(filePath);
  } catch {
    return new Response("Not found", { status: 404 });
  }
  if (!stat.isFile()) return new Response("Not found", { status: 404 });

  return rangeResponse(request, filePath, stat.size, (start, end) =>
    start === 0 && end === stat.size - 1 ? Bun.file(filePath) : Bun.file(filePath).slice(start, end + 1),
  );
}

/**
 * The answer for a file of `size` bytes, whole or the asked range. `body` gives the bytes from `start` to `end`
 * (both included) and is only called when some are sent. `name` decides the content type; `extra` headers win.
 */
export function rangeResponse(
  request: Request,
  name: string,
  size: number,
  body: (start: number, end: number) => BodyInit,
  extra: Record<string, string> = {},
): Response {
  const contentType = VIDEO_MIME[path.extname(name).toLowerCase()] ?? "application/octet-stream";
  const baseHeaders: Record<string, string> = {
    "content-type": contentType,
    "accept-ranges": "bytes",
    "cache-control": "private, no-store",
    ...extra,
  };

  const rangeHeader = request.headers.get("range");
  if (!rangeHeader) {
    const headers = new Headers({ ...baseHeaders, "content-length": String(size) });
    if (request.method === "HEAD") return new Response(null, { status: 200, headers });
    return new Response(body(0, size - 1), { status: 200, headers });
  }

  const parsed = parseByteRange(rangeHeader, size);
  if (!parsed) {
    return new Response("Range Not Satisfiable", {
      status: 416,
      headers: { ...baseHeaders, "content-range": `bytes */${size}` },
    });
  }

  const { start, end } = parsed;
  const chunkLength = end - start + 1;
  const headers = new Headers({
    ...baseHeaders,
    "content-range": `bytes ${start}-${end}/${size}`,
    "content-length": String(chunkLength),
  });
  if (request.method === "HEAD") return new Response(null, { status: 206, headers });
  return new Response(body(start, end), { status: 206, headers });
}

function parseByteRange(header: string, size: number): { start: number; end: number } | null {
  if (size <= 0) return null;
  const match = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!match) return null;
  const [, rawStart, rawEnd] = match;
  if (!rawStart && !rawEnd) return null;

  if (!rawStart) {
    // Suffix range: last N bytes
    const suffix = Number(rawEnd);
    if (!Number.isFinite(suffix) || suffix <= 0) return null;
    const start = Math.max(0, size - suffix);
    return { start, end: size - 1 };
  }

  const start = Number(rawStart);
  const end = rawEnd ? Math.min(Number(rawEnd), size - 1) : size - 1;
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || start >= size || start > end) {
    return null;
  }
  return { start, end };
}
