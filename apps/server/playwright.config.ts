import * as path from "node:path";
import { defineConfig } from "@playwright/test";
import { E2E_TOKEN, STORAGE_STATE } from "./e2e/auth";

const dataDir = path.resolve("e2e/.tmp");

/** Workbench flows against the demo backend (offline catalog) and fake files. */
export default defineConfig({
  testDir: "e2e",
  timeout: 60_000,
  fullyParallel: false,
  workers: 1,
  use: {
    baseURL: "http://127.0.0.1:8431",
    viewport: { width: 1440, height: 1000 },
    // The workbench flows read German texts; i18n.spec.ts covers English.
    locale: "de-DE",
    launchOptions: process.env.PLAYWRIGHT_CHROMIUM ? { executablePath: process.env.PLAYWRIGHT_CHROMIUM } : {},
  },
  projects: [
    // Creates the account (the server's first start) and keeps its session
    { name: "setup", testMatch: "auth.setup.ts" },
    { name: "app", dependencies: ["setup"], testIgnore: "login.spec.ts", use: { storageState: STORAGE_STATE } },
    // Last: changing the password ends the session the other specs use
    { name: "login", dependencies: ["app"], testMatch: "login.spec.ts" },
  ],
  webServer: {
    // The fake files first: the server takes NAMARR_ROOTS over only if the folder exists.
    command: "bun run e2e/setup.ts && bun run server.ts",
    url: "http://127.0.0.1:8431/api/health",
    reuseExistingServer: false,
    timeout: 60_000,
    env: {
      NAMARR_PORT: "8431",
      NAMARR_DEMO: "1",
      NAMARR_CONFIG_DIR: path.join(dataDir, "config"),
      NAMARR_ROOTS: path.join(dataDir, "data"),
      NAMARR_LOG_LEVEL: "warn",
      // Whether or not this machine has it
      NAMARR_FPCALC: path.join(dataDir, "bin/no-fpcalc"),
      // Not every machine has 7-Zip: a stand-in (setup.ts) that knows one episode
      NAMARR_7ZIP: path.join(dataDir, "bin/fake-7z"),
      // An installation with the API token: the setup asks for it, the hook sends it
      NAMARR_TOKEN: E2E_TOKEN,
    },
  },
});
