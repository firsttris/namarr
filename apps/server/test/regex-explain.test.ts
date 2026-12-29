import { describe, expect, it } from "vitest";
import { explainPattern } from "~/lib/regex-explain";

describe("Regeln: ein Suchmuster in Worten", () => {
  it("nennt jeden Teil, mit seiner Wiederholung", () => {
    expect(explainPattern("^IMG_(\\d+)$").map((p) => [p.raw, p.kind, p.repeat ?? "", p.value ?? ""])).toEqual([
      ["^", "start", "", ""],
      ["IMG_", "text", "", "IMG_"],
      ["(", "open", "", "1"],
      ["\\d+", "digit", "+", ""],
      [")", "close", "", ""],
      ["$", "end", "", ""],
    ]);
  });

  it("eine Wiederholung gilt für das letzte Zeichen eines Textes", () => {
    expect(explainPattern("ab?").map((p) => [p.raw, p.repeat ?? ""])).toEqual([
      ["a", ""],
      ["b?", "?"],
    ]);
  });

  it("Klassen, Zeichen mit Backslash, oder, Gruppe ohne Merken; ein halbes Muster wirft nicht", () => {
    expect(explainPattern("[a-z]*\\.|(?:x){2}").map((p) => p.kind)).toEqual(["class", "text", "or", "group", "text", "close", "times"]);
    expect(() => explainPattern("([")).not.toThrow();
  });
});
