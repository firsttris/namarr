import { describe, expect, it } from "vitest";
import { clock, rough, sizeRange, timeRange } from "~/lib/sample";

describe("Probe: Zahlen auf der Seite", () => {
  it("nennt Größen als Spanne, nie auf die Kommastelle genau erfunden", () => {
    expect(sizeRange({ low: 11.2 * 1024 ** 3, high: 13.9 * 1024 ** 3 }, "de")).toBe("11–14 GB");
    expect(sizeRange({ low: 1.62 * 1024 ** 3, high: 2.04 * 1024 ** 3 }, "de")).toBe("1,6–2 GB");
    expect(sizeRange({ low: 800 * 1024 ** 2, high: 1.3 * 1024 ** 3 }, "en")).toBe("800 MB–1.3 GB");
    expect(sizeRange({ low: 700 * 1024 ** 2, high: 704 * 1024 ** 2 }, "de")).toBe("700 MB");
  });

  it("rundet Zeiten grob: Minuten, ab anderthalb Stunden Stunden", () => {
    expect(rough(20)).toEqual({ unit: "min", value: 1 });
    expect(rough(23 * 60)).toEqual({ unit: "min", value: 25 });
    expect(rough(6.4 * 3600)).toEqual({ unit: "h", value: 6 });
    expect(rough(1.7 * 3600)).toEqual({ unit: "h", value: 1.5 });
    expect(timeRange({ low: 6.4 * 3600, high: 8.6 * 3600 })).toEqual([
      { unit: "h", value: 6 },
      { unit: "h", value: 9 },
    ]);
  });

  it("zeigt, ab welcher Stelle des Films eine Szene ist", () => {
    expect(clock(75)).toBe("1:15");
    expect(clock(3675.4)).toBe("1:01:15");
  });
});
