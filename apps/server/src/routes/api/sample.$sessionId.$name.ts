import { createFileRoute } from "@tanstack/react-router";
import { runtime } from "~/server/runtime.server";
import { serveSample } from "~/server/sample.server";

const handler = ({ request, params }: { request: Request; params: { sessionId: string; name: string } }) =>
  serveSample(runtime(), request, params.sessionId, params.name);

/** GET/HEAD /api/sample/:sessionId/:name: a picture or a converted scene of a running or finished sample. */
export const Route = createFileRoute("/api/sample/$sessionId/$name")({
  server: { handlers: { GET: handler, HEAD: handler } },
});
