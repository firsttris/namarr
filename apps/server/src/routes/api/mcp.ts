import { createFileRoute } from "@tanstack/react-router";
import { serveMcp } from "~/server/mcp.server";
import { runtime } from "~/server/runtime.server";

/** POST /api/mcp: MCP server for AI agents (Streamable HTTP), see docs/automation.md. */
const mcp = (request: Request) => serveMcp(runtime(), request);

export const Route = createFileRoute("/api/mcp")({
  server: { handlers: { POST: ({ request }) => mcp(request), GET: ({ request }) => mcp(request), DELETE: ({ request }) => mcp(request) } },
});
