import { createHash, randomBytes } from "node:crypto";
import { type APIRequestContext, expect, type Page, test } from "@playwright/test";
import { E2E_USER } from "./auth";

/**
 * A chat program as custom connector (OAuth): switch on in the settings, allow it on /connect, see it listed and
 * disconnect it. The public address is only a name here: the browser and the program talk to the test server.
 */
test.describe.configure({ mode: "serial" });

const PUBLIC = "https://namarr.example";
const CALLBACK = "https://claude.ai/api/mcp/auth_callback";

/** What Claude does before it opens the browser: register, and write the address of its request. */
async function authorization(request: APIRequestContext) {
  const registered = await request.post("/api/oauth/register", {
    data: {
      client_name: "Claude",
      redirect_uris: [CALLBACK],
      token_endpoint_auth_method: "none",
      grant_types: ["authorization_code", "refresh_token"],
    },
  });
  expect(registered.status()).toBe(201);
  const { client_id } = (await registered.json()) as { client_id: string };
  const verifier = randomBytes(32).toString("base64url");
  const query = new URLSearchParams({
    response_type: "code",
    client_id,
    redirect_uri: CALLBACK,
    code_challenge: createHash("sha256").update(verifier).digest("base64url"),
    code_challenge_method: "S256",
    state: "12345",
    scope: "mcp",
    resource: `${PUBLIC}/api/mcp`,
  });
  const token = (code: string) =>
    request.post("/api/oauth/token", {
      form: {
        grant_type: "authorization_code",
        client_id,
        code,
        code_verifier: verifier,
        redirect_uri: CALLBACK,
        resource: `${PUBLIC}/api/mcp`,
      },
    });
  return { path: `/connect?${query}`, token };
}

const mcpStatus = async (request: APIRequestContext, token: string) =>
  (
    await request.post("/api/mcp", {
      headers: { authorization: `Bearer ${token}`, accept: "application/json, text/event-stream" },
      data: { jsonrpc: "2.0", id: 1, method: "tools/list" },
    })
  ).status();

/** Claude's own page is not loaded: what counts is the address the browser goes back to. */
const holdCallback = (page: Page) =>
  page.route(`${CALLBACK}**`, (route) => route.fulfill({ contentType: "text/html", body: "<p>back at Claude</p>" }));

const fits = async (page: Page) =>
  expect(await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth)).toBeLessThanOrEqual(0);

const panel = (page: Page) => page.locator("section").filter({ has: page.getByRole("heading", { name: "Claude-App verbinden" }) });
const chatSwitch = (page: Page) => page.getByRole("checkbox", { name: "Chat-Programme dürfen sich anmelden" });

async function setAddress(page: Page, address: string) {
  await page.goto("/settings?tab=notifications");
  await page.getByLabel("Öffentliche Adresse von namarr").fill(address);
  await page.getByRole("button", { name: "Speichern" }).click();
  await expect(page.getByText("Gespeichert")).toBeVisible();
}

// Other specs build links from the public address: leave none behind
test.afterAll(async ({ browser }) => {
  const context = await browser.newContext({ storageState: "e2e/.tmp/auth.json", locale: "de-DE" });
  const page = await context.newPage();
  await page.goto("/settings?tab=api");
  if (await chatSwitch(page).isChecked()) {
    await chatSwitch(page).click();
    const dialog = page.getByRole("dialog");
    if (await dialog.isVisible()) await dialog.getByRole("button", { name: "Abschalten" }).click();
    await expect(chatSwitch(page)).not.toBeChecked();
  }
  await setAddress(page, "");
  await context.close();
});

test("Einschalten: erst fehlt die Adresse, dann steht sie zum Kopieren da", async ({ page, request }) => {
  await page.goto("/settings?tab=api");
  await expect(chatSwitch(page)).not.toBeChecked();
  expect((await request.get("/.well-known/oauth-protected-resource")).status()).toBe(404);

  await chatSwitch(page).check();
  await expect(panel(page).getByText("Dafür muss namarr über https aus dem Internet erreichbar sein.")).toBeVisible();
  await panel(page).getByRole("link", { name: "Zum Feld" }).click();
  await expect(page.getByLabel("Öffentliche Adresse von namarr")).toBeFocused();

  await setAddress(page, PUBLIC);
  await page.goto("/settings?tab=api");
  await expect(panel(page).getByText(`${PUBLIC}/api/mcp`)).toBeVisible();
  await expect(panel(page).getByRole("button", { name: "Kopieren" })).toBeVisible();
});

