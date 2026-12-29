import { firstError, formatPath, scanTemplate, traceValues } from "@namarr/core/formatter";
import { explainName } from "@namarr/core/formatter/explain";
import { FORMAT_KINDS, type FormatKind, formatsOf, type NameFormat, newFormatId } from "@namarr/db/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { askDiscard, useConfirm, useLeaveGuard } from "~/components/ConfirmDialog";
import { FolderBrowser } from "~/components/FolderBrowser";
import { Blocks } from "~/components/format/Blocks";
import { NewName, OldName } from "~/components/format/Coloured";
import { FormatField } from "~/components/format/FormatField";
import { useFormatField } from "~/components/format/useFormatField";
import { Why } from "~/components/format/Why";
import { RuleSetList } from "~/components/RuleSets";
import { Tabs, tabId, tabPanelId } from "~/components/Tabs";
import { COLLECTION_FOLDER } from "~/components/TemplateEditor";
import { Button, buttonClass, cx, ErrorNote, inputClass, PageHeader, Panel } from "~/components/ui";
import { getFormatFiles, getSettingsFn, inferLibraryFormat, recognizeFormatFile, saveFormats } from "~/functions/library.functions";
import { SAMPLE_ALBUM, SAMPLE_EPISODE, SAMPLE_MOVIE } from "~/lib/samples";
import { type Search, searchEnum, searchString } from "~/lib/search";
import * as m from "~/paraglide/messages";
import type { FormatFile } from "~/server/format-files.server";

const TABS = [...FORMAT_KINDS, "rules"] as const;
type Tab = (typeof TABS)[number];

export const Route = createFileRoute("/formats")({
  validateSearch: (s: Search): { kind?: Tab; id?: string } => ({
    kind: searchEnum(TABS)(s.kind),
    id: searchString(s.id),
  }),
  loader: () => getSettingsFn(),
  component: Formats,
});

type Stored = { formats: NameFormat[]; defaultFormats: Partial<Record<FormatKind, string>> };

/** What of a format can be changed. */
const contentOf = (f: NameFormat) => JSON.stringify([f.name, f.template]);

const kindLabel = (kind: FormatKind) => (kind === "movie" ? m.common_movies() : kind === "series" ? m.common_series() : m.common_albums());

const defaultOf = (stored: Stored, kind: FormatKind) => {
  const all = formatsOf(stored, kind);
  return all.find((f) => f.id === (stored.defaultFormats[kind] ?? "jellyfin")) ?? all.find((f) => f.id === "jellyfin") ?? all[0]!;
};

