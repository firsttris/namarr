import { createFileRoute } from "@tanstack/react-router";
import { sseResponse } from "~/server/events.server";
import { runtime } from "~/server/runtime.server";

/** Server-Sent Events: job.progress, job.bytes, item.updated, inbox.added, watch.detected */
export const Route = createFileRoute("/api/events")({
  server: {
    handlers: {
      GET: ({ request }) => {
        const rt = runtime();
        return sseResponse(rt.bus, request.signal);
      },
    },
  },
});
