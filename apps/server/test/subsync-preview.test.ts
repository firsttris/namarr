import { RATIOS, type Shift } from "@namarr/core";
import { describe, expect, it, vi } from "vitest";
import { Route } from "~/routes/api/subsync.$titleId.$rowId";
import { parsePosition } from "~/server/transcode.server";

const asked = vi.hoisted(() => [] as { shift: unknown; from: number }[]);
vi.mock("~/server/auth.server", () => ({ isAuthenticated: () => true }));
vi.mock("~/server/runtime.server", () => ({
  runtime: () => ({
    subsync: {
      preview: (_title: number, _row: number, shift: unknown, from: number) => {
        asked.push({ shift, from });
        return "WEBVTT\n";
      },
    },
  }),
}));

const get = (shift: Shift, from: number): Response => {
  const handlers = (Route.options as unknown as { server: { handlers: { GET: (o: object) => Response } } }).server.handlers;
  // The address as `SubtitleCheck` builds it
  const request = new Request(`http://x/api/subsync/1/1?offset=${shift.offsetMs}&scale=${shift.scale}&from=${from}`);
  return handlers.GET({ request, params: { titleId: "1", rowId: "1" } });
};

describe("Zeilen für den Player", () => {
  it.each(RATIOS)("kommen auch bei anderer Bildrate (%d)", (scale) => {
    expect(get({ offsetMs: -2400, scale }, 0).status).toBe(200);
  });

  it("kommen auch nach einem Sprung an eine krumme Stelle", () => {
    // As ffmpeg answers for a Matroska and an MP4 file
    for (const [base, pts] of [
      ["1/1000", 199_980],
      ["1/90000", 8_996_988],
    ] as const) {
      // biome-ignore format: short
      const from = parsePosition(`#tb 0: ${base}\n0, ${pts}, ${pts}, 1, 100, 0x0\n`)!;
      expect(get({ offsetMs: 1000, scale: 1 }, from).status).toBe(200);
    }
  });
});
