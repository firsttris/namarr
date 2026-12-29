import type { FileMeta } from "@namarr/core";
import { previewRules, type Rule, type RuleEntry, RuleError } from "@namarr/core/rules";
import { useEffect, useMemo, useState } from "react";
import type { RuleAnswer, RuleJob } from "~/lib/rules.worker";

/** A file the new names are shown on. */
export type Sample = { path: string; mtime?: Date; birthtime?: Date; meta?: FileMeta };

/** The names after each step, what is wrong with one of them, or that the search did not end. */
export type Run = { names?: string[][]; error?: { message: string; ruleIndex: number }; slow?: boolean };

export type Runnable = { key: string; samples: Sample[]; steps: Rule[] };

/** A search that takes longer than this is given up. */
const PATIENCE_MS = 1500;

const toEntries = (samples: Sample[]): RuleEntry[] => samples.map((s) => ({ ...s, path: s.path.slice(s.path.lastIndexOf("/") + 1) }));

/** Only an own search pattern can run for ever; everything else is computed where it is shown. */
const searches = (steps: Rule[]) => steps.some((s) => s.enabled !== false && "regex" in s && s.regex);

function here(samples: Sample[], steps: Rule[]): Run {
  try {
    return { names: previewRules(toEntries(samples), steps) };
  } catch (error) {
    if (error instanceof RuleError) return { error };
    throw error;
  }
}

/** Runs the jobs in a worker, one after the other; one that does not end is stopped and the rest go on. */
function inWorker(jobs: RuleJob[], done: (key: string, run: Run) => void): () => void {
  let worker: Worker;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let rest = jobs;
  const stop = () => {
    clearTimeout(timer);
    worker.terminate();
  };
  const start = () => {
    worker = new Worker(new URL("../../lib/rules.worker.ts", import.meta.url), { type: "module" });
    const wait = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        const [hanging, ...others] = rest;
        worker.terminate();
        done(hanging!.key, { slow: true });
        rest = others;
        if (rest.length) start();
      }, PATIENCE_MS);
    };
    worker.onmessage = ({ data }: MessageEvent<RuleAnswer | { ready: true }>) => {
      if ("ready" in data) {
        worker.postMessage(rest);
        return wait();
      }
      rest = rest.filter((j) => j.key !== data.key);
      done(data.key, data);
      if (rest.length) wait();
      else stop();
    };
  };
  if (rest.length) start();
  return () => worker && stop();
}

/** What each job gives; a key without an entry is still being computed. `jobs` has to keep its identity. */
export function useRuleRuns(jobs: Runnable[]): Map<string, Run> {
  const direct = useMemo(() => new Map(jobs.filter((j) => !searches(j.steps)).map((j) => [j.key, here(j.samples, j.steps)])), [jobs]);
  const [found, setFound] = useState<{ jobs: Runnable[]; runs: Map<string, Run> }>();
  useEffect(() => {
    const runs = new Map<string, Run>();
    const own = jobs.filter((j) => searches(j.steps));
    return inWorker(
      own.map(({ key, samples, steps }) => ({ key, entries: toEntries(samples), steps })),
      (key, run) => {
        runs.set(key, run);
        setFound({ jobs, runs: new Map(runs) });
      },
    );
  }, [jobs]);
  return useMemo(() => new Map([...direct, ...(found?.jobs === jobs ? found.runs : [])]), [direct, found, jobs]);
}

/** Made-up files of the built-in rules' kinds, for the page under Formats when the library has none. */
export const EXAMPLES: Sample[] = [
  "IMG_4711.JPG",
  "IMG_4712.JPG",
  "scan_2024  (final).PDF",
  "Holiday in Crete - day 1.mp4",
  "Größe & Maß [draft].txt",
].map((path, i) => ({
  path: `/${path}`,
  mtime: new Date(2024, 6, 14, 18, 3, 22 + i),
  meta: {
    taken: new Date(2024, 6, 14, 18, 3, 22 + i),
    tags: {
      artist: "Artist",
      album_artist: "Artist",
      title: "Title",
      album: "Album",
      track: "3/12",
      disc: "1",
      date: "2024",
      genre: "Genre",
    },
  },
}));
