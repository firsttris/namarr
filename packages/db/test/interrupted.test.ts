import { expect, it } from "vitest";
import { createJob, failInterruptedJobs, insertItems, openDatabase, updateJob } from "../src/index.ts";

it("unterbrochene Jobs: offene Dateien samt Untertitel eines laufenden Jobs, sonst nichts", () => {
  const db = openDatabase(":memory:");
  const config = { mode: "media", action: "copy", conflictPolicy: "skip" } as never;
  const make = (status: "executing" | "ready", n: string) => {
    const job = createJob(db, { sourcePaths: ["/dl"], config });
    insertItems(db, [
      {
        jobId: job.id,
        sourcePath: `/dl/${n}.mkv`,
        targetPath: `/lib/${n}.mkv`,
        state: "ready",
        companions: [{ from: `/dl/${n}.srt`, to: `/lib/${n}.srt` }],
      },
      { jobId: job.id, sourcePath: `/dl/${n}-done.mkv`, targetPath: `/lib/${n}-done.mkv`, state: "done", companions: [] },
      { jobId: job.id, sourcePath: `/dl/${n}-x.mkv`, targetPath: null, state: "ready", companions: [] },
    ] as never);
    updateJob(db, job.id, { status });
  };
  make("executing", "a");
  make("ready", "b");
  expect(failInterruptedJobs(db)).toEqual([
    {
      id: 1,
      status: "executing",
      copies: [
        { from: "/dl/a.mkv", to: "/lib/a.mkv" },
        { from: "/dl/a.srt", to: "/lib/a.srt" },
      ],
    },
  ]);
});
