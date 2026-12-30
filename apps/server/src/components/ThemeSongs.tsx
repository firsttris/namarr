import { useQuery } from "@tanstack/react-query";
import { getThemesFn } from "~/functions/library.functions";
import { localeOf } from "~/lib/i18n";
import * as m from "~/paraglide/messages";

const MISSING = {
  ytdlp: m.theme_missingYtdlp,
  "ytdlp-old": m.theme_oldYtdlp,
  ffmpeg: m.theme_missingFfmpeg,
  runtime: m.theme_missingRuntime,
};

/** "Fetch missing theme songs", what keeps it from working, and how many there are. */
export function ThemeSongs({ checked, onChange }: { checked: boolean; onChange: (on: boolean) => void }) {
  const { data: status } = useQuery({
    queryKey: ["themes"],
    queryFn: () => getThemesFn(),
    refetchInterval: (query) => (query.state.data?.busy ? 10_000 : false),
  });
  const missing = status?.missingTool;
  return (
    <div className="flex min-w-0 flex-col gap-2 border-t border-row pt-4">
      <h2 className="m-0 text-base font-semibold">{m.theme_title()}</h2>
      <label className="flex min-h-8 items-center gap-2 text-[13px] text-soft pointer-coarse:min-h-11">
        {/* One that is on can always be turned off */}
        <input
          type="checkbox"
          className="h-4 w-4"
          checked={checked}
          disabled={Boolean(missing) && !checked}
          onChange={(e) => onChange(e.target.checked)}
          aria-describedby="s-theme-hint"
        />
        {m.theme_enable()}
      </label>
      <p id="s-theme-hint" className="m-0 text-[13px] text-muted">
        {m.theme_intro()}
      </p>
      {missing && <p className="m-0 text-[13px] text-accent">{MISSING[missing]()}</p>}
      {status && (
        <p className="m-0 text-[13px] text-muted">
          {m.theme_counts({ have: status.have, missing: status.missing, failed: status.failed })}
        </p>
      )}
      {status?.enabled && !missing && (
        <p role="status" className="m-0 text-[13px] text-muted">
          {status.pausedUntil
            ? m.theme_paused({
                when: new Intl.DateTimeFormat(localeOf(), { dateStyle: "short", timeStyle: "short" }).format(status.pausedUntil),
              })
            : status.waiting
              ? m.theme_waiting()
              : status.busy
                ? m.theme_busy()
                : ""}
        </p>
      )}
    </div>
  );
}