function Formats() {
  const initial = Route.useLoaderData();
  const search = Route.useSearch();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data = initial } = useQuery({ queryKey: ["settings"], queryFn: () => getSettingsFn(), initialData: initial });
  const stored: Stored = { formats: data.formats, defaultFormats: data.defaultFormats };
  const isDefault = (f: NameFormat) => defaultOf(stored, f.kind).id === f.id;

  const urlKind = search.kind === "rules" ? undefined : (search.kind ?? "movie");
  /** The format the address names; without one the default of its kind. */
  const selected = () => (urlKind ? (formatsOf(stored, urlKind).find((f) => f.id === search.id) ?? defaultOf(stored, urlKind)) : undefined);
  // An unsaved new format lives only here until it is saved.
  const [draft, setDraft] = useState<NameFormat | null>(() => (selected() ? { ...selected()! } : null));
  /** Its content as opened; null: never saved and worth keeping (a detected format). */
  const [opened, setOpened] = useState<string | null>(() => (draft ? contentOf(draft) : null));
  const [detecting, setDetecting] = useState(false);
  const show = (f: NameFormat | null | undefined, asOpened = f ? contentOf(f) : null) => {
    setDraft(f ? { ...f } : null);
    setOpened(asOpened);
    setDetecting(false);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only react to a different selection
  useEffect(() => show(selected()), [search.kind, search.id]);
  // A detected format can be of another kind than the address names
  const tab: Tab = draft?.kind ?? (search.kind === "rules" ? "rules" : urlKind!);
  /** The test files chosen on each tab: they stay while going from format to format. */
  const [tests, setTests] = useState<Partial<Record<FormatKind, Tests>>>({});

  // On small screens the editor comes after the row of formats: bring what was chosen into view
  const editor = useRef<HTMLDivElement>(null);
  const editing = detecting ? "detect" : draft?.id;
  const chosen = useRef(false);
  // biome-ignore lint/correctness/useExhaustiveDependencies: search.id only tells an arrival apart
  useEffect(() => {
    // Not on arriving: the page starts at its top, unless the address names a format
    const first = !chosen.current;
    chosen.current = true;
    if (!editing || (first && !search.id) || window.matchMedia("(min-width: 80rem)").matches) return;
    editor.current?.scrollIntoView({ block: "start" });
    editor.current?.focus({ preventScroll: true });
  }, [editing]);

  const store = useMutation({
    /** `open`: the format to show afterwards; null: none (it was deleted). */
    mutationFn: (next: Stored & { open: NameFormat | null; kind: FormatKind }) =>
      saveFormats({ data: { formats: next.formats, defaultFormats: next.defaultFormats } }),
    onSuccess: async (_, next) => {
      // The list first, so the format opened next is already in it.
      await qc.invalidateQueries({ queryKey: ["settings"] });
      await navigate({ to: "/formats", resetScroll: false, search: { kind: next.kind, id: next.open?.id } });
    },
  });

  const own = (f: NameFormat) => !f.builtin;
  const [ask, confirmDialog] = useConfirm();
  const dirty = draft !== null && own(draft) && contentOf(draft) !== opened;
  useLeaveGuard(dirty && !store.isPending, ask, true);
  const mayReplace = async () => !dirty || (await askDiscard(ask));
  const create = async (kind: FormatKind) => {
    if (!(await mayReplace())) return;
    show({ id: newFormatId(), kind, name: m.formats_new(), template: defaultOf(stored, kind).template });
  };
  /** Takes unsaved changes along, so nothing is lost. */
  const copy = (d: NameFormat) => {
    const next = { id: newFormatId(), kind: d.kind, name: m.formats_copyOf({ name: d.name }), template: d.template };
    show(next, dirty ? null : contentOf(next));
  };
  const saveDraft = (d: NameFormat) => {
    const clean = { id: d.id, name: d.name, kind: d.kind, template: d.template };
    const exists = stored.formats.some((f) => f.id === d.id);
    const formats = exists ? stored.formats.map((f) => (f.id === d.id ? clean : f)) : [...stored.formats, clean];
    store.mutate({ ...stored, formats, open: clean, kind: d.kind }, { onSuccess: () => setOpened(contentOf(clean)) });
  };
  const remove = (d: NameFormat) => {
    const formats = stored.formats.filter((f) => f.id !== d.id);
    store.mutate(
      { ...stored, formats, open: null, kind: d.kind },
      // The address may name no format already: then nothing else shows the default
      { onSuccess: () => show(defaultOf({ ...stored, formats }, d.kind)) },
    );
  };
  const makeDefault = (d: NameFormat) =>
    store.mutate({ ...stored, defaultFormats: { ...stored.defaultFormats, [d.kind]: d.id }, open: d, kind: d.kind });

  const openTab = async (next: Tab) => {
    if (next !== (search.kind ?? "movie") || search.id) return navigate({ to: "/formats", search: { kind: next } });
    // The address is there already (a new format of another kind, "Detect"): no navigation shows it
    if (next === "rules") {
      if (!(await mayReplace())) return;
      return show(null);
    }
    if (await mayReplace()) show(defaultOf(stored, next));
  };

  return (
    <>
      <PageHeader title={m.formats_title()} subtitle={m.formats_subtitle()}>
        <Button size="lg" onClick={() => setDetecting(true)}>
          {m.formats_infer()}
        </Button>
      </PageHeader>
      <Tabs
        label={m.formats_tabs()}
        prefix="formats"
        tabs={TABS.map((id) => ({ id, label: id === "rules" ? m.ruleSets_title() : kindLabel(id) }))}
        value={tab}
        onChange={openTab}
      />
      <div role="tabpanel" id={tabPanelId("formats", tab)} aria-labelledby={tabId("formats", tab)} className="flex min-w-0 flex-col gap-4">
        {tab === "rules" && !detecting ? (
          <Panel className="flex flex-col p-2" aria-labelledby="rulesets-h" role="group">
            <div className="flex flex-col gap-1 px-3 py-2">
              <h2 id="rulesets-h" className="m-0 text-sm font-semibold">
                {m.ruleSets_title()}
              </h2>
              <p className="m-0 text-xs text-muted">
                {m.ruleSets_hint()}{" "}
                <Link to="/rename" search={{ mode: "rules" }}>
                  {m.workbench_title()}
                </Link>
              </p>
            </div>
            <RuleSetList />
          </Panel>
        ) : (
          <>
            {tab !== "rules" && (
              <div role="group" aria-label={kindLabel(tab)} className="flex flex-wrap items-center gap-2">
                {/* Own formats first, then the built-in ones */}
                {[...formatsOf(stored, tab)]
                  .sort((a, b) => Number(a.builtin ?? false) - Number(b.builtin ?? false))
                  .map((f) => {
                    const current = !detecting && draft?.id === f.id;
                    return (
                      <Link
                        key={f.id}
                        to="/formats"
                        search={{ kind: tab, id: f.id }}
                        resetScroll={false}
                        // Its address is open already (a new format, "Detect"): no navigation shows it
                        onClick={async () => {
                          if (search.kind === tab && search.id === f.id && !current && (await mayReplace())) show(f);
                          // The default without an id in the address
                          else if (!search.id && selected()?.id === f.id && !current && (await mayReplace())) show(f);
                        }}
                        aria-current={current ? "page" : undefined}
                        className={formatButton(current)}
                      >
                        <span>{f.name}</span>
                        {isDefault(f) && <span className="font-normal text-muted">· {m.formats_default()}</span>}
                      </Link>
                    );
                  })}
                {draft && !stored.formats.some((f) => f.id === draft.id) && !draft.builtin && (
                  <span aria-current="page" className={formatButton(!detecting)}>
                    {draft.name}
                  </span>
                )}
                <Button size="lg" className="border-dashed !bg-transparent" onClick={() => create(tab)}>
                  {m.formats_add()}
                </Button>
              </div>
            )}
            <div ref={editor} tabIndex={-1} className="min-w-0 scroll-mt-4 outline-none">
              {detecting ? (
                <Detect
                  onClose={() => setDetecting(false)}
                  onUse={async (kind, template, name) => {
                    if (await mayReplace()) show({ id: newFormatId(), kind, name, template }, null);
                  }}
                  onDefault={async (f) => {
                    if (!(await mayReplace())) return;
                    show(f);
                    makeDefault(f);
                  }}
                  isDefault={isDefault}
                  formats={stored}
                />
              ) : (
                draft && (
                  <Editor
                    key={draft.id}
                    tests={tests[draft.kind] ?? NO_TESTS}
                    onTests={(change) => setTests((all) => ({ ...all, [draft.kind]: change(all[draft.kind] ?? NO_TESTS) }))}
                    draft={draft}
                    onChange={setDraft}
                    dirty={dirty}
                    isNew={!draft.builtin && !stored.formats.some((f) => f.id === draft.id)}
                    saved={stored.formats.some((f) => f.id === draft.id)}
                    isDefault={isDefault(draft)}
                    busy={store.isPending}
                    error={store.error}
                    onSave={() => saveDraft(draft)}
                    onDefault={() => makeDefault(draft)}
                    onCopy={() => copy(draft)}
                    onDelete={async () => {
                      const ok = await ask({ title: m.formats_confirmDelete({ name: draft.name }), confirm: m.formats_delete() });
                      if (ok !== null) remove(draft);
                    }}
                  />
                )
              )}
            </div>
          </>
        )}
      </div>
      {confirmDialog}
    </>
  );
}

