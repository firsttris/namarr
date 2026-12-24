import { type QueryClient, useQueryClient } from "@tanstack/react-query";
import { createContext, type ReactNode, useContext, useEffect, useState } from "react";
import { nextTransfer, type Transfer } from "./transfer";

export type LiveEvent =
  | { type: "job.progress"; jobId: number; status: string; done: number; total: number }
  | { type: "job.bytes"; jobId: number; file: string; done: number; total: number }
  | { type: "item.updated"; jobId: number; itemIds: number[] }
  | { type: "inbox.added"; itemIds: number[] }
  | { type: "watch.detected"; watchFolderId: number; path: string };

export type Live = {
  connected: boolean;
  progress: Record<number, { status: string; done: number; total: number }>;
  /** Bytes of a job that is moving or copying; only meaningful while it is executing. */
  transfers: Record<number, Transfer>;
};
const LiveContext = createContext<Live>({ connected: false, progress: {}, transfers: {} });

/** SSE events invalidate exactly the query caches they concern. */
export function applyEvent(qc: QueryClient, e: LiveEvent) {
  switch (e.type) {
    case "job.progress":
      qc.invalidateQueries({ queryKey: ["job", e.jobId] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      if (!["scanning", "matching", "executing"].includes(e.status)) qc.invalidateQueries({ queryKey: ["library"] });
      if (["ready", "done", "failed", "cancelled", "undone"].includes(e.status)) qc.invalidateQueries({ queryKey: ["items", e.jobId] });
      break;
    case "item.updated":
      qc.invalidateQueries({ queryKey: ["items", e.jobId] });
      qc.invalidateQueries({ queryKey: ["job", e.jobId] });
      break;
    case "inbox.added":
      qc.invalidateQueries({ queryKey: ["inbox"] });
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      qc.invalidateQueries({ queryKey: ["shell"] });
      break;
    case "watch.detected":
      qc.invalidateQueries({ queryKey: ["dashboard"] });
      break;
  }
}

/**
 * What happened while no stream was open (between rendering the page and connecting, or during a
 * lost connection) sent its events to nobody: refetch what events would have refreshed.
 */
export function catchUp(qc: QueryClient) {
  for (const key of ["dashboard", "inbox", "shell", "job", "items", "library"]) qc.invalidateQueries({ queryKey: [key] });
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
  return l;
}

export function LiveProvider({ children }: { children: ReactNode }) {
  const qc = useQueryClient();
  const [live, setLive] = useState<Live>({ connected: false, progress: {}, transfers: {} });

  useEffect(() => {
    const source = new EventSource("/api/events");
    const onEvent = (msg: MessageEvent<string>) => {
      const e = JSON.parse(msg.data) as LiveEvent;
      // Several per second during a copy: only the live state, no query is refetched.
      const at = Date.now();
      if (e.type === "job.bytes" || e.type === "job.progress") setLive((l) => liveUpdate(l, e, at));
      if (e.type === "job.bytes") return;
      applyEvent(qc, e);
    };
    for (const t of ["job.progress", "job.bytes", "item.updated", "inbox.added", "watch.detected"])
      source.addEventListener(t, onEvent as EventListener);
    source.onopen = () => {
      setLive((l) => ({ ...l, connected: true }));
      catchUp(qc);
    };
    source.onerror = () => setLive((l) => ({ ...l, connected: false }));
    return () => source.close();
  }, [qc]);

  return <LiveContext.Provider value={live}>{children}</LiveContext.Provider>;
}

export const useLive = () => useContext(LiveContext);
