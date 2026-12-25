/** parsed → matched → needs_review | ready → done | skipped | failed → undone */
export type ItemState = "parsed" | "matched" | "needs_review" | "ready" | "done" | "skipped" | "failed" | "undone";
