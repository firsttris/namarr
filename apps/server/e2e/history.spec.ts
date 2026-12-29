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
