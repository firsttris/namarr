import type { Action, ConflictPolicy } from "@namarr/core/fileops";
import { PRESETS, parseTemplate } from "@namarr/core/formatter";
import type { MatchResult } from "@namarr/core/matcher";
import { applyRules, type Rule } from "@namarr/core/rules";
import type { Parsed } from "@namarr/core/types";
import { formatsOf, type JobItem, jobTargetRoots, type NameFormat, newFormatId, type SeriesProvider } from "@namarr/db/types";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnalysisProgress } from "~/components/AnalysisProgress";
import { useConfirm } from "~/components/ConfirmDialog";
import { FolderBrowser } from "~/components/FolderBrowser";
import { SearchIcon } from "~/components/icons";
import { MatchPicker } from "~/components/MatchPicker";
import { PathInput } from "~/components/PathInput";
import { PreviewTable } from "~/components/PreviewTable";
import { RulePresets, RuleSetBar } from "~/components/RuleSets";
import { RuleStack } from "~/components/RuleStack";
import { renderSample, TemplateEditor } from "~/components/TemplateEditor";
import { TransferProgress } from "~/components/TransferProgress";
import { UnpackSwitch } from "~/components/UnpackSwitch";
import {
  Button,
  cx,
  ErrorNote,
  ErrorText,
  inputClass,
  Panel,
  Poster,
  Select,
  StatusNote,
  segmentClass,
  segmentGroupClass,
} from "~/components/ui";
import {
  approveJobItems,
  cancelJob,
  createJob,
  executeJob,
  getJob,
  getJobItems,
  numberInOrder,
  recomputePreview,
  undoJob,
  updateJobItem,
} from "~/functions/jobs.functions";
import { getSettingsFn, saveFormats } from "~/functions/library.functions";
import { refresherOf, useLive } from "~/lib/events";
import { num, pct } from "~/lib/format";
import { localeOf, pickMsg, useLocalize } from "~/lib/i18n";
import { libraryLabel, libraryTargets } from "~/lib/library";
import { msgGroup } from "~/lib/msg-groups";
import { changedByHand, filterItems, PREVIEW_STATES, type PreviewState, statesOf } from "~/lib/preview-filter";
import { SERIES_SOURCES } from "~/lib/providers";
import { patchItems } from "~/lib/refresh";
import { type Search, searchEnum, searchNumber, searchString } from "~/lib/search";
import { useTitle } from "~/lib/title";
import * as m from "~/paraglide/messages";

type Mode = "media" | "rules" | "both";
const searchShow = searchEnum(["unsure"] as const);
const searchMode = searchEnum<Mode>(["media", "rules", "both"]);

export const Route = createFileRoute("/rename")({
  // Tens of thousands of virtualized rows: SSR brings nothing here.
  ssr: false,
  validateSearch: (s: Search): { path?: string; job?: number; item?: number; mode?: Mode; show?: "unsure" } => ({
    path: searchString(s.path),
    job: searchNumber(s.job),
    item: searchNumber(s.item),
    mode: searchMode(s.mode),
    show: searchShow(s.show),
  }),
  component: Workbench,
});

