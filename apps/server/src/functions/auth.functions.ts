import { getUser } from "@namarr/db";
import { createServerFn } from "@tanstack/react-start";
import { getRequest, setResponseHeader } from "@tanstack/react-start/server";
import { z } from "zod";
import {
  type AttemptFrom,
  authMethod,
  changeAccountPassword,
  expiredSessionCookie,
  isHttps,
  sessionCookie,
  setupAccount,
  setupGuard,
  signIn,
  signInDesktop,
  signOut,
} from "~/server/auth.server";
import { desktop } from "~/server/desktop.server";
import { runtime } from "~/server/runtime.server";
import { authed } from "./middleware";

const from = (): AttemptFrom => ({ headers: getRequest().headers, desktop: Boolean(desktop()) });
const setSession = (token: string) => setResponseHeader("set-cookie", sessionCookie(token, isHttps(getRequest())));

export const authStatus = createServerFn({ method: "GET" }).handler(async () => {
  const rt = runtime();
  const method = authMethod(rt, getRequest().headers);
  const user = getUser(rt.db);
  const isDesktop = Boolean(desktop());
  return {
    desktop: isDesktop,
    /** No account yet: the login page shows the setup. */
    setup: !isDesktop && !user,
    setupGuard: setupGuard(rt.env),
    authenticated: Boolean(method),
    /** The account's name, for whoever is signed in (not on the desktop: no account there). */
    user: method && user && !isDesktop ? user.name : undefined,
  };
});

const credentials = z.object({ user: z.string().trim().min(1).max(100), password: z.string().min(1).max(500) });

/** The first start: creates the one account and signs this browser in. */
export const setup = createServerFn({ method: "POST" })
  .validator(credentials.extend({ token: z.string().max(500).optional(), code: z.string().max(100).optional() }))
  .handler(async ({ data }) => {
    const rt = runtime();
    setSession(await setupAccount(rt, data, from()));
    rt.log.info({ user: data.user }, "Account created");
    return { ok: true };
  });

export const login = createServerFn({ method: "POST" })
  .validator(credentials)
  .handler(async ({ data }) => {
    setSession(await signIn(runtime(), data, from()));
    return { ok: true };
  });

/** Desktop mode only: the window signs in with the token of this run (from its address). */
export const desktopLogin = createServerFn({ method: "POST" })
  .validator(z.object({ token: z.string().min(1).max(500) }))
  .handler(async ({ data }) => {
    setSession(await signInDesktop(runtime(), data.token, from()));
    return { ok: true };
  });

/** Ends this browser's session, on the server too. */
export const logout = createServerFn({ method: "POST" }).handler(async () => {
  signOut(runtime(), getRequest().headers);
  setResponseHeader("set-cookie", expiredSessionCookie(isHttps(getRequest())));
  return { ok: true };
});

/** Settings → Account: a new password; every other browser is signed out. */
export const changePassword = createServerFn({ method: "POST" })
  .middleware([authed])
  .validator(z.object({ current: z.string().min(1).max(500), next: z.string().max(500) }))
  .handler(async ({ data, context: { rt } }) => {
    await changeAccountPassword(rt, data, from());
    rt.log.info("Password changed, other sessions ended");
    return { ok: true };
  });
