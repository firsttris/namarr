import type { Action, ConflictPolicy } from "@namarr/core/fileops";
import { PRESETS } from "@namarr/core/formatter";
import type { MatchResult } from "@namarr/core/matcher";
import type { Rule } from "@namarr/core/rules";
import type { Parsed } from "@namarr/core/types";
import { formatsOf, type JobItem, jobTargetRoots, type NameFormat, newFormatId, type SeriesProvider } from "@namarr/db/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import { FolderBrowser } from "~/components/FolderBrowser";
import { SearchIcon } from "~/components/icons";
import { MatchPicker } from "~/components/MatchPicker";
import { PathInput } from "~/components/PathInput";
import { PreviewTable } from "~/components/PreviewTable";
import { RulePresets, RuleSetBar } from "~/components/RuleSets";
import { RuleStack } from "~/components/RuleStack";
import { TemplateEditor } from "~/components/TemplateEditor";
import { TransferProgress } from "~/components/TransferProgress";
import { Button, cx, ErrorNote, Panel, Poster, Progress, Select, StatusNote, segmentClass, segmentGroupClass } from "~/components/ui";
import {
  approveJobItems,
  cancelJob,
  createJob,
  executeJob,
  getJob,
  getJobItems,
  recomputePreview,
  updateJobItem,
} from "~/functions/jobs.functions";
import { getSettingsFn, saveFormats } from "~/functions/library.functions";
import { useLive } from "~/lib/events";
import { num, pct } from "~/lib/format";
import { localeOf, pickMsg, useLocalize } from "~/lib/i18n";
import { libraryLabel, libraryTargets } from "~/lib/library";
import { msgGroup } from "~/lib/msg-groups";
import { SERIES_SOURCES } from "~/lib/providers";
import { type Search, searchEnum, searchNumber, searchString } from "~/lib/search";
import * as m from "~/paraglide/messages";

type Mode = "media" | "rules" | "both";
const searchMode = searchEnum<Mode>(["media", "rules", "both"]);

export const Route = createFileRoute("/rename")({
  // Tens of thousands of virtualized rows: SSR brings nothing here.
  ssr: false,
  validateSearch: (s: Search): { path?: string; job?: number; item?: number; mode?: Mode } => ({
    path: searchString(s.path),
    job: searchNumber(s.job),
    item: searchNumber(s.item),
    mode: searchMode(s.mode),
  }),
  component: Workbench,
});

function Workbench() {
  const search = Route.useSearch();
  return search.job ? <JobWorkbench key={search.job} jobId={search.job} initialItem={search.item} /> : <NewJob />;
}

function ModeToggle({ value, onChange }: { value: Mode; onChange: (m: Mode) => void }) {
  return (
    <div role="group" aria-label={m.common_mode()} className={segmentGroupClass()}>
      {(Object.keys(msgGroup.modes) as Mode[]).map((mode) => (
        <button
          key={mode}
          type="button"
          aria-pressed={value === mode}
          onClick={() => onChange(mode)}
          className={segmentClass(value === mode)}
        >
          {msgGroup.modes[mode]()}
        </button>
      ))}
    </div>
  );
}

function Breadcrumb({ path }: { path?: string }) {
  if (!path) return null;
  const parts = path.split("/").filter(Boolean);
  return (
    <>
      {parts.map((p, i) => (
        <span key={`${p}-${i}`} className="contents">
          <span className={i === parts.length - 1 ? "text-ink" : undefined}>{i === 0 ? `/${p}` : p}</span>
          {i < parts.length - 1 && <span>/</span>}
        </span>
      ))}
    </>
  );
}

// ---------- start: what to rename, then the folder ----------

/** The three ways in: matched against a database (video or music), or renamed by rules alone. */
const KINDS = [
  { id: "video", label: m.workbench_kindVideo, hint: m.workbench_kindVideoHint },
  { id: "music", label: m.workbench_kindMusic, hint: m.workbench_kindMusicHint },
  { id: "files", label: m.workbench_kindFiles, hint: m.workbench_kindFilesHint },
] as const;
type Kind = (typeof KINDS)[number]["id"];

