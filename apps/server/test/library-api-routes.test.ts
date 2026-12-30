import { type Db, openDatabase, setFileMedia, setSettings, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { apiTokenOwner, newApiToken } from "~/server/auth.server";
import { readEnv } from "~/server/env.server";
import { PlayLinks } from "~/server/play-links.server";

let rt: { db: Db; env: ReturnType<typeof readEnv>; links: PlayLinks; subtitles: { fetchNow: ReturnType<typeof vi.fn> } };
vi.mock("~/server/runtime.server", () => ({ runtime: () => rt }));

const { deleteApiToken, listProgress } = await import("@namarr/db");
const { Route: progress } = await import("~/routes/api/library.files.$fileId.progress");
const { Route: subtitles } = await import("~/routes/api/library.files.$fileId.subtitles");
type Handler = (input: { request: Request; params: { fileId: string } }) => Promise<Response>;
const handler = (route: unknown, method: string) =>
  (route as { options: { server: { handlers: Record<string, Handler> } } }).options.server.handlers[method]!;

let fileId = 0;
beforeEach(() => {
  const db = openDatabase(":memory:");
  setSettings(db, { folders: [{ path: "/m", name: "movies", kind: "folder" }] });
  const fetchNow = vi.fn(async () => ({ ok: true, path: null }));
  rt = { db, env: readEnv({}), links: new PlayLinks(), subtitles: { fetchNow } };
  const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "movie", title: "Film", rootFolder: "/m" });
  const file = upsertLibraryFile(db, { titleId: title.id, path: "/m/Film.mkv", size: 1 });
  setFileMedia(db, file, { size: 1, mtime: 1, duration: 100, audio: [], subtitles: [] }, []);
  fileId = file.id;
});

/** A request whose body arrives only after the token was removed in the settings. */
async function removedMeanwhile(route: unknown, method: string, body: unknown): Promise<Response> {
  const token = newApiToken(rt.db, "tv", "library");
  let send = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      send = () => {
        controller.enqueue(new TextEncoder().encode(JSON.stringify(body)));
        controller.close();
      };
    },
  });
  const request = new Request(`http://nas:8420/api/library/files/${fileId}/x`, {
    method,
    headers: { authorization: `Bearer ${token.token}` },
    body: stream,
  });
  const answer = handler(route, method)({ request, params: { fileId: String(fileId) } });
  deleteApiToken(rt.db, token.id);
  rt.links.revokeSession(apiTokenOwner(token.id));
  send();
  return answer;
}

describe("Bibliotheks-API: Token entfernt, während die Anfrage noch ankommt", () => {
  it("holt keinen Untertitel mehr", async () => {
    expect((await removedMeanwhile(subtitles, "POST", { language: "en" })).status).toBe(401);
    expect(rt.subtitles.fetchNow).not.toHaveBeenCalled();
  });

  it("merkt keinen Fortschritt mehr", async () => {
    expect((await removedMeanwhile(progress, "PUT", { watched: true })).status).toBe(401);
    expect(listProgress(rt.db)).toEqual([]);
  });
});
