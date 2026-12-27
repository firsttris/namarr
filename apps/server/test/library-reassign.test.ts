import { getLibraryTitle, openDatabase, reassignLibraryTitle, setMovieDetails, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { expect, it } from "vitest";

it("nach dem Zuordnen zu einem anderen Film gelten Laufzeit und Reihe des alten nicht mehr", () => {
  const db = openDatabase(":memory:");
  const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "movie", title: "Falsch", rootFolder: "/m" });
  upsertLibraryFile(db, { titleId: title.id, path: "/m/a.mkv", size: 1 });
  setMovieDetails(db, title, { runtime: 200, collectionId: "9", tmdbId: "1" });
  reassignLibraryTitle(db, title.id, { provider: "tmdb", externalId: "2", title: "Richtig" });
  expect(getLibraryTitle(db, title.id)).toMatchObject({ runtime: null, collectionId: null, detailsRefreshedAt: null });
  // An answer for the old film that comes late
  setMovieDetails(db, title, { runtime: 200, collectionId: "9", tmdbId: "1" });
  expect(getLibraryTitle(db, title.id)).toMatchObject({ runtime: null, collectionId: null, tmdbId: null });
});
