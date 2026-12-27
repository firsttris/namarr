import {
  getLibraryTitle,
  insertOperation,
  listLibraryFiles,
  listOperationsForPaths,
  openDatabase,
  reassignLibraryTitle,
  setTitleArtwork,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "@namarr/db";
import { describe, expect, it } from "vitest";

describe("Detailseiten-Verwaltung (Artwork, Neu-Zuordnung, Titel-Historie)", () => {
  it("speichert eigenes Poster und Backdrop am Bibliothekstitel", () => {
    const db = openDatabase(":memory:");
    const title = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "603",
      kind: "movie",
      title: "Matrix",
      year: 1999,
      rootFolder: "/movies",
    });

    const updated = setTitleArtwork(db, title.id, {
      poster: "https://image.tmdb.org/t/p/w185/custom-poster.jpg",
      backdrop: "https://image.tmdb.org/t/p/w1280/custom-backdrop.jpg",
    });
    expect(updated?.poster).toBe("https://image.tmdb.org/t/p/w185/custom-poster.jpg");
    expect(updated?.backdrop).toBe("https://image.tmdb.org/t/p/w1280/custom-backdrop.jpg");
  });

  it("ordnet einen falsch erkannten Titel neu zu und führt doppelte Titel sauber zusammen", () => {
    const db = openDatabase(":memory:");
    const wrong = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "9999",
      kind: "movie",
      title: "Wrong Match",
      year: 2020,
      rootFolder: "/movies",
    });
    upsertLibraryFile(db, {
      titleId: wrong.id,
      path: "/movies/Matrix (1999)/Matrix.mkv",
      size: 2_000_000,
    });

    // Reassign to a fresh external ID
    const reassigned = reassignLibraryTitle(db, wrong.id, {
      provider: "tmdb",
      externalId: "603",
      title: "The Matrix",
      year: 1999,
      imdbId: "tt0133093",
      tmdbId: "603",
    });
    expect(reassigned?.id).toBe(wrong.id);
    expect(reassigned?.title).toBe("The Matrix");
    expect(reassigned?.imdbId).toBe("tt0133093");

    // Reassigning another title onto an already-existing external ID merges files and removes the duplicate title
    const second = upsertLibraryTitle(db, {
      provider: "tmdb",
      externalId: "8888",
      kind: "movie",
      title: "Another Wrong Match",
      year: 1999,
      rootFolder: "/movies",
    });
    upsertLibraryFile(db, {
      titleId: second.id,
      path: "/movies/Matrix (1999)/Matrix-4K.mkv",
      size: 8_000_000,
    });

    const merged = reassignLibraryTitle(db, second.id, {
      provider: "tmdb",
      externalId: "603",
      title: "The Matrix",
      year: 1999,
      imdbId: "tt0133093",
      tmdbId: "603",
    });
    expect(merged?.id).toBe(wrong.id);
    expect(getLibraryTitle(db, second.id)).toBeUndefined();
    expect(listLibraryFiles(db, wrong.id)).toHaveLength(2);
  });

  it("findet nur Operationen, die zu den Dateien dieses Titels gehören", () => {
    const db = openDatabase(":memory:");
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "move",
      fromPath: "/downloads/matrix.mkv",
      toPath: "/movies/Matrix (1999)/Matrix.mkv",
      size: 1000,
      inode: 1,
      mtime: 1,
      backupPath: null,
      createdDirs: [],
    });
    insertOperation(db, {
      jobId: null,
      jobItemId: null,
      action: "move",
      fromPath: "/downloads/other.mkv",
      toPath: "/movies/Other (2020)/Other.mkv",
      size: 1000,
      inode: 2,
      mtime: 2,
      backupPath: null,
      createdDirs: [],
    });

    const ops = listOperationsForPaths(db, ["/movies/Matrix (1999)/Matrix.mkv"]);
    expect(ops).toHaveLength(1);
    expect(ops[0]?.fromPath).toBe("/downloads/matrix.mkv");
  });
});
