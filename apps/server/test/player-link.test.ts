import * as fs from "node:fs/promises";
import * as os from "node:os";
import * as path from "node:path";
import { openDatabase, setSettings, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiTokenOwner, newApiToken } from "~/server/auth.server";
import { readEnv } from "~/server/env.server";
import { PlayLinks } from "~/server/play-links.server";

/** A server function as its handler alone: who is signed in is what `headers` says. */
let headers = new Headers();
vi.mock("@tanstack/react-start", () => {
  const chain = { middleware: () => chain, validator: () => chain, server: () => chain, handler: (run: unknown) => run };
  return { createServerFn: () => chain, createMiddleware: () => chain };
});
vi.mock("@tanstack/react-start/server", () => ({ getRequest: () => ({ headers }), setResponseHeader: () => {} }));

const { playerLinkFn } = await import("~/functions/playback.functions");
type Handler = (input: { data: { fileId: number }; context: { rt: unknown } }) => Promise<{ path: string }>;

let dir = "";
beforeEach(async () => {
  dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), "namarr-player-")));
});
afterEach(async () => {
  await fs.rm(dir, { recursive: true, force: true });
});

describe("Link für einen externen Player", () => {
  it("endet mit dem Token, das ihn über die Serverfunktion verlangt hat", async () => {
    const db = openDatabase(":memory:");
    setSettings(db, { folders: [{ path: dir, name: "movies", kind: "folder" }] });
    const rt = { db, env: readEnv({}), links: new PlayLinks() };
    const video = path.join(dir, "Film.mkv");
    await fs.writeFile(video, "0123456789");
    const title = upsertLibraryTitle(db, { provider: "tmdb", externalId: "1", kind: "movie", title: "Film", rootFolder: dir });
    const file = upsertLibraryFile(db, { titleId: title.id, path: video, size: 10 });
    const token = newApiToken(db, "script", "all");
    headers = new Headers({ authorization: `Bearer ${token.token}` });

    const link = await (playerLinkFn as unknown as Handler)({ data: { fileId: file.id }, context: { rt } });
    const ask = () => rt.links.serve(new Request(`http://nas:8420${link.path}`), () => file, [dir]);
    expect((await ask()).status).toBe(200);
    // What removing the token in the settings does
    rt.links.revokeSession(apiTokenOwner(token.id));
    expect((await ask()).status).toBe(404);
  });
});
