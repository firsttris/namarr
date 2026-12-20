import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import { checkRequest, serverPolicy } from "./server/guard.server";
import { withRequestLang } from "./server/lang.server";
import { runtime } from "./server/runtime.server";

/** Every request renders in its viewer's language (cookie, else Accept-Language). */
const lang = createMiddleware().server(({ next, request }) => withRequestLang(request.headers, () => next()));

/**
 * No login: pages, API and MCP are open to whoever reaches the port. Refused are requests that a
 * page of another site sends from the user's browser (foreign Origin or Host, Sec-Fetch-Site).
 */
const sameSite = createMiddleware().server(async ({ next, request }) => {
  const refused = checkRequest(request, serverPolicy(runtime().env.allowedHosts));
  if (refused) return refused;
  return next();
});

/** Server functions are same-origin RPC: reject cross-site calls (Sec-Fetch-Site, then Origin/Referer). */
const csrf = createCsrfMiddleware({ filter: (ctx) => ctx.handlerType === "serverFn" });

export const startInstance = createStart(() => ({ requestMiddleware: [lang, sameSite, csrf] }));
