import { resolveTheme, type ThemeMode, useSystemLight, useTheme } from "~/lib/theme";
import * as m from "~/paraglide/messages";
import { MonitorIcon, MoonIcon, SunIcon } from "./icons";
import { cx, segmentClass, segmentGroupClass } from "./ui";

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
    <div role="group" aria-label={m.nav_theme()} className={segmentGroupClass("sm")}>
      {OPTIONS.map(({ mode: id, icon: Icon, label }) => {
        const name = id === "auto" ? `${label()} (${autoHint})` : label();
        return (
          <button
            key={id}
            type="button"
            aria-pressed={mode === id}
            title={name}
            onClick={() => setMode(id)}
            className={cx(segmentClass(mode === id, "sm"), "w-8 pointer-coarse:w-10")}
          >
            <Icon />
            <span className="sr-only">{name}</span>
          </button>
        );
      })}
    </div>
  );
}
