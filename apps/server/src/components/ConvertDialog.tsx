import { type Choice, type ConvertQuality, choiceKey, FORMATS, type Format, QUALITIES, type Range } from "@namarr/core/convert/options";
import { keepPreviousData, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useId, useState } from "react";
import { useModalDialog } from "~/components/LibraryTitleModals";
import { SampleResults } from "~/components/SampleResults";
import { Button, ErrorNote } from "~/components/ui";
import { convertFilesFn, getConvertEstimatesFn, previewConvertFn } from "~/functions/convert.functions";
import { cancelSampleFn, closeSampleFn, getSampleFn, startSampleFn } from "~/functions/sample.functions";
import { localeOf, useLocalize } from "~/lib/i18n";
import { type Rough, rough, sizeRange, timeRange } from "~/lib/sample";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

/**
 * Making videos smaller: choose, see about what that gives, and queue. For one file a sample can be looked at first;
 * several files are listed, each with what it would become.
 */

const FORMAT_TEXT: Record<Format, [() => string, () => string]> = {
  h265: [m.sample_h265, m.sample_h265Hint],
  av1: [m.sample_av1, m.sample_av1Hint],
};
const QUALITY_TEXT: Record<ConvertQuality, [() => string, () => string]> = {
  original: [m.sample_original, m.sample_originalHint],
  balanced: [m.sample_balanced, m.sample_balancedHint],
  small: [m.sample_small, m.sample_smallHint],
};
export const choiceName = ({ format, quality }: Choice) => `${FORMAT_TEXT[format][0]()} · ${QUALITY_TEXT[quality][0]()}`;

export const roughText = ({ unit, value }: Rough, locale: string) => {
  const n = new Intl.NumberFormat(locale).format(value);
  return unit === "h" ? m.sample_hours({ n }) : m.sample_minutes({ n });
};

export const timeText = (range: Range, locale: string) => {
  const [from, to] = timeRange(range);
  return from.unit === to.unit && from.value === to.value
    ? roughText(from, locale)
    : m.sample_timeRange({ from: roughText(from, locale), to: roughText(to, locale) });
};

/** From here on the new file is hardly smaller, and the old one would stay. */
const WORTH_SHARE = 0.9;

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
  options: { value: T; label: string; hint: string; size?: string; disabled?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
      <legend className="mb-1 p-0 text-xs font-medium text-muted">{legend}</legend>
      {options.map((o) => (
        <label
          key={o.value}
          className="flex cursor-pointer items-start gap-2 rounded-lg border border-line-2 px-3 py-2 text-[13px] has-checked:border-accent has-checked:bg-panel-2 has-disabled:cursor-default pointer-coarse:min-h-11"
        >
          <input
            type="radio"
            className="mt-1"
            name={name}
            checked={value === o.value}
            disabled={Boolean(o.disabled)}
            onChange={() => onChange(o.value)}
          />
          <span className="min-w-0 flex-grow">
            <span className="flex flex-wrap items-baseline justify-between gap-x-2">
              <span className="font-medium">{o.label}</span>
              {o.size && <span className="font-mono text-xs text-soft">{o.size}</span>}
            </span>
            <span className="block text-muted">{o.disabled ?? o.hint}</span>
          </span>
        </label>
      ))}
    </fieldset>
  );
}

function ChoiceFields({
  id,
  choice,
  onChange,
  sizeOf,
  missing,
}: {
  id: string;
  choice: Choice;
  onChange: (choice: Choice) => void;
  /** About the size for a quality, as text. */
  sizeOf: (choice: Choice) => string | undefined;
  missing?: Partial<Record<Format, string>>;
}) {
  return (
    <div className="grid gap-3 sm:grid-cols-2">
      <Choices
        legend={m.sample_format()}
        name={`${id}-format`}
        value={choice.format}
        onChange={(format) => onChange({ ...choice, format })}
        options={FORMATS.map((f) => ({ value: f, label: FORMAT_TEXT[f][0](), hint: FORMAT_TEXT[f][1](), disabled: missing?.[f] }))}
      />
      <Choices
        legend={m.sample_quality()}
        name={`${id}-quality`}
        value={choice.quality}
        onChange={(quality) => onChange({ ...choice, quality })}
        options={QUALITIES.map((q) => ({
          value: q,
          label: QUALITY_TEXT[q][0](),
          hint: QUALITY_TEXT[q][1](),
          size: sizeOf({ ...choice, quality: q }),
        }))}
      />
    </div>
  );
}

/** What is said before converting anything: where the original goes, and when the space is free. */
function BackupNotes({ backupDays, hardlinked }: { backupDays: number | null; hardlinked: number }) {
  return (
    <ul className="m-0 flex list-disc flex-col gap-1 pl-4 text-[13px] text-muted">
      <li>{backupDays ? m.convert_backupDays({ days: backupDays }) : m.convert_backupKept()}</li>
      {hardlinked > 0 && <li className="text-accent">{m.convert_hardlinked({ n: hardlinked })}</li>}
    </ul>
  );
}

