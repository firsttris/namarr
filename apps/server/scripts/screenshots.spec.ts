import * as path from "node:path";
import { expect, type Page, test } from "@playwright/test";
import { servePosters, setPosters } from "./screenshots-posters";
import { shotsData } from "./screenshots-setup";

/**
 * The README pictures docs/screenshot-dashboard.png, docs/screenshot-workbench.png,
 * docs/screenshot-library.png and docs/screenshot-albums.png, and
 * docs/screenshot-inbox.png and docs/screenshot-history.png for the AppImage catalog (its AppStream
 * metadata in packaging/appimage), in English,
 * from the demo backend (offline catalog), the fake files of scripts/screenshots-setup.ts and the drawn posters of
 * scripts/screenshots-posters.ts:
 * three library folders, two watch folders, three hook jobs (one renamed right away, two waiting in the
 * inbox), a season of Severance on the rename page, then the library. Run: bun run docs:screenshots
 */

test.describe.configure({ mode: "serial" });

const DOCS = path.resolve("../../docs");
const at = (...segments: string[]) => path.join(shotsData, ...segments);

// The account of playwright.screenshots.config.ts
test.beforeEach(async ({ page }) => {
  await servePosters(page);
  await page.goto("/login");
  await page.getByLabel("User name").fill("demo");
  await page.getByLabel("Password", { exact: true }).fill("demo-password");
  await page.getByRole("button", { name: "Sign in" }).click();
  await expect(page.getByRole("navigation", { name: "Main navigation" })).toBeVisible();
});

/** Pictures load on their own, after the page: so many are there, none is broken, and all are ready to paint */
async function picturesLoaded(page: Page, count: number) {
  const images = page.locator("main img");
  await expect(images).toHaveCount(count);
  await expect.poll(() => images.evaluateAll((all) => all.every((i) => (i as HTMLImageElement).naturalWidth > 0))).toBe(true);
  await images.evaluateAll((all) => Promise.all(all.map((i) => (i as HTMLImageElement).decode())));
}

async function shot(page: Page, name: string) {
  await page.screenshot({ path: path.join(DOCS, `screenshot-${name}.png`), animations: "disabled", caret: "hide" });
}

test("libraries and watch folders", async ({ page }) => {
  await page.goto("/settings?tab=folders");
  for (const [folder, kind] of [
    [at("media/tv"), "series"],
    [at("media/movies"), "movies"],
    [at("media/music"), "music"],
  ] as const) {
    await page.getByRole("button", { name: "+ Add folder" }).click();
    const row = page.getByRole("group").last();
    await row.getByRole("textbox", { name: /^Path/ }).fill(folder);
    await row.getByLabel("Type").selectOption(kind);
  }
  await page.getByRole("button", { name: "Save" }).click();
  await expect(page.getByText("Saved.")).toBeVisible();

  for (const [name, folder, auto, stable] of [
    ["Movies", at("downloads/movies"), "never", "60"],
    ["TV", at("downloads/tv"), "0.9", "30"],
  ]) {
    await page.goto("/watch");
    await page.getByRole("button", { name: "Watch a folder" }).click();
    await page.locator("#w-name").fill(name!);
    await page.locator("#w-path").fill(folder!);
    await page.locator("#w-auto").selectOption(auto!);
    await page.locator("#w-stable").fill(stable!);
    await page.getByRole("button", { name: "Save" }).click();
    await expect(page.getByText(folder!).first()).toBeVisible();
  }
});

test("download-client hook: one renamed, two for the inbox", async ({ page }) => {
  // With the session of beforeEach (page.request shares the browser's cookies)
  const request = page.request;
  const jobs = [
    { path: at("hook/Dark.S01.German.DL.1080p.WEB-GRP"), target: at("media/tv") },
    { path: at("hook/The.Office.US.S03.720p.WEB.x264-GRP"), target: at("media/tv"), review: true },
    { path: at("hook/Dune.Part.Two.2024.2160p.UHD.BluRay.x265-GRP"), target: at("media/movies"), review: true },
  ];
  for (const data of jobs) {
    const res = await request.post("/api/jobs", { data });
    expect(res.status()).toBe(202);
    const { jobId } = await res.json();
    await expect
      .poll(async () => (await (await request.get(`/api/jobs/${jobId}`)).json()).status, { timeout: 15_000 })
      .not.toMatch(/^(queued|running)$/);
  }
  setPosters();
});

test("rename page with a season of Severance", async ({ page }) => {
  await page.goto("/rename");
  // Into the downloads, down to the season
  for (const s of ["downloads", "tv"]) await page.getByRole("button", { name: `Open ${s}`, exact: true }).click();
  await page.getByRole("checkbox", { name: "Severance.S02.German.DL.1080p.WEB-GRP", exact: true }).click();
  await page.getByRole("button", { name: "See the new names" }).click();
  const grid = page.getByRole("grid");
  await expect(grid.getByText("Skipped: sample file")).toBeVisible();
  await expect(grid.getByText("Hallo, Frau Cobel").first()).toBeVisible();
  setPosters();
  await page.reload();
  await expect(grid.getByText("Hallo, Frau Cobel").first()).toBeVisible();
  await picturesLoaded(page, 1);
  await page.mouse.move(0, 0);
  await shot(page, "workbench");

  // A test run, so the dashboard lists a job of the rename page too
  await page.getByLabel("Action").selectOption("test");
  await page.getByRole("button", { name: /^Test \d+ files$/ }).click();
  await expect(page.getByText("Test: OK").first()).toBeVisible();
});

test("inbox with two matches waiting for approval", async ({ page }) => {
  await page.goto("/inbox");
  await expect(page.getByText("Dune").first()).toBeVisible();
  await expect(page.getByText("The Office").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await picturesLoaded(page, 2);
  await page.mouse.move(0, 0);
  await shot(page, "inbox");
});

test("history of renamed files", async ({ page }) => {
  await page.goto("/history");
  await expect(page.getByText("Dark (2017)").first()).toBeVisible();
  await page.waitForLoadState("networkidle");
  await page.mouse.move(0, 0);
  await shot(page, "history");
});

test("dashboard", async ({ page }) => {
  await page.goto("/");
  await expect(page.getByText("Renamed today")).toBeVisible();
  await expect(page.getByText("Waiting for approval")).toBeVisible();
  await page.waitForLoadState("networkidle");
  await picturesLoaded(page, 3);
  await shot(page, "dashboard");
});

// Last: reading the library must not change what the other pictures show
test("library with films and series, and its albums", async ({ page }) => {
  await page.goto("/library");
  // The arrow in the head opens the folders; from there everything is read
  await page.getByRole("button", { name: "Refresh", exact: true }).click();
  await page.getByRole("button", { name: "Refresh all" }).click();
  await page.keyboard.press("Escape");
  const done = page.getByRole("status").filter({ hasText: "new files" });
  await expect(done).toBeVisible({ timeout: 60_000 });
  await done.locator("..").getByRole("button", { name: "Hide" }).click();
  setPosters();
  await page.reload();
  await expect(page.getByRole("link", { name: /Frieren/ })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await picturesLoaded(page, 7);
  await page.mouse.move(0, 0);
  await shot(page, "library");

  await page.getByRole("button", { name: /^Music/ }).click();
  await expect(page.getByRole("link", { name: /Static Garden/ })).toBeVisible();
  await page.waitForLoadState("networkidle");
  await picturesLoaded(page, 5);
  await page.mouse.move(0, 0);
  await shot(page, "albums");
});
