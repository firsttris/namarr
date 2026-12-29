import { type Choice, type ConvertQuality, choiceKey, FORMATS, type Format, QUALITIES, type Range } from "@namarr/core/convert/options";
import { msg } from "@namarr/core/i18n";
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useId, useState } from "react";
import { useModalDialog } from "~/components/LibraryTitleModals";
import { SampleResults } from "~/components/SampleResults";
import { Button, cx, ErrorNote } from "~/components/ui";
import { convertFilesFn, getConvertEstimatesFn, listConvertFilesFn, previewConvertFn } from "~/functions/convert.functions";
import { cancelSampleFn, closeSampleFn, getSampleFn, startSampleFn } from "~/functions/sample.functions";
import { inPortions, merged, queueInPortions, WORTH_SHARE, waitsForTime } from "~/lib/convert-many";
import { choiceName, FORMAT_TEXT, QUALITY_TEXT, roughText, timeText } from "~/lib/convert-text";
import { focusFile } from "~/lib/focus-file";
import { localeOf, useLocalize } from "~/lib/i18n";
import { rough, sizeRange } from "~/lib/sample";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

/**
 * Making videos smaller: choose, see about what that gives, and start. For one file a sample can be looked at first;
 * several are listed, each with what it would become.
 */

/** A few large buttons, one of them pressed. `hint` is part of the button's name. */
function Choices<T extends string>({
  legend,
  value,
  options,
  onChange,
}: {
  legend: string;
  value: T;
  options: { value: T; label: string; hint?: string; disabled?: string }[];
  onChange: (value: T) => void;
}) {
  return (
    <fieldset className="m-0 flex min-w-0 flex-col gap-1.5 border-0 p-0">
      <legend className="mb-1.5 p-0 text-[13px] font-medium text-muted">{legend}</legend>
      <div className="flex flex-wrap gap-2">
        {options.map((o) => (
          <button
            key={o.value}
            type="button"
            aria-pressed={o.value === value}
            disabled={Boolean(o.disabled)}
            onClick={() => onChange(o.value)}
            className={cx(
              "min-h-[62px] flex-[1_1_150px] cursor-pointer rounded-lg border px-3 py-2 text-left disabled:cursor-default disabled:opacity-60",
              o.value === value ? "border-accent bg-accent/10 text-accent" : "border-btn-line bg-panel-2 text-ink hover:border-line-hover",
            )}
          >
            <span className="block text-sm font-medium">{o.label}</span>
            <span className="block text-xs">{o.disabled ?? o.hint}</span>
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function Figure({ label, value, accent }: { label: string; value: string; accent?: boolean }) {
  return (
    <div>
      <dt className="text-xs text-muted">{label}</dt>
      <dd className={cx("m-0 text-xl font-semibold", accent ? "text-accent" : "text-strong")}>{value}</dd>
    </div>
  );
}

/** The dialog with its head: the title, what it is about, and the way out. */
function Frame({ about, onClose, children }: { about: string; onClose: () => void; children: ReactNode }) {
  const id = useId();
  const { dialog, handleBackdropClick } = useModalDialog(onClose);
  const close = () => dialog.current?.close();
  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: native <dialog showModal> handles Escape keyboard dismissal
    <dialog
      ref={dialog}
      aria-labelledby={`${id}-h`}
      onClose={onClose}
      onClick={handleBackdropClick}
      className="m-auto max-h-[calc(100dvh-24px)] w-[min(640px,calc(100vw-16px))] overflow-hidden rounded-xl border border-btn-line bg-panel p-0 text-ink open:flex open:flex-col"
    >
      <div className="flex min-h-0 flex-col gap-[18px] overflow-y-auto px-4 py-5 sm:px-6">
        <div className="flex items-start justify-between gap-3">
          <div className="min-w-0">
            <h2 id={`${id}-h`} className="m-0 text-xl font-semibold text-strong">
              {m.sample_open()}
            </h2>
            <p className="m-0 text-muted [overflow-wrap:anywhere]">{about}</p>
          </div>
          <button
            type="button"
            aria-label={m.common_close()}
            onClick={close}
            className="grid h-11 w-11 flex-none cursor-pointer place-items-center rounded-lg border-0 bg-transparent text-muted hover:text-strong"
          >
            <svg aria-hidden="true" width="18" height="18" viewBox="0 0 18 18" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
              <path d="M3 3l12 12M15 3L3 15" />
            </svg>
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function ChoiceFields({
  choice,
  onChange,
  sizeOf,
  missing,
}: {
  choice: Choice;
  onChange: (choice: Choice) => void;
  /** About the size for a choice, as text. */
  sizeOf: (choice: Choice) => string | undefined;
  missing?: Partial<Record<Format, string>>;
}) {
  return (
    <>
      <Choices
        legend={m.sample_format()}
        value={choice.format}
        onChange={(format) => onChange({ ...choice, format })}
        options={FORMATS.map((f) => ({ value: f, label: FORMAT_TEXT[f][0](), hint: FORMAT_TEXT[f][1](), disabled: missing?.[f] }))}
      />
      <Choices<ConvertQuality>
        legend={m.sample_quality()}
        value={choice.quality}
        onChange={(quality) => onChange({ ...choice, quality })}
        options={QUALITIES.map((q) => ({ value: q, label: QUALITY_TEXT[q](), hint: sizeOf({ ...choice, quality: q }) }))}
      />
    </>
  );
}

function Figures({ label, after, saves, time }: { label: string; after: string; saves: string; time: string }) {
  return (
    <dl aria-live="polite" aria-label={label} className="m-0 flex flex-wrap gap-x-8 gap-y-3 rounded-lg bg-bg p-4">
      <Figure label={m.convert_after()} value={after} />
      <Figure label={m.convert_youSave()} value={saves} accent />
      <Figure label={m.convert_duration()} value={time} />
    </dl>
  );
}

/** `name`: the film or episode, or what the files have in common (a season, a selection). */
export function ConvertDialog({ fileIds, name, onClose }: { fileIds: number[]; name: string; onClose: () => void }) {
  return fileIds.length === 1 ? (
    <One fileId={fileIds[0]!} name={name} onClose={onClose} />
  ) : (
    <Many fileIds={fileIds} name={name} onClose={onClose} />
  );
}

function One({ fileId, name, onClose }: { fileId: number; name: string; onClose: () => void }) {
  const locale = localeOf();
  const localize = useLocalize();
  const client = useQueryClient();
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
  // Everything that keeps a file from being converted, also what only the file says
  const check = useQuery({
    queryKey: ["convert-preview", fileId, choice.format],
    queryFn: () => previewConvertFn({ data: { fileIds: [fileId], ...choice } }),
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
      if (result.skipped.length) return;
      onClose();
      // After the dialog has handed the focus back to its button, which is gone by now
      setTimeout(() => focusFile(fileId));
    },
  });

  const state = sample.data;
  const found = estimates.data;
  const checked = check.data?.files[0];
  const variants = state?.session?.variants ?? [];
  const running = variants.find((v) => v.state === "running");
  const measured = variants.find((v) => v.key === choiceKey(choice) && v.state === "done")?.estimate;
  const refused = found?.refused ?? state?.refused ?? (checked?.blocked ? checked.skip : undefined);
  const size = state?.size ?? found?.size;
  const instant = found?.choices[choiceKey(choice)];
  const missing: Partial<Record<Format, string>> = {
    h265: state && !state.can.h265 ? m.sample_noH265() : undefined,
    av1: state && !state.can.av1 ? m.sample_noAv1() : undefined,
  };

  const bytes = (value: number) => m.convert_about({ value: formatBytes(value, locale) });
  const span = (range: Range) => m.convert_about({ value: sizeRange(range, locale) });
  // A measured sample says more than the guess, unless its scenes differ too much to say anything
  const tried = measured && measured.verdict !== "unsure" ? measured.size : undefined;
  const then = tried ? (tried.low + tried.high) / 2 : instant?.size;
  const small = then !== undefined && size !== undefined && then >= size * WORTH_SHARE;
  const after = tried ? span(tried) : instant?.size !== undefined ? bytes(instant.size) : m.convert_unknown();
  const saves = then === undefined || size === undefined ? m.convert_unknown() : small ? m.convert_hardly() : bytes(size - then);
  const time = measured
    ? m.convert_about({ value: timeText(measured.time, locale) })
    : instant?.seconds
      ? m.convert_about({ value: roughText(rough(instant.seconds), locale) })
      : m.convert_measuring();
  const canStart = found && state && checked && !refused && state.can.ffmpeg && !missing[choice.format];

  return (
    <Frame about={size === undefined ? name : `${name} · ${m.convert_now({ size: formatBytes(size, locale) })}`} onClose={onClose}>
      {(estimates.isPending || sample.isPending) && (
        <p role="status" className="m-0 text-sm text-muted">
          {m.sample_reading()}
        </p>
      )}
      <ErrorNote error={estimates.error && localize(estimates.error.message)} onRetry={() => void estimates.refetch()} />
      <ErrorNote error={sample.error && localize(sample.error.message)} onRetry={() => void sample.refetch()} />
      <ErrorNote error={check.error && localize(check.error.message)} onRetry={() => void check.refetch()} />
      {refused && (
        <p role="alert" className="m-0 rounded-lg bg-panel-2 px-4 py-3 text-sm text-accent">
          {localize(refused)}
        </p>
      )}
      {state && !state.can.ffmpeg && <p className="m-0 text-sm text-accent">{m.sample_noFfmpeg()}</p>}
      {found && !refused && (
        <>
          <ChoiceFields
            choice={choice}
            onChange={setChoice}
            missing={missing}
            sizeOf={(c) => {
              const estimate = found.choices[choiceKey(c)]?.size;
              return estimate === undefined ? undefined : bytes(estimate);
            }}
          />
          <Figures label={choiceName(choice)} after={after} saves={saves} time={time} />
          <p className="m-0 text-[13px] text-muted">
            {measured ? m.convert_measuredNote() : m.convert_estimatedNote()} {m.convert_keepsNote()} {m.convert_freeNote()}
          </p>
          {small && <p className="m-0 text-[13px] text-accent">{m.convert_hardlySmaller()}</p>}
          {measured?.verdict === "unsure" && <p className="m-0 text-[13px] text-accent">{m.sample_unsure()}</p>}
          {found.hardlinked && <p className="m-0 text-[13px] text-accent">{m.convert_hardlinked()}</p>}
          {found.newName && (
            <p className="m-0 text-[13px] text-muted [overflow-wrap:anywhere]">{m.convert_newName({ name: found.newName })}</p>
          )}
          {state?.reducedColor && <p className="m-0 text-[13px] text-muted">{m.sample_reducedColor()}</p>}
          {state?.repack && <p className="m-0 text-[13px] text-muted">{m.sample_repack()}</p>}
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
      {canStart && (
        <div className="flex flex-wrap gap-2">
          <Button variant="accent" className="min-h-11" disabled={convert.isPending} onClick={() => convert.mutate()}>
            {m.sample_open()}
          </Button>
          <Button className="min-h-11" onClick={() => start.mutate()} disabled={Boolean(running || state.busy) || start.isPending}>
            {m.sample_start()}
          </Button>
        </div>
      )}
      {state?.session && <SampleResults state={state} session={state.session} onCancel={() => cancel.mutate(fileId)} />}
      {running && <p className="m-0 text-xs text-muted">{m.sample_close()}</p>}
      {state?.session && !running && (
        <Button className="self-start" onClick={() => remove.mutate()} disabled={remove.isPending}>
          {m.sample_delete()}
        </Button>
      )}
    </Frame>
  );
}

/** So many files are looked at with one call, so that the dialog says how far it is. */
const PORTION = 10;
/** The most one call of the server takes. */
const AT_ONCE = 1000;

function Many({ fileIds, name, onClose }: { fileIds: number[]; name: string; onClose: () => void }) {
  const locale = localeOf();
  const localize = useLocalize();
  const client = useQueryClient();
  const [choice, setChoice] = useState<Choice>({ format: "h265", quality: "balanced" });
  const [unticked, setUnticked] = useState<ReadonlySet<number>>(new Set());
  const { format } = choice;
  // What only the files themselves say, a few at a time; closing the dialog stops it
  const checks = useInfiniteQuery({
    queryKey: ["convert-preview", fileIds, format],
    queryFn: ({ pageParam }) => previewConvertFn({ data: { fileIds: fileIds.slice(pageParam, pageParam + PORTION), ...choice } }),
    initialPageParam: 0,
    getNextPageParam: (_last, _pages, at) => (at + PORTION < fileIds.length ? at + PORTION : undefined),
    refetchOnWindowFocus: false,
    gcTime: 0,
  });
  const checked = (checks.data?.pages ?? []).flatMap((p) => p.files);
  // At once, from what the library knows: name, size and what each choice would give
  const list = useQuery({
    queryKey: ["convert-list", fileIds, format],
    queryFn: async () => {
      const answers = await Promise.all(
        inPortions(fileIds, AT_ONCE).map((ids) => listConvertFilesFn({ data: { fileIds: ids, ...choice } })),
      );
      return { files: answers.flatMap((a) => a.files) };
    },
    // Asked again while the speed of this machine is being measured, for what only a look at a file knows of too
    refetchInterval: (q) =>
      q.state.dataUpdateCount < 20 && waitsForTime(merged(q.state.data?.files ?? [], checked, choice)) ? 3000 : false,
    gcTime: 0,
  });
  const { hasNextPage, isFetching, isError, fetchNextPage } = checks;
  useEffect(() => {
    if (hasNextPage && !isFetching && !isError) void fetchNextPage();
  }, [hasNextPage, isFetching, isError, fetchNextPage]);
  // Once more when every file has been looked at: what that found out about unread ones is in the list then
  const all = Boolean(checks.data) && !hasNextPage;
  const { refetch } = list;
  useEffect(() => {
    if (all) void refetch();
  }, [all, refetch]);
  // What got into the queue, also where it broke off in the middle
  const [queued, setQueued] = useState<{ ids: ReadonlySet<number>; count: number }>({ ids: new Set(), count: 0 });
  const convert = useMutation({
    mutationFn: (ids: number[]) => queueInPortions(ids, AT_ONCE, (portion) => convertFilesFn({ data: { fileIds: portion, ...choice } })),
    onSuccess: async (result) => {
      setQueued((old) => ({ ids: new Set([...old.ids, ...result.sent]), count: old.count + result.queued }));
      await client.invalidateQueries({ queryKey: ["convert"] });
      if (result.skipped.length || result.error) {
        // Still pending meanwhile: what is queued now is left out before the button can be pressed again
        await client.invalidateQueries({ queryKey: ["convert-list"] });
        return;
      }
      onClose();
      // Where the button that opened the dialog is gone, the focus would fall to the top of the page
      setTimeout(() => {
        if (document.activeElement === document.body) document.querySelector<HTMLElement>("main")?.focus({ preventScroll: true });
      });
    },
  });
  const files = merged(list.data?.files ?? [], checked, choice).map((f) =>
    queued.ids.has(f.fileId) && !f.skip ? { ...f, skip: msg("convert_skip_queued") } : f,
  );
  const chosen = files.filter((f) => !f.skip && !unticked.has(f.fileId));
  const done = Math.min(fileIds.length, checked.length);
  const error = list.error ?? checks.error;
  const sum = (list: number[]) => list.reduce((a, b) => a + b, 0);
  const now = sum(chosen.map((f) => f.size));
  // What cannot be estimated is said, not counted as saving nothing
  const estimable = chosen.filter((f) => f.estimate !== undefined);
  const unestimated = chosen.length - estimable.length;
  const before = sum(estimable.map((f) => f.size));
  const then = sum(estimable.map((f) => f.estimate!));
  // The time is often known where the size is not: it counts
  const timed = chosen.filter((f) => f.seconds !== undefined);
  const untimed = chosen.length - timed.length;
  const measuring = estimable.some((f) => f.seconds === undefined);
  const seconds = timed.length ? sum(timed.map((f) => f.seconds!)) : undefined;
  const hardlinked = chosen.filter((f) => f.hardlinked).length;
  const formatCount = (value: number) => new Intl.NumberFormat(locale).format(value);
  const bytes = (value: number) => m.convert_about({ value: formatBytes(value, locale) });
  const toggle = (fileId: number, ticked: boolean) =>
    setUnticked((old) => {
      const next = new Set(old);
      if (ticked) next.delete(fileId);
      else next.add(fileId);
      return next;
    });

  return (
    <Frame about={`${name} · ${m.convert_now({ size: formatBytes(now, locale) })}`} onClose={onClose}>
      <ErrorNote
        error={error && localize(error.message)}
        onRetry={() => void (list.error ? list.refetch() : checks.data ? checks.fetchNextPage() : checks.refetch())}
      />
      <ChoiceFields
        choice={choice}
        onChange={setChoice}
        sizeOf={(c) => {
          const sizes = chosen.flatMap((f) => f.choices[choiceKey(c)]?.size ?? []);
          return sizes.length ? bytes(sum(sizes)) : undefined;
        }}
      />
      {list.isPending && (
        <p role="status" className="m-0 text-sm text-muted">
          {m.sample_reading()}
        </p>
      )}
      {list.data && done < fileIds.length && (
        <p role="status" className="m-0 text-sm text-muted">
          {m.convert_checked({ n: formatCount(done), total: formatCount(fileIds.length) })}
        </p>
      )}
      {list.data && (
        <>
          <Figures
            label={choiceName(choice)}
            after={estimable.length ? bytes(then) : m.convert_unknown()}
            saves={estimable.length ? bytes(Math.max(0, before - then)) : m.convert_unknown()}
            time={
              measuring
                ? m.convert_measuring()
                : seconds === undefined
                  ? m.convert_unknown()
                  : m.convert_about({ value: roughText(rough(seconds), locale) })
            }
          />
          <p className="m-0 text-[13px] text-muted">
            {m.convert_estimatedNote()} {m.convert_keepsNote()} {m.convert_freeNote()}
          </p>
          {unestimated > 0 && (
            <p className="m-0 text-[13px] text-accent">
              {m.convert_noEstimate({ n: unestimated })}
              {untimed > 0 && !measuring && ` ${m.convert_noTime({ n: untimed })}`}
            </p>
          )}
          {hardlinked > 0 && <p className="m-0 text-[13px] text-accent">{m.convert_hardlinkedSome({ n: hardlinked })}</p>}
          <ul className="m-0 flex list-none flex-col divide-y divide-row p-0 text-[13px]">
            {files.map((f) => (
              <li key={f.fileId} className="py-1.5">
                <label className="flex items-start gap-2 pointer-coarse:min-h-11">
                  <input
                    type="checkbox"
                    className="mt-1"
                    disabled={Boolean(f.skip)}
                    checked={!f.skip && !unticked.has(f.fileId)}
                    onChange={(e) => toggle(f.fileId, e.target.checked)}
                  />
                  <span className="min-w-0 flex-grow">
                    <span className="block font-mono text-xs [overflow-wrap:anywhere]">{f.file}</span>
                    {f.skip ? (
                      <span className="text-accent">{localize(f.skip)}</span>
                    ) : (
                      <span className="text-muted">
                        {m.convert_nowThen({
                          now: formatBytes(f.size, locale),
                          after: f.estimate === undefined ? m.convert_unknown() : bytes(f.estimate),
                        })}
                      </span>
                    )}
                  </span>
                </label>
              </li>
            ))}
          </ul>
        </>
      )}
      <ErrorNote error={convert.error && localize(convert.error.message)} />
      {convert.data?.error && (
        <p role="alert" className="m-0 text-[13px] text-danger">
          {m.convert_brokeOff({ n: queued.count, reason: localize(convert.data.error) })}
        </p>
      )}
      {convert.data?.skipped.map((s) => (
        <p key={s.fileId} role="alert" className="m-0 text-[13px] text-accent">
          {s.file}: {localize(s.reason)}
        </p>
      ))}
      <div>
        <Button
          variant="accent"
          className="min-h-11"
          disabled={!chosen.length || convert.isPending}
          onClick={() => convert.mutate(chosen.map((f) => f.fileId))}
        >
          {m.convert_start({ n: chosen.length })}
        </Button>
      </div>
    </Frame>
  );
}
