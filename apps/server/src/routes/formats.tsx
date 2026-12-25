import { FORMAT_KINDS, type FormatKind, formatsOf, type NameFormat, newFormatId } from "@namarr/db/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { askDiscard, useConfirm, useLeaveGuard } from "~/components/ConfirmDialog";
import { FolderBrowser } from "~/components/FolderBrowser";
import { RuleSetList } from "~/components/RuleSets";
import { TemplateEditor } from "~/components/TemplateEditor";
import { Button, Chip, cx, ErrorNote, Field, inputClass, PageHeader, Panel } from "~/components/ui";
import { getSettingsFn, inferLibraryFormat, saveFormats } from "~/functions/library.functions";
import { SAMPLE_ALBUM, SAMPLE_EPISODE, SAMPLE_MOVIE } from "~/lib/samples";
import { type Search, searchEnum, searchString } from "~/lib/search";
import * as m from "~/paraglide/messages";

export const Route = createFileRoute("/formats")({
  validateSearch: (s: Search): { kind?: FormatKind; id?: string } => ({
    kind: searchEnum(FORMAT_KINDS)(s.kind),
    id: searchString(s.id),
  }),
  loader: () => getSettingsFn(),
  component: Formats,
});

type Stored = { formats: NameFormat[]; defaultFormats: { movie?: string; series?: string } };

/** What of a format can be changed. */
const contentOf = (f: NameFormat) => JSON.stringify([f.name, f.template]);

const kindLabel = (kind: FormatKind) => (kind === "movie" ? m.common_movies() : kind === "series" ? m.common_series() : m.common_albums());

