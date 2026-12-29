import { describeRule, needsMetadata, type Rule } from "@namarr/core/rules";
import { newRuleSetId } from "@namarr/db/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useVirtualizer } from "@tanstack/react-virtual";
import { type KeyboardEvent, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useConfirm, useLeaveGuard } from "~/components/ConfirmDialog";
import { GripIcon } from "~/components/icons";
import { LinkButton } from "~/components/rename/ui";
import { EXAMPLES, type Run, type Sample, useRuleRuns } from "~/components/rules/preview";
import { NEW_STEPS, StepFields } from "~/components/rules/StepFields";
import { useRules } from "~/components/rules/useRules";
import { Button, cx, ErrorNote, inputClass, PageHeader, Panel } from "~/components/ui";
import { recomputePreview } from "~/functions/jobs.functions";
import { getFormatFiles } from "~/functions/library.functions";
import { getFileFacts } from "~/functions/rename.functions";
import { diffChars, num } from "~/lib/format";
import { localeOf, useLocalize } from "~/lib/i18n";
import { remember, takeOver } from "~/lib/rename-memory";
import { downloadRules } from "~/lib/rule-file";
import { type NamedRule, nameClash, sameSteps, withIds } from "~/lib/rule-list";
import { type Search, searchNumber, searchString } from "~/lib/search";
import * as m from "~/paraglide/messages";

export const Route = createFileRoute("/formats_/rule")({
  ssr: false,
  /** `job`: opened from the rename page, with its files. `id`: the rule; without one a new or imported one. */
  validateSearch: (s: Search): { id?: string; job?: number; imported?: boolean } => ({
    id: searchString(s.id),
    job: searchNumber(s.job),
    imported: s.imported ? true : undefined,
  }),
  component: RulePage,
});

function RulePage() {
  const search = Route.useSearch();
  const { list, loaded } = useRules();
  if (!loaded) return <p role="status">{m.folders_loading()}</p>;
  const opened = search.id ? list.find((r) => r.id === search.id) : undefined;
  return <Editor key={`${search.id}|${search.imported}`} opened={opened} />;
}

function startOf(opened: NamedRule | undefined, imported: boolean | undefined): { name: string; steps: Rule[] } {
  if (opened) return { name: opened.name, steps: withIds(opened.steps) };
  const file = imported ? takeOver() : undefined;
  return file ?? { name: "", steps: withIds([NEW_STEPS.replace]) };
}

