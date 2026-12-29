/** Many films of different sizes, each too small for a slice of its own. Run with Bun, against a running server. */
import { openDatabase, upsertLibraryFile, upsertLibraryTitle } from "../../../packages/db/src/index.ts";

const db = openDatabase(process.argv[2]!);
for (let i = 1; i <= 300; i++) {
  const about = { provider: "tmdb" as const, externalId: `e2e-film-${i}`, kind: "movie" as const, rootFolder: "/e2e" };
  const { id } = upsertLibraryTitle(db, { ...about, title: `Sammlung ${i}` });
  // 100 each of about 12, 6 and 2 GB
  upsertLibraryFile(db, { titleId: id, path: `/e2e/${i}.mkv`, size: [12, 6, 2][i % 3]! * 1024 ** 3 + i });
}
