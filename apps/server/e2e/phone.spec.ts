import { devices, expect, test } from "@playwright/test";

const { defaultBrowserType: _, ...iphone } = devices["iPhone 14"];
test.use({ ...iphone, locale: "de-DE" });

const PAGES = ["/", "/rename", "/watch", "/formats", "/history", "/settings", "/settings?tab=folders", "/settings?tab=api"];

test("Handy: Felder ab 16px (sonst zoomt iOS hinein), nichts läuft seitlich heraus", async ({ page }) => {
  let fields = 0;
  for (const url of PAGES) {
    await page.goto(url);
    await page.waitForLoadState("networkidle").catch(() => {});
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
