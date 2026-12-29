import { describe, expect, it } from "vitest";
import { problemText, suggestions } from "~/lib/format-tokens";

describe("Vorschläge im Formatfeld", () => {
  it("für den Filmtitel wird der Name vorgeschlagen, nicht die Titel von Folge oder Musikstück", () => {
    for (const query of ["title", "Titel", "tit", "t"]) {
      expect(suggestions("movie", query)[0]).toBe("n");
      expect(suggestions("movie", query)).not.toContain("title");
      expect(suggestions("movie", query)).not.toContain("t");
    }
    expect(suggestions("series", "title")).not.toContain("title");
    expect(suggestions("series", "title")).toContain("t");
    expect(suggestions("album", "title")[0]).toBe("title");
    expect(suggestions("movie", "")).not.toContain("t");
  });

  it("ein vertippter Titel führt beim Film zum Namen, bei der Serie zum Titel der Folge", () => {
    const problem = { code: "unknownToken" as const, start: 0, end: 7, value: "titel", suggestion: "title" };
    expect(problemText(problem, "movie")).toContain("{n}");
    expect(problemText(problem, "series")).toContain("{t}");
    expect(problemText(problem, "album")).toContain("{title}");
  });
});
