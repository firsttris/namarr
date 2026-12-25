import { describe, expect, it } from "vitest";
import { HISTORY_PAGE } from "~/lib/constants";
import { historyInput } from "~/lib/inputs";

describe("Verlauf: Mehr laden", () => {
  it("das gewünschte Limit kommt beim Server an, nicht nur die erste Seite", () => {
    expect(historyInput.parse({ limit: 2 * HISTORY_PAGE })).toEqual({ limit: 400 });
    expect(historyInput.parse({ search: "x" }).limit).toBeUndefined();
  });

  it("nimmt kein Limit unter 1 oder ohne Grenze an", () => {
    expect(historyInput.safeParse({ limit: 0 }).success).toBe(false);
    expect(historyInput.safeParse({ limit: 1.5 }).success).toBe(false);
    expect(historyInput.safeParse({ limit: 1_000_000 }).success).toBe(false);
  });
});
