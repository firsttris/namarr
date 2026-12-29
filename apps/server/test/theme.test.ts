import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";
import { parseThemeMode, resolveTheme, THEME_COOKIE, THEME_MODES, themeCookie, themeModeFrom } from "~/lib/theme";

describe("Theme-Wahl", () => {
  it("Auto folgt dem System, Hell und Dunkel nicht", () => {
    expect(resolveTheme("auto", true)).toBe("light");
    expect(resolveTheme("auto", false)).toBe("dark");
    expect(resolveTheme("light", false)).toBe("light");
    expect(resolveTheme("dark", true)).toBe("dark");
  });

  it("alles außer light und dark liest sich als Auto", () => {
    expect(parseThemeMode("light")).toBe("light");
    expect(parseThemeMode("dark")).toBe("dark");
    expect(parseThemeMode("auto")).toBe("auto");
    expect(parseThemeMode(undefined)).toBe("auto");
    expect(parseThemeMode("")).toBe("auto");
    expect(parseThemeMode("sepia")).toBe("auto");
    expect(parseThemeMode("LIGHT")).toBe("auto");
  });

  it("liest das Cookie zwischen anderen, aber kein ähnlich benanntes", () => {
    expect(themeModeFrom("namarr_theme=light")).toBe("light");
    expect(themeModeFrom("a=1; namarr_theme=dark; namarr_lang=de")).toBe("dark");
    expect(themeModeFrom("namarr_lang=en;namarr_theme=light")).toBe("light");
    expect(themeModeFrom("x_namarr_theme=light")).toBe("auto");
    expect(themeModeFrom("namarr_themes=light")).toBe("auto");
    expect(themeModeFrom("namarr_theme=lightish")).toBe("auto");
    expect(themeModeFrom("")).toBe("auto");
    expect(themeModeFrom(null)).toBe("auto");
  });

  it("das geschriebene Cookie liest sich als dieselbe Wahl zurück und hält ein Jahr für die ganze Seite", () => {
    for (const mode of THEME_MODES) {
      const cookie = themeCookie(mode);
      expect(cookie.startsWith(`${THEME_COOKIE}=${mode};`)).toBe(true);
      expect(themeModeFrom(cookie.split(";")[0])).toBe(mode);
      expect(cookie).toContain("Path=/");
      expect(cookie).toContain(`Max-Age=${60 * 60 * 24 * 365}`);
    }
  });
});

type Theme = "light" | "dark";

// --- Palette: namarr's names (the @theme block of styles.css) resolved to the light-dark(light, dark)
// pairs of @firsttris/design's tokens.css. The package checks its own pairs; this checks the ones namarr
// puts together (text on a surface, badges on their tint).

const css = readFileSync(new URL("../src/styles.css", import.meta.url), "utf8");
const tokensCss = readFileSync(createRequire(import.meta.url).resolve("@firsttris/design/tokens.css"), "utf8");
const COLOUR = String.raw`#\w+|rgb\([^)]*\)|var\(--[\w-]+\)`;
const pairOf = (value: string) => new RegExp(String.raw`^light-dark\((${COLOUR}),\s*(${COLOUR})\)$`).exec(value.trim());
const design = new Map<string, { light: string; dark: string }>();
for (const [, name, value] of tokensCss.matchAll(/^\s*--([\w-]+):\s*([^;]+);/gm)) {
  const pair = pairOf(value!);
  design.set(name!, pair ? { light: pair[1]!, dark: pair[2]! } : { light: value!.trim(), dark: value!.trim() });
}
/** A package token by var(--name), in one theme */
const fromDesign = (value: string, theme: Theme) => {
  const name = /^var\(--([\w-]+)\)$/.exec(value)?.[1];
  if (!name) return value;
  const token = design.get(name);
  if (!token) throw new Error(`--${name} is not in @firsttris/design`);
  return token[theme];
};
const themeBlock = /@theme\s*\{([\s\S]*?)\n\}/.exec(css)![1]!;
const tokens = new Map<string, { light: string; dark: string }>();
for (const [, name, value] of themeBlock.matchAll(/--color-([\w-]+):\s*([^;]+);/g)) {
  const pair = pairOf(value!);
  const [light, dark] = pair ? [pair[1]!, pair[2]!] : [value!.trim(), value!.trim()];
  tokens.set(name!, { light: fromDesign(light, "light"), dark: fromDesign(dark, "dark") });
}

