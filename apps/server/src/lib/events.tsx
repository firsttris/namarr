import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { getJobItemRows } from "~/functions/jobs.functions";
import { Refresher, ROWS_MAX, refetch } from "./refresh";
import { nextTransfer, type Transfer } from "./transfer";

export type LiveEvent =
  | { type: "job.progress"; jobId: number; status: string; done: number; total: number }
  | { type: "job.bytes"; jobId: number; file: string; done: number; total: number }
  | { type: "item.updated"; jobId: number; itemIds: number[] }
  | { type: "inbox.added"; itemIds: number[] }
  | { type: "watch.detected"; watchFolderId: number; path: string }
  | { type: "quasarr.updated" }
  | { type: "tracks.progress" }
  | { type: "convert.progress" }
  | { type: "subsync.progress" }
  | { type: "checksums.progress" }
  | { type: "library.updated" };

export type Live = {
  connected: boolean;
  progress: Record<number, { status: string; done: number; total: number }>;
  /** Bytes of a job that is moving or copying; only meaningful while it is executing. */
  transfers: Record<number, Transfer>;
};
const LiveContext = createContext<Live>({ connected: false, progress: {}, transfers: {} });

/**
 * What happened while no stream was open (between rendering the page and connecting, or during a
 * lost connection) sent its events to nobody: refetch what events would have refreshed.
 */
export async function catchUp(qc: QueryClient): Promise<void> {
  await Promise.all(
    [
      "dashboard",
      "inbox",
      "shell",
      "job",
      "jobs",
      "quasarr",
      "items",
      "library",
      "cleanup",
      "tracks",
      "convert",
      "checksums",
      "subsync",
    ].map((key) => refetch(qc, { queryKey: [key] })),
  );
}

/** The live state after an event: progress per job and the bytes of a running copy. */
export function liveUpdate(l: Live, e: LiveEvent, at: number): Live {
  if (e.type === "job.bytes") return { ...l, transfers: { ...l.transfers, [e.jobId]: nextTransfer(l.transfers[e.jobId], e, at) } };
  if (e.type === "job.progress") {
    const progress = { ...l.progress, [e.jobId]: { status: e.status, done: e.done, total: e.total } };
    if (e.status === "executing" || !(e.jobId in l.transfers)) return { ...l, progress };
    // The execution is over: the next one measures from its own start, not from this one's.
    const { [e.jobId]: _ended, ...transfers } = l.transfers;
    return { ...l, progress, transfers };
  }
  if (e.type === "item.updated") {
    // Files changed after the job had ended, as an undo does without a status of its own: the refetched one counts
    const { [e.jobId]: last, ...progress } = l.progress;
    if (last && !["scanning", "matching", "previewing", "executing"].includes(last.status)) return { ...l, progress };
  }
  return l;
}

const refreshers = new WeakMap<QueryClient, Refresher>();
/** The one refresher of a page: live events and own changes share a round of requests. */
export function refresherOf(qc: QueryClient): Refresher {
  let r = refreshers.get(qc);
  if (!r) {
    r = new Refresher(qc, (itemIds) => getJobItemRows({ data: { itemIds: itemIds.slice(0, ROWS_MAX) } }));
    refreshers.set(qc, r);
  }
  return r;
}

/** A big job sends thousands of events within seconds; drawing the page for each would freeze the tab. */
const DRAW_EVERY = 100;

export function LiveProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [live, setLive] = useState<Live>({ connected: false, progress: {}, transfers: {} });

  useEffect(() => {
    const source = new EventSource("/api/events");
    const refresher = refresherOf(qc);
    let now: Live = { connected: false, progress: {}, transfers: {} };
    let timer: ReturnType<typeof setTimeout> | undefined;
    const draw = () => {
      clearTimeout(timer);
      timer = undefined;
      setLive(now);
    };
    const onEvent = (msg: MessageEvent<string>) => {
      const e = JSON.parse(msg.data) as LiveEvent;
      // Several per second during a copy: only the live state, no query is refetched.
      const next = liveUpdate(now, e, Date.now());
      if (next !== now) {
        now = next;
        timer ??= setTimeout(draw, DRAW_EVERY);
      }
      if (e.type === "job.bytes") return;
      refresher.apply(e);
    };
    for (const t of [
      "job.progress",
      "job.bytes",
      "item.updated",
      "inbox.added",
      "quasarr.updated",
      "watch.detected",
      "tracks.progress",
      "convert.progress",
      "subsync.progress",
      "library.updated",
      "checksums.progress",
    ])
      source.addEventListener(t, onEvent as EventListener);
    source.onopen = () => {
      // From nothing: what ended a job may have been sent while the stream was closed; the refetched status counts
      now = { connected: true, progress: {}, transfers: {} };
      draw();
      void catchUp(qc);
    };
    source.onerror = () => {
      now = { ...now, connected: false };
      draw();
    };
    return () => {
      clearTimeout(timer);
      source.close();
      refresher.stop();
    };
  }, [qc]);

  return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>;
}

export const useLive = () => useContext(LiveContext);