type Props = { fileIds: number[]; name: string; backupDays: number | null; onClose: () => void };

export function ConvertDialog(props: Props) {
  const id = useId();
  const { dialog, handleBackdropClick } = useModalDialog(props.onClose);
  const single = props.fileIds.length === 1;
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: native <dialog showModal> handles Escape keyboard dismissal
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-h`}
      onClose={props.onClose}
      onClick={handleBackdropClick}
      className="m-auto max-h-[calc(100dvh-24px)] w-[min(960px,calc(100vw-16px))] overflow-hidden rounded-[14px] border border-btn-line bg-panel p-0 text-ink open:flex open:flex-col"
    >
      <h2 id={`${id}-h`} className="m-0 border-b border-row px-4 py-3.5 text-lg font-semibold [overflow-wrap:anywhere] sm:px-5">
        {m.sample_title({ name: props.name })}
      </h2>
      {single ? (
        <One {...props} fileId={props.fileIds[0]!} close={() => dialog.current?.close()} />
      ) : (
        <Many {...props} close={() => dialog.current?.close()} />
      )}
    </dialog>
  );
}

const BODY = "flex min-h-0 flex-col gap-4 overflow-y-auto px-4 py-4 sm:px-5";
const FOOT = "flex flex-wrap items-center justify-end gap-x-4 gap-y-2 border-t border-row px-4 py-3 sm:px-5";

function One({ fileId, backupDays, close }: Props & { fileId: number; close: () => void }) {
  const locale = localeOf();
  const localize = useLocalize();
  const client = useQueryClient();
  const id = useId();
  const [choice, setChoice] = useState<Choice>({ format: "h265", quality: "balanced" });
  // Answered at once from the library; asked again while the speed of this machine is being measured
  const estimates = useQuery({
    queryKey: ["convert-estimates", fileId],
    queryFn: () => getConvertEstimatesFn({ data: { fileId } }),
    refetchInterval: (q) =>
      q.state.data && !q.state.data.refused && q.state.dataUpdateCount < 20 && Object.values(q.state.data.choices).some((c) => !c.seconds)
        ? 2000
        : false,
    gcTime: 0,
  });
  // What the file itself says, and the sample
  const sampleKey = ["sample", fileId];
  const sample = useQuery({
    queryKey: sampleKey,
    queryFn: () => getSampleFn({ data: { fileId } }),
    refetchInterval: (q) => (q.state.data?.busy || q.state.data?.session?.variants.some((v) => v.state === "running") ? 1000 : false),
    gcTime: 0,
  });
  const again = () => client.invalidateQueries({ queryKey: sampleKey });
  const start = useMutation({ mutationFn: () => startSampleFn({ data: { fileId, ...choice } }), onSettled: again });
  const cancel = useMutation({ mutationFn: (of: number) => cancelSampleFn({ data: { fileId: of } }), onSettled: again });
  const remove = useMutation({ mutationFn: () => closeSampleFn({ data: { fileId } }), onSettled: again });
  const convert = useMutation({
    mutationFn: () => convertFilesFn({ data: { fileIds: [fileId], ...choice } }),
    onSuccess: async (result) => {
      await client.invalidateQueries({ queryKey: ["convert"] });
      if (!result.skipped.length) close();
    },
  });

  // Everything that keeps a file from being converted, also what only the file says
  const check = useQuery({
    queryKey: ["convert-preview", [fileId], choice.format, choice.quality],
    queryFn: () => previewConvertFn({ data: { fileIds: [fileId], ...choice } }),
    gcTime: 0,
  });
  const checked = check.data?.files[0];

  const state = sample.data;
  const found = estimates.data;
  const variants = state?.session?.variants ?? [];
  const running = variants.find((v) => v.state === "running");
  const measured = variants.find((v) => v.key === choiceKey(choice) && v.state === "done")?.estimate;
  const refused = found?.refused ?? state?.refused ?? (checked?.blocked ? checked.skip : undefined);
  const instant = found?.choices[choiceKey(choice)];
  const size = state?.size ?? found?.size ?? 0;
  const missing: Partial<Record<Format, string>> = {
    h265: state && !state.can.h265 ? m.sample_noH265() : undefined,
    av1: state && !state.can.av1 ? m.sample_noAv1() : undefined,
  };
  const about = (bytes: number) => m.convert_about({ size: formatBytes(bytes, locale) });
  const sizeMeasured = measured && measured.verdict !== "unsure" ? measured.size : undefined;
  const small = sizeMeasured ? sizeMeasured.low >= size * WORTH_SHARE : instant?.size !== undefined && instant.size >= size * WORTH_SHARE;
  const time = measured ? timeText(measured.time, locale) : instant?.seconds ? roughText(rough(instant.seconds), locale) : undefined;
  const canStart = found && state && checked && !refused && state.can.ffmpeg && !missing[choice.format];

  return (
    <>
      <div className={BODY}>
        {(estimates.isPending || sample.isPending) && (
          <p role="status" className="m-0 text-sm text-muted">
            {m.sample_reading()}
          </p>
        )}
        <ErrorNote error={estimates.error && localize(estimates.error.message)} onRetry={() => void estimates.refetch()} />
        <ErrorNote error={sample.error && localize(sample.error.message)} onRetry={() => void sample.refetch()} />
        {refused && (
          <p role="alert" className="m-0 rounded-lg bg-panel-2 px-4 py-3 text-sm text-accent">
            {localize(refused)}
          </p>
        )}
        {state && !state.can.ffmpeg && <p className="m-0 text-sm text-accent">{m.sample_noFfmpeg()}</p>}
        {found && !refused && (
          <>
            <ChoiceFields
              id={id}
              choice={choice}
              onChange={setChoice}
              missing={missing}
              sizeOf={(c) => {
                const bytes = found.choices[choiceKey(c)]?.size;
                return bytes === undefined ? undefined : about(bytes);
              }}
            />
            <div role="status" className="flex flex-col gap-1 rounded-[10px] border border-line-2 bg-panel-2 px-4 py-3">
              <p className="m-0 text-base font-semibold text-strong">
                {sizeMeasured
                  ? m.convert_nowThen({ now: formatBytes(size, locale), after: m.convert_about({ size: sizeRange(sizeMeasured, locale) }) })
                  : instant?.size !== undefined
                    ? m.convert_nowThen({ now: formatBytes(size, locale), after: about(instant.size) })
                    : m.convert_noSize({ now: formatBytes(size, locale) })}
              </p>
              <p className="m-0 flex flex-wrap gap-x-3 text-[13px]">
                {small ? (
                  <span className="text-accent">{m.convert_hardlySmaller()}</span>
                ) : (
                  (sizeMeasured || instant?.size !== undefined) && (
                    <span className="text-ok">
                      {m.convert_saves({
                        size: formatBytes(
                          Math.max(0, size - (sizeMeasured ? (sizeMeasured.low + sizeMeasured.high) / 2 : instant!.size!)),
                          locale,
                        ),
                      })}
                    </span>
                  )
                )}
                <span className="text-soft">{time ? m.convert_takes({ time }) : m.convert_timeUnknown()}</span>
              </p>
              <p className="m-0 text-xs text-muted">{measured ? m.convert_measured() : m.convert_estimated()}</p>
              {measured?.verdict === "unsure" && <p className="m-0 text-xs text-accent">{m.sample_unsure()}</p>}
            </div>
            {found.newName && (
              <p className="m-0 text-[13px] text-muted [overflow-wrap:anywhere]">{m.convert_newName({ name: found.newName })}</p>
            )}
            {state?.reducedColor && <p className="m-0 text-[13px] text-muted">{m.sample_reducedColor()}</p>}
            {state?.repack && <p className="m-0 text-[13px] text-muted">{m.sample_repack()}</p>}
            <BackupNotes backupDays={backupDays} hardlinked={found.hardlinked ? 1 : 0} />
          </>
        )}
        {state?.busy && (
          <div role="status" className="flex flex-wrap items-center gap-3 text-[13px] text-accent">
            <span>{m.sample_busy({ name: state.busy.name })}</span>
            <Button size="sm" onClick={() => cancel.mutate(state.busy!.fileId)}>
              {m.sample_stop()}
            </Button>
          </div>
        )}
        <ErrorNote error={start.error && localize(start.error.message)} />
        <ErrorNote error={convert.error && localize(convert.error.message)} />
        {convert.data?.skipped.map((s) => (
          <p key={s.fileId} role="alert" className="m-0 text-[13px] text-accent">
            {localize(s.reason)}
          </p>
        ))}
        {state?.session && <SampleResults state={state} session={state.session} onCancel={() => cancel.mutate(fileId)} />}
      </div>
      <div className={FOOT}>
        {running && <span className="min-w-0 flex-grow text-xs text-muted">{m.sample_close()}</span>}
        {state?.session && !running && (
          <Button onClick={() => remove.mutate()} disabled={remove.isPending}>
            {m.sample_delete()}
          </Button>
        )}
        <Button onClick={close}>{m.common_close()}</Button>
        {canStart && (
          <>
            <Button onClick={() => start.mutate()} disabled={Boolean(running || state.busy) || start.isPending}>
              {m.sample_start()}
            </Button>
            <Button variant="accent" disabled={convert.isPending} onClick={() => convert.mutate()}>
              {m.sample_open()}
            </Button>
          </>
        )}
      </div>
    </>
  );
}

function Many({ fileIds, backupDays, close }: Props & { close: () => void }) {
  const locale = localeOf();
  const localize = useLocalize();
  const client = useQueryClient();
  const id = useId();
  const [choice, setChoice] = useState<Choice>({ format: "h265", quality: "balanced" });
  const [unticked, setUnticked] = useState<ReadonlySet<number>>(new Set());
  const preview = useQuery({
    queryKey: ["convert-preview", fileIds, choice.format, choice.quality],
    queryFn: () => previewConvertFn({ data: { fileIds, ...choice } }),
    placeholderData: keepPreviousData,
    gcTime: 0,
  });
  const convert = useMutation({
    mutationFn: (ids: number[]) => convertFilesFn({ data: { fileIds: ids, ...choice } }),
    onSuccess: async (result) => {
      await client.invalidateQueries({ queryKey: ["convert"] });
      if (!result.skipped.length) close();
    },
  });
  const files = preview.data?.files ?? [];
  const chosen = files.filter((f) => !f.skip && !unticked.has(f.fileId));
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const now = sum(chosen.map((f) => f.size));
  const then = sum(chosen.map((f) => f.estimate ?? f.size));
  const seconds = chosen.every((f) => f.seconds !== undefined) ? sum(chosen.map((f) => f.seconds!)) : undefined;
  const about = (bytes: number) => m.convert_about({ size: formatBytes(bytes, locale) });

  return (
    <>
      <div className={BODY}>
        <ErrorNote error={preview.error && localize(preview.error.message)} onRetry={() => void preview.refetch()} />
        <ChoiceFields
          id={id}
          choice={choice}
          onChange={setChoice}
          sizeOf={(c) => (chosen.length ? about(sum(chosen.map((f) => f.choices[choiceKey(c)]?.size ?? f.size))) : undefined)}
        />
        {preview.isFetching && (
          <p role="status" className="m-0 text-sm text-muted">
            {m.convert_looking({ n: fileIds.length })}
          </p>
        )}
        {preview.data && (
          <>
            <div role="status" className="flex flex-col gap-1 rounded-[10px] border border-line-2 bg-panel-2 px-4 py-3">
              <p className="m-0 text-base font-semibold text-strong">
                {m.convert_totals({ n: chosen.length, now: formatBytes(now, locale), after: about(then) })}
              </p>
              <p className="m-0 text-[13px] text-soft">
                {seconds === undefined ? m.convert_timeUnknown() : m.convert_takes({ time: roughText(rough(seconds), locale) })}
              </p>
              <p className="m-0 text-xs text-muted">{m.convert_estimated()}</p>
            </div>
            <ul className="m-0 flex list-none flex-col divide-y divide-row p-0 text-[13px]">
              {files.map((f) => (
                <li key={f.fileId} className="py-1.5">
                  <label className="flex items-start gap-2 pointer-coarse:min-h-11">
                    <input
                      type="checkbox"
                      className="mt-1"
                      disabled={Boolean(f.skip)}
                      checked={!f.skip && !unticked.has(f.fileId)}
                      onChange={(e) => {
                        const next = new Set(unticked);
                        if (e.target.checked) next.delete(f.fileId);
                        else next.add(f.fileId);
                        setUnticked(next);
                      }}
                    />
                    <span className="min-w-0 flex-grow">
                      <span className="block font-mono text-xs [overflow-wrap:anywhere]">{f.file}</span>
                      {f.skip ? (
                        <span className="text-accent">{localize(f.skip)}</span>
                      ) : (
                        <span className="text-muted">
                          {m.convert_nowThen({
                            now: formatBytes(f.size, locale),
                            after: f.estimate === undefined ? "?" : about(f.estimate),
                          })}
                        </span>
                      )}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            <BackupNotes backupDays={backupDays} hardlinked={chosen.filter((f) => f.hardlinked).length} />
          </>
        )}
        <ErrorNote error={convert.error && localize(convert.error.message)} />
        {convert.data?.skipped.map((s) => (
          <p key={s.fileId} role="alert" className="m-0 text-[13px] text-accent">
            {s.file}: {localize(s.reason)}
          </p>
        ))}
      </div>
      <div className={FOOT}>
        <Button onClick={close}>{m.common_close()}</Button>
        <Button
          variant="accent"
          disabled={!chosen.length || preview.isFetching || convert.isPending}
          onClick={() => convert.mutate(chosen.map((f) => f.fileId))}
        >
          {m.convert_start({ n: chosen.length })}
        </Button>
      </div>
    </>
  );
}
