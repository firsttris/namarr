import type { JobItem } from "@namarr/db/types";
import type { QueryClient, QueryKey } from "@tanstack/react-query";
import type { LiveEvent } from "./events";

/** A running job sends events for every file: they are collected this long, then fetched together. */
const WAIT = 500;
/** More changed files than this: the whole list is fetched instead of single rows. */
export const ROWS_MAX = 500;
/** An answer that does not come (a dead connection) must not hold up the next round for good. */
const GIVE_UP = 10_000;

/**
 * Turns live events into refetches: exactly the queries they concern, at most one round at a time, and of
 * a job's file list only the rows that changed.
 */
export class Refresher {
  private keys = new Map<string, QueryKey>();
  private rows = new Map<number, Set<number>>();
  private timer?: ReturnType<typeof setTimeout>;
  private running?: Promise<void>;

  constructor(
    private readonly qc: QueryClient,
    private readonly fetchRows: (itemIds: number[]) => Promise<JobItem[]>,
    private readonly wait = WAIT,
  ) {}

  apply(e: LiveEvent) {
    switch (e.type) {
      case "job.progress":
        this.add(["job", e.jobId], ["dashboard"], ["jobs"]);
        if (!["scanning", "matching", "previewing", "executing"].includes(e.status)) this.add(["library"]);
        if (["ready", "done", "failed", "cancelled", "undone"].includes(e.status)) this.add(["items", e.jobId]);
        break;
      case "item.updated":
        this.add(["job", e.jobId]);
        this.rows.set(e.jobId, new Set([...(this.rows.get(e.jobId) ?? []), ...e.itemIds]));
        break;
      case "inbox.added":
        this.add(["inbox"], ["dashboard"], ["shell"], ["jobs"], ["quasarr", "downloads"]);
        break;
      case "quasarr.updated":
        this.add(["quasarr", "downloads"], ["inbox"], ["dashboard"], ["shell"]);
        break;
      case "watch.detected":
        this.add(["dashboard"]);
        break;
      case "tracks.progress":
        this.add(["tracks"]);
        break;
      case "convert.progress":
        this.add(["convert"]);
        break;
      case "subsync.progress":
        this.add(["subsync"]);
        break;
      case "checksums.progress":
        this.add(["checksums"]);
        break;
      case "library.updated":
        this.add(["library"], ["cleanup"]);
        break;
      default:
        return;
    }
    this.schedule();
  }

  /** After an own change: these queries right away, together with what is waiting. */
  async now(...keys: QueryKey[]): Promise<void> {
    this.add(...keys);
    await this.flush();
  }

  stop() {
    clearTimeout(this.timer);
    this.timer = undefined;
    this.keys.clear();
    this.rows.clear();
  }

  private add(...keys: QueryKey[]) {
    for (const key of keys) this.keys.set(JSON.stringify(key), key);
  }

  private schedule() {
    if (this.timer === undefined && !this.running) this.timer = setTimeout(() => void this.flush(), this.wait);
  }

  private async flush(): Promise<void> {
    // A second round next to the first would cancel its requests and start them anew
    while (this.running) await this.running;
    clearTimeout(this.timer);
    this.timer = undefined;
    const { keys, rows } = this;
    if (!keys.size && !rows.size) return;
    this.keys = new Map();
    this.rows = new Map();
    const work = Promise.all([
      ...[...keys.values()].map((queryKey) => refetch(this.qc, { queryKey })),
      ...[...rows].filter(([jobId]) => !keys.has(JSON.stringify(["items", jobId]))).map(([jobId, ids]) => this.patch(jobId, [...ids])),
    ]);
    let timer: ReturnType<typeof setTimeout> | undefined;
    const late = new Promise((resolve) => {
      timer = setTimeout(resolve, GIVE_UP);
    });
    this.running = Promise.race([work, late]).then(() => {
      clearTimeout(timer);
      this.running = undefined;
      if (this.keys.size || this.rows.size) this.schedule();
    });
    await this.running;
  }

  private async patch(jobId: number, itemIds: number[]): Promise<void> {
    const queryKey = ["items", jobId];
    // Lists filtered by state: whether a file still belongs there only the server knows
    const filtered = this.qc.invalidateQueries({ queryKey, predicate: (q) => q.queryKey.length > 2 });
    const query = this.qc.getQueryCache().find({ queryKey, exact: true });
    // A list on its way may be older than the change
    const whole = !query?.state.data || !query.isActive() || query.state.fetchStatus !== "idle" || itemIds.length > ROWS_MAX;
    const fresh = whole ? undefined : await this.fetchRows(itemIds).catch(() => undefined);
    if (fresh) patchItems(this.qc, jobId, fresh);
    else await refetch(this.qc, { queryKey, exact: true });
    await filtered;
  }
}

/** Asks anew, also where a first request is under way: invalidating leaves that one, though it may be from before the change. */
export async function refetch(qc: QueryClient, filters: { queryKey: QueryKey; exact?: boolean }): Promise<void> {
  await qc.cancelQueries({ ...filters, predicate: (q) => q.state.data === undefined });
  await qc.invalidateQueries(filters);
}

/** Puts changed files into the list the workbench holds. */
export function patchItems(qc: QueryClient, jobId: number, changed: JobItem[]) {
  const byId = new Map(changed.map((i) => [i.id, i]));
  qc.setQueryData<JobItem[]>(["items", jobId], (list) => list?.map((i) => byId.get(i.id) ?? i));
}
