/**
 * Light or dark. "auto" follows the system (prefers-color-scheme), "light" and "dark" fix it.
 *
 * The choice lives in the `namarr_theme` cookie like the language, so the server renders
 * <html data-theme> right away and no wrong theme flashes. styles.css turns data-theme into
 * color-scheme, and every colour token is a light-dark() pair: the browser itself resolves Auto,
 * also live when the system changes. A change in the UI applies without a reload.
 */
import { createContext, type ReactNode, useCallback, useContext, useState, useSyncExternalStore } from "react";

export const THEME_MODES = ["auto", "light", "dark"] as const;
export type ThemeMode = (typeof THEME_MODES)[number];
export type Theme = "light" | "dark";

export const THEME_COOKIE = "namarr_theme";

/** A saved value; anything unknown is Auto. */
export function parseThemeMode(saved: string | null | undefined): ThemeMode {
  return saved === "light" || saved === "dark" ? saved : "auto";
}

/** The mode saved in a Cookie header. */
export function themeModeFrom(cookie: string | null | undefined): ThemeMode {
  const saved = new RegExp(`(?:^|;\\s*)${THEME_COOKIE}=([^;]*)`).exec(cookie ?? "")?.[1];
  return parseThemeMode(saved);
}

/** The cookie that keeps a choice for a year. */
export function themeCookie(mode: ThemeMode): string {
  return `${THEME_COOKIE}=${mode}; Path=/; Max-Age=${60 * 60 * 24 * 365}; SameSite=Lax`;
}

/** The theme a mode shows, given whether the system prefers light. */
export function resolveTheme(mode: ThemeMode, systemLight: boolean): Theme {
  return mode === "auto" ? (systemLight ? "light" : "dark") : mode;
}

const SYSTEM_LIGHT = "(prefers-color-scheme: light)";

/** Whether the system prefers light; false on the server. Re-renders when the system changes. */
export function useSystemLight(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const query = matchMedia(SYSTEM_LIGHT);
      query.addEventListener("change", onChange);
      return () => query.removeEventListener("change", onChange);
    },
    () => matchMedia(SYSTEM_LIGHT).matches,
    () => false,
  );
}

const ThemeContext = createContext<{ mode: ThemeMode; setMode: (mode: ThemeMode) => void }>({
  mode: "auto",
  setMode: () => {},
});

export function ThemeProvider({ initial, children }: { initial: ThemeMode; children: ReactNode }) {
  const [mode, setState] = useState(initial);
  const setMode = useCallback((next: ThemeMode) => {
    // biome-ignore lint/suspicious/noDocumentCookie: a plain preference cookie, read again by the server
    document.cookie = themeCookie(next);
    setState(next);
  }, []);
  return <ThemeContext.Provider value={{ mode, setMode }}>{children}</ThemeContext.Provider>;
}

/** The chosen mode and its setter; the document re-renders <html data-theme> from it. */
export function useTheme() {
  return useContext(ThemeContext);
}
