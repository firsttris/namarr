import { getSettings } from "@namarr/db";
import { createCsrfMiddleware, createMiddleware, createStart } from "@tanstack/react-start";
import { authMethod, crossSiteRefusal, isHookRequest, isLibraryRequest, isLookupRequest, isPublicPath } from "./server/auth.server";
import { withRequestLang } from "./server/lang.server";
import { oauthConfig, serveOAuth } from "./server/oauth.server";
import { runtime } from "./server/runtime.server";

/** Every request renders in its viewer's language (cookie, else Accept-Language). */
const lang = createMiddleware().server(({ next, request }) => withRequestLang(request.headers, () => next()));

/** Pages and server routes need a session; server functions check it in their own middleware. */
const authGate = createMiddleware().server(async ({ next, request }) => {
  const url = new URL(request.url);
  if (isPublicPath(url.pathname)) return next();
  const rt = runtime();
  // Discovery, registration and token of OAuth: before anyone is signed in (404 while it is off)
  const oauth = serveOAuth(rt, request);
  if (oauth) return oauth;
  const method = authMethod(rt, request.headers, Date.now(), {
    jobs: isHookRequest(request.method, url.pathname),
    lookup: isLookupRequest(request.method, url.pathname),
    library: isLibraryRequest(request.method, url.pathname),
  });
  if (method && url.pathname.startsWith("/api/")) {
    const refused = crossSiteRefusal(request, method, () => getSettings(rt.db).publicUrl);
    if (refused) return Response.json({ error: "Cross-site request refused" }, { status: 403 });
  }
  if (method) return next();
  // While chat programs may sign in, /api/mcp checks their access token and says in its 401 how to sign in
  if (url.pathname === "/api/mcp" && oauthConfig(rt)) return next();
  if (url.pathname.startsWith("/api/")) {
    return new Response("Unauthorized", { status: 401, headers: { "www-authenticate": 'Bearer realm="namarr"' } });
  }
  return new Response(null, { status: 302, headers: { location: `/login?next=${encodeURIComponent(url.pathname + url.search)}` } });
});

/** Server functions are same-origin RPC: reject cross-site calls (Sec-Fetch-Site, then Origin/Referer). */
const csrf = createCsrfMiddleware({ filter: (ctx) => ctx.handlerType === "serverFn" });

export const startInstance = createStart(() => ({ requestMiddleware: [lang, csrf, authGate] }));
