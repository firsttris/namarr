import { expect, test } from "@playwright/test";

test("Sicherheits-Header auf Seiten, Dateien und API, und die CSP blockiert in der Oberfläche nichts", async ({ page, request }) => {
  for (const url of ["/", "/login", "/favicon.svg", "/api/health", "/api/events-gibt-es-nicht"]) {
    const headers = (await request.get(url)).headers();
    expect(headers["x-content-type-options"], url).toBe("nosniff");
    expect(headers["x-frame-options"], url).toBe("DENY");
    expect(headers["content-security-policy"], url).toContain("frame-ancestors 'none'");
  }

  const blocked: string[] = [];
  page.on("console", (msg) => {
    if (/content security policy/i.test(msg.text())) blocked.push(msg.text());
  });
  for (const url of ["/", "/rename", "/formats", "/watch", "/history", "/settings"]) {
    await page.goto(url);
    await expect(page.getByRole("link", { name: "Einstellungen" }).first()).toBeVisible();
  }
  expect(blocked).toEqual([]);
});
