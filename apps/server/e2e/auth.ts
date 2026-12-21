import * as path from "node:path";

/** The e2e server's API token (playwright.config.ts): the setup asks for it, the hook test sends it. */
export const E2E_TOKEN = "e2e-token";
/** The account auth.setup.ts creates on the fresh server. */
export const E2E_USER = { name: "tristan", password: "e2e-geheim" };
/** The session of that account, for every spec that is not about signing in. */
export const STORAGE_STATE = path.resolve("e2e/.tmp/auth.json");