function Editor({ opened }: { opened?: NamedRule }) {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const qc = useQueryClient();
  const localize = useLocalize();
  const { saved, save } = useRules();
  const [ask, confirmDialog] = useConfirm();
  const [start] = useState(() => startOf(opened, search.imported));
  const [name, setName] = useState(start.name);
  const [steps, setSteps] = useState(start.steps);
  /** The step whose fields are open. */
  const [open, setOpen] = useState<string | undefined>(start.steps.length === 1 ? start.steps[0]!.id : undefined);
  const [removed, setRemoved] = useState<{ step: Rule; index: number }>();
  const [drag, setDrag] = useState<number>();
  /** Saved or used: leaving is then no loss. */
  const [settled, setSettled] = useState(false);

  const dirty = !settled && (name !== start.name || !sameSteps(steps, start.steps) || Boolean(search.imported));
  useLeaveGuard(dirty, ask);

  // ---------- the files the new names are shown on ----------
  const job = search.job;
  const meta = needsMetadata(steps);
  const facts = useQuery({
    queryKey: ["fileFacts", job, meta],
    queryFn: () => getFileFacts({ data: { jobId: job!, meta: meta || undefined } }),
    enabled: job !== undefined,
    placeholderData: (before) => before,
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  const library = useQuery({
    queryKey: ["ruleSamples"],
    queryFn: async () => (await Promise.all((["movie", "series"] as const).map((kind) => getFormatFiles({ data: { kind } })))).flat(),
    enabled: job === undefined,
  });
  const samples: Sample[] = useMemo(() => {
    if (job !== undefined) return facts.data ?? [];
    // A step that reads from inside a file has nothing to read from a name of the library: the examples have it
    return library.data?.length && !meta ? library.data.map((f) => ({ path: f.path })) : EXAMPLES;
  }, [job, facts.data, library.data, meta]);

  // Typing stays fluent with thousands of files: the list follows when there is time
  const slow = useDeferredValue(steps);
  const jobs = useMemo(() => [{ key: "page", samples, steps: slow }], [samples, slow]);
  const run = useRuleRuns(jobs).get("page");
  // Until the next answer the last one stays on screen; nothing can be used meanwhile
  const last = useRef<Run>({});
  if (run) last.current = run;
  const result = last.current;
  const pending = !run || slow !== steps;
  const before = result.names?.[0] ?? [];
  const after = result.names?.at(-1) ?? [];
  const changed = after.reduce((n, after, i) => n + (after === before[i] ? 0 : 1), 0);
  const single = steps.length === 1;
  const emptySearch = single && steps[0]!.type === "replace" && !steps[0]!.find;

  // ---------- steps ----------
  const update = (i: number, patch: Partial<Rule>) => setSteps(steps.map((s, k) => (k === i ? ({ ...s, ...patch } as Rule) : s)));
  const move = (from: number, to: number) => {
    if (from === to || to < 0 || to >= steps.length) return;
    const next = [...steps];
    const [step] = next.splice(from, 1);
    next.splice(to, 0, step!);
    setSteps(next);
  };
  const moveByKey = (e: KeyboardEvent<HTMLElement>, i: number) => {
    if (!e.altKey || (e.key !== "ArrowUp" && e.key !== "ArrowDown")) return;
    e.preventDefault();
    const to = e.key === "ArrowUp" ? i - 1 : i + 1;
    move(i, to);
    requestAnimationFrame(() => document.getElementById(`step-${steps[i]!.id}`)?.focus());
  };
  const drop = (i: number) => {
    setRemoved({ step: steps[i]!, index: i });
    const next = steps.filter((_, k) => k !== i);
    setSteps(next);
    if (next.length === 1) setOpen(next[0]!.id);
  };
  const add = () => {
    const step = { ...NEW_STEPS.replace, id: crypto.randomUUID() };
    setSteps([...steps, step]);
    setOpen(step.id);
  };

  // ---------- leaving ----------
  const back = () =>
    job === undefined ? navigate({ to: "/formats", search: { kind: "rules" } }) : navigate({ to: "/rename", search: { job } });

  /** The files of the rename page get these steps; everything chosen there by hand stays. */
  const use = useMutation({
    mutationFn: async (rule: string | undefined) => {
      await recomputePreview({ data: { jobId: job!, mode: "rules", rules: steps } });
      remember(job!, { rule: rule ?? "" });
    },
    onSuccess: async () => {
      setSettled(true);
      await qc.invalidateQueries({ queryKey: ["job", job] });
      await qc.invalidateQueries({ queryKey: ["items", job] });
    },
  });

  // Only once it succeeded: what the server did not take is still to lose
  const finish = (id: string | undefined) => {
    // Back only for someone still waiting here: these callbacks are not called once the page was left
    // (and the frame lets the guard see that nothing is left to lose)
    if (job !== undefined) return use.mutate(id, { onSuccess: () => void requestAnimationFrame(() => void back()) });
    setSettled(true);
    requestAnimationFrame(() => void back());
  };

  const saveRule = async () => {
    // An untouched built-in rule is taken as it is
    if (opened && !opened.own && name === opened.name && sameSteps(steps, opened.steps)) return finish(opened.id);
    let wanted = name.trim();
    let own = opened?.own ? opened.id : undefined;
    for (let clash = nameClash(wanted, saved, own); clash; clash = nameClash(wanted, saved, own)) {
      if ("replaces" in clash) {
        const ok = await ask({
          title: m.rules_replaceTitle({ name: clash.replaces.name }),
          body: m.rules_replaceBody(),
          confirm: m.rules_replaceConfirm(),
        });
        if (ok === null) return;
        own = clash.replaces.id;
        break;
      }
      const other = await ask({
        title: m.rules_builtinTitle({ name: wanted }),
        body: m.rules_builtinBody(),
        input: { label: m.rules_name(), initial: m.rules_ownCopy({ name: wanted }) },
        confirm: m.common_save(),
      });
      if (other === null) return;
      wanted = other;
      setName(other);
    }
    const id = own ?? newRuleSetId();
    const rule = { id, name: wanted, rules: steps };
    // A replaced one keeps its id, so a watch folder goes on with it; the one that was open goes if it was renamed onto it
    const others = saved.filter((r) => r.id !== id);
    save.mutate([...others, rule], { onSuccess: () => finish(id) });
  };

  const remove = async () => {
    const ok = await ask({ title: m.rules_deleteTitle({ name: opened!.name }), body: m.rules_deleteBody(), confirm: m.formats_delete() });
    if (ok === null) return;
    save.mutate(
      saved.filter((r) => r.id !== opened!.id),
      { onSuccess: () => finish(undefined) },
    );
  };

  const busy = save.isPending || use.isPending;
  const unfinished = result.error !== undefined;
  const hanging = result.slow === true;
  // What runs on the files: not a broken pattern, not a step that does nothing yet
  const usable = !pending && !hanging && !unfinished && !emptySearch && (job === undefined || changed > 0);

  return (
    <>
      <div>
        <LinkButton onClick={back}>{job === undefined ? m.rules_backToList() : m.rules_backToRename()}</LinkButton>
        <PageHeader
          title={opened ? m.rules_one() : m.rules_ownTitle()}
          subtitle={job === undefined ? m.rules_subtitleSamples() : m.rules_subtitleFiles()}
        />
      </div>
      {/* What is on its way cannot be edited: it would be lost without a word */}
      <fieldset disabled={busy} className="contents">
        <Panel aria-label={m.rules_one()} className="overflow-hidden">
          <div className="flex flex-wrap items-end gap-x-5 gap-y-2 border-b border-line px-4 py-4 sm:px-5">
            <label className="flex min-w-0 flex-[0_1_22rem] flex-col gap-1 text-[13px] text-muted">
              {m.rules_name()}
              <input
                className={cx(inputClass, "h-11 w-full text-sm")}
                value={name}
                maxLength={100}
                placeholder={m.rules_nameExample()}
                onChange={(e) => setName(e.target.value)}
              />
            </label>
            {opened && !opened.own && <p className="m-0 flex-[1_1_14rem] pb-3 text-[13px] text-muted">{m.rules_builtinNote()}</p>}
          </div>

          <ol className="m-0 list-none p-0">
            {steps.map((step, i) => {
              const isOpen = single || open === step.id;
              const out = result.names?.[i + 1]?.[0];
              const off = step.enabled === false;
              return (
                <li
                  key={step.id}
                  draggable={!single && !isOpen}
                  onDragStart={() => setDrag(i)}
                  onDragOver={(e) => e.preventDefault()}
                  onDrop={() => {
                    if (drag !== undefined) move(drag, i);
                    setDrag(undefined);
                  }}
                  className={cx("border-b border-line", isOpen && !single && "bg-active/30", drag === i && "opacity-50")}
                >
                  {!single && (
                    <div className={cx("flex flex-wrap items-center gap-x-3.5 gap-y-1 px-4 py-1.5 sm:px-5", off && "opacity-60")}>
                      <span aria-hidden="true" title={m.rules_drag()} className="cursor-grab text-faint">
                        <GripIcon />
                      </span>
                      <button
                        type="button"
                        role="switch"
                        aria-checked={!off}
                        aria-label={m.rules_active({ n: i + 1 })}
                        onClick={() => update(i, { enabled: off })}
                        className={cx(
                          "flex h-6 w-10 flex-none cursor-pointer rounded-full border-0 p-[3px] pointer-coarse:h-7 pointer-coarse:w-12",
                          off ? "justify-start bg-line-3" : "justify-end bg-accent-fill",
                        )}
                      >
                        <span className="h-[18px] w-[18px] rounded-full bg-strong pointer-coarse:h-[22px] pointer-coarse:w-[22px]" />
                      </button>
                      <button
                        type="button"
                        id={`step-${step.id}`}
                        aria-expanded={isOpen}
                        aria-keyshortcuts="Alt+ArrowUp Alt+ArrowDown"
                        onClick={() => setOpen(isOpen ? undefined : step.id)}
                        onKeyDown={(e) => moveByKey(e, i)}
                        className="min-h-9 min-w-0 flex-[1_1_12rem] cursor-pointer border-0 bg-transparent p-0 text-left text-sm font-medium text-ink pointer-coarse:min-h-11"
                      >
                        {localize(describeRule(step))}
                      </button>
                      <span className="min-w-0 flex-[1_1_14rem] font-mono text-xs text-muted [overflow-wrap:anywhere]">
                        {out === undefined ? "" : out === result.names?.[i]?.[0] ? m.rules_nothingHere() : `→ ${out}`}
                      </span>
                      <LinkButton onClick={() => setOpen(isOpen ? undefined : step.id)}>
                        {isOpen ? m.rules_close() : m.common_change()}
                      </LinkButton>
                    </div>
                  )}
                  {isOpen && (
                    <div className={cx("flex flex-col gap-3 px-4 py-4 sm:px-5", !single && "pt-1 sm:pl-[70px]")}>
                      <StepFields
                        rule={step}
                        onChange={(patch) => update(i, patch)}
                        replaceWith={(next) => setSteps(steps.map((s, k) => (k === i ? next : s)))}
                      />
                      {result.error?.ruleIndex === i && (
                        <p role="alert" className="m-0 text-sm text-danger">
                          {m.rules_patternBroken()} {localize(result.error.message)}
                        </p>
                      )}
                      {!single && (
                        <div className="flex flex-wrap items-center gap-x-4">
                          <LinkButton disabled={i === 0} aria-label={m.rules_moveUp({ n: i + 1 })} onClick={() => move(i, i - 1)}>
                            {m.rules_up()}
                          </LinkButton>
                          <LinkButton
                            disabled={i === steps.length - 1}
                            aria-label={m.rules_moveDown({ n: i + 1 })}
                            onClick={() => move(i, i + 1)}
                          >
                            {m.rules_down()}
                          </LinkButton>
                          <span className="flex-grow" />
                          <LinkButton aria-label={m.rules_remove({ n: i + 1 })} onClick={() => drop(i)}>
                            {m.rules_removeStep()}
                          </LinkButton>
                        </div>
                      )}
                    </div>
                  )}
                </li>
              );
            })}
          </ol>
          {removed && (
            <div role="status" className="flex flex-wrap items-center gap-x-3 border-b border-line px-4 text-[13px] text-muted sm:px-5">
              {m.rules_removed({ rule: localize(describeRule(removed.step)) })}
              <LinkButton
                onClick={() => {
                  const next = [...steps];
                  next.splice(Math.min(removed.index, next.length), 0, removed.step);
                  setSteps(next);
                  setOpen(removed.step.id);
                  setRemoved(undefined);
                }}
              >
                {m.common_undo()}
              </LinkButton>
            </div>
          )}
          <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2 px-4 py-3 sm:px-5">
            {(steps.length !== 1 || changed > 0) && <Button onClick={add}>{m.rules_addStep()}</Button>}
            <p role="status" className={cx("m-0 text-sm", unfinished || hanging ? "text-danger" : changed ? "text-ok" : "text-accent")}>
              {hanging
                ? m.rules_tooSlow()
                : unfinished
                  ? m.rules_patternUnfinished()
                  : emptySearch
                    ? m.rules_typeSearch()
                    : pending || (job !== undefined && facts.isPending)
                      ? m.workbench_computing()
                      : changed
                        ? m.rules_changes({ n: num(changed, localeOf()), total: num(samples.length, localeOf()), count: samples.length })
                        : m.rules_changesNone()}
            </p>
          </div>
        </Panel>
      </fieldset>

      <ErrorNote error={facts.error ?? library.error} />
      {result.names && <Names before={before} after={after} />}

      <ErrorNote error={save.error ?? use.error} />
      <Panel className="sticky bottom-4 z-20 flex flex-wrap items-center gap-2 px-4 py-3 shadow-[0_10px_30px_var(--color-shadow)] max-sm:gap-1.5 max-sm:px-3 max-sm:py-2 sm:px-5 phone:bottom-[calc(64px+env(safe-area-inset-bottom))]">
        {opened?.own && job === undefined && (
          <>
            <LinkButton className="px-2" onClick={remove} disabled={busy}>
              {m.formats_delete()}
            </LinkButton>
            <LinkButton className="px-2" onClick={() => void downloadRules(steps)}>
              {m.rules_export()}
            </LinkButton>
          </>
        )}
        <span className="flex-grow max-sm:hidden" />
        <Button size="lg" className="max-sm:flex-1 max-sm:px-2" onClick={back} disabled={busy}>
          {m.common_cancel()}
        </Button>
        {job !== undefined && (dirty || !opened) && (
          <Button size="lg" className="max-sm:flex-1 max-sm:px-2" disabled={busy || !usable} onClick={() => finish(opened?.id)}>
            {m.rules_useOnce()}
          </Button>
        )}
        <Button
          size="lg"
          variant="accent"
          className="max-sm:basis-full"
          disabled={busy || pending || hanging || unfinished || !name.trim() || (!dirty && job === undefined) || emptySearch}
          onClick={() => void saveRule()}
        >
          {job === undefined ? m.common_save() : m.rules_saveAndUse()}
        </Button>
      </Panel>
      {confirmDialog}
    </>
  );
}

/** Every file with its old and new name, what changed marked; only the rows in view are drawn. */
function Names({ before, after }: { before: string[]; after: string[] }) {
  const box = useRef<HTMLDivElement>(null);
  const rows = useVirtualizer({ count: before.length, getScrollElement: () => box.current, estimateSize: () => 36, overscan: 10 });
  useEffect(() => rows.measure(), [rows]);
  return (
    <Panel aria-label={m.rules_preview()}>
      {/* biome-ignore lint/a11y/noNoninteractiveTabindex: a box that scrolls must be reachable by keyboard */}
      <div ref={box} className="max-h-[50vh] overflow-y-auto overscroll-contain" tabIndex={0}>
        <ul className="relative m-0 list-none p-0" style={{ height: rows.getTotalSize() }}>
          {rows.getVirtualItems().map((v) => {
            const [old, next] = [before[v.index]!, after[v.index]!];
            const diff = old === next ? undefined : diffChars(old, next);
            return (
              <li
                key={v.index}
                data-index={v.index}
                ref={rows.measureElement}
                className="absolute top-0 left-0 flex w-full flex-wrap items-center gap-x-3 border-b border-row px-4 py-2 font-mono text-[13px] sm:px-5"
                style={{ transform: `translateY(${v.start}px)` }}
              >
                <span className="min-w-0 flex-[1_1_15rem] text-muted [overflow-wrap:anywhere]">
                  {diff
                    ? diff.old.map((s, i) => (
                        <span key={i} className={cx("whitespace-pre-wrap", s.changed && "rounded-[2px] bg-danger/15 text-danger")}>
                          {s.text}
                        </span>
                      ))
                    : old}
                </span>
                <span aria-hidden="true" className="text-faint">
                  →
                </span>
                <span className={cx("min-w-0 flex-[1_1_15rem] [overflow-wrap:anywhere]", diff ? "text-strong" : "text-muted")}>
                  {diff
                    ? diff.new.map((s, i) => (
                        <span key={i} className={cx("whitespace-pre-wrap", s.changed && "rounded-[2px] bg-accent/20 text-accent-soft")}>
                          {s.text}
                        </span>
                      ))
                    : next}
                </span>
              </li>
            );
          })}
        </ul>
      </div>
    </Panel>
  );
}
