/**
 * Desktop mode: namarr runs on the computer of whoever uses it, so a video of the library opens in the
 * system's player directly. Never on a server, and never for a request that was forwarded here.
 */
import * as fs from "node:fs/promises";
import * as path from "node:path";
import { resolveInRoots, VIDEO_EXTENSIONS } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import { allowedRoots, type Db, getLibraryFileById, getSettings } from "@namarr/db";
import { PEER_HEADER } from "./auth.server.ts";
import { desktop } from "./desktop.server.ts";
import { openFile } from "./window.server.ts";

const fromThisComputer = (headers: Headers) =>
  headers.get(PEER_HEADER) === "127.0.0.1" && !headers.has("x-forwarded-for") && !headers.has("forwarded");

export async function openLocally({ db }: { db: Db }, fileId: number, headers: Headers, open = openFile): Promise<void> {
  if (!desktop() || !fromThisComputer(headers)) throw new Error(msg("player_error_notLocal"));
  const row = getLibraryFileById(db, fileId);
  // The real file decides: a system opens a program as readily as a video
  const real = row && (await resolveInRoots(row.path, allowedRoots(getSettings(db))).catch(() => undefined));
  if (!real || !VIDEO_EXTENSIONS.includes(path.extname(real).slice(1).toLowerCase()) || !(await isFile(real))) {
    throw new Error(msg("player_error_noFile"));
  }
  if (!(await open(real))) throw new Error(msg("player_error_noProgram"));
}

const isFile = (file: string) =>
  fs.stat(file).then(
    (s) => s.isFile(),
    () => false,
  );
