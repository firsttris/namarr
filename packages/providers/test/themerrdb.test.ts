import { describe, expect, it, vi } from "vitest";
import { themerrTheme } from "../src/themerrdb.ts";

const answering = (status: number, body: unknown = {}) => vi.fn(async (_url: string) => new Response(JSON.stringify(body), { status }));
const entry = (youtube_theme_url: unknown) => ({ id: 603, title: "The Matrix", youtube_theme_url });

describe("ThemerrDB", () => {
  it("fragt Film und Serie nach der TMDB-ID und gibt den YouTube-Link zurück", async () => {
    const fetcher = answering(200, entry("https://youtu.be/abcdefghijk"));
    expect(await themerrTheme("movie", "603", fetcher)).toBe("https://www.youtube.com/watch?v=abcdefghijk");
    await themerrTheme("series", "95396", fetcher);
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "https://themerr.lizardbyte.dev/ThemerrDB/movies/themoviedb/603.json",
      "https://themerr.lizardbyte.dev/ThemerrDB/tv_shows/themoviedb/95396.json",
    ]);
  });

  it("kein Eintrag und kein brauchbarer Link sind kein Fehler", async () => {
    expect(await themerrTheme("movie", "1", answering(404))).toBeUndefined();
    expect(await themerrTheme("movie", "1", answering(200, null))).toBeUndefined();
    for (const bad of ["https://evil.example/watch?v=abcdefghijk", "https://www.youtube.com/watch?v=--exec", "file:///etc/passwd", 7])
      expect(await themerrTheme("movie", "603", answering(200, entry(bad))), String(bad)).toBeUndefined();
  });

  it("fragt mit etwas, das keine ID ist, gar nicht, und meldet, wenn die Datenbank nicht antwortet", async () => {
    const fetcher = answering(503);
    expect(await themerrTheme("movie", "../x", fetcher)).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
    await expect(themerrTheme("movie", "603", fetcher)).rejects.toThrow("503");
  });
});
