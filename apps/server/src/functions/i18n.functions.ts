import type { Lang } from "@namarr/core/i18n";
import { createServerFn } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";
import { type ThemeMode, themeModeFrom } from "~/lib/theme";
import { uiLangFrom } from "~/server/lang.server";

/** Language and theme (cookie) for the first render. No login needed: the login page follows both. */
export const getUiLang = createServerFn({ method: "GET" }).handler(async (): Promise<{ lang: Lang; theme: ThemeMode }> => {
  const { headers } = getRequest();
  return { lang: uiLangFrom(headers), theme: themeModeFrom(headers.get("cookie")) };
});
