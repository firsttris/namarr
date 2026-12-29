import { useState } from "react";
import { choiceName, timeText } from "~/components/ConvertDialog";
import { SampleCompare } from "~/components/SampleCompare";
import { Button, buttonClass, cx, ErrorNote, Progress, segmentClass, segmentGroupClass } from "~/components/ui";
import { localeOf, useLocalize } from "~/lib/i18n";
import { clock, sizeRange } from "~/lib/sample";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";
import type { SampleSession, SampleState } from "~/server/sample.server";

/** What the samples of a file gave: their figures, and the pictures to compare. */

const VERDICT = { worth: m.sample_worth, little: m.sample_little, no: m.sample_no, unsure: m.sample_unsure } as const;

export function SampleResults({ state, session, onCancel }: { state: SampleState; session: SampleSession; onCancel: () => void }) {
  const locale = localeOf();
  const localize = useLocalize();
  const [picked, setPicked] = useState<string>();
  const [scene, setScene] = useState(0);
  const finished = session.variants.filter((v) => v.state === "done");
  const shown = finished.find((v) => v.key === picked) ?? finished.at(-1);
  const made = shown?.scenes?.[scene];
  const old = session.scenes[scene]?.old;
  const src = (file: string) => `/api/sample/${session.id}/${file}`;
  return (
    <section className="flex flex-col gap-3">
      <h3 className="m-0 text-sm font-semibold">{m.sample_results()}</h3>
      <ul className="m-0 flex list-none flex-col gap-2 p-0">
        {session.variants.map((v) => (
          <li
            key={v.key}
            className={cx(
              "flex flex-col gap-1.5 rounded-[10px] border bg-panel-2 px-3.5 py-2.5",
              v.key === shown?.key && finished.length > 1 ? "border-accent" : "border-line-2",
            )}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">{choiceName(v.choice)}</span>
              {v.state === "running" && (
                <Button size="sm" onClick={onCancel}>
                  {m.common_cancel()}
                </Button>
              )}
              {v.state === "done" && finished.length > 1 && (
                <Button size="sm" aria-pressed={v.key === shown?.key} onClick={() => setPicked(v.key)}>
                  {m.sample_compare({ choice: choiceName(v.choice) })}
                </Button>
              )}
            </div>
            {v.state === "running" && (
              <>
                <p role="status" className="m-0 text-[13px] text-muted">
                  {m.sample_running({ choice: choiceName(v.choice) })}
                </p>
                <div className="flex items-center gap-3">
                  <Progress label={m.sample_running({ choice: choiceName(v.choice) })} value={v.progress} indeterminate={!v.progress} />
                  <span className="font-mono text-xs text-muted">{Math.round(v.progress * 100)} %</span>
                </div>
              </>
            )}
            {v.error && <ErrorNote error={localize(v.error)} />}
            {v.estimate && (
              <div className="flex flex-col gap-0.5 text-[13px]">
                <span className="font-semibold text-strong">
                  {v.estimate.verdict !== "unsure" &&
                    m.sample_size({ size: sizeRange(v.estimate.size, locale), now: formatBytes(state.size, locale) })}
                  <span
                    className={cx(
                      v.estimate.verdict !== "unsure" && "ml-2 font-normal",
                      v.estimate.verdict === "worth" ? "text-ok" : "text-accent",
                    )}
                  >
                    {VERDICT[v.estimate.verdict]()}
                  </span>
                </span>
                <span className="text-muted">{m.sample_time({ time: timeText(v.estimate.time, locale) })}</span>
              </div>
            )}
          </li>
        ))}
      </ul>
      {shown && made && old && (
        <>
          {session.hdr && <p className="m-0 text-[13px] text-muted">{session.toneMapped ? m.sample_hdrMapped() : m.sample_hdrFlat()}</p>}
          {session.scenes.length > 1 && (
            <fieldset className={cx(segmentGroupClass("sm"), "m-0 min-w-0 flex-wrap")}>
              <legend className="sr-only">{m.sample_scenes()}</legend>
              {session.scenes.map((s, i) => (
                <button
                  key={s.start}
                  type="button"
                  aria-pressed={i === scene}
                  className={cx(segmentClass(i === scene, "sm"), "px-2.5")}
                  onClick={() => setScene(i)}
                >
                  {m.sample_scene({ n: i + 1, time: clock(s.start) })}
                </button>
              ))}
            </fieldset>
          )}
          <SampleCompare old={src(old)} next={src(made.picture)} label={m.sample_compare({ choice: choiceName(shown.choice) })} />
          <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
            <a href={`${src(made.clip)}?download`} download className={buttonClass({ size: "sm" })}>
              {m.sample_download()}
            </a>
            <span>{m.sample_downloadHint()}</span>
          </div>
        </>
      )}
    </section>
  );
}
