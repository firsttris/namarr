import { msg } from "@namarr/core/i18n";
import { deleteApiToken, listApiTokens, TOKEN_SCOPES } from "@namarr/db";
import { createMiddleware, createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { apiTokenOwner, mayManageTokens, newApiToken } from "~/server/auth.server";
import { authed } from "./middleware";

/** Only for people: a program with a token must not make itself another one that outlives its own. */
const person = createMiddleware({ type: "function" })
  .middleware([authed])
  .server(async ({ next, context }) => {
    if (!mayManageTokens(context.rt, getRequest().headers)) throw new Error(msg("auth_error_tokensOnlyInUi"));
    return next();
  });

export const getApiTokens = createServerFn({ method: "GET" })
  .middleware([person])
  .handler(async ({ context: { rt } }) => listApiTokens(rt.db));

/** The answer is the only place the token itself appears. */
export const addApiToken = createServerFn({ method: "POST" })
  .middleware([person])
  .validator(z.object({ name: z.string().trim().min(1).max(60), scope: z.enum(TOKEN_SCOPES).default("all") }))
  .handler(async ({ data, context: { rt } }) => {
    // Not kept by a cache, and not compressed (compressAnswer)
    setResponseHeader("cache-control", "no-store");
    const created = newApiToken(rt.db, data.name, data.scope);
    rt.log.info({ name: created.name, token: created.display, scope: created.scope }, "API token created");
    return created;
  });

export const removeApiToken = createServerFn({ method: "POST" })
  .middleware([person])
  .validator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ data, context: { rt } }) => {
    deleteApiToken(rt.db, data.id);
    // What it played ends too
    rt.links.revokeSession(apiTokenOwner(data.id));
    rt.log.info({ id: data.id }, "API token removed");
    return { ok: true };
  });
