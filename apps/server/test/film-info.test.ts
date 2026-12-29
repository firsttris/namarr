import type { MetadataProvider } from "@namarr/core";
import { type Db, openDatabase, upsertLibraryTitle } from "@namarr/db";
import { describe, expect, it } from "vitest";
import { FilmInfo } from "~/server/film-info.server";

const film = (db: Db, externalId: string) =>
  upsertLibraryTitle(db, { provider: "tmdb", externalId, kind: "movie", title: externalId, rootFolder: "/films" });

describe("Genres nachladen", () => {
  it("ein Titel, der im Moment ankommt, in dem der Lauf endet, wird gleich danach nachgesehen", async () => {
    const db = openDatabase(":memory:");
    film(db, "first");
    const asked: string[] = [];
    let late: Promise<void> | undefined;
    const info: FilmInfo = new FilmInfo({
      db,
      provider: () =>
        ({
          details: async (_: string, id: string) => {
            asked.push(id);
            return { details: { genres: ["Drama"] } };
          },
        }) as unknown as MetadataProvider,
      log: { warn: () => {} },
      // Called when the run has looked for the last time
      learned: () => {
        if (late) return;
        film(db, "second");
        late = info.fill();
      },
    });
    await info.fill();
    await late;
    expect(asked).toEqual(["first", "second"]);
  });
});
