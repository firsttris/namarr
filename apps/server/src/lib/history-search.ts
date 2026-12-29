/** The address of the history: the view, its filters and how far down the list was loaded. */
import { HISTORY_MAX, HISTORY_PAGE, HISTORY_SEARCH_MAX } from "./constants";
import { type Period, periodBounds, periodSearch } from "./period";
import { type Search, searchEnum, searchNumber, searchString } from "./search";

export type HistorySearch = Period & {
  view?: "jobs";
  q?: string;
  state?: "done" | "failed" | "review" | "undone";
  /** Jobs: the kind. */
  type?: "download" | "watch" | "workbench" | "check";
  /** Actions: the kind. */
  action?: string;
  /** Loaded rows, so that coming back finds the place in the list again. */
  n?: number;
};

const view = searchEnum(["jobs"]);
const state = searchEnum(["done", "failed", "review", "undone"]);
const type = searchEnum(["download", "watch", "workbench", "check"]);

export function historySearch(s: Search): HistorySearch {
  const n = searchNumber(s.n);
  return {
    view: view(s.view),
    q: searchString(s.q)?.slice(0, HISTORY_SEARCH_MAX) || undefined,
    state: state(s.state),
    type: type(s.type),
    // Longer than any action there is: not one
    action: searchString(s.action)?.match(/^[\w-]{1,40}$/)?.[0],
    n: n && Number.isInteger(n) && n > HISTORY_PAGE ? Math.min(n, HISTORY_MAX) : undefined,
    ...periodSearch(s),
  };
}

export const isFiltered = (s: HistorySearch) => Boolean(s.q || s.range || s.from || s.state || (s.view === "jobs" ? s.type : s.action));

/** What the server is asked for the actions; a state of the other view means none. */
export const actionQuery = (s: HistorySearch) => ({
  ...periodBounds(s),
  state: s.state === "done" || s.state === "undone" ? s.state : undefined,
  action: s.action,
  search: s.q,
});

export const jobQuery = (s: HistorySearch) => ({
  ...periodBounds(s),
  state: s.state === "undone" ? undefined : s.state,
  type: s.type,
  search: s.q,
});
