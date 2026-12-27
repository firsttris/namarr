/** A series with known air days for the calendar: the demo catalog names none. Run with Bun, against a running server. */
import { openDatabase, syncLibraryEpisodes, upsertLibraryTitle } from "../../../packages/db/src/index.ts";

const db = openDatabase(process.argv[2]!);
const series = upsertLibraryTitle(db, {
  provider: "tmdb",
  externalId: "e2e-calendar",
  kind: "series",
  title: "Leuchtfeuer",
  rootFolder: "/e2e",
});
syncLibraryEpisodes(db, series.id, [
  { season: 1, episode: 1, title: "Ankunft", airDate: "2090-05-03" },
  { season: 1, episode: 2, title: "Nebel", airDate: "2090-05-03" },
  { season: 1, episode: 3, title: "Flut", airDate: "2090-05-10" },
]);
