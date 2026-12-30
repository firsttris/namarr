import { type Db, deleteOAuthGrants } from "@namarr/db";
import { createLoginThrottle } from "./auth.server.ts";

/** A consent request the user was shown and may decide once. */
export type PendingConsent = { query: string; owner: string; expiresAt: number };

export type OAuthState = {
  /** The end of the queue of everything that changes the OAuth tables. */
  tail: Promise<unknown>;
  pending: Map<string, PendingConsent>;
  registrations: ReturnType<typeof createLoginThrottle>;
  tokenRequests: ReturnType<typeof createLoginThrottle>;
};

// On the database, which `runtime()` shares: server.ts and the Start bundle each carry a copy of this module
const KEY = Symbol.for("namarr.oauth");

export function oauthState(db: Db): OAuthState {
  const holder = db as Db & { [KEY]?: OAuthState };
  holder[KEY] ??= {
    tail: Promise.resolve(),
    pending: new Map(),
    registrations: createLoginThrottle({ maxFailures: 10 }),
    tokenRequests: createLoginThrottle({ maxFailures: 60 }),
  };
  return holder[KEY];
}

/** One after the other: nothing that changes connections runs while another change is under way. */
export function inOAuthQueue<T>(db: Db, work: () => T | Promise<T>): Promise<T> {
  const state = oauthState(db);
  const run = state.tail.then(work);
  state.tail = run.catch(() => {});
  return run;
}

/** Ends every connection, every waiting code and every consent the user was asked for. */
export const endConnections = (db: Db): Promise<void> =>
  inOAuthQueue(db, () => {
    oauthState(db).pending.clear();
    deleteOAuthGrants(db);
  });
