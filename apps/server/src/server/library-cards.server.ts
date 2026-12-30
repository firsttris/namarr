/**
 * What the views of the library show of a title beyond its line in the list: asked for the ones on screen, by ID, so
 * that the list itself stays small. Only what is stored; no source is asked.
 */
import { type Db, listLibraryTitlesByIds } from "@namarr/db";
import { albumDetail } from "./music-overview.server.ts";
import { heldRatings } from "./title-ratings.server.ts";

export type TitleCard = {
  plot: string | null;
  backdrop: string | null;
  /** IMDb's where held, else TMDB's. */
  rating?: { source: "imdb" | "tmdb"; value: number };
};

export function titleCards(db: Db, ids: number[]): Record<number, TitleCard> {
  return Object.fromEntries(
    listLibraryTitlesByIds(db, ids).map((t) => {
      const held = heldRatings(db, t);
      const rating = held.imdb
        ? { source: "imdb" as const, value: held.imdb.value }
        : held.tmdb
          ? { source: "tmdb" as const, value: held.tmdb.value }
          : undefined;
      return [t.id, { plot: t.overview, backdrop: t.backdrop, ...(rating ? { rating } : {}) }];
    }),
  );
}

export type AlbumCard = { songs: { number: number | null; title: string; length: number | null }[] };

/** As many as the opened card of an album has room for. */
const SONGS = 8;

export function albumCards(db: Db, ids: number[]): Record<number, AlbumCard> {
  return Object.fromEntries(
    ids.flatMap((id) => {
      const album = albumDetail(db, id);
      if (!album) return [];
      const songs = album.songList
        .filter((s) => s.state !== "missing")
        .slice(0, SONGS)
        .map(({ number, title, length }) => ({ number, title, length }));
      return [[id, { songs }]];
    }),
  );
}
