/**
 * "Alle n rückgängig machen" in the history: the list of operations is fixed when the question is asked, so that
 * what arrives or changes before the answer is not taken along. It is kept in the runtime, not in the browser.
 */
import { randomUUID } from "node:crypto";
import { msg } from "@namarr/core/i18n";
import { type ActionFilter, undoableActions } from "@namarr/db";
import type { Runtime } from "./runtime.server.ts";

/** Questions left open are forgotten, the oldest first. */
const KEPT = 20;

export function prepareUndo(rt: Runtime, filter: ActionFilter): { key: string; n: number } {
  const ids = undoableActions(rt.db, filter);
  const key = randomUUID();
  rt.preparedUndos.set(key, ids);
  for (const old of [...rt.preparedUndos.keys()].slice(0, -KEPT)) rt.preparedUndos.delete(old);
  return { key, n: ids.length };
}

/** Takes back the list of that question, newest first and with the usual checks. An answer holds once. */
export function runPreparedUndo(rt: Runtime, key: string) {
  const operationIds = rt.preparedUndos.get(key);
  if (!operationIds) throw new Error(msg("history_error_expired"));
  rt.preparedUndos.delete(key);
  return rt.jobs.undo({ operationIds, only: true });
}