const hex = (theme: Theme, name: string): [number, number, number] => {
  const v = tokens.get(name)?.[theme];
  if (!v?.startsWith("#")) throw new Error(`--color-${name} is no hex colour in ${theme}: ${v}`);
  const n = Number.parseInt(v.slice(1), 16);
  return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
};
/** Tailwind's bg-x/15 on a surface, mixed in sRGB (close enough to oklab for a contrast floor). */
const tint = (fg: number[], bg: number[], share: number) => fg.map((c, i) => c * share + bg[i]! * (1 - share));
const luminance = (rgb: number[]) => {
  const [r, g, b] = rgb.map((c) => {
    const s = c / 255;
    return s <= 0.03928 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi! + 0.05) / (lo! + 0.05);
};
const ratio = (theme: Theme, fg: string, bg: string) => Math.round(contrast(hex(theme, fg), hex(theme, bg)) * 100) / 100;

const SURFACES = ["bg", "nav", "panel", "panel-2", "panel-3", "card", "field", "chip", "active", "toggle"];
const TEXTS = ["strong", "ink", "soft", "muted", "dim", "faint", "chip-ink", "accent", "accent-soft", "info", "ok", "danger"];

describe("Palette", () => {
  it("jede Farbe hat einen hellen und einen dunklen Wert", () => {
    const same = [...tokens].filter(([, v]) => v.light === v.dark).map(([k]) => k);
    expect(same).toEqual([]);
  });

  // Dark is the default theme: it has to hold the same floors as light.
  it.each(["light", "dark"] as const)("%s: jeder Text auf jeder Fläche erreicht 4.5:1 (WCAG 1.4.3)", (theme) => {
    const misses = SURFACES.flatMap((bg) =>
      TEXTS.filter((fg) => ratio(theme, fg, bg) < 4.5).map((fg) => `${fg} on ${bg}: ${ratio(theme, fg, bg)}`),
    );
    expect(misses).toEqual([]);
  });

  it.each(["light", "dark"] as const)("%s: Feld- und Knopfrahmen erreichen 3:1 (WCAG 1.4.11)", (theme) => {
    const misses = ["bg", "panel", "panel-2", "card", "field"].filter((bg) => ratio(theme, "line-3", bg) < 3);
    expect(misses).toEqual([]);
  });

  it("beide: die Schrift auf der Akzentfüllung erreicht 4.5:1, auch beim Hover", () => {
    for (const theme of ["light", "dark"] as const) {
      expect(ratio(theme, "accent-ink", "accent-fill")).toBeGreaterThanOrEqual(4.5);
      expect(ratio(theme, "accent-ink", "accent-fill-hover")).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(["light", "dark"] as const)("%s: Hinweise und Status-Badges auf ihrer getönten Fläche erreichen 4.5:1", (theme) => {
    const badges: [string, string, number][] = [
      ["ok", "ok", 0.15],
      ["danger", "danger", 0.15],
      ["danger", "danger", 0.1],
      ["accent-soft", "accent", 0.15],
    ];
    for (const surface of ["panel", "panel-2", "bg"]) {
      for (const [fg, tone, share] of badges) {
        const bg = tint(hex(theme, tone), hex(theme, surface), share);
        expect({ fg, surface, ok: contrast(hex(theme, fg), bg) >= 4.5 }).toEqual({ fg, surface, ok: true });
      }
    }
  });
});

describe("Farben der Bausteine", () => {
  const groups = ["name", "num", "title", "qual", "info", "id", "file"].map((g) => `tok-${g}`);

  it.each(["light", "dark"] as const)("%s: 4.5:1 auf den Flächen der Formatseite, auch markiert (WCAG 1.4.3)", (theme) => {
    const misses = ["bg", "panel", "panel-2", "field", "hover", "selected"].flatMap((surface) =>
      groups.flatMap((fg) => {
        const bg = hex(theme, surface);
        return [bg, tint(hex(theme, fg), bg, 0.15)]
          .map((back) => contrast(hex(theme, fg), back))
          .filter((r) => r < 4.5)
          .map((r) => `${fg} on ${surface}: ${r.toFixed(2)}`);
      }),
    );
    expect(misses).toEqual([]);
  });
});