const formatButton = (current: boolean) =>
  buttonClass({ size: "lg", className: cx("gap-1.5 !px-3.5", current && "!border-accent !bg-selected !text-accent") });

/** The sample as the server would give a file of the library: what the page shows while there is none. */
const sampleFile = (kind: FormatKind): FormatFile => {
  const { original, parsed, match } = kind === "movie" ? SAMPLE_MOVIE : kind === "album" ? SAMPLE_ALBUM : SAMPLE_EPISODE;
  const { best, episodes, track } = match as typeof match & { track?: FormatFile["input"]["track"] };
  return { path: original, input: { parsed, match: best, episodes, track, original }, unloaded: [], recognised: true };
};

type Tests = { own: FormatFile[]; chosen?: string };
const NO_TESTS: Tests = { own: [] };

type EditorProps = {
  draft: NameFormat;
  tests: Tests;
  onTests: (change: (tests: Tests) => Tests) => void;
  onChange: (draft: NameFormat) => void;
  dirty: boolean;
  isNew: boolean;
  saved: boolean;
  isDefault: boolean;
  busy: boolean;
  error: unknown;
  onSave: () => void;
  onDefault: () => void;
  onCopy: () => void;
  onDelete: () => void;
};

function Editor({
  draft,
  tests,
  onTests,
  onChange,
  dirty,
  isNew,
  saved,
  isDefault,
  busy,
  error,
  onSave,
  onDefault,
  onCopy,
  onDelete,
}: EditorProps) {
  const { kind, template, builtin } = draft;
  const [hot, setHot] = useState("");
  const field = useFormatField(kind, template, (next) => onChange({ ...draft, template: next }));

  // ---------- the files to show the format on ----------
  const library = useQuery({ queryKey: ["formatFiles", kind], queryFn: () => getFormatFiles({ data: { kind } }), staleTime: 60_000 });
  const [picking, setPicking] = useState(false);
  const { own: ownFiles, chosen: chosenPath } = tests;
  /** The file chosen last: an earlier one that takes longer to recognise must not take its place. */
  const wanted = useRef<string>(undefined);
  const recognise = useMutation({
    mutationFn: (path: string) => recognizeFormatFile({ data: { kind, path } }),
    onSuccess: (file, path) => {
      const latest = wanted.current === path;
      onTests((t) => ({ own: [...t.own.filter((f) => f.path !== file.path), file], chosen: latest ? file.path : t.chosen }));
      if (latest) setPicking(false);
    },
  });
  const samples = library.data?.length === 0;
  const files = [...(library.data?.length ? library.data : library.isPending ? [] : [sampleFile(kind)]), ...ownFiles];
  const file = files.find((f) => f.path === chosenPath) ?? files[0];

  // The file's own values: they stand whatever the format is like
  const values = useMemo(() => file && traceValues(file.input).values, [file]);

  // ---------- what the format makes of them ----------
  // A mistake that stays is said; while it is typed the last result stands
  const readable = field.error ? undefined : field.lastValid;
  const explanation = useMemo(
    () => (readable === undefined || !file ? undefined : explainName(readable, file.input, file.path)),
    [readable, file],
  );
  const { missing, unused } = useMemo(() => {
    // Positions count only for the template on screen
    if (!explanation || readable !== template) return { missing: new Set<number>(), unused: [] };
    const gone = explanation.rows.flatMap((r) => (r.type === "token" && !r.value ? [r.start] : []));
    return { missing: new Set(gone), unused: explanation.unused };
  }, [explanation, readable, template]);

  const valid = !firstError(scanTemplate(template).problems) && Boolean(template.trim()) && Boolean(draft.name.trim());
  return (
    <form
      className="flex flex-wrap items-start gap-4"
      aria-label={draft.name}
      onSubmit={(e) => {
        e.preventDefault();
        if (!builtin && valid) onSave();
      }}
    >
      <div className="flex min-w-0 flex-[999_1_34rem] flex-col gap-4">
        <Panel aria-labelledby="format-h">
          <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1 px-4 pt-3.5 pb-1.5 sm:px-5">
            <h2 id="format-h" className="m-0 text-base font-semibold">
              {m.formats_format()}
            </h2>
            <span className="flex-grow text-[13px] text-accent">{dirty || isNew ? m.formats_unsaved() : ""}</span>
            <span className="text-[13px] text-muted">{builtin ? m.formats_hintBuiltin() : m.formats_hintType()}</span>
          </div>
          {!builtin && (
            <label className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 pb-3 text-[13px] text-muted sm:px-5">
              {m.common_name()}
              <input
                className={cx(inputClass, "h-11 flex-[0_1_20rem] text-sm")}
                value={draft.name}
                onChange={(e) => onChange({ ...draft, name: e.target.value })}
                required
              />
            </label>
          )}
          <div className="px-4 pb-3.5 sm:px-5">
            <FormatField
              field={field}
              id="tpl"
              readOnly={builtin}
              hot={hot}
              onHot={setHot}
              values={values}
              unloaded={file?.unloaded}
              unused={unused}
              missing={missing}
            />
          </div>
          <div className="flex flex-col gap-3 border-t border-line px-4 py-3.5 sm:px-5">
            <div>
              <div className="mb-1 text-xs text-muted">{m.formats_file()}</div>
              <div className="font-mono text-[13px] leading-6 [overflow-wrap:anywhere]">
                {explanation ? <OldName explanation={explanation} hot={hot} onHot={setHot} /> : file?.input.original}
              </div>
            </div>
            <div>
              <div className="mb-1 text-xs text-muted">{m.formats_becomes()}</div>
              <div data-testid="new-name" className="font-mono text-[15px] leading-7 [overflow-wrap:anywhere]">
                {explanation ? (
                  <NewName explanation={explanation} hot={hot} onHot={setHot} />
                ) : (
                  <span className="text-muted">{field.error ? m.formats_fixFirst() : m.formats_loadingFiles()}</span>
                )}
              </div>
            </div>
            {file && !file.recognised && <p className="m-0 text-[13px] text-muted">{m.formats_notRecognised()}</p>}
          </div>
        </Panel>

        {explanation && file && readable !== undefined && (
          <Why explanation={explanation} template={readable} unloaded={file.unloaded} hot={hot} onHot={setHot} />
        )}

        <Panel aria-labelledby="tests-h" className="overflow-hidden">
          <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 px-4 pt-3 pb-2 sm:px-5">
            <h2 id="tests-h" className="m-0 text-base font-semibold">
              {m.formats_testFiles()}
            </h2>
            <Button size="sm" aria-expanded={picking} onClick={() => setPicking(!picking)}>
              {m.formats_ownFile()}
            </Button>
          </div>
          {samples && <p className="m-0 px-4 pb-2 text-[13px] text-muted sm:px-5">{m.formats_samples()}</p>}
          {library.isPending && <p className="m-0 px-4 pb-3 text-[13px] text-muted sm:px-5">{m.formats_loadingFiles()}</p>}
          <ErrorNote error={library.error} />
          {picking && (
            <div className="border-t border-row px-4 py-3 sm:px-5">
              <FolderBrowser
                files={kind === "album" ? "audio" : "video"}
                onChooseFile={(p) => {
                  wanted.current = p;
                  recognise.mutate(p);
                }}
              />
              {recognise.isPending && (
                <p role="status" className="m-0 pt-2 text-[13px] text-muted">
                  {m.formats_ownFileRunning()}
                </p>
              )}
              <ErrorNote error={recognise.error} />
            </div>
          )}
          <ul className="m-0 list-none p-0">
            {files.map((f) => (
              <li key={f.path} className="border-t border-row">
                <button
                  type="button"
                  aria-pressed={f === file}
                  onClick={() => onTests((t) => ({ ...t, chosen: f.path }))}
                  className={cx(
                    "block w-full cursor-pointer border-0 border-l-[3px] border-solid bg-transparent px-[13px] py-2 text-left hover:bg-hover sm:px-[17px]",
                    f === file ? "border-accent" : "border-transparent",
                  )}
                >
                  <span className="block font-mono text-xs text-muted [overflow-wrap:anywhere]">{f.input.original}</span>
                  <span className="block font-mono text-[13px] text-strong [overflow-wrap:anywhere]">
                    {readable === undefined ? "–" : formatPath(readable, f.input)}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        </Panel>

        <ErrorNote error={error} />
        <div className="flex flex-wrap gap-2">
          {!builtin && (
            <Button type="submit" variant="accent" size="lg" disabled={busy || !valid || !(dirty || isNew)}>
              {m.common_save()}
            </Button>
          )}
          {!isNew && !isDefault && (
            <Button size="lg" onClick={onDefault} disabled={busy}>
              {m.formats_makeDefault({ kind: kindLabel(kind) })}
            </Button>
          )}
          {!isNew && (
            <Button size="lg" onClick={onCopy}>
              {builtin ? m.formats_copyAndAdapt() : m.formats_copy()}
            </Button>
          )}
          {saved && (
            <Button size="lg" onClick={onDelete}>
              {m.formats_delete()}
            </Button>
          )}
        </div>
        <p className="m-0 text-[13px] text-muted">{m.formats_appliesTo()}</p>
      </div>
      <Blocks
        kind={kind}
        template={template}
        values={values}
        unloaded={file?.unloaded}
        readOnly={Boolean(builtin)}
        onInsert={field.insert}
        onCollection={() => field.insertAtStart(COLLECTION_FOLDER)}
        hot={hot}
        onHot={setHot}
      />
    </form>
  );
}

type DetectProps = {
  formats: Stored;
  isDefault: (f: NameFormat) => boolean;
  onUse: (kind: FormatKind, template: string, name: string) => void;
  onDefault: (f: NameFormat) => void;
  onClose: () => void;
};

/** Pick a file of an existing library; namarr works out the format that names it. */
function Detect({ formats, isDefault, onUse, onDefault, onClose }: DetectProps) {
  const infer = useMutation({ mutationFn: (path: string) => inferLibraryFormat({ data: { path } }) });
  const r = infer.data;
  // Several built-in formats can fit equally: the default among them, else the first.
  const fitting = r ? formatsOf(formats, r.kind).filter((f) => f.builtin && r.presets.includes(f.id)) : [];
  const builtin = fitting.find(isDefault) ?? fitting[0];
  const allFit = r ? r.matched === r.checks.length : false;

  return (
    <section aria-labelledby="detect-h" className="flex flex-col gap-4">
      <Panel className="flex flex-col gap-3 p-5">
        <div className="flex items-center gap-2">
          <h2 id="detect-h" className="m-0 flex-grow text-[15px] font-semibold">
            {m.formats_infer()}
          </h2>
          <Button size="sm" onClick={onClose}>
            {m.common_cancel()}
          </Button>
        </div>
        <p className="m-0 text-[13px] text-muted">{m.formats_inferIntro()}</p>
        <FolderBrowser onChooseFile={(p) => infer.mutate(p)} />
      </Panel>
      {infer.isPending && <Panel className="p-5 text-sm text-muted">{m.formats_inferRunning()}</Panel>}
      <ErrorNote error={infer.error} />
      {r && !infer.isPending && (
        <Panel className="flex flex-col gap-3 p-5" role="status" aria-label={m.formats_inferResult()}>
          <div className="text-sm font-semibold">
            {builtin
              ? m.formats_inferBuiltin({ name: fitting.map((f) => f.name).join(", "), kind: kindLabel(r.kind) })
              : allFit
                ? m.formats_inferOwn({ kind: kindLabel(r.kind) })
                : m.formats_inferPartly({ kind: kindLabel(r.kind) })}
          </div>
          <code className="rounded-lg bg-panel-2 px-3 py-2.5 font-mono text-xs break-all text-ink">{r.template}</code>
          <div className="text-[13px] text-muted">
            {m.formats_inferMatched({ matched: r.matched, total: r.checks.length, root: r.root })}
            {r.offline && ` ${m.formats_inferOffline()}`}
          </div>
          <ul className="m-0 flex list-none flex-col gap-1.5 p-0 text-xs" aria-label={m.formats_inferChecks()}>
            {r.checks.map((c) => (
              <li key={c.path} className="flex flex-col gap-0.5">
                <span className={cx("font-mono break-all", c.ok ? "text-soft" : "text-danger")}>
                  {c.ok ? "✓" : "✗"} {c.path}
                </span>
                {!c.ok && (
                  <span className="pl-4 font-mono break-all text-muted">{m.formats_inferWouldBe({ path: c.rendered || "–" })}</span>
                )}
                {c.ratingDiffers && <span className="pl-4 break-all text-muted">{m.formats_inferRatingDiffers({ path: c.rendered })}</span>}
              </li>
            ))}
          </ul>
          <div className="flex flex-wrap gap-2">
            {builtin ? (
              !isDefault(builtin) && (
                <Button variant="accent" onClick={() => onDefault(builtin)}>
                  {m.formats_makeDefault({ kind: kindLabel(r.kind) })}
                </Button>
              )
            ) : (
              <Button
                variant="accent"
                onClick={() => onUse(r.kind, r.template, m.formats_inferName({ folder: r.root.split("/").at(-1) || r.root }))}
              >
                {m.formats_inferUse()}
              </Button>
            )}
          </div>
        </Panel>
      )}
    </section>
  );
}
