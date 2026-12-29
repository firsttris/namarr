import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addDays, periodBounds, periodSearch, pickDay } from "~/lib/period";

const zone = process.env.TZ;
beforeAll(() => {
  process.env.TZ = "Europe/Berlin";
});
afterAll(() => {
  process.env.TZ = zone;
});

describe("Zeitraum im Verlauf", () => {
  it("erster Tag: seitdem; zweiter: bis dahin; derselbe zweimal: nur dieser; davor: neu", () => {
    const first = pickDay({}, "2026-12-28");
    expect(first).toEqual({ from: "2026-12-28" });
    expect(pickDay(first, "2026-12-30")).toEqual({ from: "2026-12-28", to: "2026-12-30", hour: undefined });
    expect(pickDay(first, "2026-12-28")).toMatchObject({ from: "2026-12-28", to: "2026-12-28" });
    expect(pickDay(first, "2026-12-26")).toEqual({ from: "2026-12-26" });
    expect(pickDay({ from: "2026-12-26", to: "2026-12-28" }, "2026-12-29")).toEqual({ from: "2026-12-29" });
  });

  it("Tage sind die des Browsers, auch über die Zeitumstellung", () => {
    // 29.03.2026: the clock jumps, the day has 23 hours
    expect(periodBounds({ from: "2026-03-29", to: "2026-03-29" })).toEqual({
      from: "2026-03-28T23:00:00.000Z",
      to: "2026-03-29T22:00:00.000Z",
    });
    expect(periodBounds({ from: "2026-10-25", to: "2026-10-25" })).toEqual({
      from: "2026-10-24T22:00:00.000Z",
      to: "2026-10-25T23:00:00.000Z",
    });
    expect(periodBounds({ from: "2026-12-28", hour: 8 })).toEqual({ from: "2026-12-28T07:00:00.000Z", to: undefined });
    expect(addDays("2026-03-28", 1)).toBe("2026-03-29");
  });

  it("die letzten 7 Tage zählen heute mit", () => {
    expect(periodBounds({ range: "7d" }, new Date("2026-12-29T10:00:00Z"))).toEqual({ from: "2026-12-22T23:00:00.000Z" });
  });

  it("nimmt aus der Adresse nur, was ein Tag ist", () => {
    expect(periodSearch({ from: "2026-02-30" })).toEqual({ range: undefined });
    expect(periodSearch({ from: "2026-12-28", to: "2026-12-01", hour: 99 })).toEqual({
      from: "2026-12-28",
      to: undefined,
      hour: undefined,
    });
    expect(periodSearch({ range: "7d" })).toEqual({ range: "7d" });
  });
});
