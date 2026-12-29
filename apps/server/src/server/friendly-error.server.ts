import * as path from "node:path";
import { msg } from "@namarr/core/i18n";

/**
 * The system's words for why a file did not go, where they leave the user guessing: a full disk and a file that is
 * gone. `roots`: the folders of the settings, to name the one that is full.
 */
export function friendlyError(error: string, file: { from: string; to: string }, roots: string[]): string {
  if (/ENOSPC|EDQUOT/.test(error)) {
    const root = roots.filter((r) => file.to.startsWith(`${r}/`)).sort((a, b) => b.length - a.length)[0];
    return msg("jobs_error_diskFull", { folder: root ?? path.dirname(file.to) });
  }
  // Only the source: a folder missing on the way to the target is another matter
  if (/ENOENT/.test(error) && error.includes(`'${file.from}'`)) return msg("jobs_error_sourceGone", { file: path.basename(file.from) });
  return error;
}
