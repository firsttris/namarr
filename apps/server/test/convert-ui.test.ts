import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LangProvider } from "~/lib/i18n";
import { ConvertDialog } from "../src/components/ConvertDialog.tsx";
import { getLocale, overwriteGetLocale } from "../src/paraglide/runtime.js";
import type { PreviewFile } from "../src/server/convert.server.ts";

/** The dialog for several files. It is opened from elsewhere ("Aufräumen", a season), so it is tested on its own. */

const before = getLocale;
beforeEach(() => overwriteGetLocale(() => "de"));
afterEach(() => overwriteGetLocale(before));

const MB = 1024 ** 2;
const KEY = ["convert-preview", [1, 2, 3], "h265", "balanced"];
const file = (fileId: number, size: number, estimate?: number): PreviewFile => ({
  fileId,
  file: `Film ${fileId}.mkv`,
  size: size * MB,
  estimate: estimate === undefined ? undefined : estimate * MB,
  seconds: estimate === undefined ? undefined : 600,
  choices: estimate === undefined ? {} : { "h265-balanced": { size: estimate * MB, seconds: 600 } },
  hardlinked: false,
});

const client = () => new QueryClient({ defaultOptions: { queries: { retry: false, retryOnMount: false } } });

function html(qc: QueryClient) {
  const dialog = createElement(ConvertDialog, { fileIds: [1, 2, 3], name: "Aussortiert", onClose: () => {} });
  const inGerman = createElement(LangProvider, { initial: "de" } as { initial: "de"; children: ReactElement }, dialog);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, inGerman));
}

describe("Verkleinern, mehrere Dateien", () => {
  it("zählt Dateien ohne Schätzung nicht als „spart nichts“, sondern nennt sie", () => {
    const qc = client();
    qc.setQueryData(KEY, { files: [file(1, 1000, 300), file(2, 500, 200), file(3, 800)] });
    const page = html(qc);
    // Of the two with an estimate: 1500 MB become 500 MB
    expect(page).toContain("ca. 500 MB");
    expect(page).toContain("ca. 1.000 MB");
    expect(page).not.toContain("ca. 1,3 GB");
    expect(page).toContain("Ohne Schätzung: 1. Diese Dateien sind bei „Danach“ und „Du sparst“ nicht mitgerechnet.");
    expect(page).toContain("jetzt 2,2 GB");
    expect(page).toContain("Verkleinern (3)");
  });

  it("sagt „unbekannt“, wenn sich für keine etwas schätzen lässt", () => {
    const qc = client();
    qc.setQueryData(KEY, { files: [file(1, 1000), file(2, 500), file(3, 800)] });
    const page = html(qc);
    expect(page).not.toContain("ca. 0");
    expect(page).toContain("unbekannt");
  });

  it("sagt, dass der Platz erst mit dem Löschen des Originals frei wird", () => {
    const qc = client();
    qc.setQueryData(KEY, { files: [file(1, 1000, 300)] });
    expect(html(qc)).toContain("Frei wird der Platz erst, wenn du das Original löschst.");
  });

  it("zeigt eine gescheiterte Vorschau mit dem Weg, es noch einmal zu versuchen", async () => {
    const qc = client();
    await qc.prefetchQuery({ queryKey: KEY, queryFn: () => Promise.reject(new Error("Server weg")) });
    const page = html(qc);
    expect(page).toContain('role="alert"');
    expect(page).toContain("Server weg");
    expect(page).toContain("Erneut versuchen");
  });
});
