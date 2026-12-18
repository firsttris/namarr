import { resolveTheme, type ThemeMode, useSystemLight, useTheme } from "~/lib/theme";
import * as m from "~/paraglide/messages";
import { MonitorIcon, MoonIcon, SunIcon } from "./icons";
import { cx } from "./ui";

const OPTIONS: { mode: ThemeMode; icon: typeof SunIcon; label: () => string }[] = [
  { mode: "auto", icon: MonitorIcon, label: m.nav_themeAuto },
  { mode: "light", icon: SunIcon, label: m.nav_themeLight },
  { mode: "dark", icon: MoonIcon, label: m.nav_themeDark },
];

/** Auto | Light | Dark next to DE | EN, in the same style; the choice is stored in a cookie for the next server render. */
export function ThemeSwitch() {
  const { mode, setMode } = useTheme();
  const systemLight = useSystemLight();
  const autoHint = resolveTheme("auto", systemLight) === "light" ? m.nav_themeAutoLight() : m.nav_themeAutoDark();
  return (
    <div role="group" aria-label={m.nav_theme()} className="flex self-start rounded-lg border border-line-2 bg-card p-0.5">
      {OPTIONS.map(({ mode: id, icon: Icon, label }) => {
        const name = id === "auto" ? `${label()} (${autoHint})` : label();
        return (
          <button
            key={id}
            type="button"
            aria-pressed={mode === id}
            title={name}
            onClick={() => setMode(id)}
            className={cx(
              "flex h-7 w-8 cursor-pointer items-center justify-center rounded-md border-0",
              mode === id ? "bg-toggle text-strong ring-1 ring-line-3 ring-inset" : "bg-transparent text-soft hover:text-strong",
            )}
          >
            <Icon />
            <span className="sr-only">{name}</span>
          </button>
        );
      })}
    </div>
  );
}
