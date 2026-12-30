/** One request for all that is asked for at the same moment. */
import { describe, expect, it, vi } from "vitest";
import { batched } from "~/lib/batched";

describe("gesammeltes Nachfragen", () => {
  it("fragt einmal für alle, die zugleich kommen, und jede ID nur einmal", async () => {
    const fetch = vi.fn(async (ids: number[]) => Object.fromEntries(ids.filter((id) => id !== 3).map((id) => [id, `#${id}`])));
    const load = batched(fetch);
    expect(await Promise.all([load(1), load(2), load(1), load(3)])).toEqual(["#1", "#2", "#1", null]);
    expect(fetch.mock.calls).toEqual([[[1, 2, 3]]]);
  });

  it("teilt, was über die Grenze geht", async () => {
    const fetch = vi.fn(async (ids: number[]) => Object.fromEntries(ids.map((id) => [id, id])));
    const load = batched(fetch, 2);
    await Promise.all([1, 2, 3].map(load));
    expect(fetch.mock.calls).toEqual([[[1, 2]], [[3]]]);
  });

  it("gibt einen Fehler an alle weiter und fragt beim nächsten Mal neu", async () => {
    const fetch = vi.fn(async (_ids: number[]): Promise<Record<number, string>> => ({ 1: "da" }));
    fetch.mockRejectedValueOnce(new Error("weg"));
    const load = batched(fetch);
    await expect(load(1)).rejects.toThrow("weg");
    expect(await load(1)).toBe("da");
  });
});
