import type { JobItem } from "@namarr/db/types";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { catchUp } from "~/lib/events";
import { Refresher } from "~/lib/refresh";

const item = (id: number, state = "ready") => ({ id, state }) as unknown as JobItem;

describe("Live-Ereignisse", () => {
  let qc: QueryClient;
  let stop: (() => void)[];
  const rows = vi.fn(async (ids: number[]) => ids.map((id) => item(id, "done")));
  /** A query on screen that counts its requests. */
  const watch = async (queryKey: unknown[], answer: () => Promise<unknown>) => {
    const queryFn = vi.fn(answer);
    stop.push(new QueryObserver(qc, { queryKey, queryFn, staleTime: 5_000 }).subscribe(() => {}));
    await vi.advanceTimersByTimeAsync(0);
    queryFn.mockClear();
    return queryFn;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    rows.mockClear();
    qc = new QueryClient();
    stop = [];
  });
  afterEach(() => {
    for (const s of stop) s();
    qc.clear();
    vi.useRealTimers();
  });

  it("fragt bei 1000 Dateien in einer Sekunde nur ein paar Mal nach", async () => {
    const list = await watch(["items", 1], async () => [item(1), item(2), item(3)]);
    const job = await watch(["job", 1], async () => ({}));
    const refresher = new Refresher(qc, rows);
    for (let i = 0; i < 1000; i++) {
      refresher.apply({ type: "item.updated", jobId: 1, itemIds: [(i % 3) + 1] });
      refresher.apply({ type: "job.progress", jobId: 1, status: "executing", done: i, total: 1000 });
      await vi.advanceTimersByTimeAsync(1);
    }
    await vi.advanceTimersByTimeAsync(1000);
    expect(job.mock.calls.length).toBeLessThanOrEqual(3);
    expect(rows.mock.calls.length).toBeLessThanOrEqual(3);
    // Only the changed rows, never the whole list
    expect(list).not.toHaveBeenCalled();
    expect(qc.getQueryData<JobItem[]>(["items", 1])!.map((i) => i.state)).toEqual(["done", "done", "done"]);
  });

  it("bricht eine langsame Antwort nicht ab, sondern fragt danach noch einmal", async () => {
    const job = await watch(["job", 1], () => new Promise((r) => setTimeout(r, 2_000, {})));
    await vi.advanceTimersByTimeAsync(2_000);
    const refresher = new Refresher(qc, rows);
    const progress = () => refresher.apply({ type: "job.progress", jobId: 1, status: "executing", done: 1, total: 9 });
    progress();
    await vi.advanceTimersByTimeAsync(1_000);
    progress();
    await vi.advanceTimersByTimeAsync(1_400);
    expect(job).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(job).toHaveBeenCalledTimes(2);
  });

  it("lädt die ganze Liste, wenn sie gerade unterwegs ist oder die Zeilen nicht kommen", async () => {
    const list = await watch(["items", 1], () => new Promise((r) => setTimeout(r, 1_000, [item(1)])));
    const refresher = new Refresher(qc, rows);
    refresher.apply({ type: "item.updated", jobId: 1, itemIds: [1] });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(rows).not.toHaveBeenCalled();
    expect(list).toHaveBeenCalledTimes(1);

    rows.mockRejectedValueOnce(new Error("offline"));
    refresher.apply({ type: "item.updated", jobId: 1, itemIds: [1] });
    await vi.advanceTimersByTimeAsync(3_000);
    expect(list).toHaveBeenCalledTimes(2);
  });

  it("eine hängende Antwort hält die nächsten Ereignisse nicht für immer auf", async () => {
    await watch(["inbox"], () => new Promise(() => {}));
    const job = await watch(["job", 1], async () => ({}));
    const refresher = new Refresher(qc, rows);
    refresher.apply({ type: "inbox.added", itemIds: [1] });
    await vi.advanceTimersByTimeAsync(600);
    refresher.apply({ type: "job.progress", jobId: 1, status: "executing", done: 1, total: 9 });
    await vi.advanceTimersByTimeAsync(15_000);
    expect(job).toHaveBeenCalledTimes(1);
  });
});

it("Verbindung steht: eine erste Anfrage von vor der Verbindung gilt nicht als aktuell", async () => {
  const qc = new QueryClient();
  let state = "alt";
  const stop = new QueryObserver(qc, {
    queryKey: ["items", 1],
    queryFn: async () => {
      const read = state;
      await new Promise((r) => setTimeout(r, 50));
      return read;
    },
  }).subscribe(() => {});
  await new Promise((r) => setTimeout(r, 10));
  // Changed after the server read the list, before the stream was open: no event reaches this page
  state = "neu";
  catchUp(qc);
  await new Promise((r) => setTimeout(r, 200));
  expect(qc.getQueryData(["items", 1])).toBe("neu");
  stop();
});
