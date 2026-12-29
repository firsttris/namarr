import { type Choice, choiceKey } from "@namarr/core/convert/options";
import { msg } from "@namarr/core/i18n";
import type { PreviewFile } from "~/server/convert.server";

/**
 * The dialog for several files hears of each one twice: at once from the library (`listed`), and later from a look at
 * the file itself. This puts the two together for the chosen format and quality.
 */

/** From here on the new file is hardly smaller, and the old one would stay. */
export const WORTH_SHARE = 0.9;

export function merged(listed: PreviewFile[], checked: PreviewFile[], choice: Choice): PreviewFile[] {
  const looked = new Map(checked.map((f) => [f.fileId, f]));
  return listed.map((known) => {
    // The list knows best what is queued; the look at the file, everything else
    const file = known.queued ? known : (looked.get(known.fileId) ?? known);
    const keys = new Set([...Object.keys(known.choices), ...Object.keys(file.choices)]);
    const choices = Object.fromEntries(
      [...keys].map((key) => [
        key,
        {
          size: file.choices[key]?.size ?? known.choices[key]?.size,
          // The list is asked again while the speed is measured: its time is the newer one
          seconds: known.choices[key]?.seconds ?? file.choices[key]?.seconds,
        },
      ]),
    );
    const { size: estimate, seconds } = choices[choiceKey(choice)] ?? {};
    const small = estimate !== undefined && estimate >= file.size * WORTH_SHARE;
    const skip = file.blocked || file.queued ? file.skip : small ? msg("convert_skip_small") : undefined;
    return { ...file, choices, estimate, seconds, skip };
  });
}

/** A file whose size is known and whose time is not yet: this machine's speed is still being measured. */
export const waitsForTime = (files: PreviewFile[]) => files.some((f) => !f.skip && f.estimate !== undefined && f.seconds === undefined);

export const inPortions = <T>(all: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(all.length / size) }, (_, i) => all.slice(i * size, (i + 1) * size));

type Queued = { queued: number; skipped: { fileId: number; file: string; reason: string }[] };

/**
 * Queues in portions. Where one fails, what got through before is told (`sent`), so that going on leaves it out and
 * nothing is queued a second time.
 */
export async function queueInPortions(ids: number[], size: number, send: (portion: number[]) => Promise<Queued>) {
  const done = { sent: [] as number[], queued: 0, skipped: [] as Queued["skipped"], error: undefined as string | undefined };
  for (const portion of inPortions(ids, size)) {
    try {
      const answer = await send(portion);
      // A skipped file is not in the queue: it can be started again, and the list says so where it is queued
      const skipped = new Set(answer.skipped.map((f) => f.fileId));
      done.sent.push(...portion.filter((id) => !skipped.has(id)));
      done.queued += answer.queued;
      done.skipped.push(...answer.skipped);
    } catch (e) {
      done.error = (e as Error).message;
      break;
    }
  }
  return done;
}
