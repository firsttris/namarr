import { expect, it } from "vitest";
import { createJob, failInterruptedJobs, getJob, type JobKind, openDatabase, setStep, updateJob } from "../src/index.ts";

const config = { mode: "media", action: "copy", conflictPolicy: "skip" } as const;

it("unterbrochene Jobs: gemerkt wird, was sie taten, auch über weitere Neustarts; eine Vorschau der Werkbank nicht", () => {
  const db = openDatabase(":memory:");
  const make = (kind: JobKind, status: "executing" | "matching" | "ready") => {
    const job = createJob(db, { sourcePaths: ["/dl"], config, kind });
    updateJob(db, job.id, { status });
    return job.id;
  };
  const [run, matching, , preview] = [
    make("manual", "executing"),
    make("watch", "matching"),
    make("watch", "ready"),
    make("manual", "matching"),
  ];
  const expected = [
    { id: run, status: "executing" },
    { id: matching, status: "matching" },
  ];
  expect(failInterruptedJobs(db)).toEqual(expected);
  expect(failInterruptedJobs(db)).toEqual(expected);
  expect(getJob(db, preview!)).toMatchObject({ status: "failed", config });
});

it("der angefangene Schritt wandert beim Start in seinen Job und nirgends sonst hin", () => {
  const db = openDatabase(":memory:");
  const [a, b] = [1, 2].map(() => createJob(db, { sourcePaths: ["/dl"], config, kind: "watch" }));
  updateJob(db, a!.id, { status: "executing" });
  const step = { jobId: a!.id, itemId: 7, action: "copy", from: "/dl/a", to: "/lib/a", size: 1, part: "/lib/.p" } as const;
  setStep(db, step);
  failInterruptedJobs(db);
  expect(getJob(db, a!.id)!.config.step).toEqual(step);
  // A later run of another job is not mixed up with it
  updateJob(db, b!.id, { status: "executing" });
  failInterruptedJobs(db);
  expect(getJob(db, b!.id)!.config.step).toBeUndefined();
});
