import * as fs from "node:fs";
import * as path from "node:path";
import { expect, test } from "@playwright/test";
import { E2E_TOKEN } from "./auth";

const data = path.resolve("e2e/.tmp/data");
const media = path.join(data, "media/verlauf");
const short = new Intl.DateTimeFormat("de-DE", { day: "2-digit", month: "2-digit" });
const full = new Intl.DateTimeFormat("de-DE", { dateStyle: "full" });

test("Verlauf: Filter kombiniert, Zeitraum im Kalender, Gefiltertes rückgängig samt Weigerung", async ({ page, request }) => {
  const dir = path.join(data, "hook/verlauf");
  fs.mkdirSync(dir, { recursive: true });
  for (const e of ["01", "02"]) fs.writeFileSync(path.join(dir, `Severance.S02E${e}.German.DL.1080p.WEB.h264-GRP.mkv`), e);
  const res = await request.post("/api/jobs", {
    data: { path: dir, target: media },
    headers: { authorization: `Bearer ${E2E_TOKEN}` },
  });
  expect(res.status()).toBe(202);
  const season = path.join(media, "Severance (2022)/Season 02");
  await expect.poll(() => (fs.existsSync(season) ? fs.readdirSync(season).length : 0), { timeout: 15_000 }).toBe(2);

  await page.goto("/history");
  await page.getByRole("searchbox", { name: "Pfad oder #12" }).fill("media/verlauf");
  await page.keyboard.press("Enter");
  await expect(page.getByText("2 Aktionen", { exact: true })).toBeVisible();

  // The period: today's day in the calendar means "since today"
  const today = new Date();
  const button = page.getByRole("button", { name: /Alle Zeiten/ });
  await button.click();
  const panel = page.getByRole("dialog", { name: "Zeitraum wählen" });
  await expect(panel.getByRole("button", { name: full.format(today) })).toBeFocused();
  // Arrow keys move in the grid
  await page.keyboard.press("ArrowLeft");
  const yesterday = new Date(today.getFullYear(), today.getMonth(), today.getDate() - 1);
  await expect(panel.getByRole("button", { name: full.format(yesterday) })).toBeFocused();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  await expect(panel.getByLabel("Am ersten Tag ab")).toHaveValue("0");
  await page.keyboard.press("Escape");
  const since = page.getByRole("button", { name: `Seit ${short.format(today)}` });
  await expect(since).toBeFocused();
  await expect(page).toHaveURL(/from=\d{4}-\d{2}-\d{2}/);
  await page.getByRole("button", { name: "Ausgeführt 2" }).click();
  await page.getByLabel("Aktion", { exact: true }).selectOption("move");
  await expect(page.getByText("2 Aktionen", { exact: true })).toBeVisible();

  // One of the two files changed since: it is refused, the other goes back
  const [first] = fs.readdirSync(season).sort();
  fs.appendFileSync(path.join(season, first!), "changed");
  await page.getByRole("button", { name: "Alle 2 rückgängig machen" }).click();
  const question = page.getByRole("alertdialog", { name: `2 Aktionen rückgängig machen? (Seit ${short.format(today)})` });
  await expect(question.getByRole("button", { name: "Abbrechen" })).toBeFocused();
  await question.getByRole("button", { name: "Rückgängig machen", exact: true }).click();
  await expect(page.getByText("1 rückgängig gemacht")).toBeVisible();
  await expect(page.getByText(/1 verweigert: /)).toBeVisible();
  expect(fs.readdirSync(season)).toEqual([first]);
  expect(fs.readdirSync(dir)).toHaveLength(1);
  await expect(page.getByRole("button", { name: "Rückgängig gemacht 1" })).toBeVisible();

  await page.getByRole("button", { name: "Filter zurücksetzen" }).click();
  await expect(page.getByRole("button", { name: /Alle Zeiten/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /^(Alle \d+|Diese) rückgängig machen$/ })).toHaveCount(0);
});

test("Verlauf: Frage, Fokus, Kalender und lange Suche", async ({ page, request }) => {
  const dir = path.join(data, "hook/rueckfrage");
  fs.mkdirSync(dir, { recursive: true });
  for (const e of ["01", "02", "03"]) fs.writeFileSync(path.join(dir, `Severance.S02E${e}.German.DL.1080p.WEB.h264-GRP.mkv`), e);
  const res = await request.post("/api/jobs", {
    data: { path: dir, target: path.join(data, "media/rueckfrage") },
    headers: { authorization: `Bearer ${E2E_TOKEN}` },
  });
  expect(res.status()).toBe(202);
  const season = path.join(data, "media/rueckfrage/Severance (2022)/Season 02");
  await expect.poll(() => (fs.existsSync(season) ? fs.readdirSync(season).length : 0), { timeout: 15_000 }).toBe(3);

  await page.goto("/history?q=media%2Frueckfrage");
  const all = page.getByRole("button", { name: "Alle 3 rückgängig machen" });
  const question = page.getByRole("alertdialog");
  // "No" and Escape lead back to the button
  await all.click();
  await question.getByRole("button", { name: "Abbrechen" }).press("Enter");
  await expect(all).toBeFocused();
  await all.click();
  await expect(question.getByRole("button", { name: "Abbrechen" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(all).toBeFocused();

  // The last month: the keyboard stays in the panel
  await page.getByRole("button", { name: /Alle Zeiten/ }).click();
  const panel = page.getByRole("dialog", { name: "Zeitraum wählen" });
  await panel.getByRole("button", { name: "Monat zurück" }).press("Enter");
  await panel.getByRole("button", { name: "Monat vor" }).press("Enter");
  await expect(panel.getByRole("button", { name: "Monat vor" })).toBeFocused();
  await page.keyboard.press("Escape");
  await expect(panel).toHaveCount(0);

  // An answer that comes after the filter changed asks nothing any more
  await page.route("**/_serverFn/**", async (r) => {
    if (r.request().method() === "POST") await new Promise((d) => setTimeout(d, 1500));
    await r.continue();
  });
  await all.click();
  await page.getByRole("searchbox").fill("rueckfrage/Severance (2022)/Season 02/Severance (2022) - S02E02");
  await expect(page.getByText("1 Aktion", { exact: true })).toBeVisible();
  await page.waitForTimeout(2500);
  await expect(question).toHaveCount(0);
  await page.unrouteAll({ behavior: "wait" });

  // Broken values and long texts keep the page
  for (const url of ["/history?from=5&hour=abc", "/history?range=zz&from=2026-12-01", `/history?action=${"x".repeat(60)}`]) {
    await page.goto(url);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText("Verlauf");
    await expect(page.getByRole("searchbox")).toBeVisible();
  }
  await page.goto("/history");
  await page.getByRole("searchbox").fill(`/media/${"Ein sehr langer Titel ".repeat(30)}`);
  await expect(page.getByText("Nichts passt zu diesen Filtern.")).toBeVisible();
  await expect(page.getByRole("searchbox")).toBeVisible();

  // Confirmed with the keyboard: the focus goes to what became of it
  await page.goto("/history?q=media%2Frueckfrage");
  await all.click();
  await question.getByRole("button", { name: "Rückgängig machen", exact: true }).press("Enter");
  await expect(page.getByText("3 rückgängig gemacht")).toBeVisible();
  await expect(page.locator(":focus")).toContainText("3 rückgängig gemacht");
});