for (const width of [1360, 390]) {
  test(`${width} px: abgemeldet zur Zustimmung, erlauben, in der Liste, trennen; und ablehnen`, async ({
    browser,
    page,
    playwright,
    baseURL,
  }) => {
    // The program: it has no session of the browser, only its access token
    const request = await playwright.request.newContext({ baseURL, storageState: { cookies: [], origins: [] } });
    const viewport = { width, height: 900 };
    const stranger = await browser.newContext({ storageState: { cookies: [], origins: [] }, viewport, locale: "de-DE" });
    const consent = await stranger.newPage();
    await holdCallback(consent);
    const claude = await authorization(request);

    await consent.goto(claude.path);
    await expect(consent).toHaveURL(/\/login\?next=/);
    await consent.getByLabel("Benutzername").fill(E2E_USER.name);
    await consent.getByLabel("Passwort", { exact: true }).fill(E2E_USER.password);
    await consent.getByRole("button", { name: "Anmelden" }).click();

    await expect(consent.getByRole("heading", { name: "Claude möchte sich mit namarr verbinden" })).toBeVisible();
    await expect(consent.getByText(`Du bist als ${E2E_USER.name} angemeldet. Danach geht es zurück zu claude.ai.`)).toBeVisible();
    await expect(consent.getByText("Darf deine Mediathek lesen")).toBeVisible();
    await expect(consent.getByText("Darf Dateien ändern")).toBeVisible();
    // No Quasarr set up: nothing to load with
    await expect(consent.getByText("Darf suchen und laden")).toHaveCount(0);
    await expect(consent.getByText("Erlaube das nur, wenn du die Anmeldung gerade selbst gestartet hast.")).toHaveCount(0);
    await fits(consent);
    const allow = consent.getByRole("button", { name: "Erlauben" });
    const deny = consent.getByRole("button", { name: "Ablehnen" });
    const [a, d] = [(await allow.boundingBox())!, (await deny.boundingBox())!];
    expect(a.y).toBe(d.y);
    expect(a.width).toBeCloseTo(d.width, 0);

    // By keyboard
    await allow.focus();
    await consent.keyboard.press("Tab");
    await expect(deny).toBeFocused();
    await consent.keyboard.press("Shift+Tab");
    await consent.keyboard.press("Enter");
    await consent.waitForURL(`${CALLBACK}**`);
    const back = new URL(consent.url());
    expect(back.searchParams.get("state")).toBe("12345");
    const answer = await claude.token(back.searchParams.get("code")!);
    expect(answer.status()).toBe(200);
    const { access_token } = (await answer.json()) as { access_token: string };
    expect(await mcpStatus(request, access_token)).toBe(200);

    await page.setViewportSize(viewport);
    await page.goto("/settings?tab=api");
    const row = panel(page).getByRole("listitem").filter({ hasText: "Claude" });
    await expect(row).toContainText("verbunden seit");
    await expect(row).toContainText("zuletzt benutzt");
    await fits(page);
    // At the right edge of its row, also where the row breaks into lines
    const [line, button] = [(await row.boundingBox())!, (await row.getByRole("button").boundingBox())!];
    expect(button.x + button.width).toBeCloseTo(line.x + line.width, 0);

    // Turning off with a connection there asks first
    await chatSwitch(page).click();
    await expect(page.getByRole("dialog")).toContainText("Alle verbundenen Programme werden sofort getrennt.");
    await page.getByRole("dialog").getByRole("button", { name: "Abbrechen" }).click();
    await expect(chatSwitch(page)).toBeChecked();

    await row.getByRole("button", { name: "Claude trennen" }).click();
    await page.getByRole("dialog").getByRole("button", { name: "Trennen" }).click();
    await expect(panel(page).getByRole("listitem")).toHaveCount(0);
    expect(await mcpStatus(request, access_token)).toBe(401);

    const second = await authorization(request);
    await consent.goto(second.path);
    await deny.click();
    await consent.waitForURL(`${CALLBACK}**`);
    expect(new URL(consent.url()).searchParams.get("error")).toBe("access_denied");
    expect(new URL(consent.url()).searchParams.has("code")).toBe(false);

    // A request that is not valid stays here and says what to do
    await consent.goto("/connect?client_id=unbekannt");
    await expect(consent.getByRole("alert")).toContainText("Starte die Verbindung im Chat-Programm neu.");
    await expect(consent).toHaveURL(/\/connect\?client_id=unbekannt$/);
    await fits(consent);
    await stranger.close();
    await request.dispose();
  });
}

test("Ein Programm auf diesem Computer wird so genannt, mit Warnung", async ({ page, request }) => {
  // One registration for all three: an address may register only a few times a minute
  const callbacks = ["localhost", "127.0.0.1", "[::1]"].map((host) => [host, `http://${host}:3118/callback`] as const);
  const registered = await request.post("/api/oauth/register", {
    data: { client_name: "Claude Code", redirect_uris: callbacks.map(([, uri]) => uri), token_endpoint_auth_method: "none" },
  });
  expect(registered.status()).toBe(201);
  const { client_id } = (await registered.json()) as { client_id: string };
  await page.setViewportSize({ width: 390, height: 900 });
  for (const [host, uri] of callbacks) {
    const query = new URLSearchParams({
      response_type: "code",
      client_id,
      redirect_uri: uri,
      code_challenge: createHash("sha256").update(randomBytes(32)).digest("base64url"),
      code_challenge_method: "S256",
      resource: `${PUBLIC}/api/mcp`,
    });
    await page.goto(`/connect?${query}`);
    await expect(page.getByText(`Danach geht es zurück zu einem Programm auf diesem Computer (${host}).`)).toBeVisible();
    await expect(page.getByText("Erlaube das nur, wenn du die Anmeldung gerade selbst gestartet hast.")).toBeVisible();
    await fits(page);
  }
});
