import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { createElement, type ReactElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { LangProvider } from "~/lib/i18n";
import { ConvertDialog } from "../src/components/ConvertDialog.tsx";
import { inPortions, merged, queueInPortions, waitsForTime } from "../src/lib/convert-many.ts";
import { getLocale, overwriteGetLocale } from "../src/paraglide/runtime.js";
import type { PreviewFile } from "../src/server/convert.server.ts";

/** The dialog for several files. It is opened from elsewhere ("Aufräumen", a season), so it is tested on its own. */

const before = getLocale;
beforeEach(() => overwriteGetLocale(() => "de"));
afterEach(() => overwriteGetLocale(before));

const MB = 1024 ** 2;
const LIST = ["convert-list", [1, 2, 3], "h265"];
const CHECKS = ["convert-preview", [1, 2, 3], "h265"];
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
/** The list from the library, and as many of the files as have been looked at. */
function given(files: PreviewFile[], checked = files.length) {
  const qc = client();
  qc.setQueryData(LIST, { files });
  qc.setQueryData(CHECKS, { pages: [{ files: files.slice(0, checked) }], pageParams: [0] });
  return qc;
}

function html(qc: QueryClient) {
  const dialog = createElement(ConvertDialog, { fileIds: [1, 2, 3], name: "Aussortiert", onClose: () => {} });
  const inGerman = createElement(LangProvider, { initial: "de" } as { initial: "de"; children: ReactElement }, dialog);
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: qc }, inGerman));
}

describe("Verkleinern, mehrere Dateien", () => {
  it("zählt Dateien ohne Schätzung nicht als „spart nichts“, sondern nennt sie", () => {
    const page = html(given([file(1, 1000, 300), file(2, 500, 200), file(3, 800)]));
    // Of the two with an estimate: 1500 MB become 500 MB
    expect(page).toContain("ca. 500 MB");
    expect(page).toContain("ca. 1.000 MB");
    expect(page).not.toContain("ca. 1,3 GB");
    expect(page).toContain("Ohne Schätzung: 1. Diese Dateien sind bei „Danach“ und „Du sparst“ nicht mitgerechnet.");
    expect(page).toContain("jetzt 2,2 GB");
    expect(page).toContain("Verkleinern (3)");
  });

  it("sagt „unbekannt“, wenn sich für keine etwas schätzen lässt", () => {
    const page = html(given([file(1, 1000), file(2, 500), file(3, 800)]));
    expect(page).not.toContain("ca. 0");
    expect(page).toContain("unbekannt");
  });

  it("sagt, dass der Platz erst mit dem Löschen des Originals frei wird", () => {
    expect(html(given([file(1, 1000, 300)]))).toContain("Frei wird der Platz erst, wenn du das Original löschst.");
  });

  it("zeigt eine gescheiterte Vorschau mit dem Weg, es noch einmal zu versuchen", async () => {
    const qc = client();
    await qc.prefetchQuery({ queryKey: LIST, queryFn: () => Promise.reject(new Error("Server weg")) });
    const page = html(qc);
    expect(page).toContain('role="alert"');
    expect(page).toContain("Server weg");
    expect(page).toContain("Erneut versuchen");
  });

  it("zeigt Liste und Knopf sofort und sagt, wie viele schon geprüft sind", () => {
    const page = html(given([file(1, 1000, 300), file(2, 500, 200), file(3, 800, 100)], 1));
    expect(page).toContain("Film 3.mkv");
    expect(page).toContain("1 von 3 geprüft. Die Summen ändern sich noch.");
    expect(page).toContain("Verkleinern (3)");
    expect(page).not.toContain('disabled=""');
  });

  it("zählt die Zeit auch für Dateien ohne Größenschätzung, und nennt, bei welchen sie fehlt", () => {
    const timed = { ...file(2, 500), seconds: 1200, choices: { "h265-balanced": { seconds: 1200 } } };
    const page = html(given([file(1, 1000, 300), timed, file(3, 800)]));
    // 10 minutes and 20 minutes
    expect(page).toContain("ca. 30 Min.");
    expect(page).toContain("Bei der Dauer fehlen: 1.");
  });

  it("zeigt die Zeit, die erst gemessen war, nachdem die Datei schon geprüft war", () => {
    const untimed = (id: number) => ({ ...file(id, 1000, 300), seconds: undefined, choices: { "h265-balanced": { size: 300 * MB } } });
    const qc = client();
    qc.setQueryData(CHECKS, { pages: [{ files: [untimed(1), untimed(2), untimed(3)] }], pageParams: [0] });
    qc.setQueryData(LIST, { files: [file(1, 1000, 300), file(2, 1000, 300), file(3, 1000, 300)] });
    expect(html(qc)).toContain("ca. 30 Min.");
  });

  it("fragt weiter, solange eine Datei eine Größe und noch keine Zeit hat, auch wenn nur die Prüfung sie kennt", () => {
    // The library has not read the file: only the look at it knows its size
    const listed = file(1, 1000);
    const checked = { ...file(1, 1000, 300), seconds: undefined, choices: { "h265-balanced": { size: 300 * MB } } };
    const choice = { format: "h265", quality: "balanced" } as const;
    expect(waitsForTime(merged([listed], [checked], choice))).toBe(true);
    // Once the list knows it too, with the time: nothing left to ask
    expect(waitsForTime(merged([file(1, 1000, 300)], [checked], choice))).toBe(false);
    expect(waitsForTime(merged([listed], [{ ...checked, blocked: true, skip: "x" }], choice))).toBe(false);
  });

  it("schickt mehr als 1000 Dateien in Teilen", () => {
    expect(
      inPortions(
        Array.from({ length: 2500 }, (_, i) => i),
        1000,
      ).map((p) => p.length),
    ).toEqual([1000, 1000, 500]);
  });

  it("lässt „x von y geprüft“ stehen, solange eine Portion gescheitert ist", async () => {
    const files = [file(1, 1000, 300), file(2, 500, 200), file(3, 800, 100)];
    const qc = given(files, 1);
    await qc.prefetchInfiniteQuery<never, Error>({
      queryKey: CHECKS,
      queryFn: () => Promise.reject(new Error("Server weg")),
      initialPageParam: 0,
      getNextPageParam: () => undefined,
    });
    const page = html(qc);
    expect(page).toContain("Server weg");
    expect(page).toContain("1 von 3 geprüft. Die Summen ändern sich noch.");
  });

  it("merkt sich beim Abbruch mitten im Einreihen, was schon drin ist, und reiht nichts zweimal ein", async () => {
    const calls: number[][] = [];
    let broken = true;
    const send = async (ids: number[]) => {
      if (broken && ids[0] === 3) throw new Error("Netz weg");
      calls.push(ids);
      return { queued: ids.length, skipped: [] };
    };
    const first = await queueInPortions([1, 2, 3, 4, 5], 2, send);
    expect(first).toMatchObject({ sent: [1, 2], queued: 2, error: "Netz weg" });
    broken = false;
    const rest = await queueInPortions(
      [1, 2, 3, 4, 5].filter((id) => !first.sent.includes(id)),
      2,
      send,
    );
    expect(rest).toMatchObject({ sent: [3, 4, 5], queued: 3, error: undefined });
    expect(calls.flat()).toEqual([1, 2, 3, 4, 5]);
  });

  it("sperrt eine übersprungene Datei nicht als schon eingereiht", async () => {
    const send = async (ids: number[]) => ({ queued: ids.length - 1, skipped: [{ fileId: 2, file: "F2.mkv", reason: "weg" }] });
    expect((await queueInPortions([1, 2, 3], 10, send)).sent).toEqual([1, 3]);
  });
});