function Workbench() {
  const search = Route.useSearch();
  useTitle(m.workbench_title());
  return search.job ? (
    <JobWorkbench key={`${search.job}${search.show ?? ""}`} jobId={search.job} initialItem={search.item} show={search.show} />
  ) : (
    <NewJob />
  );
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
  const [unpack, setUnpack] = useState(false);
  // "Beides" (match, then rules) is chosen in the job itself; a link can still ask for it.
  const mode: Mode = kind === "files" ? "rules" : search.mode === "both" ? "both" : "media";
  const create = useMutation({
    mutationFn: (path: string) =>
      createJob({
        data: { paths: [path], mode, media: kind === "music" ? "music" : "video", unpack: (kind !== "files" && unpack) || undefined },
      }),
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
        {kind !== "files" && <UnpackSwitch id="unpack" checked={unpack} onChange={setUnpack} />}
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

/** Fewer files than this fit on the screen: no filter above them. */
const FILTER_FROM = 20;

/** The bar below the preview: one surface from lg on, below that each part has it itself. */
const BAR = "lg:border-t lg:border-line lg:bg-panel-3 lg:px-4";
const MAX_BAR = "max-lg:border-line max-lg:bg-panel-3 max-lg:px-4";

async function fetchAllItems(jobId: number, signal: AbortSignal): Promise<JobItem[]> {
  const out: JobItem[] = [];
  let cursor: number | undefined;
  do {
    const page = await getJobItems({ data: { jobId, cursor, limit: 5000 }, signal });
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

const BUSY = ["pending", "scanning", "matching", "previewing", "executing"];

/** Settings that give no names, from a version that saved them all the same. */
function isBroken({ mode, template, rules }: Config): boolean {
  try {
    if (mode !== "rules") Object.values(template).forEach(parseTemplate);
    if (mode !== "media") applyRules([{ path: "/a.b" }], rules);
    return false;
  } catch {
    return true;
  }
}

function JobWorkbench({ jobId, initialItem, show }: { jobId: number; initialItem?: number; show?: "unsure" }) {
  const localize = useLocalize();
  const n = (x: number) => num(x, localeOf());
  const qc = useQueryClient();
  const navigate = useNavigate();
  const refresher = refresherOf(qc);
  const { progress, transfers } = useLive();
  /**
   * Changes of this job on the server, counted here, and the count each answer on screen was asked for at. An answer
   * from before the last change shows names or a target that are no longer the job's: nothing runs on it.
   */
  const changes = useRef(0);
  const [change, setChange] = useState(0);
  const [seen, setSeen] = useState({ job: -1, items: -1 });
  const asked = async <T,>(what: "job" | "items", signal: AbortSignal, load: () => Promise<T>): Promise<T> => {
    const at = changes.current;
    const answer = await load();
    // Given up meanwhile: this answer is not the one on screen
    if (!signal.aborted) setSeen((s) => (s[what] === at ? s : { ...s, [what]: at }));
    return answer;
  };
  /** The job was changed on the server, or may have been: what is on screen is old until both are loaded again. */
  const reload = () => {
    changes.current++;
    setChange(changes.current);
    return refresher.now(["job", jobId], ["items", jobId]);
  };
  const job = useQuery({
    queryKey: ["job", jobId],
    queryFn: ({ signal }) => asked("job", signal, () => getJob({ data: { jobId }, signal })),
    refetchOnMount: "always",
    // SSE drives updates; polling only covers events sent before the stream connected.
    refetchInterval: (q) => (BUSY.includes(q.state.data?.job.status ?? "pending") ? 1500 : false),
  });
  const items = useQuery({
    queryKey: ["items", jobId],
    queryFn: ({ signal }) => asked("items", signal, () => fetchAllItems(jobId, signal)),
    refetchOnMount: "always",
  });
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => getSettingsFn() });

  const [config, setConfig] = useState<Config | null>(null);
  const [action, setAction] = useState<Action>("test");
  const [conflict, setConflict] = useState<ConflictPolicy>("skip");
  const [selectedId, setSelectedId] = useState<number | undefined>(initialItem);
  const [picking, setPicking] = useState<JobItem | null>(null);
  const [addingFolder, setAddingFolder] = useState(false);
  /** A target being typed belongs to its file: a filter may select another one meanwhile. */
  const [draft, setDraft] = useState<{ item?: number; text: string }>({ text: "" });
  /** Source, order and language picked but not yet applied: "Neu zuordnen" applies them. */
  const [pending, setPending] = useState<{ provider?: SeriesProvider; order?: "aired" | "dvd" | "absolute"; language?: string }>({});
  const [ask, confirmDialog] = useConfirm();

  // Take the job's settings once; afterwards local edits lead.
  const loaded = useRef<string | null>(null);
  /** The settings the server last computed the names with; running with others would give other names than shown. */
  const [computed, setComputed] = useState<string | null>(null);
  useEffect(() => {
    const c = job.data?.job.config;
    // Not from an earlier visit: the job may have changed since
    if (!c || seen.job < 0 || loaded.current !== null) return;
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
    // Broken ones are computed again, which says what is wrong with them
    loaded.current = isBroken(initial) ? "" : JSON.stringify(initial);
    setComputed(loaded.current);
    setConfig(initial);
    setAction(c.action);
    setConflict(c.conflictPolicy);
  }, [job.data, seen.job]);

  // One after the other: the last answer has to be the one for the last change
  const preview = { mutationKey: ["preview", jobId], scope: { id: `preview-${jobId}` } };
  const recompute = useMutation({
    mutationFn: (c: Config) =>
      recomputePreview({ data: { jobId, mode: c.mode, formats: c.formats, template: c.template, rules: c.rules } }),
    ...preview,
    // Not reaching the server says nothing about the rules
    retry: (n, error) => n < 3 && error instanceof TypeError,
    onMutate: () => setComputed(null),
    onSettled: (_, error, c) => {
      if (!error) setComputed(JSON.stringify(c));
      return reload();
    },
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
    ...preview,
    mutationFn: (v: Parameters<typeof updateJobItem>[0]["data"]) => updateJobItem({ data: v }),
    onSettled: (answer) => {
      // A list on its way may be from before the change
      if (!answer?.items || qc.getQueryState(["items", jobId])?.fetchStatus !== "idle") return reload();
      patchItems(qc, jobId, answer.items);
    },
  });
  const approve = useMutation({
    ...preview,
    mutationFn: (itemIds: number[]) => approveJobItems({ data: { itemIds } }),
    onSettled: reload,
  });
  const number = useMutation({
    ...preview,
    mutationFn: (itemId: number) => numberInOrder({ data: { jobId, itemId } }),
    onSettled: reload,
  });
  const execute = useMutation({
    mutationFn: () => executeJob({ data: { jobId, action, conflictPolicy: conflict } }),
    onSuccess: () => void refresher.now(["job", jobId]),
  });
  const undo = useMutation({
    mutationFn: () => undoJob({ data: { jobId } }),
    onSettled: () => Promise.all([reload(), refresher.now(["dashboard"])]),
  });
  const cancel = useMutation({ mutationFn: () => cancelJob({ data: { jobId } }) });
  const retarget = useMutation({
    ...preview,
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
    onSettled: reload,
  });
  const rematch = useMutation({
    mutationFn: (extra: {
      mode?: Mode;
      paths?: string[];
      order?: "aired" | "dvd" | "absolute";
      language?: string;
      provider?: SeriesProvider;
    }) => {
      const j = job.data!.job;
      return createJob({
        data: {
          paths: extra.paths ?? j.sourcePaths,
          mode: extra.mode ?? config?.mode,
          media: j.config.media,
          formats: config?.formats,
          template: config?.template,
          rules: config?.rules,
          targetRoot: j.config.targetRoot,
          targets: j.config.targets ?? null,
          order: extra.order ?? j.config.order,
          provider: extra.provider ?? j.config.provider,
          language: extra.language ?? j.config.language,
          unpack: j.config.unpack,
        },
      });
    },
    onSuccess: ({ jobId: next }) => navigate({ to: "/rename", search: { job: next } }),
  });

  // The end of an analysis or a run (matching → ready, executing → done) brings new targets or states.
  const live = progress[jobId];
  const known = live?.status ?? job.data?.job.status;
  const lastStatus = useRef(known);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the change of the status counts
  useEffect(() => {
    // The first one says nothing new: the list is on its way already
    if (lastStatus.current && known && known !== lastStatus.current && !BUSY.includes(known)) void reload();
    lastStatus.current = known;
  }, [known]);

  const list = items.data ?? [];
  const [q, setQ] = useState("");
  const [only, setOnly] = useState<PreviewState | undefined>(show);
  const shown = useMemo(() => filterItems(list, q, only), [list, q, only]);
  const filtering = q.trim() !== "" || only !== undefined;
  const selected = shown.find((i) => i.id === selectedId) ?? shown.find((i) => i.targetPath) ?? shown[0];
  const targetDraft = draft.item === selected?.id ? draft.text : "";
  const search = useRef<HTMLInputElement>(null);

  const counts = useMemo(() => {
    const c = {
      ready: 0,
      review: 0,
      noMatch: 0,
      conflicts: 0,
      skipped: 0,
      done: 0,
      failed: 0,
      undone: 0,
      unsure: 0,
      changed: 0,
      unchanged: 0,
    };
    for (const i of list) {
      const states = statesOf(i);
      for (const s of states) c[s]++;
      // Rule mode: what the rules change at all
      if (states.includes("skipped")) continue;
      if (i.targetPath && i.targetPath !== i.sourcePath) c.changed++;
      else c.unchanged++;
    }
    return c;
  }, [list]);

  const working = useIsMutating({ mutationKey: preview.mutationKey }) > 0;
  // A click that is answered at once does not have to say so
  const slow = useDebounced(working, 300) && working;

  // After an undo its button is gone: the note that took its place gets the focus
  const outcome = useRef<HTMLDivElement>(null);
  // What a run would do right now, also for a question that was asked some renders ago
  const plan = useRef((): string => "");
  const [overtaken, setOvertaken] = useState(false);
  const undone = undo.isSuccess;
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at once the undo and its new status are on screen
  useEffect(() => {
    if (undone && document.activeElement === document.body) outcome.current?.focus({ preventScroll: true });
  }, [undone, known]);

  const j = job.data?.job;
  if (job.error && !j) return <ErrorNote error={job.error} onRetry={reload} />;
  const status = known ?? "pending";
  const busy = BUSY.includes(status);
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
  // Rules know no kinds: without a folder for all files they stay where they are.
  const targetChoice = j?.config.targetRoot ?? (j?.config.targets && !rulesMode ? "library" : "");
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
  const stale = config !== null && JSON.stringify(config) !== computed;
  /** What keeps the names on screen from being the ones the server has. */
  const outdated = recompute.error ?? items.error ?? job.error;
  const current = config !== null && !stale && !working && !outdated && seen.job >= change && seen.items >= change;
  const tryAgain = () => {
    if (stale && config) recompute.mutate(config);
    else void reload();
  };
  // Another template or rule is the way out of what these say; sending the same again is not
  const onRetry = /"(template|rules)_/.test(String(recompute.error)) ? undefined : tryAgain;
  // Everything ran, or was undone: a button for no file at all would be left
  const nothingLeft = !counts.ready && counts.done + counts.undone > 0;
  const hidden = filtering ? counts.ready - shown.filter((i) => statesOf(i).includes("ready")).length : 0;
  /** Next to the button: why it waits, or what it does besides what is shown. */
  const runNote = outdated ? (
    <span className="line-clamp-3 text-danger">
      <ErrorText error={outdated} onRetry={onRetry} />
    </span>
  ) : busy || !j ? null : stale || slow || !items.data ? (
    m.workbench_computing()
  ) : hidden > 0 ? (
    m.workbench_runsAll({ n: n(counts.ready), count: counts.ready })
  ) : null;
  // The name the rules start from: the old one, or what the template makes of it
  let beforeRules = selected?.sourcePath;
  if (config?.mode === "both" && sample) {
    try {
      beforeRules = renderSample(config.template[templateKey], sample);
    } catch {
      // A broken template: the editor says so
    }
  }

  /** Matching anew starts a job of its own: what was changed by hand in this one is not in it. */
  const startOver = async (extra: Parameters<typeof rematch.mutate>[0]): Promise<boolean> => {
    const n = changedByHand(list);
    if (n > 0) {
      const ok = await ask({
        title: m.workbench_confirmRematch(),
        body: m.workbench_confirmRematchBody({ n }),
        confirm: m.workbench_rematch(),
      });
      if (ok === null) return false;
    }
    rematch.mutate(extra);
    return true;
  };

  const setMode = async (mode: Mode) => {
    if (!config) return;
    // Rule-only jobs carry no matches: switching to media matches anew.
    if (j?.config.mode === "rules" && mode !== "rules") {
      await startOver({ mode });
      return;
    }
    setConfig({ ...config, mode });
  };

  const where = targetChoice === "library" ? library : targetChoice || m.workbench_inPlace();
  plan.current = () => JSON.stringify([current, busy, where, list.map((i) => [i.id, i.state, i.targetPath, i.conflict])]);

  /** Moving, copying or renaming changes files: say what will happen first. A test only previews. */
  const run = async () => {
    setOvertaken(false);
    if (action !== "test") {
      const asked = plan.current();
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
      // Changed in another tab while the question was open: the answer was meant for something else
      if (plan.current() !== asked) return setOvertaken(true);
    }
    execute.mutate();
  };

  const undoAsk = async () => {
    const ok = await ask({
      title: m.confirm_undoJobTitle({ id: jobId }),
      body: m.confirm_undoJobBody({ n: counts.done, source: j?.sourcePaths.join(", ") ?? "" }),
      confirm: m.job_undoJob(),
    });
    if (ok !== null) undo.mutate();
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

  const applyStaged = async () => {
    if (await startOver(pending)) setPending({});
  };

  return (
    // From xl on as high as the window (less the page's padding): the preview takes what the parts above it leave
    <div className="flex flex-col gap-5 sm:gap-6 xl:h-[calc(100dvh-56px)]">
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
          <p id="order-hint" className={cx("m-0 basis-full text-xs text-dim", !staged && "xl:[@media(height<50rem)]:sr-only")}>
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
              void startOver({ paths: [...new Set([...j.sourcePaths, p])] });
            }}
          />
        </Panel>
      )}

      <ErrorNote error={outdated} onRetry={onRetry} />
      <ErrorNote error={overtaken ? new Error(m.workbench_overtaken()) : null} />
      <ErrorNote
        error={
          update.error ??
          approve.error ??
          number.error ??
          execute.error ??
          rematch.error ??
          retarget.error ??
          undo.error ??
          (j?.error ? new Error(j.error) : null)
        }
      />

      {/* What became of the click: the button alone would only turn grey and back. */}
      {j && j.config.action !== "test" && status === "done" && counts.done > 0 && (
        <StatusNote ref={outcome} className="justify-between">
          <span className="mr-auto text-ok">{m.workbench_finished({ n: n(counts.done) })}</span>
          <Link to="/history" className="font-medium no-underline">
            {m.dashboard_toHistory()}
          </Link>
          <Button size="sm" onClick={undoAsk} disabled={undo.isPending}>
            {m.common_undo()}
          </Button>
        </StatusNote>
      )}
      {undo.data && undo.data.failed.length > 0 && (
        <StatusNote>
          {m.job_undoResult({ undone: undo.data.undone })}
          {m.job_undoFailed({ n: undo.data.failed.length, reason: localize(undo.data.failed[0]!.reason) })}
        </StatusNote>
      )}
      {j && j.config.action !== "test" && status === "cancelled" && <StatusNote>{m.workbench_cancelled()}</StatusNote>}
      {/* Undone (here, on the dashboard or in the history): the job's files are back, nothing left to run */}
      {status === "undone" && (
        <StatusNote ref={outcome} className="justify-between">
          <span>{m.workbench_undone({ n: n(counts.undone), count: counts.undone })}</span>
          <Link to="/history" search={{ state: "undone" }} className="font-medium no-underline">
            {m.dashboard_toHistory()}
          </Link>
        </StatusNote>
      )}

      {/* From xl on, preview and sidebar side by side at a fixed height; below that, one after the other and the page scrolls */}
      <div className="grid grid-cols-[minmax(0,1fr)] gap-4 xl:min-h-[400px] xl:flex-1 xl:grid-cols-[minmax(0,1fr)_312px]">
        <section
          aria-label={m.workbench_preview()}
          // clip, not hidden: the bar with the button sticks to the bottom of the window
          className="flex min-h-0 min-w-0 flex-col overflow-clip rounded-xl border border-line bg-panel"
        >
          {status === "executing" && (
            <div className="flex items-center border-b border-line px-4 py-3">
              <TransferProgress
                transfer={transfers[jobId]}
                done={live?.done ?? j?.progressDone ?? 0}
                total={live?.total ?? j?.progressTotal ?? 0}
              />
            </div>
          )}
          {(list.length > FILTER_FROM || filtering) && (
            <div className="flex flex-wrap items-center gap-2 border-b border-line px-4 py-2.5">
              <input
                ref={search}
                type="search"
                aria-label={m.workbench_filter()}
                placeholder={m.workbench_filter()}
                spellCheck={false}
                autoComplete="off"
                className={cx(inputClass, "flex-grow basis-40 sm:max-w-80")}
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
              <Select
                aria-label={m.workbench_filterState()}
                value={only ?? ""}
                onChange={(e) => setOnly((e.target.value || undefined) as PreviewState | undefined)}
              >
                <option value="">{m.job_all()}</option>
                {(Object.keys(PREVIEW_STATES) as PreviewState[])
                  .filter((s) => (s !== "unsure" && counts[s] > 0) || s === only)
                  .map((s) => (
                    <option key={s} value={s}>
                      {PREVIEW_STATES[s]()}
                    </option>
                  ))}
              </Select>
              {filtering && (
                <>
                  <span role="status" className="text-xs text-muted">
                    {m.workbench_shown({ n: n(shown.length), total: n(list.length) })}
                  </span>
                  {shown.length < list.length && (
                    <Button
                      size="sm"
                      onClick={() => {
                        setQ("");
                        setOnly(undefined);
                        // This button goes with the filter
                        search.current?.focus();
                      }}
                    >
                      {m.workbench_filterReset()}
                    </Button>
                  )}
                </>
              )}
            </div>
          )}
          <div className="flex h-[65vh] min-h-[320px] flex-col xl:h-auto xl:min-h-0 xl:flex-grow">
            {busy && status !== "executing" ? (
              <div className="p-6">
                <AnalysisProgress
                  status={status}
                  done={live?.done ?? j?.progressDone ?? 0}
                  total={live?.total ?? j?.progressTotal ?? 0}
                  mode={j?.config.mode}
                />
              </div>
            ) : filtering && !shown.length ? (
              <p className="m-0 p-6 text-sm text-muted">{m.workbench_filterNone()}</p>
            ) : (
              <PreviewTable
                items={shown}
                reveal={initialItem}
                filter={`${only ?? ""} ${q.trim()}`}
                targetRoots={targetRoots}
                sourceRoot={sourceRoot}
                selectedId={selected?.id}
                onSelect={setSelectedId}
                onToggle={(item) => update.mutate({ itemId: item.id, excluded: !(item.excluded || item.state === "skipped") })}
                onSearch={rulesMode ? undefined : (item) => setPicking(item)}
                onApprove={(itemIds) => approve.mutate(itemIds)}
                approving={approve.isPending}
                onNumber={(itemId) => number.mutate(itemId)}
                numbering={number.isPending}
              />
            )}
          </div>
          {/* Always in view: the whole bar from lg on, below that only its button (above a phone's navigation) */}
          <div className={cx("max-lg:contents", BAR, "lg:@container lg:sticky lg:bottom-0 lg:z-20 lg:py-3")}>
            {/* Narrow: the button next to the counts, so the target has the width of a row to itself */}
            <div className="max-lg:contents lg:grid lg:grid-cols-[minmax(0,1fr)_auto] lg:items-center lg:gap-x-4 lg:gap-y-2.5">
              <div
                className={cx(
                  "flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px] max-lg:border-t max-lg:pt-3.5 lg:@min-[44rem]:col-span-2",
                  MAX_BAR,
                )}
              >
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
                      <strong className="font-semibold">{n(counts.ready)}</strong> <span className="text-muted">{m.states_ready()}</span>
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
                <span role="status" className="text-muted max-lg:hidden">
                  {runNote}
                </span>
              </div>
              <div
                className={cx(
                  "grid grid-cols-1 gap-3 sm:grid-cols-2 max-lg:py-3 lg:col-span-2 lg:row-start-2 lg:flex lg:items-end lg:@min-[44rem]:col-span-1 lg:@min-[44rem]:justify-end",
                  MAX_BAR,
                )}
              >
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
                <div className="flex min-w-0 flex-col gap-1 sm:col-span-2 lg:flex-1 lg:@min-[44rem]:max-w-96">
                  <label htmlFor="target" className="text-xs font-medium text-muted">
                    {m.common_target()}
                  </label>
                  <Select
                    id="target"
                    className="font-mono"
                    // The one just chosen, while the names for it are on their way
                    value={retarget.isPending ? retarget.variables : targetChoice}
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
              </div>
              <div
                className={cx(
                  "flex flex-col gap-1.5 empty:hidden lg:col-start-2 lg:row-start-1 lg:@min-[44rem]:row-start-2 lg:@min-[44rem]:self-end max-lg:sticky max-lg:bottom-0 max-lg:z-20 max-lg:order-last max-lg:border-t max-lg:py-2.5 phone:bottom-[calc(57px+env(safe-area-inset-bottom))] phone:sm:bottom-[calc(45px+env(safe-area-inset-bottom))]",
                  MAX_BAR,
                )}
              >
                {runNote && (
                  <div role="status" className="text-xs text-muted lg:hidden">
                    {runNote}
                  </div>
                )}
                {!nothingLeft && (
                  <Button
                    variant="accent"
                    size="lg"
                    className="max-lg:w-full"
                    onClick={run}
                    disabled={!counts.ready || busy || !current || execute.isPending}
                  >
                    {runLabel}
                  </Button>
                )}
              </div>
              {targetChoice === "library" && missingLibraries.length > 0 && !rulesMode && (
                <p id="target-warning" role="status" className={cx("m-0 text-[13px] text-accent max-lg:pb-3 lg:col-span-2", MAX_BAR)}>
                  {m.workbench_noLibrary({ kinds: missingLibraries.map((k) => pickMsg(msgGroup.libraryKinds, k)).join(", ") })}{" "}
                  <Link to="/settings" search={{ tab: "folders" }}>
                    {m.targets_setUpLibrary()}
                  </Link>
                </p>
              )}
              {waiting > 0 && !rulesMode && counts.ready > 0 && (
                <p className={cx("m-0 text-xs text-dim max-lg:pb-3 lg:col-span-2 lg:text-right lg:[@media(height<50rem)]:hidden", MAX_BAR)}>
                  {m.workbench_notRun({ n: n(waiting), count: waiting })}
                </p>
              )}
            </div>
          </div>
        </section>

        <aside aria-label={m.workbench_sidebar()} className="flex min-h-0 min-w-0 flex-col gap-4 xl:overflow-auto">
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
              sample={beforeRules}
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
                      className="mt-1 min-h-6 pointer-coarse:min-h-11 cursor-pointer self-start border-0 bg-transparent p-0 text-left text-xs text-accent underline underline-offset-2 hover:text-accent-soft"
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
                  onChange={(text) => setDraft({ item: selected.id, text })}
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
    </div>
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
