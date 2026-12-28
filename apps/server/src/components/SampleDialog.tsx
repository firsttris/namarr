import { type ConvertQuality, FORMATS, type Format, QUALITIES } from "@namarr/core/convert/options";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useModalDialog } from "~/components/LibraryTitleModals";
import { SampleCompare } from "~/components/SampleCompare";
import { Button, buttonClass, cx, ErrorNote, Progress, segmentClass, segmentGroupClass } from "~/components/ui";
import { cancelSampleFn, closeSampleFn, getSampleFn, startSampleFn } from "~/functions/sample.functions";
import { localeOf, useLocalize } from "~/lib/i18n";
import { clock, type Rough, sizeRange, timeRange } from "~/lib/sample";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";
import type { SampleSession, SampleState, Variant } from "~/server/sample.server";

/** Trying out what converting a video would do: choose, watch, compare. Only temporary files are written. */

const FORMAT_TEXT: Record<Format, [() => string, () => string]> = {
  h265: [m.sample_h265, m.sample_h265Hint],
  av1: [m.sample_av1, m.sample_av1Hint],
};
const QUALITY_TEXT: Record<ConvertQuality, [() => string, () => string]> = {
  original: [m.sample_original, m.sample_originalHint],
  balanced: [m.sample_balanced, m.sample_balancedHint],
  small: [m.sample_small, m.sample_smallHint],
};
const choiceName = ({ format, quality }: Variant["choice"]) => `${FORMAT_TEXT[format][0]()} · ${QUALITY_TEXT[quality][0]()}`;

const roughText = ({ unit, value }: Rough, locale: string) => {
  const n = new Intl.NumberFormat(locale).format(value);
  return unit === "h" ? m.sample_hours({ n }) : m.sample_minutes({ n });
};

