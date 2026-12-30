import { describe, expect, it } from "vitest";
import { bestTrailer, youtubeWatchUrl } from "../src/trailer.ts";

describe("Trailer", () => {
  it.each([
    "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://youtube.com/watch?v=dQw4w9WgXcQ&t=10",
    "https://m.youtube.com/watch?list=abc&v=dQw4w9WgXcQ",
    "https://youtu.be/dQw4w9WgXcQ?si=xyz",
  ])("%s wird zum Link auf das Video", (link) => {
    expect(youtubeWatchUrl(link)).toBe("https://www.youtube.com/watch?v=dQw4w9WgXcQ");
  });

  it.each([
    "http://www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com.example.com/watch?v=dQw4w9WgXcQ",
    "https://example.com/watch?v=dQw4w9WgXcQ",
    "https://user@www.youtube.com/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com:8443/watch?v=dQw4w9WgXcQ",
    "https://www.youtube.com/embed/dQw4w9WgXcQ",
    "https://www.youtube.com/watch?v=short",
    "https://youtu.be/dQw4w9WgXcQ/more",
    "javascript:alert(1)",
    "www.youtube.com/watch?v=dQw4w9WgXcQ",
    "",
  ])("„%s“ wird nicht weitergegeben", (link) => {
    expect(youtubeWatchUrl(link)).toBeUndefined();
  });

  it("erst die Sprache, dann offiziell, dann Trailer vor Teaser", () => {
    const t = (url: string, language: string, official = false, teaser = false) => ({ url, language, official, teaser });
    const best = (...list: ReturnType<typeof t>[]) => bestTrailer(list, "de", "en")?.url;
    expect(best(t("en", "en", true), t("de", "de", false, true))).toBe("de");
    expect(best(t("fr", "fr", true), t("en", "en", false, true))).toBe("en");
    expect(best(t("fr", "fr"))).toBe("fr");
    expect(best(t("trailer", "de"), t("official", "de", true, true))).toBe("official");
    expect(best(t("teaser", "de", true, true), t("trailer", "de", true))).toBe("trailer");
    expect(best()).toBeUndefined();
  });
});
