import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import { connectorState, decideConsent, disconnect, inspectConsent, listConnections, setConnectors } from "~/server/oauth.server";
import { authed } from "./middleware";

// Each of these is for a person in the UI: oauth.server.ts refuses tokens and other sites.

/** The consent page: `query` is the query string of the authorization request, unchanged (`location.search`). */
export const inspectConnectRequest = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ query: z.string().max(4000) }))
  .handler(async ({ data, context: { rt } }) => {
    setResponseHeader("cache-control", "no-store");
    return inspectConsent(rt, getRequest(), data.query);
  });

/** Allow or deny; then send the browser to `redirect` (`window.location.assign`). */
export const decideConnectRequest = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ request: z.string().min(1).max(100), approve: z.boolean() }))
  .handler(async ({ data, context: { rt } }) => {
    // The answer holds the code
    setResponseHeader("cache-control", "no-store");
    return decideConsent(rt, getRequest(), data.request, data.approve);
  });

export const getConnections = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => listConnections(rt, getRequest()));

export const removeConnection = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ id: z.number().int().positive() }))
  .handler(async ({ data, context: { rt } }) => {
    await disconnect(rt, getRequest(), data.id);
    return { ok: true };
  });

export const getConnectorState = createServerFn({ method: "GET" })
  .middleware([authed])
  .handler(async ({ context: { rt } }) => connectorState(rt, getRequest()));

export const saveConnectorSwitch = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ enabled: z.boolean() }))
  .handler(async ({ data, context: { rt } }) => setConnectors(rt, getRequest(), data.enabled));
