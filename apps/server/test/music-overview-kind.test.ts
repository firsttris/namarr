import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";
import * as m from "~/paraglide/messages";

type Search = Record<string, string>;
let search: Search = {},
  data: object;
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  createFileRoute: () => (opts: object) => ({ options: opts, fullPath: "/library", useSearch: () => search, useLoaderData: () => data }),
  Link: ({ children }: { children: string }) => createElement("a", null, children),
  useNavigate: () => () => {},
}));
vi.mock("~/functions/check.functions", () => ({ getLibrary() {}, checkLibrary() {} }));
vi.mock("~/functions/collection.functions", () => ({ getLibraryOverview() {} }));
vi.mock("~/functions/music.functions", () => ({ renameAlbumsFn() {} }));

import { filteredSearch } from "~/lib/library-health";
import { Route } from "../src/routes/library.tsx";

const album = {
  id: 1,
  title: "Nur Musik",
  artist: "Band",
  year: 2000,
  songs: 3,
  total: 4,
  missing: 1,
  duplicates: 0,
  wrongNames: 0,
  tagsMissing: 0,
  damaged: 0,
  cover: false,
  formats: ["flac"],
  ignored: false,
  added: 1,
  rootFolder: "/music",
  titles: "",
  version: "a",
};

const render = (address: Record<string, unknown>) => {
  search = filteredSearch(address) as Search;
  data = {
    check: { folders: [] },
    overview: {
      titles: [],
      inspection: { running: false, available: true, done: 0, total: 0 },
      language: "de",
      upcoming: [],
      filmSeries: [],
      albums: [album],
      quasarrConfigured: false,
    },
  };
  return renderToStaticMarkup(
    createElement(
      QueryClientProvider,
      { client: new QueryClient() },
      createElement((Route as unknown as { options: { component: () => null } }).options.component),
    ),
  );
};

describe("Mediathek mit Musik, aber ohne Film und Serie", () => {
  it("beginnt mit den Alben", () => {
    expect(render({})).toContain("Nur Musik");
  });

  it("zeigt nach einem Klick auf „Alle“ weiter den leeren Zustand", () => {
    const html = render({ show: "all" });
    expect(html).not.toContain("Nur Musik");
  });
});

describe("Hinweis für fehlende Lieder", () => {
  it("sagt bei einem „fehlt“ und bei mehreren „fehlen“", () => {
    expect(m.library_albumMissing({ n: 1, count: 1 }, { locale: "de" })).toBe("1 fehlt");
    expect(m.library_albumMissing({ n: 3, count: 3 }, { locale: "de" })).toBe("3 fehlen");
    expect(m.library_albumMissing({ n: 1, count: 1 }, { locale: "en" })).toBe("1 missing");
    expect(m.library_albumMissing({ n: 3, count: 3 }, { locale: "en" })).toBe("3 missing");
  });
});
