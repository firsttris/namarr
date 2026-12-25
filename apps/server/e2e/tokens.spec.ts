import { expect, test } from "@playwright/test";
import { E2E_TOKEN } from "./auth";

test("Eigener API-Token: erstellen, benutzen, entfernen", async ({ page, playwright, baseURL }) => {
  await page.goto("/settings?tab=api");
  await expect(page.getByText("Noch kein Token.")).toBeVisible();
  await page.getByLabel("Name des Programms").fill("qBittorrent");
  const answer = page.waitForResponse((r) => r.request().method() === "POST" && r.url().includes("/_serverFn/"));
  await page.getByRole("button", { name: "Token erstellen" }).click();
  // Its size would tell something about the token (BREACH)
  expect((await (await answer).allHeaders())["content-encoding"]).toBeUndefined();
  const shown = page.getByRole("status").filter({ hasText: "qBittorrent" });
  const token = (await shown.locator("code").textContent())!;
  expect(token).toMatch(/^nm_/);
  await page.context().grantPermissions(["clipboard-read", "clipboard-write"]);
  await shown.getByRole("button", { name: "Kopieren" }).click();
  await expect(shown.getByRole("button", { name: "Kopiert" })).toBeVisible();
  expect(await page.evaluate(() => navigator.clipboard.readText())).toBe(token);

  // A program without the browser's session
  const program = async (bearer: string) => {
    const api = await playwright.request.newContext({
      baseURL,
      extraHTTPHeaders: { authorization: `Bearer ${bearer}` },
      storageState: undefined,
    });
    const status = (await api.get("/api/jobs/999999")).status();
    await api.dispose();
    return status;
  };
  expect(await program(token)).toBe(404);
  expect(await program("nm_falsch")).toBe(401);

  // The token is shown only once
  await page.reload();
  await expect(page.getByText("zuletzt benutzt")).toBeVisible();
  await expect(page.getByText(token)).toHaveCount(0);

  await page.getByRole("button", { name: "qBittorrent entfernen" }).click();
  await page.getByRole("dialog").getByRole("button", { name: "Entfernen" }).click();
  await expect(page.getByText("Noch kein Token.")).toBeVisible();
  expect(await program(token)).toBe(401);
  expect(await program(E2E_TOKEN)).toBe(404);
});