function Choices<T extends string>({
  legend,
  name,
  value,
  options,
  onChange,
}: {
  legend: string;
  name: string;
  value: T;
  options: { value: T; label: string; hint: string; disabled?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1 border-0 p-0">
      <legend className="mb-1 p-0 text-xs font-medium text-muted">{legend}</legend>
      {options.map((o) => (
        <label key={o.value} className="flex items-start gap-2 text-[13px] pointer-coarse:min-h-11">
          <input
            type="radio"
            className="mt-1"
            name={name}
            checked={value === o.value}
            disabled={Boolean(o.disabled)}
            onChange={() => onChange(o.value)}
          />
          <span>
            <span className="font-medium">{o.label}</span> <span className="text-muted">– {o.disabled ?? o.hint}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

export function SampleDialog({ fileId, name, onClose }: { fileId: number; name: string; onClose: () => void }) {
  const localize = useLocalize();
  const client = useQueryClient();
  const id = useId();
  const { dialog, handleBackdropClick } = useModalDialog(onClose);
  const key = ["sample", fileId];
  const query = useQuery({
    queryKey: key,
    queryFn: () => getSampleFn({ data: { fileId } }),
    refetchInterval: (q) => (q.state.data?.busy || q.state.data?.session?.variants.some((v) => v.state === "running") ? 1000 : false),
    gcTime: 0,
  });
  const again = () => client.invalidateQueries({ queryKey: key });
  const [format, setFormat] = useState<Format>("h265");
  const [quality, setQuality] = useState<ConvertQuality>("balanced");
  const start = useMutation({ mutationFn: () => startSampleFn({ data: { fileId, format, quality } }), onSettled: again });
  const cancel = useMutation({ mutationFn: (of: number) => cancelSampleFn({ data: { fileId: of } }), onSettled: again });
  const remove = useMutation({ mutationFn: () => closeSampleFn({ data: { fileId } }), onSettled: again });

  const state = query.data;
  const variants = state?.session?.variants ?? [];
  const running = variants.find((v) => v.state === "running");
  const done = variants.some((v) => v.choice.format === format && v.choice.quality === quality && v.state === "done");
  const missing: Record<Format, string | undefined> = {
    h265: state && !state.can.h265 ? m.sample_noH265() : undefined,
    av1: state && !state.can.av1 ? m.sample_noAv1() : undefined,
  };

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: native <dialog showModal> handles Escape keyboard dismissal
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-h`}
      onClose={onClose}
      onClick={handleBackdropClick}
      className="m-auto max-h-[calc(100dvh-24px)] w-[min(960px,calc(100vw-16px))] overflow-hidden rounded-[14px] border border-btn-line bg-panel p-0 text-ink open:flex open:flex-col"
    >
      <h2 id={`${id}-h`} className="m-0 border-b border-row px-4 py-3.5 text-lg font-semibold [overflow-wrap:anywhere] sm:px-5">
        {m.sample_title({ name })}
      </h2>
      <div className="flex min-h-0 flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-5">
        <p className="m-0 text-[13px] text-soft">{m.sample_intro()}</p>
        {query.isPending && (
          <p role="status" className="m-0 text-sm text-muted">
            {m.sample_reading()}
          </p>
        )}
        <ErrorNote error={query.error && localize(query.error.message)} onRetry={() => void query.refetch()} />
        {state?.refused && (
          <p role="alert" className="m-0 rounded-lg bg-panel-2 px-4 py-3 text-sm text-accent">
            {localize(state.refused)}
          </p>
        )}
        {state && !state.can.ffmpeg && <p className="m-0 text-sm text-accent">{m.sample_noFfmpeg()}</p>}
        {state?.repack && !state.refused && <p className="m-0 text-[13px] text-muted">{m.sample_repack()}</p>}
        {state?.reducedColor && !state.refused && <p className="m-0 text-[13px] text-muted">{m.sample_reducedColor()}</p>}
        {state?.busy && (
          <div role="status" className="flex flex-wrap items-center gap-3 text-[13px] text-accent">
            <span>{m.sample_busy({ name: state.busy.name })}</span>
            <Button size="sm" onClick={() => cancel.mutate(state.busy!.fileId)}>
              {m.sample_stop()}
            </Button>
          </div>
        )}
        {state && !state.refused && state.can.ffmpeg && (
          <form
            className="flex flex-col gap-3"
            onSubmit={(e) => {
              e.preventDefault();
              start.mutate();
            }}
          >
            <div className="grid gap-3 sm:grid-cols-2">
              <Choices
                legend={m.sample_format()}
                name={`${id}-format`}
                value={format}
                onChange={setFormat}
                options={FORMATS.map((f) => ({
                  value: f,
                  label: FORMAT_TEXT[f][0](),
                  hint: FORMAT_TEXT[f][1](),
                  disabled: missing[f],
                }))}
              />
              <Choices
                legend={m.sample_quality()}
                name={`${id}-quality`}
                value={quality}
                onChange={setQuality}
                options={QUALITIES.map((q) => ({ value: q, label: QUALITY_TEXT[q][0](), hint: QUALITY_TEXT[q][1]() }))}
              />
            </div>
            <div className="flex flex-wrap items-center gap-3">
              <Button type="submit" variant="accent" disabled={Boolean(running || state.busy || missing[format]) || start.isPending}>
                {done ? m.sample_again() : m.sample_start()}
              </Button>
              <ErrorNote error={start.error && localize(start.error.message)} />
            </div>
          </form>
        )}
        {state?.session && <Results state={state} session={state.session} onCancel={() => cancel.mutate(fileId)} />}
      </div>
      <div className="flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-row px-4 py-3 sm:px-5">
        {running && <span className="min-w-0 flex-grow text-xs text-muted">{m.sample_close()}</span>}
        {state?.session && !running && (
          <Button onClick={() => remove.mutate()} disabled={remove.isPending}>
            {m.sample_delete()}
          </Button>
        )}
        <Button onClick={() => dialog.current?.close()}>{m.common_close()}</Button>
      </div>
    </dialog>
  );
}

const VERDICT = { worth: m.sample_worth, little: m.sample_little, no: m.sample_no, unsure: m.sample_unsure } as const;

function Results({ state, session, onCancel }: { state: SampleState; session: SampleSession; onCancel: () => void }) {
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
                <span className="text-muted">
                  {m.sample_time({
                    time: (([from, to]) =>
                      from.unit === to.unit && from.value === to.value
                        ? roughText(from, locale)
                        : m.sample_timeRange({ from: roughText(from, locale), to: roughText(to, locale) }))(timeRange(v.estimate.time)),
                  })}
                </span>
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
