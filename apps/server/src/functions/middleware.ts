import { createMiddleware } from "@tanstack/react-start";
import { runtime } from "~/server/runtime.server";

/** Hands every server function the runtime. No login: cross-site calls are refused in start.ts. */
export const withRuntime = createMiddleware({ type: "function" }).server(async ({ next }) => next({ context: { rt: runtime() } }));
