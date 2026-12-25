import { msg } from "@namarr/core/i18n";
import type { Settings, SubtitleSettings } from "@namarr/db";

/** Stands in the settings page for a token that is stored: the token itself never goes back to the browser. */
export const STORED = "••••••••";

type Target = { kind: string; url: string; token?: string };

export const hideTokens = <T extends Target>(targets: T[]): T[] => targets.map((t) => (t.token ? { ...t, token: STORED } : t));

/** The same for the account at OpenSubtitles. */
export const hideAccess = (s: SubtitleSettings): SubtitleSettings => ({
  ...s,
  apiKey: s.apiKey && STORED,
  password: s.password && STORED,
});

/** They only ever go to OpenSubtitles, so what is stored stays with a changed user name too. */
export const restoreAccess = (s: SubtitleSettings, stored: SubtitleSettings): SubtitleSettings => ({
  ...s,
  apiKey: s.apiKey === STORED ? stored.apiKey : s.apiKey,
  password: s.password === STORED ? stored.password : s.password,
});

const origin = (url: string) => {
  try {
    return new URL(url).origin;
  } catch {
    return undefined;
  }
};

/**
 * Puts the stored token back where the page sent its placeholder. Only for the same service on the same server: a
 * stored token must not be sent to an address entered later.
 */
export function restoreToken<T extends Target>(target: T, stored: Settings["libraryRefresh"] | Settings["notifications"]): T {
  if (target.token !== STORED) return target;
  const same = (stored as Target[]).filter((s) => s.token && s.kind === target.kind && origin(s.url) === (origin(target.url) ?? null));
  const token = (same.find((s) => s.url === target.url) ?? same[0])?.token;
  if (!token) throw new Error(msg("settings_error_tokenAgain", { url: target.url }));
  return { ...target, token };
}
