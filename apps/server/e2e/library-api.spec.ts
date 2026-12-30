import { type ChildProcess, spawn } from "node:child_process";
import * as fs from "node:fs";
import * as path from "node:path";
import { openDatabase, setSettings, upsertLibraryFile, upsertLibraryTitle } from "@namarr/db";
import { expect, test } from "@playwright/test";

const root = path.resolve("e2e/.tmp/library-api");
const movies = path.join(root, "movies");
const base = "http://127.0.0.1:8493";
let proc: ChildProcess, film: number, file: number;
test.use({ storageState: { cookies: [], origins: [] }, baseURL: base });

test.beforeAll(async () => {
  fs.rmSync(root, { recursive: true, force: true });
  fs.mkdirSync(movies, { recursive: true });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
  const video = path.join(movies, "Dune (2021).mkv");
  fs.writeFileSync(video, "0123456789");
  fs.writeFileSync(path.join(movies, "Dune (2021).de.srt"), "Hallo");
  const db = openDatabase(path.join(root, "config", "namarr.sqlite"));
  setSettings(db, { folders: [{ path: movies, name: "movies", kind: "movies", default: true }] } as never);
  film = upsertLibraryTitle(db, { provider: "tmdb", externalId: "438631", kind: "movie", title: "Dune", rootFolder: movies }).id;
  file = upsertLibraryFile(db, { titleId: film, path: video, size: 10 }).id;
  db.$client.close();
  proc = spawn("bun", ["run", "server.ts"], {
    env: {
      ...process.env,
      NAMARR_PORT: "8493",
      NAMARR_CONFIG_DIR: path.join(root, "config"),
      NAMARR_USER: "mediathek",
      NAMARR_PASSWORD: "e2e-geheim",
      NAMARR_DEMO: "1",
      NAMARR_ROOTS: movies,
      NAMARR_TOKEN: "",
    },
    stdio: "inherit",
  });
  await expect
    .poll(
      () =>
        fetch(`${base}/api/health`).then(
          (r) => r.ok,
          () => false,
        ),
      { timeout: 30_000 },
    )
    .toBe(true);
});
test.afterAll(() => {
  proc.kill("SIGTERM");
});

test("Bibliotheks-API: mit eigenem Token lesen und abspielen, entfernt ist alles zu", async ({ page }) => {
  await page.goto("/login");
  await page.getByLabel("Benutzername").fill("mediathek");
  await page.getByLabel("Passwort", { exact: true }).fill("e2e-geheim");
  await page.getByRole("button", { name: "Anmelden" }).click();
  await expect(page.getByText("Heute umbenannt")).toBeVisible();

  const create = async (name: string, scope: string) => {
    await page.getByLabel("Name des Programms").fill(name);
    await page.getByLabel("Darf").selectOption({ label: scope });
    await page.getByRole("button", { name: "Token erstellen" }).click();
    return (await page.getByRole("status").filter({ hasText: name }).locator("code").textContent())!;
  };
  await page.goto("/settings?tab=api");
  const downloads = await create("qBittorrent", "nur Downloads übergeben");
  const token = await create("Fernseher", "nur die Mediathek: lesen, abspielen, Fortschritt merken, Untertitel holen");

  // A program: no cookie, only its token
  const ask = (url: string, init: RequestInit & { token?: string } = {}) =>
    fetch(`${base}${url}`, { ...init, headers: { authorization: `Bearer ${init.token ?? token}`, ...init.headers } });

  const list = await ask("/api/library/titles");
  expect(list.status).toBe(200);
  expect(((await list.json()) as { titles: { title: string }[] }).titles.map((t) => t.title)).toEqual(["Dune"]);
  const again = await ask("/api/library/titles", { headers: { "if-none-match": list.headers.get("etag")! } });
  expect(again.status).toBe(304);
  const detail = await ask(`/api/library/titles/${film}`);
  expect(await detail.json()).toMatchObject({ kind: "movie", files: [{ id: file, name: "Dune (2021).mkv" }] });
  expect((await ask("/api/library/titles/999999")).status).toBe(404);

  const play = await ask(`/api/library/files/${file}/play`, { method: "POST" });
  expect([play.status, play.headers.get("cache-control"), play.headers.get("content-encoding")]).toEqual([200, "no-store", null]);
  const link = (await play.json()) as { url: string; subtitles: { language: string; url: string }[] };
  // The player: no token, only the link
  const part = await fetch(`${base}${link.url}`, { headers: { range: "bytes=2-4" } });
  expect([part.status, await part.text()]).toEqual([206, "234"]);
  expect(await (await fetch(`${base}${link.subtitles[0]!.url}`)).text()).toBe("Hallo");

  const json = (method: string, body: unknown) => ({
    method,
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const put = await ask(`/api/library/files/${file}/progress`, json("PUT", { position: 3, duration: 10 }));
  expect(await put.json()).toMatchObject({ items: [{ titleId: film, fileId: file, position: 3, watched: false }] });
  const progress = await ask("/api/library/progress");
  expect(await progress.json()).toMatchObject({ items: [{ titleId: film, season: null, position: 3 }] });
  const same = await ask("/api/library/progress", { headers: { "if-none-match": progress.headers.get("etag")! } });
  expect(same.status).toBe(304);
  expect((await ask(`/api/library/files/${file}/progress`, json("PUT", { position: 3 }))).status).toBe(400);
  // The one next to the video is there already: no access to OpenSubtitles is needed for it
  const subtitle = await ask(`/api/library/files/${file}/subtitles`, json("POST", { language: "de" }));
  expect([subtitle.status, subtitle.headers.get("cache-control")]).toEqual([200, "no-store"]);
  expect(await (await fetch(`${base}${((await subtitle.json()) as { url: string }).url}`)).text()).toBe("Hallo");
  expect((await ask(`/api/library/files/${file}/subtitles`, json("POST", { language: "en" }))).status).toBe(409);

  // Nothing else opens with it, and the other token not this
  expect((await ask("/api/jobs/1")).status).toBe(401);
  expect((await ask(`/api/library/files/${file}/stream`)).status).toBe(401);
  expect((await ask("/api/library/titles", { token: downloads })).status).toBe(401);
  expect((await ask("/api/library/progress", { token: downloads })).status).toBe(401);
  expect((await ask(`/api/library/files/${file}/play`, { method: "POST", token: downloads })).status).toBe(401);

  await page.getByRole("button", { name: "Fernseher entfernen" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Entfernen" }).click();
  await expect(page.getByText("Fernseher", { exact: true })).toHaveCount(0);
  expect((await ask("/api/library/titles")).status).toBe(401);
  expect((await fetch(`${base}${link.url}`)).status).toBe(404);
});
