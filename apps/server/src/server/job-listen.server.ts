import { AUTO_THRESHOLD, type HeardAnswer, type Listen, packedIn } from "@namarr/core";
import { msg } from "@namarr/core/i18n";
import { getSettings, type Job } from "@namarr/db";
import type { AcoustIdErrorCode } from "@namarr/providers";
import type { JobServiceDeps } from "./job-common.server.ts";

// What a music file sounds like: its fingerprint (fpcalc), looked up at AcoustID.

/** As many as one job looks up at OpenSubtitles: someone waits for the preview. */
const MAX_LOOKUPS = 100;

/** Undefined without the keys: then nothing changes. After a refusal the rest of the job is told the same without asking. */
export function listener(
  deps: Pick<JobServiceDeps, "db" | "log" | "acoustId">,
  job: Pick<Job, "id" | "config">,
  files: ReadonlyMap<string, string>,
  signal: AbortSignal,
): Listen | undefined {
  const { acoustidApiKey, acoustidUserKey } = getSettings(deps.db);
  if (!acoustidApiKey || !acoustidUserKey) return undefined;
  const source = deps.acoustId?.({ apiKey: acoustidApiKey, userKey: acoustidUserKey, signal });
  if (!source) return undefined;
  /** Nobody is asked any more: AcoustID refused, or there is no fpcalc. */
  let over: { answer: HeardAnswer } | undefined;
  let lookups = 0;

  const ask = async (file: string): Promise<HeardAnswer> => {
    // fpcalc cannot look into an archive
    if (packedIn(file) || signal.aborted) return undefined;
    if (over) return over.answer;
    if (++lookups > MAX_LOOKUPS) {
      deps.log.info({ jobId: job.id, files: MAX_LOOKUPS }, "No more files of this job are looked up at AcoustID");
      over = { answer: { problem: msg("providers_acoustid_enough", { count: MAX_LOOKUPS }) } };
      return over.answer;
    }
    try {
      const found = await source.identify(file);
      if (!found) over = { answer: undefined };
      return found;
    } catch (err) {
      if (signal.aborted) return undefined;
      const { code, message } = err as { code?: AcoustIdErrorCode; message: string };
      const answer = { problem: code ? message : msg("providers_acoustid_answer") };
      if (code === "fingerprint") {
        deps.log.info({ err, jobId: job.id, file }, "No fingerprint of a file");
        return answer;
      }
      // Several files ask at once: said only once
      if (!over) deps.log.error({ err, jobId: job.id }, "AcoustID did not say what a file is");
      over = { answer };
      return answer;
    }
  };
  const answers = new Map<string, Promise<HeardAnswer>>();
  return {
    auto: job.config.autoThreshold ?? AUTO_THRESHOLD,
    file: (key) => {
      const known = answers.get(key) ?? ask(files.get(key)!);
      answers.set(key, known);
      return known;
    },
  };
}
