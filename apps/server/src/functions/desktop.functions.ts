import { msg } from "@namarr/core/i18n";
import { createServerFn } from "@tanstack/react-start";
import { z } from "zod";
import { autostartEnabled, desktop, setAutostart } from "~/server/desktop.server";
import { withRuntime } from "./middleware";

/** Desktop mode only (AppImage, `--desktop`): the settings under "Desktop". On a server: `desktop: false`. */
export const desktopInfo = createServerFn({ method: "GET" })
  .middleware([withRuntime])
  .handler(async () => {
    const d = desktop();
    return d ? { desktop: true as const, dataDir: d.dataDir, autostart: autostartEnabled() } : { desktop: false as const };
  });

function required() {
  const d = desktop();
  if (!d) throw new Error(msg("desktop_error_notDesktop"));
  return d;
}

/** Start at login: `~/.config/autostart/namarr.desktop`, without a window. */
export const setDesktopAutostart = createServerFn({ method: "POST" })
  .middleware([withRuntime])
  .validator(z.object({ on: z.boolean() }))
  .handler(async ({ data }) => {
    setAutostart(data.on, required().command);
    return { autostart: autostartEnabled() };
  });

/** Quits namarr after the answer is out; the window stays open with a note. */
export const quitDesktop = createServerFn({ method: "POST" })
  .middleware([withRuntime])
  .handler(async () => {
    const d = required();
    setTimeout(() => d.quit(), 200);
    return { ok: true };
  });
