import { describe, expect, it } from "vitest";
import { diffChars } from "../src/lib/format";

const marked = (segs: { text: string; changed: boolean }[]) => segs.map((s) => (s.changed ? `[${s.text}]` : s.text)).join("");

describe("diffChars", () => {
  it("marks case, separators and extension changes that diffWords cannot see", () => {
    const d = diffChars("scan_1.PDF", "Scan 1.pdf");
    expect(marked(d.old)).toBe("[s]can[_]1.[PDF]");
    expect(marked(d.new)).toBe("[S]can[ ]1.[pdf]");
  });

  it("shows a removed double space", () => {
    const d = diffChars("Rechnung  Mai.pdf", "Rechnung Mai.pdf");
    expect(marked(d.old)).toMatch(/^Rechnung(\[ \] | \[ \])Mai\.pdf$/);
    expect(marked(d.new)).toBe("Rechnung Mai.pdf");
  });

  it("rebuilds both names from their segments", () => {
    const d = diffChars("IMG_20240412.JPG", "2024-04-12 Urlaub.jpg");
    expect(d.old.map((s) => s.text).join("")).toBe("IMG_20240412.JPG");
    expect(d.new.map((s) => s.text).join("")).toBe("2024-04-12 Urlaub.jpg");
  });

  it("leaves an unchanged name unmarked", () => {
    expect(diffChars("a b.txt", "a b.txt")).toEqual({
      old: [{ text: "a b.txt", changed: false }],
      new: [{ text: "a b.txt", changed: false }],
    });
  });
});