function Formats() {
  const initial = Route.useLoaderData();
  const search = Route.useSearch();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { data = initial } = useQuery({ queryKey: ["settings"], queryFn: () => getSettingsFn(), initialData: initial });
  const stored: Stored = { formats: data.formats, defaultFormats: data.defaultFormats };
  const isDefault = (f: NameFormat) => (data.defaultFormats[f.kind] ?? "jellyfin") === f.id;

  const selected = search.kind && search.id ? formatsOf(stored, search.kind).find((f) => f.id === search.id) : undefined;
  // An unsaved new format lives only here until it is saved.
  const [draft, setDraft] = useState<NameFormat | null>(null);
  /** Its content as opened; null: never saved and worth keeping (a detected format). */
  const [opened, setOpened] = useState<string | null>(null);
  const [detecting, setDetecting] = useState(false);
  const show = (f: NameFormat | null, asOpened = f && contentOf(f)) => {
    setDraft(f && { ...f });
    setOpened(asOpened);
    setDetecting(false);
  };
  // biome-ignore lint/correctness/useExhaustiveDependencies: only react to a different selection
  useEffect(() => show(selected ?? null), [search.kind, search.id]);

  // Below xl the editor comes after the long list: bring what was chosen into view
  const editor = useRef<HTMLDivElement>(null);
  const editing = detecting ? "detect" : draft?.id;
  useEffect(() => {
    if (!editing || window.matchMedia("(min-width: 80rem)").matches) return;
    editor.current?.scrollIntoView({ block: "start" });
    editor.current?.focus({ preventScroll: true });
  }, [editing]);

  const store = useMutation({
    /** `open`: the format to show afterwards; null: none (it was deleted). */
    mutationFn: (next: Stored & { open: NameFormat | null }) =>
      saveFormats({ data: { formats: next.formats, defaultFormats: next.defaultFormats } }),
    onSuccess: async (_, next) => {
      // The list first, so the format opened next is already in it.
      await qc.invalidateQueries({ queryKey: ["settings"] });
      navigate({ to: "/formats", resetScroll: false, search: next.open ? { kind: next.open.kind, id: next.open.id } : {} });
    },
  });

  const own = (f: NameFormat) => !f.builtin;
  const [ask, confirmDialog] = useConfirm();
  const dirty = draft !== null && own(draft) && contentOf(draft) !== opened;
  useLeaveGuard(dirty && !store.isPending, ask, true);
  const mayReplace = async () => !dirty || (await askDiscard(ask));
  const create = async (kind: FormatKind) => {
    if (!(await mayReplace())) return;
    const template = formatsOf(stored, kind).find(isDefault)?.template ?? "";
    show({ id: newFormatId(), kind, name: m.formats_new(), template });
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
    store.mutate({ ...stored, formats, open: clean }, { onSuccess: () => setOpened(contentOf(clean)) });
  };
  const remove = (d: NameFormat) => store.mutate({ ...stored, formats: stored.formats.filter((f) => f.id !== d.id), open: null });
  const makeDefault = (d: NameFormat) => store.mutate({ ...stored, defaultFormats: { ...stored.defaultFormats, [d.kind]: d.id }, open: d });

  const saved = draft ? stored.formats.find((f) => f.id === draft.id) : undefined;
  const isNew = Boolean(draft && !draft.builtin && !saved);

  return (
    <>
      <PageHeader title={m.formats_title()} subtitle={m.formats_subtitle()}>
        <Button size="lg" onClick={() => setDetecting(true)}>
          {m.formats_infer()}
        </Button>
      </PageHeader>
      <div className="grid gap-5 xl:grid-cols-[300px_minmax(0,1fr)]">
        <div className="flex flex-col gap-4">
          {FORMAT_KINDS.map((kind) => (
            <Panel key={kind} className="flex flex-col p-2" aria-label={kindLabel(kind)} role="group">
              <div className="flex items-center gap-2 px-3 py-2">
                <h2 className="m-0 flex-grow text-sm font-semibold">{kindLabel(kind)}</h2>
                <Button size="sm" onClick={() => create(kind)}>
                  {m.formats_add()}
                </Button>
              </div>
              {/* Own formats first; the built-in ones under their own heading instead of a chip on each */}
              {[formatsOf(stored, kind).filter(own), formatsOf(stored, kind).filter((f) => f.builtin)].map((group, g) =>
                group.length ? (
                  <div key={g === 0 ? "own" : "builtin"} className="flex flex-col">
                    {g === 1 && (
                      <h3 className="m-0 px-3 pt-2 pb-1 text-[11px] font-semibold tracking-[0.05em] text-dim uppercase">
                        {m.formats_builtin()}
                      </h3>
                    )}
                    {group.map((f) => {
                      const current = draft?.kind === kind && draft.id === f.id;
                      return (
                        <Link
                          key={f.id}
                          to="/formats"
                          search={{ kind, id: f.id }}
                          resetScroll={false}
                          // Its address is open already (a new format, "Detect"): no navigation shows it
                          onClick={async () => {
                            if (search.kind === kind && search.id === f.id && (!current || detecting) && (await mayReplace())) show(f);
                          }}
                          aria-current={current ? "page" : undefined}
                          className={cx(
                            "flex min-h-9 items-center gap-2 rounded-lg px-3 py-2 text-sm no-underline pointer-coarse:min-h-11",
                            current ? "bg-active text-strong" : "text-soft hover:bg-hover hover:text-strong",
                          )}
                        >
                          <span className="flex-grow font-semibold">{f.name}</span>
                          {isDefault(f) && <Chip>{m.formats_default()}</Chip>}
                        </Link>
                      );
                    })}
                  </div>
                ) : null,
              )}
            </Panel>
          ))}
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
        </div>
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
          ) : draft ? (
            <form
              className="flex flex-col gap-4"
              aria-label={draft.name}
              onSubmit={(e) => {
                e.preventDefault();
                if (own(draft)) saveDraft(draft);
              }}
            >
              <Panel className="grid gap-4 p-4 sm:p-5 md:grid-cols-2">
                {/* What cannot be changed is text, not a field that looks editable */}
                {draft.builtin ? (
                  <div className="flex flex-col gap-1.5">
                    <div className="text-[13px] font-medium text-muted">{m.common_name()}</div>
                    <div className="text-sm font-semibold">{draft.name}</div>
                  </div>
                ) : (
                  <Field label={m.common_name()} htmlFor="f-name">
                    <input
                      id="f-name"
                      className={inputClass}
                      value={draft.name}
                      onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                      required
                    />
                  </Field>
                )}
                <div className="flex flex-col gap-1.5">
                  <div className="text-[13px] font-medium text-muted">{m.formats_kind()}</div>
                  <div className="text-sm">{kindLabel(draft.kind)}</div>
                </div>
                {draft.builtin && <p className="m-0 text-[13px] text-muted md:col-span-2">{m.formats_builtinNote()}</p>}
              </Panel>
              <TemplateEditor
                kind={draft.kind === "movie" ? "movie" : draft.kind === "album" ? "track" : "episode"}
                value={draft.template}
                readOnly={draft.builtin}
                onChange={(template) => setDraft({ ...draft, template })}
                sample={draft.kind === "movie" ? SAMPLE_MOVIE : draft.kind === "album" ? SAMPLE_ALBUM : SAMPLE_EPISODE}
              />
              <ErrorNote error={store.error} />
              <div className="flex flex-wrap gap-2">
                {own(draft) && (
                  <Button type="submit" variant="accent" size="lg" disabled={store.isPending || !draft.template.trim()}>
                    {m.common_save()}
                  </Button>
                )}
                {!isNew && !isDefault(draft) && (
                  <Button size="lg" onClick={() => makeDefault(draft)} disabled={store.isPending}>
                    {m.formats_makeDefault({ kind: kindLabel(draft.kind) })}
                  </Button>
                )}
                {!isNew && (
                  <Button size="lg" onClick={() => copy(draft)}>
                    {m.formats_copy()}
                  </Button>
                )}
                {saved && (
                  <Button
                    size="lg"
                    onClick={async () => {
                      const ok = await ask({ title: m.formats_confirmDelete({ name: draft.name }), confirm: m.formats_delete() });
                      if (ok !== null) remove(draft);
                    }}
                  >
                    {m.formats_delete()}
                  </Button>
                )}
              </div>
            </form>
          ) : (
            <Panel className="p-6 text-sm text-muted">{m.formats_pick()}</Panel>
          )}
        </div>
      </div>
      {confirmDialog}
    </>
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
