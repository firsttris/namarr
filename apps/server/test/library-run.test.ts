import { describe, expect, it } from "vitest";
import { NO_RUN, type Run, seenRunning } from "../src/lib/library-run";

const tv = { jobId: 3, name: "tv" };
const movies = { jobId: 4, name: "movies" };

describe("Der Lauf von „Aktualisieren“", () => {
  const closed: Run = { jobs: [tv, movies], failed: [{ name: "x", error: "weg" }], open: false };

  it("behält alle Ordner, wenn einer seiner Jobs verspätet noch einmal als laufend gemeldet wird", () => {
    // A live event may arrive after the check is known to be over
    expect(seenRunning(closed, [movies])).toEqual({ ...closed, open: true });
  });

  it("beginnt neu, wenn ein anderer Job läuft", () => {
    const next = { jobId: 5, name: "movies" };
    expect(seenRunning(closed, [next])).toEqual({ jobs: [next], failed: [], open: true });
    expect(seenRunning(NO_RUN, [tv])).toEqual({ jobs: [tv], failed: [], open: true });
  });

  it("sammelt, solange er offen ist", () => {
    expect(seenRunning({ ...NO_RUN, jobs: [tv], open: true }, [movies]).jobs).toEqual([tv, movies]);
  });
});
