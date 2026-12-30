/** A library with every kind: many films, series, a series of films with a gap and an album. Run with Bun. */
import {
  insertAlbum,
  openDatabase,
  saveCollection,
  setMovieDetails,
  setSettings,
  upsertLibraryFile,
  upsertLibraryTitle,
} from "../../../packages/db/src/index.ts";

const [database, root] = process.argv.slice(2) as [string, string];
const db = openDatabase(database);
const movies = `${root}/movies`;
const tv = `${root}/tv`;
const music = `${root}/music`;
setSettings(db, {
  folders: [
    { path: movies, name: "Filme", kind: "movies" },
    { path: tv, name: "Serien", kind: "series" },
    { path: music, name: "Musik", kind: "music" },
  ],
});

const add = (kind: "movie" | "series", externalId: string, title: string) => {
  const rootFolder = kind === "movie" ? movies : tv;
  const row = upsertLibraryTitle(db, { provider: "tmdb", externalId, kind, title, year: 2021, rootFolder });
  upsertLibraryFile(db, { titleId: row.id, path: `${rootFolder}/${externalId}.mkv`, size: 1 });
  return row;
};
// Numbers as long as those of a large library: they are what makes the row wide
for (let i = 1; i <= 1200; i++) add("movie", `film-${i}`, `Film ${i}`);
for (let i = 1; i <= 120; i++) add("series", `serie-${i}`, `Serie ${i}`);
const first = add("movie", "438631", "Dune");
setMovieDetails(db, first, { runtime: 155, collectionId: "c1", tmdbId: "438631" });
saveCollection(db, {
  id: "c1",
  name: "Dune Filmreihe",
  parts: [
    { id: "438631", title: "Dune", year: 2021, releaseDate: "2021-09-15" },
    { id: "693134", title: "Dune: Part Two", year: 2024, releaseDate: "2024-02-27" },
  ],
});
insertAlbum(db, { key: "a", rootFolder: music, title: "Album", artist: "Band", songs: 1 });
