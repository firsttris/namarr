import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it, vi } from "vitest";

type Search = Record<string, string>;
let search: Search = {},
  data: object;
vi.mock("@tanstack/react-router", async (original) => ({
  ...(await original<object>()),
  createFileRoute: () => (opts: object) => ({ options: opts, fullPath: "/library", useSearch: () => search, useLoaderData: () => data }),
  Link: ({ to, params, search, children }: { to: string; params?: object; search?: object; children: string }) =>
    createElement("a", { href: `${to} ${JSON.stringify({ ...params, ...search })}` }, children),
  useNavigate: () => () => {},
}));
vi.mock("~/functions/check.functions", () => ({
  getLibrary() {},
  getBackups() {},
  checkLibrary() {},
  deleteBackupsFn() {},
  getLibraryReport() {},
  keepBackups() {},
}));
vi.mock("~/functions/collection.functions", () => ({
  getLibraryOverview() {},
  getQuasarrDownloadsFn() {},
  removeQuasarrDownloadFn() {},
  retryQuasarrDownloadFn() {},
}));

import { Route } from "../src/routes/library.tsx";

const t = (id: number, title: string, ignored: boolean, codec: string) => ({
  id,
  title,
  ignored,
  kind: "movie",
  poster: null,
  year: 2000,
  fileCount: 1,
  haveEpisodes: 0,
  totalEpisodes: 0,
  missingCount: 0,
  upcomingCount: 0,
  duplicateCount: 0,
  wrongNameCount: 0,
  health: {
    inspected: 1,
    bytes: 5,
    duplicateBytes: 0,
    audio: [],
    subtitles: [],
    resolutions: [],
    formats: [{ codec, files: 1, bytes: 5 }],
    savings: [],
    damaged: 0,
  },
});
const render = (s: Search) => {
  search = s;
  data = {
    check: { folders: [] },
    overview: {
      titles: [t(1, "AlterFilm", true, "XviD"), t(2, "Neuer", false, "H.264")],
      inspection: { running: false, available: true, done: 0, total: 0 },
      language: "de",
      upcoming: [],
      filmSeries: [],
      albums: [],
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
it("zeigt hinter einem Format auch den ignorierten Titel, den der Speicher mitzählt", () => {
  expect(render({ tab: "overview", format: "H.264" })).toContain("Neuer");
  expect(render({ tab: "overview", format: "XviD" })).toContain("AlterFilm");
});
