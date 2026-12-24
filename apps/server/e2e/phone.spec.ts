import { devices, expect, test } from "@playwright/test";

const { defaultBrowserType: _, ...iphone } = devices["iPhone 14"];
test.use({ ...iphone, locale: "de-DE" });

const PAGES = ["/", "/rename", "/watch", "/formats", "/history", "/settings", "/settings?tab=folders", "/settings?tab=api"];

test("Handy: Felder ab 16px (sonst zoomt iOS hinein), nichts läuft seitlich heraus", async ({ page }) => {
  let fields = 0;
  for (const url of PAGES) {
    await page.goto(url);
    await page.waitForLoadState("networkidle").catch(() => {});
    // A folder deep down, whatever the path of this checkout
    await page.evaluate(() => {
      const walk = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
      while (walk.nextNode()) {
        const text = walk.currentNode as Text;
        if (/^\/\S+\/data$/.test(text.data))
          text.data = "/mnt/user/data/ein/ziemlich/tief/verschachtelter/ordner/mit/filmen/und/serien/data";
      }
    });
    const found = await page.evaluate(() => ({
      small: [...document.querySelectorAll<HTMLElement>("input:not([type=checkbox], [type=radio]), select, textarea")]
        .filter((el) => Number.parseFloat(getComputedStyle(el).fontSize) < 16)
        .map((el) => el.outerHTML.slice(0, 120)),
      fields: document.querySelectorAll("input:not([type=checkbox], [type=radio]), select, textarea").length,
      tooWide: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    }));
    fields += found.fields;
    expect({ url, small: found.small, tooWide: found.tooWide }).toEqual({ url, small: [], tooWide: 0 });
  }
  expect(fields).toBeGreaterThan(5);
});

test("Handy: Leiste am unteren Rand, der Inhalt beginnt oben, der Rest steckt hinter „Mehr“", async ({ page }) => {
  await page.goto("/");
  const bar = page.getByRole("navigation", { name: "Hauptnavigation" });
  await expect(bar).toBeVisible();
  const height = page.viewportSize()!.height;
  const box = (await bar.boundingBox())!;
  expect(Math.round(box.y + box.height)).toBe(height);
  expect((await page.getByRole("heading", { level: 1 }).boundingBox())!.y).toBeLessThan(height * 0.1);
  await bar.getByRole("link", { name: "Verlauf" }).click();
  await expect(page).toHaveURL(/\/history/);

  await bar.getByRole("button", { name: "Mehr" }).click();
  const sheet = page.getByRole("dialog", { name: "Mehr" });
  await expect(sheet.getByRole("button", { name: "Abmelden" })).toBeVisible();
  await sheet.getByRole("link", { name: "Einstellungen" }).click();
  await expect(page).toHaveURL(/\/settings/);
  await expect(sheet).toBeHidden();
  // Nothing of the page hides behind the bar
  await expect(page.getByRole("heading", { level: 1, name: "Einstellungen" })).toBeVisible();
  // Again until it holds: a page that has just opened still jumps to its top
  await expect(async () => {
    await page.evaluate(() => window.scrollTo(0, document.body.scrollHeight));
    const save = (await page.getByRole("button", { name: "Speichern" }).boundingBox())!;
    expect(save.y + save.height).toBeLessThanOrEqual((await bar.boundingBox())!.y);
  }).toPass({ timeout: 10_000 });
});
