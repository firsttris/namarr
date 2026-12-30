import {
  addOAuthClient,
  type Db,
  getSettings,
  type OAuthGrantRow,
  oauthClient,
  oauthCodeForRefresh,
  oauthGrant,
  removeOAuthClient,
  revokeOAuthGrant,
  saveOAuthGrant,
  unusedOAuthClients,
} from "@namarr/db";
import type { OAuthGrant, OAuthStore, OAuthTransaction } from "@speicherstadt/mcp/oauth";
import { inOAuthQueue } from "./oauth-state.server.ts";

function grantOf(row: OAuthGrantRow): OAuthGrant {
  const { codeHash, clientId, subject, resource, scopes, redirectUri, challenge, codeExpiresAt } = row;
  const tokens =
    row.accessHash === null
      ? undefined
      : { accessHash: row.accessHash, accessExpiresAt: row.accessExpiresAt!, refreshHash: row.refreshHash, expiresAt: row.expiresAt! };
  return { codeHash, clientId, subject, resource, scopes, redirectUri, challenge, codeExpiresAt, ...(tokens ? { tokens } : {}) };
}

/**
 * The storage contract of @speicherstadt/mcp/oauth on bun:sqlite. A SQL transaction cannot be held open across
 * `await` on the one connection (other work of namarr would run inside it), so: one operation at a time, and its
 * writes are collected and applied together in one transaction when it returns (nothing when it throws). Every
 * operation reads before it writes; a read after a write would not see it, so it throws.
 */
export function oauthStore(db: Db, notify: (reason: string) => void = () => {}): OAuthStore {
  return (work) =>
    inOAuthQueue(db, async () => {
      const writes: (() => void)[] = [];
      const revoked: string[] = [];
      const read = <T>(value: () => T): T => {
        if (writes.length) throw new Error("OAuth store: read after write");
        return value();
      };
      const tx: OAuthTransaction = {
        client: async (id) => read(() => oauthClient(db, id)),
        addClient: async (client) => {
          writes.push(() => addOAuthClient(db, client));
        },
        unusedClients: async () => read(() => unusedOAuthClients(db)),
        removeClient: async (id) => {
          writes.push(() => removeOAuthClient(db, id));
        },
        grant: async (codeHash) =>
          read(() => {
            const row = getSettings(db).connectors ? oauthGrant(db, codeHash) : undefined;
            return row && row.revokedReason === null ? grantOf(row) : undefined;
          }),
        saveGrant: async ({ tokens, ...grant }) => {
          writes.push(() => saveOAuthGrant(db, { ...grant, ...tokens }));
        },
        codeForRefresh: async (hash) => read(() => oauthCodeForRefresh(db, hash)),
        revoke: async (codeHash, reason) => {
          writes.push(() => revokeOAuthGrant(db, codeHash, reason));
          revoked.push(reason);
        },
      };
      const result = await work(tx);
      db.transaction(() => {
        for (const write of writes) write();
      });
      for (const reason of revoked) notify(reason);
      return result;
    });
}