function KindChoice({ value, onChange }: { value: Kind; onChange: (k: Kind) => void }) {
  return (
    <fieldset className="m-0 flex flex-col gap-2 border-0 p-0">
      <legend className="mb-2 p-0 text-sm font-semibold">{m.workbench_what()}</legend>
      <div role="radiogroup" aria-label={m.workbench_what()} className="grid gap-2 sm:grid-cols-3">
        {KINDS.map((k) => (
          <button
            key={k.id}
            type="button"
            role="radio"
            aria-checked={value === k.id}
            onClick={() => onChange(k.id)}
            className={cx(
              "flex cursor-pointer flex-col items-start gap-1 rounded-[10px] border px-4 py-3 text-left",
              value === k.id
                ? "border-accent bg-accent/10 ring-1 ring-accent ring-inset"
                : "border-line-2 bg-panel-2 hover:border-line-hover hover:bg-hover",
            )}
          >
            <span className="text-sm font-semibold text-ink">{k.label()}</span>
            <span className="text-xs text-muted">{k.hint()}</span>
          </button>
        ))}
      </div>
    </fieldset>
  );
}

function NewJob() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const [kind, setKind] = useState<Kind>(search.mode === "rules" ? "files" : "video");
  // "Beides" (match, then rules) is chosen in the job itself; a link can still ask for it.
  const mode: Mode = kind === "files" ? "rules" : search.mode === "both" ? "both" : "media";
  const create = useMutation({
    mutationFn: (path: string) => createJob({ data: { paths: [path], mode, media: kind === "music" ? "music" : "video" } }),
    onSuccess: ({ jobId }) => navigate({ to: "/rename", search: { job: jobId } }),
  });

  return (
    <>
      <header className="flex flex-col gap-1">
        <h1 className="m-0 text-[24px] font-semibold tracking-[-0.02em] sm:text-[26px]">{m.workbench_title()}</h1>
        <div className="text-sm text-dim">{m.workbench_intro()}</div>
      </header>
      <ErrorNote error={create.error} />
      <Panel className="flex flex-col gap-5 p-4 sm:p-5">
        <KindChoice value={kind} onChange={setKind} />
        <FolderBrowser
          initial={search.path}
          onChoose={(p) => create.mutate(p)}
          chooseLabel={create.isPending ? m.workbench_creating() : m.workbench_createPreview()}
        />
      </Panel>
    </>
  );
}

// ---------- job: preview, format, rules, execute ----------

