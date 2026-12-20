import { describe, expect, it } from "vitest";
import { type Live, liveUpdate } from "~/lib/events";
import { formatBytes, nextTransfer, transferStats } from "~/lib/transfer";
import type { NamarrEvent } from "~/server/events.server";
import { BYTES_INTERVAL_MS, byteReporter } from "~/server/transfer.server";

describe("byteReporter", () => {
  it("meldet höchstens alle 500 ms, erzwungene Meldungen immer", () => {
    const events: NamarrEvent[] = [];
    let now = 0;
    const report = byteReporter(
      (e) => events.push(e),
      7,
      1000,
      () => now,
    );
    report("a.mkv", 0, true);
    now = 100;
    report("a.mkv", 100);
    now = BYTES_INTERVAL_MS;
    report("a.mkv", 400);
    now = BYTES_INTERVAL_MS + 1;
    report("a.mkv", 1000, true);
    expect(events).toEqual([
      { type: "job.bytes", jobId: 7, file: "a.mkv", done: 0, total: 1000 },
      { type: "job.bytes", jobId: 7, file: "a.mkv", done: 400, total: 1000 },
      { type: "job.bytes", jobId: 7, file: "a.mkv", done: 1000, total: 1000 },
    ]);
  });

  it("meldet nie mehr als die Summe der Dateien", () => {
    const events: NamarrEvent[] = [];
    byteReporter((e) => events.push(e), 1, 10)("a.mkv", 12, true);
    expect(events[0]).toMatchObject({ done: 10, total: 10 });
  });
});

describe("transferStats", () => {
  const GB = 1024 ** 3;

  it("rechnet Rate und Restzeit ab dem ersten Ereignis der Ausführung", () => {
    // Von Hand: 4 GiB (4096 MiB) in 40,96 s sind 100 MiB/s; die übrigen 12 288 MiB brauchen 122,88 s, aufgerundet 123.
    let t = nextTransfer(undefined, { file: "film.mkv", done: 0, total: 16 * GB }, 0);
    t = nextTransfer(t, { file: "film.mkv", done: 4 * GB, total: 16 * GB }, 40_960);
    const s = transferStats(t);
    expect(s.fraction).toBe(0.25);
    expect(s.rate).toBe(100 * 1024 ** 2);
    expect(s.secondsLeft).toBe(123);
  });

  it("ohne eine Sekunde Daten weder Rate noch Restzeit", () => {
    const t = nextTransfer(undefined, { file: "a", done: 10, total: 100 }, 5_000);
    expect(transferStats(t)).toEqual({ fraction: 0.1, rate: null, secondsLeft: null });
  });

  it("eine neue Ausführung desselben Jobs beginnt die Messung neu", () => {
    const first = nextTransfer(undefined, { file: "a", done: 80, total: 100 }, 0);
    const again = nextTransfer(first, { file: "a", done: 0, total: 100 }, 60_000);
    expect(again.start).toEqual({ done: 0, at: 60_000 });
  });
});

describe("Review #72: neue Ausführung nach Abbruch bei 0", () => {
  it("die Rate zählt ab der neuen Ausführung, nicht ab dem abgebrochenen Start", () => {
    const MiB = 1024 ** 2;
    const total = 16 * 1024 * MiB;
    let live: Live = { connected: true, progress: {}, transfers: {} };
    // Start bei t=0, Abbruch nach 200 ms, bevor ein Byte gemeldet wurde.
    live = liveUpdate(live, { type: "job.bytes", jobId: 1, file: "film.mkv", done: 0, total }, 0);
    live = liveUpdate(live, { type: "job.progress", jobId: 1, status: "cancelled", done: 1, total: 1 }, 200);
    // Zehn Minuten später erneut: in 10,24 s 1024 MiB, also 100 MiB/s; Rest 15 360 MiB / 100 MiB/s = 153,6 s → 154.
    live = liveUpdate(live, { type: "job.progress", jobId: 1, status: "executing", done: 0, total: 1 }, 600_000);
    live = liveUpdate(live, { type: "job.bytes", jobId: 1, file: "film.mkv", done: 0, total }, 600_000);
    live = liveUpdate(live, { type: "job.bytes", jobId: 1, file: "film.mkv", done: 1024 * MiB, total }, 610_240);
    const s = transferStats(live.transfers[1]!);
    expect(s.rate).toBe(100 * MiB);
    expect(s.secondsLeft).toBe(154);
  });
});

describe("formatBytes", () => {
  it("zeigt Größen wie ein Dateimanager", () => {
    expect(formatBytes(18_006_447_304)).toBe("16,8 GB");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(150 * 1024 ** 2, "en-US")).toBe("150 MB");
    expect(formatBytes(0)).toBe("0 B");
  });
});