async function fetchAllItems(jobId: number): Promise<JobItem[]> {
  const out: JobItem[] = [];
  let cursor: number | undefined;
  do {
    const page = await getJobItems({ data: { jobId, cursor, limit: 5000 } });
    out.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return out;
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

/** The template per kind is always spelled out; `formats` names the format it came from, if unchanged. */
type Config = {
  mode: Mode;
  formats: { movie?: string; series?: string; album?: string };
  template: { movie: string; episode: string; album: string };
  rules: Rule[];
};

function JobWorkbench({ jobId, initialItem }: { jobId: number; initialItem?: number }) {
  const localize = useLocalize();
  const n = (x: number) => num(x, localeOf());
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { progress, transfers } = useLive();
  const job = useQuery({
    queryKey: ["job", jobId],
    queryFn: () => getJob({ data: { jobId } }),
    // SSE drives updates; polling only covers events sent before the stream connected.
    refetchInterval: (q) =>
      ["pending", "scanning", "matching", "executing"].includes(q.state.data?.job.status ?? "pending") ? 1500 : false,
  });
  const items = useQuery({ queryKey: ["items", jobId], queryFn: () => fetchAllItems(jobId) });
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => getSettingsFn() });

  const [config, setConfig] = useState<Config | null>(null);
  const [action, setAction] = useState<Action>("test");
  const [conflict, setConflict] = useState<ConflictPolicy>("skip");
  const [selectedId, setSelectedId] = useState<number | undefined>(initialItem);
  const [picking, setPicking] = useState<JobItem | null>(null);
  const [addingFolder, setAddingFolder] = useState(false);
  const [targetDraft, setTargetDraft] = useState("");
  /** Source, order and language picked but not yet applied: "Neu zuordnen" applies them. */
  const [pending, setPending] = useState<{ provider?: SeriesProvider; order?: "aired" | "dvd" | "absolute"; language?: string }>({});
  const [ask, confirmDialog] = useConfirm();

  // Take the job's settings once; afterwards local edits lead.
  const loaded = useRef<string | null>(null);
  useEffect(() => {
    const c = job.data?.job.config;
    if (!c || loaded.current !== null) return;
    // Jobs from older versions name a preset instead of formats.
    const preset = PRESETS[c.preset ?? "jellyfin"] ?? PRESETS.jellyfin!;
    const initial: Config = {
      mode: c.mode,
      formats: c.formats ?? {},
      template: {
        movie: c.template?.movie ?? preset.movie,
        episode: c.template?.episode ?? preset.episode,
        album: c.template?.album ?? preset.album,
      },
      rules: c.rules ?? [],
    };
    loaded.current = JSON.stringify(initial);
    setConfig(initial);
    setAction(c.action);
    setConflict(c.conflictPolicy);
  }, [job.data]);

  const recompute = useMutation({
    mutationFn: (c: Config) =>
      recomputePreview({ data: { jobId, mode: c.mode, formats: c.formats, template: c.template, rules: c.rules } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["items", jobId] }),
  });
  /** The edited template as a new own format, chosen right away. */
  const saveAsFormat = useMutation({
    mutationFn: async (f: Omit<NameFormat, "id">) => {
      const s = settings.data!;
      const format = { ...f, id: newFormatId() };
      await saveFormats({ data: { formats: [...s.formats, format], defaultFormats: s.defaultFormats } });
      return format;
    },
    onSuccess: (f) => {
      qc.invalidateQueries({ queryKey: ["settings"] });
      setConfig((c) => c && { ...c, formats: { ...c.formats, [f.kind]: f.id } });
    },
  });
  // Recompute when the settings differ from what the preview was last computed with.
  const debounced = useDebounced(config, 400);
  const { mutate: recomputeNow } = recompute;
  useEffect(() => {
    if (!debounced) return;
    const key = JSON.stringify(debounced);
    if (key === loaded.current) return;
    loaded.current = key;
    recomputeNow(debounced);
  }, [debounced, recomputeNow]);

  const update = useMutation({
    mutationFn: (v: Parameters<typeof updateJobItem>[0]["data"]) => updateJobItem({ data: v }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["items", jobId] });
      qc.invalidateQueries({ queryKey: ["job", jobId] });
    },
  });
  const approve = useMutation({
    mutationFn: (itemIds: number[]) => approveJobItems({ data: { itemIds } }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["items", jobId] });
      qc.invalidateQueries({ queryKey: ["job", jobId] });
    },
  });
  const execute = useMutation({
    mutationFn: () => executeJob({ data: { jobId, action, conflictPolicy: conflict } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ["job", jobId] }),
  });
  const cancel = useMutation({ mutationFn: () => cancelJob({ data: { jobId } }) });
  const retarget = useMutation({
    // "library": sorted by kind into the library folders; "": in place; else one folder for everything.
    mutationFn: (choice: string) =>
      recomputePreview({
        data:
          choice === "library"
            ? { jobId, targetRoot: null, targets: "library" }
            : choice
              ? { jobId, targetRoot: choice }
              : { jobId, targetRoot: null, targets: null },
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ["job", jobId] });
      qc.invalidateQueries({ queryKey: ["items", jobId] });
    },
  });
  const rematch = useMutation({
    mutationFn: (extra: { paths?: string[]; order?: "aired" | "dvd" | "absolute"; language?: string; provider?: SeriesProvider }) => {
      const j = job.data!.job;
      return createJob({
        data: {
          paths: extra.paths ?? j.sourcePaths,
          mode: config?.mode,
          media: j.config.media,
          formats: config?.formats,
          template: config?.template,
          rules: config?.rules,
          targetRoot: j.config.targetRoot,
          targets: j.config.targets ?? null,
          order: extra.order ?? j.config.order,
          provider: extra.provider ?? j.config.provider,
          language: extra.language ?? j.config.language,
        },
      });
    },
    onSuccess: ({ jobId: next }) => navigate({ to: "/rename", search: { job: next } }),
  });

  // Every status change (matching → ready, executing → done) brings new targets or states.
  const jobStatus = job.data?.job.status;
  useEffect(() => {
    if (jobStatus) qc.invalidateQueries({ queryKey: ["items", jobId] });
  }, [jobStatus, jobId, qc]);

  const list = items.data ?? [];
  const selected = list.find((i) => i.id === selectedId) ?? list.find((i) => i.targetPath) ?? list[0];
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new selection clears the target draft
  useEffect(() => setTargetDraft(""), [selectedId]);

  const counts = useMemo(() => {
    const c = { ready: 0, review: 0, noMatch: 0, skipped: 0, conflicts: 0, done: 0, failed: 0, undone: 0, changed: 0, unchanged: 0 };
    for (const i of list) {
      const out = i.excluded || i.state === "skipped";
      if (out) c.skipped++;
      else if (i.state === "ready") c.ready++;
      // Without a target it waits for a match, not for an approval: counted as noMatch below
      else if (i.state === "needs_review") c.review += i.targetPath ? 1 : 0;
      else if (i.state === "done") c.done++;
      else if (i.state === "failed") c.failed++;
      else if (i.state === "undone") c.undone++;
      if (!out && !i.targetPath && i.state !== "done" && i.state !== "undone") c.noMatch++;
      if (i.conflict && !i.excluded) c.conflicts++;
      // Rule mode: what the rules change at all
      if (!out) {
        if (i.targetPath && i.targetPath !== i.sourcePath) c.changed++;
        else c.unchanged++;
      }
    }
    return c;
  }, [list]);

  if (job.error) return <ErrorNote error={job.error} />;
  const j = job.data?.job;
  const live = progress[jobId];
  const status = live?.status ?? j?.status ?? "pending";
  const busy = ["pending", "scanning", "matching", "executing"].includes(status);
  const sourceRoot = j?.sourcePaths.length === 1 ? j.sourcePaths[0] : undefined;
  const parsed = selected?.parsedJson as Parsed | undefined;
  const match = selected?.matchJson as MatchResult | null | undefined;
  const sample = selected && parsed ? { parsed, match, original: selected.sourcePath.split("/").at(-1)! } : undefined;
  const music = j?.config.media === "music";
  // Rule mode renames by rules alone: no matches, posters, release info or confidence to show.
  const rulesMode = (config?.mode ?? j?.config.mode) === "rules";
  const kind: "movie" | "episode" | "track" = music
    ? "track"
    : match?.best?.kind === "movie" || parsed?.kind.value === "movie"
      ? "movie"
      : "episode";
  const templateKey = kind === "track" ? "album" : kind;
  const formatKind = kind === "movie" ? "movie" : kind === "track" ? "album" : "series";
  const formatList = settings.data ? formatsOf(settings.data, formatKind) : [];
  const folders = settings.data?.folders ?? [];
  // Every allowed folder can take all files of the job; the one chosen stays listed even if no longer allowed.
  const fixedTargets = [...new Set([j?.config.targetRoot, ...folders.map((f) => f.path)].filter((t): t is string => Boolean(t)))];
  const targetChoice = j?.config.targetRoot ?? (j?.config.targets ? "library" : "");
  // Says where "library" puts files instead of a name that sounds like one more folder.
  const libraryFolders = libraryTargets(j?.config.targets, settings.data);
  const library = libraryLabel(libraryFolders);
  // The kinds this job has files of, and those without a library folder: their files would stay in the source folder.
  const kinds = new Set<"movie" | "series" | "music">(
    music
      ? ["music"]
      : list.flatMap((i) => {
          const best = (i.matchJson as MatchResult | null)?.best;
          return best?.kind === "movie" ? ["movie" as const] : best?.kind === "series" ? ["series" as const] : [];
        }),
  );
  const missingLibraries = [...kinds].filter((k) => !libraryFolders[k]);
  const noLibraryAtAll = kinds.size > 0 && missingLibraries.length === kinds.size;
  const targetRoots = j ? jobTargetRoots(j.config) : [];
  const waiting = counts.review + counts.noMatch;
  const runLabel = m.workbench_run({ n: n(counts.ready), count: counts.ready, action });
  const staged = Object.keys(pending).length > 0;

  const setMode = (mode: Mode) => {
    if (!config) return;
    // Rule-only jobs carry no matches: switching to media matches anew.
    if (j?.config.mode === "rules" && mode !== "rules") {
      setConfig({ ...config, mode });
      rematch.mutate({});
      return;
    }
    setConfig({ ...config, mode });
  };

  /** Moving, copying or renaming changes files: say what will happen first. A test only previews. */
  const run = async () => {
    if (action !== "test") {
      const where = targetChoice === "library" ? library : targetChoice || m.workbench_inPlace();
      const ok = await ask({
        title: m.confirm_runTitle({ action: pickMsg(msgGroup.actionVerbs, action) ?? action }),
        body: (
          <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
            <li>{m.confirm_runFiles({ n: n(counts.ready), count: counts.ready, action })}</li>
            <li className="[overflow-wrap:anywhere]">{m.confirm_runTarget({ target: where })}</li>
            <li>
              {counts.conflicts
                ? `${n(counts.conflicts)} ${m.workbench_conflicts({ n: counts.conflicts })}: ${pickMsg(msgGroup.conflictOutcomes, conflict)}`
                : m.confirm_noConflicts()}
            </li>
            {waiting > 0 && <li>{m.workbench_notRun({ n: n(waiting), count: waiting })}</li>}
            {action === "move" && <li>{m.confirm_undoHint()}</li>}
          </ul>
        ),
        confirm: runLabel,
      });
      if (ok === null) return;
    }
    execute.mutate();
  };

  const tools = (
    <>
      {busy && (
        <Button onClick={() => cancel.mutate()} disabled={cancel.isPending}>
          {m.common_cancel()}
        </Button>
      )}
      <Button onClick={() => setAddingFolder((a) => !a)} aria-expanded={addingFolder}>
        {m.workbench_addFiles()}
      </Button>
    </>
  );

  const applyStaged = () => {
    rematch.mutate(pending);
    setPending({});
  };

  return (
    <>
      <header className="flex flex-wrap items-center gap-3 sm:gap-4">
        <div className="flex min-w-0 flex-grow basis-64 flex-col gap-1">
          <h1 className="m-0 text-[24px] font-semibold tracking-[-0.02em] sm:text-[26px]">{m.workbench_title()}</h1>
          <div className="flex min-w-0 flex-wrap items-center gap-x-1.5 font-mono text-[13px] text-muted">
            <span className="min-w-0 truncate">
              <Breadcrumb path={j?.sourcePaths[0]} />
            </span>
            {j && j.sourcePaths.length > 1 && <span>+{j.sourcePaths.length - 1}</span>}
            <Link to="/rename" search={{}} className="ml-1 inline-flex min-h-6 items-center font-sans text-[13px]">
              {m.workbench_changeFolder()}
            </Link>
          </div>
        </div>
        {rulesMode && <div className="flex flex-wrap gap-2">{tools}</div>}
        {config && <ModeToggle value={config.mode} onChange={setMode} />}
      </header>

      {/* Sources, order and language only matter for matching; in rule mode the buttons sit in the header */}
      {!rulesMode && (
        <div className="flex flex-wrap items-end gap-3 rounded-xl border border-line bg-panel px-4 py-3">
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="prov" className="text-xs font-medium text-muted">
              {m.common_seriesSource()}
            </label>
            <Select
              id="prov"
              value={pending.provider ?? j?.config.provider ?? settings.data?.seriesProvider ?? "tmdb"}
              onChange={(e) => setPending({ ...pending, provider: e.target.value as SeriesProvider })}
            >
              {SERIES_SOURCES.map((p) => (
                <option key={p} value={p}>
                  {pickMsg(msgGroup.providers, p)}
                </option>
              ))}
            </Select>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="order" className="text-xs font-medium text-muted">
              {m.workbench_order()}
            </label>
            <Select
              id="order"
              aria-describedby="order-hint"
              value={pending.order ?? j?.config.order ?? "aired"}
              onChange={(e) => setPending({ ...pending, order: e.target.value as "aired" })}
            >
              <option value="aired">{m.workbench_orderAired()}</option>
              <option value="dvd">{m.workbench_orderDvd()}</option>
              <option value="absolute">{m.workbench_orderAbsolute()}</option>
            </Select>
          </div>
          <div className="flex min-w-0 flex-col gap-1">
            <label htmlFor="lang" className="text-xs font-medium text-muted">
              {m.common_language()}
            </label>
            <Select
              id="lang"
              value={pending.language ?? j?.config.language ?? settings.data?.language ?? "de-DE"}
              onChange={(e) => setPending({ ...pending, language: e.target.value })}
            >
              {Object.entries(msgGroup.titleLanguages).map(([id, label]) => (
                <option key={id} value={id}>
                  {label()}
                </option>
              ))}
            </Select>
          </div>

          <div className="flex-grow" />
          {tools}
          {/* Changed sources take effect here, not on every turn of a select (WCAG 3.2.2) */}
          <Button variant={staged ? "marked" : "ghost"} onClick={applyStaged} disabled={!j || rematch.isPending}>
            <SearchIcon size={15} /> {staged ? m.workbench_rematchStaged() : m.workbench_rematch()}
          </Button>
          <p id="order-hint" className="m-0 basis-full text-xs text-dim">
            {staged ? m.workbench_stagedHint() : m.workbench_orderHint()}
          </p>
        </div>
      )}

      {addingFolder && j && (
        <Panel className="p-4">
          <FolderBrowser
            initial={j.sourcePaths[0]}
            chooseLabel={m.folders_add()}
            onChoose={(p) => {
              setAddingFolder(false);
              rematch.mutate({ paths: [...new Set([...j.sourcePaths, p])] });
            }}
          />
        </Panel>
      )}

      <ErrorNote
        error={
          recompute.error ??
          update.error ??
          approve.error ??
          execute.error ??
          rematch.error ??
          retarget.error ??
          (j?.error ? new Error(j.error) : null)
        }
      />

      {/* What became of the click: the button alone would only turn grey and back. */}
      {j && j.config.action !== "test" && status === "done" && counts.done > 0 && (
        <StatusNote className="justify-between">
          <span className="text-ok">{m.workbench_finished({ n: n(counts.done) })}</span>
          <Link to="/history" className="font-medium no-underline">
            {m.dashboard_toHistory()}
          </Link>
        </StatusNote>
      )}
      {j && j.config.action !== "test" && status === "cancelled" && <StatusNote>{m.workbench_cancelled()}</StatusNote>}
      {/* Undone (here, on the dashboard or in the history): the job's files are back, nothing left to run */}
      {status === "undone" && (
        <StatusNote className="justify-between">
          <span>{m.workbench_undone({ n: n(counts.undone) })}</span>
          <Link to="/history" search={{ undone: true }} className="font-medium no-underline">
            {m.dashboard_toHistory()}
          </Link>
        </StatusNote>
      )}

      {/* From xl on, preview and sidebar side by side at a fixed height; below that, one after the other and the page scrolls */}
      <div className="grid gap-4 xl:h-[calc(100dvh-230px)] xl:min-h-[520px] xl:grid-cols-[minmax(0,1fr)_312px]">
        <section
          aria-label={m.workbench_preview()}
          className="flex min-h-0 flex-col overflow-hidden rounded-xl border border-line bg-panel"
        >
          {status === "executing" && (
            <div className="flex items-center border-b border-line px-4 py-3">
              <TransferProgress transfer={transfers[jobId]} done={live?.done ?? 0} total={live?.total ?? 0} />
            </div>
          )}
          <div className="flex h-[65vh] min-h-[320px] flex-col xl:h-auto xl:min-h-0 xl:flex-grow">
            {busy && status !== "executing" ? (
              <div className="flex flex-col gap-3 p-6">
                <div role="status" className="text-sm">
                  {pickMsg(msgGroup.jobStatus, status)}…
                </div>
                <Progress value={live?.total ? live.done / live.total : 0.05} label={pickMsg(msgGroup.jobStatus, status) ?? status} />
              </div>
            ) : (
              <PreviewTable
                items={list}
                targetRoots={targetRoots}
                sourceRoot={sourceRoot}
                selectedId={selected?.id}
                onSelect={setSelectedId}
                onToggle={(item) => update.mutate({ itemId: item.id, excluded: !(item.excluded || item.state === "skipped") })}
                onSearch={rulesMode ? undefined : (item) => setPicking(item)}
                onApprove={(itemIds) => approve.mutate(itemIds)}
                approving={approve.isPending}
              />
            )}
          </div>
          <div className="flex flex-col gap-3 border-t border-line bg-panel-3 px-4 py-3.5">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
              {rulesMode ? (
                <>
                  <span>
                    <strong className="font-semibold">{n(counts.changed)}</strong>{" "}
                    <span className="text-muted">{m.workbench_changed()}</span>
                  </span>
                  <span>
                    <strong className="font-semibold">{n(counts.unchanged)}</strong>{" "}
                    <span className="text-muted">{m.workbench_unchanged()}</span>
                  </span>
                </>
              ) : (
                <>
                  <span>
                    <strong className="font-semibold">{n(counts.ready)}</strong> <span className="text-muted">{m.workbench_matched()}</span>
                  </span>
                  <span>
                    <strong className="font-semibold text-accent">{n(counts.review)}</strong>{" "}
                    <span className="text-muted">{m.workbench_review()}</span>
                  </span>
                  {counts.noMatch > 0 && (
                    <span>
                      <strong className="font-semibold text-accent">{n(counts.noMatch)}</strong>{" "}
                      <span className="text-muted">{m.workbench_noMatch()}</span>
                    </span>
                  )}
                </>
              )}
              <span>
                <strong className="font-semibold">{n(counts.skipped)}</strong> <span className="text-muted">{m.workbench_skipped()}</span>
              </span>
              <span className="text-muted">
                {n(counts.conflicts)} {m.workbench_conflicts({ n: counts.conflicts })}
              </span>
              {counts.done > 0 && <span className="text-ok">{m.workbench_done({ n: n(counts.done) })}</span>}
              {counts.failed > 0 && <span className="text-danger">{m.workbench_failed({ n: n(counts.failed) })}</span>}
            </div>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end lg:justify-end">
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="action" className="text-xs font-medium text-muted">
                  {m.common_action()}
                </label>
                <Select id="action" value={action} onChange={(e) => setAction(e.target.value as Action)}>
                  {Object.entries(msgGroup.actions).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v()}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="flex min-w-0 flex-col gap-1">
                <label htmlFor="conflict" className="text-xs font-medium text-muted">
                  {m.common_conflicts()}
                </label>
                <Select id="conflict" value={conflict} onChange={(e) => setConflict(e.target.value as ConflictPolicy)}>
                  {Object.entries(msgGroup.conflictPolicies).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v()}
                    </option>
                  ))}
                </Select>
              </div>
              <div className="flex min-w-0 flex-col gap-1 sm:col-span-2 lg:max-w-96">
                <label htmlFor="target" className="text-xs font-medium text-muted">
                  {m.common_target()}
                </label>
                <Select
                  id="target"
                  className="font-mono"
                  value={targetChoice}
                  title={targetChoice === "library" ? library : targetChoice || undefined}
                  aria-describedby={targetChoice === "library" && missingLibraries.length ? "target-warning" : undefined}
                  onChange={(e) => retarget.mutate(e.target.value)}
                >
                  {!rulesMode && (
                    // Without any library folder for this job's files "library" would only nest them in their source folder
                    <option value="library" disabled={noLibraryAtAll && targetChoice !== "library"}>
                      {library}
                    </option>
                  )}
                  <option value="">{m.workbench_inPlace()}</option>
                  {fixedTargets.map((t) => (
                    <option key={t} value={t}>
                      {t}
                    </option>
                  ))}
                </Select>
              </div>
              <Button
                variant="accent"
                size="lg"
                className="sm:col-span-2"
                onClick={run}
                disabled={!counts.ready || busy || execute.isPending}
              >
                {runLabel}
              </Button>
            </div>
            {targetChoice === "library" && missingLibraries.length > 0 && !rulesMode && (
              <p id="target-warning" role="status" className="m-0 text-[13px] text-accent">
                {m.workbench_noLibrary({ kinds: missingLibraries.map((k) => pickMsg(msgGroup.libraryKinds, k)).join(", ") })}{" "}
                <Link to="/settings" search={{ tab: "folders" }}>
                  {m.targets_setUpLibrary()}
                </Link>
              </p>
            )}
            {waiting > 0 && !rulesMode && counts.ready > 0 && (
              <p className="m-0 text-xs text-dim lg:text-right">{m.workbench_notRun({ n: n(waiting), count: waiting })}</p>
            )}
          </div>
        </section>

        <aside aria-label={m.workbench_sidebar()} className="flex min-h-0 flex-col gap-4 xl:overflow-auto">
          {config && config.mode !== "rules" && (
            <TemplateEditor
              kind={kind}
              value={config.template[templateKey]}
              onChange={(v) => setConfig({ ...config, template: { ...config.template, [templateKey]: v } })}
              sample={sample}
              formats={{
                list: formatList,
                selected: config.formats[formatKind],
                onSelect: (f) =>
                  setConfig({
                    ...config,
                    formats: { ...config.formats, [formatKind]: f.id },
                    template: { ...config.template, [templateKey]: f.template },
                  }),
                onSaveAs: async () => {
                  const name = await ask({
                    title: m.template_saveAsFormat(),
                    input: { label: m.template_saveAsName() },
                    confirm: m.common_save(),
                  });
                  if (name) saveAsFormat.mutate({ name, kind: formatKind, template: config.template[templateKey] });
                },
              }}
            />
          )}
          <ErrorNote error={saveAsFormat.error} />
          {config && config.mode !== "media" && (
            <RuleStack
              rules={config.rules}
              onChange={(rules) => setConfig({ ...config, rules })}
              sample={selected?.targetPath ?? selected?.sourcePath}
              title={config.mode === "rules" ? m.workbench_rules() : m.workbench_rulesAfter()}
              note={config.mode === "rules" ? m.workbench_rulesNote() : m.workbench_rulesAfterNote()}
              empty={config.mode === "rules" ? <RulePresets onPick={(rules) => setConfig({ ...config, rules })} /> : undefined}
            >
              <RuleSetBar rules={config.rules} onLoad={(rules) => setConfig({ ...config, rules })} />
            </RuleStack>
          )}
          {selected && (
            <section aria-labelledby="sel-h" className="flex flex-col gap-3 rounded-xl border border-line bg-panel p-4">
              <div className="flex gap-3">
                {!rulesMode && <Poster title={match?.best?.title ?? parsed?.title} src={match?.best?.poster} size="lg" />}
                <div className="flex min-w-0 flex-col gap-1">
                  <h2 id="sel-h" className="m-0 text-sm font-semibold [overflow-wrap:anywhere]">
                    {rulesMode ? selected.sourcePath.split("/").at(-1) : selectedTitle(selected, parsed, match)}
                  </h2>
                  {!rulesMode && match?.best && (
                    <div className="text-xs text-muted">
                      {match.best.title}
                      {match.best.year ? ` (${match.best.year})` : ""} · {match.best.provider.toUpperCase()}
                    </div>
                  )}
                  {!rulesMode && (
                    <div className="text-xs text-muted">
                      {[parsed?.release.resolution, parsed?.release.videoCodec, languageNames(parsed?.release.languages)]
                        .filter(Boolean)
                        .join(" · ") || m.workbench_noRelease()}
                    </div>
                  )}
                  {!rulesMode && selected.confidence > 0 && (
                    <div className="text-xs text-muted">{m.workbench_confidence({ pct: pct(selected.confidence) })}</div>
                  )}
                  {!rulesMode && (
                    <button
                      type="button"
                      onClick={() => setPicking(selected)}
                      className="mt-1 min-h-6 cursor-pointer self-start border-0 bg-transparent p-0 text-left text-xs text-accent underline underline-offset-2 hover:text-accent-soft"
                    >
                      {m.workbench_otherMatch()}
                    </button>
                  )}
                </div>
              </div>
              {selected.reasons.length > 0 && <div className="text-xs text-muted">{localize(selected.reasons.join(" · "))}</div>}
              {selected.error && <div className="text-xs text-danger">{localize(selected.error)}</div>}
              <form
                className="flex flex-col gap-2"
                onSubmit={(e) => {
                  e.preventDefault();
                  update.mutate({ itemId: selected.id, targetPath: targetDraft || null });
                }}
              >
                <label htmlFor="target-override" className="text-xs font-medium text-muted">
                  {m.workbench_targetOverride()}
                </label>
                <PathInput
                  id="target-override"
                  size="sm"
                  label={m.workbench_targetOverride()}
                  fileName={(targetDraft || selected.targetPath || selected.sourcePath).split("/").at(-1)}
                  placeholder={selected.overrideTarget ? m.workbench_targetClear() : m.workbench_targetPlaceholder()}
                  value={targetDraft}
                  onChange={setTargetDraft}
                />
                <Button
                  size="sm"
                  type="submit"
                  className="self-end"
                  disabled={update.isPending || (!targetDraft && !selected.overrideTarget)}
                >
                  {m.workbench_set()}
                </Button>
              </form>
            </section>
          )}
        </aside>
      </div>

      <MatchPicker
        item={picking}
        onClose={() => setPicking(null)}
        onPick={(c, remember) =>
          update.mutateAsync({
            itemId: picking!.id,
            match: { id: c.id, kind: c.kind },
            remember,
            approve: true,
          })
        }
      />
      {confirmDialog}
    </>
  );
}

function selectedTitle(item: JobItem, parsed?: Parsed, match?: MatchResult | null): string {
  const ep = match?.episodes[0];
  if (ep) {
    const code = `S${String(ep.season).padStart(2, "0")}E${String(ep.episode).padStart(2, "0")}`;
    return ep.title ? `${code} · ${ep.title}` : code;
  }
  if (match?.best) return match.best.title;
  return parsed?.title ?? item.sourcePath.split("/").at(-1)!;
}

function languageNames(langs?: string[]) {
  return langs?.length ? langs.map((l) => pickMsg(msgGroup.releaseLanguages, l)).join(", ") : undefined;
}
