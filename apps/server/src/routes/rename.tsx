import type { Action, ConflictPolicy } from "@namarr/core/fileops";
import { PRESETS, parseTemplate } from "@namarr/core/formatter";
import { applyRules, type Rule } from "@namarr/core/rules";
import type { MediaCandidate, Parsed } from "@namarr/core/types";
import { formatsOf, type JobItem, type NameFormat, newFormatId, type SeriesProvider } from "@namarr/db/types";
import { useIsMutating, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useMemo, useRef, useState } from "react";
import { AnalysisProgress } from "~/components/AnalysisProgress";
import { useConfirm } from "~/components/ConfirmDialog";
import { Bar } from "~/components/rename/Bar";
import { DoubtCard, QuestionCard } from "~/components/rename/Cards";
import { Fields } from "~/components/rename/Fields";
import { PickFiles } from "~/components/rename/PickFiles";
import { RenameList } from "~/components/rename/RenameList";
import { RuleChooser } from "~/components/rename/RuleChooser";
import { Card, LinkButton } from "~/components/rename/ui";
import { useRules } from "~/components/rules/useRules";
import { TemplateEditor } from "~/components/TemplateEditor";
import { TransferProgress } from "~/components/TransferProgress";
import { UnpackSwitch } from "~/components/UnpackSwitch";
import { Button, cx, ErrorNote, ErrorText, inputClass, Select, segmentClass, segmentGroupClass } from "~/components/ui";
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
import { chooseMatch, getCoversDue, getLeftovers, getReplacements, getRunExtras, getSources } from "~/functions/rename.functions";
import { refresherOf, useLive } from "~/lib/events";
import { num } from "~/lib/format";
import { localeOf, pickMsg, useLocalize } from "~/lib/i18n";
import { libraryLabel, libraryTargets } from "~/lib/library";
import { msgGroup } from "~/lib/msg-groups";
import { changedByHand, isUnsure } from "~/lib/preview-filter";
import { SERIES_SOURCES } from "~/lib/providers";
import { patchItems } from "~/lib/refresh";
import { readMemory, remember } from "~/lib/rename-memory";
import {
  type Counts,
  dirOf,
  FILTERS,
  type Filter,
  fileOf,
  filterRows,
  groupItems,
  inPlaceWork,
  isShownBy,
  matchOf,
  needsAnswer,
  RESTS,
  type Rest,
  restOf,
  runnable,
  type Selection,
  seasonDoubt,
  stateOf,
  testNote,
  type Way,
  wayOf,
} from "~/lib/rename-view";
import { sameSteps } from "~/lib/rule-list";
import { runFingerprint } from "~/lib/run-fingerprint";
import { type Search, searchEnum, searchNumber, searchString } from "~/lib/search";
import { useTitle } from "~/lib/title";
import * as m from "~/paraglide/messages";
import type { SourceEntry } from "~/server/rename.server";

/** "both" comes from links of earlier versions and means the lookup: rules afterwards are not set by hand any more. */
type LinkMode = "media" | "rules" | "both";
const searchShow = searchEnum(["unsure"] as const);
const searchMode = searchEnum<LinkMode>(["media", "rules", "both"]);

export const Route = createFileRoute("/rename")({
  // Tens of thousands of virtualized rows: SSR brings nothing here.
  ssr: false,
  validateSearch: (s: Search): { path?: string; job?: number; item?: number; mode?: LinkMode; show?: "unsure" } => ({
    path: searchString(s.path),
    job: searchNumber(s.job),
    item: searchNumber(s.item),
    mode: searchMode(s.mode),
    show: searchShow(s.show),
  }),
  component: RenamePage,
});

function RenamePage() {
  const search = Route.useSearch();
  useTitle(m.nav_workbench());
  return search.job ? (
    <JobView key={`${search.job}${search.show ?? ""}`} jobId={search.job} initialItem={search.item} show={search.show} />
  ) : (
    <PickStep />
  );
}

function Heading({ sub }: { sub: React.ReactNode }) {
  return (
    <header className="flex flex-col gap-1">
      <h1 className="m-0 text-[24px] font-semibold tracking-[-0.02em] sm:text-[26px]">{m.nav_workbench()}</h1>
      <div className="text-sm text-dim">{sub}</div>
    </header>
  );
}

// ---------- step 1: what to rename ----------

/** Ticks kept while the titles are searched: cancelling comes back to them. */
let lastPick: Selection | undefined;

function PickStep() {
  const search = Route.useSearch();
  const navigate = useNavigate();
  const [selection, setSelection] = useState<Selection>(() =>
    search.path ? new Map([[search.path, { path: search.path }]]) : (lastPick ?? new Map()),
  );
  const [unpack, setUnpack] = useState(false);
  // A link names a path alone: what lies in it is counted first, as for a tick in the list
  const linked = search.path && selection.get(search.path);
  const uncounted = linked && linked.video === undefined ? linked.path : undefined;
  const counted = useQuery({
    queryKey: ["sources", uncounted],
    queryFn: () => getSources({ data: { path: uncounted } }),
    enabled: uncounted !== undefined,
    retry: false,
  });
  const counting = uncounted !== undefined && counted.isPending;
  const picked = [...selection.values()].map((p) =>
    p.path === uncounted && counted.data ? { ...p, ...countsOf(counted.data.entries, p.path) } : p,
  );
  const guess = wayOf(picked);
  const way: Way = search.mode === "rules" ? "rules" : search.mode ? "media" : guess.way;
  const files = picked.reduce((n, p) => n + (p.video ?? 0) + (p.audio ?? 0) + (p.other ?? 0) + (p.archive ?? 0), 0);
  const create = useMutation({
    mutationFn: () =>
      createJob({
        data: {
          paths: picked.map((p) => p.path),
          mode: way,
          media: way === "media" ? guess.media : "video",
          unpack: (way === "media" && unpack) || undefined,
        },
      }),
    onSuccess: ({ jobId }) => {
      lastPick = selection;
      return navigate({ to: "/rename", search: { job: jobId } });
    },
  });
  const tooMany = picked.length > 2000;

  return (
    <>
      <Heading sub={m.rename_intro()} />
      <ErrorNote error={create.error} />
      <Card label={m.rename_chooseFiles()} className="overflow-hidden">
        <PickFiles selection={selection} onChange={setSelection} start={search.path} />
      </Card>
      <div className="sticky bottom-4 z-20 flex flex-wrap items-center justify-between gap-x-5 gap-y-2 rounded-xl border border-line bg-panel px-4 py-3 shadow-[0_10px_30px_var(--color-shadow)] sm:px-5 phone:bottom-[calc(64px+env(safe-area-inset-bottom))]">
        <p role="status" className={cx("m-0 text-sm", picked.length ? "text-strong" : "text-muted")}>
          {tooMany
            ? m.rename_tooMany()
            : !picked.length
              ? m.rename_tickSomething()
              : files
                ? m.rename_pickedFiles({
                    n: num(picked.length),
                    files: num(files),
                    count: files,
                  })
                : m.rename_picked({ n: num(picked.length), count: picked.length })}
        </p>
        {way === "media" && picked.length > 0 && <UnpackSwitch id="unpack" checked={unpack} onChange={setUnpack} />}
        <Button
          variant="accent"
          size="lg"
          disabled={!picked.length || tooMany || counting || create.isPending}
          onClick={() => create.mutate()}
        >
          {create.isPending ? m.workbench_creating() : m.rename_showNames()}
        </Button>
      </div>
    </>
  );
}

/** A folder is listed itself; a file in the listing of its folder. */
function countsOf(entries: SourceEntry[], path: string): Counts {
  const own = entries.find((e) => e.path === path);
  return (own ? [own] : entries).reduce(
    (sum, e) => ({
      video: sum.video + e.video,
      audio: sum.audio + e.audio,
      other: sum.other + e.other,
      archive: sum.archive + e.archive,
    }),
    { video: 0, audio: 0, other: 0, archive: 0 },
  );
}

// ---------- the job: how the names come about, the names, and the run ----------

/** From this many files on there are filters above the list. */
const FILTER_FROM = 20;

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
  mode: LinkMode;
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

/** Whether a choice of this policy can replace a file that is there. */
const replaces = (c: ConflictPolicy) => c === "overwrite" || c === "keep-better";

function JobView({ jobId, initialItem, show }: { jobId: number; initialItem?: number; show?: "unsure" }) {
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
    // Coming back (from the page of a rule), the settings are taken from the job: never from an earlier visit's copy
    gcTime: 0,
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
  const [kept] = useState(() => readMemory(jobId));
  const [chosenAction, setChosenAction] = useState(kept.action);
  const [chosenConflict, setChosenConflict] = useState(kept.conflict);
  const [ruleId, setRuleId] = useState(kept.rule);
  const [field, setField] = useState<string>();
  /** Source, order, language and kind picked but not yet applied: "Neu zuordnen" applies them. */
  const [pending, setPending] = useState<{
    provider?: SeriesProvider;
    order?: "aired" | "dvd" | "absolute";
    language?: string;
    media?: "video" | "music";
  }>({});
  const [ask, confirmDialog] = useConfirm();
  const rules = useRules();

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
    if (initial.mode === "rules" && !initial.rules.length) setField("rule");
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

  /** A change of files by hand: the server answers with the ones it moved. */
  const patched = (answer: { items: JobItem[] | null } | undefined) => {
    // A list on its way may be from before the change
    if (!answer?.items || qc.getQueryState(["items", jobId])?.fetchStatus !== "idle") return reload();
    patchItems(qc, jobId, answer.items);
  };
  const update = useMutation({
    ...preview,
    mutationFn: (v: Parameters<typeof updateJobItem>[0]["data"]) => updateJobItem({ data: v }),
    onSettled: patched,
  });
  const match = useMutation({
    ...preview,
    mutationFn: (v: { itemIds: number[]; candidate: MediaCandidate; remember: boolean }) =>
      chooseMatch({ data: { jobId, itemIds: v.itemIds, match: { id: v.candidate.id, kind: v.candidate.kind }, remember: v.remember } }),
    onSettled: reload,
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
    mutationFn: (v: {
      action: Action;
      conflictPolicy: ConflictPolicy;
      itemIds?: number[];
      tags?: boolean;
      cover?: boolean;
      seen: string;
    }) => executeJob({ data: { jobId, ...v } }),
    onSuccess: () => void refresher.now(["job", jobId]),
    // Refused because the names are old: get the new ones
    onError: () => void reload(),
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
      mode?: LinkMode;
      paths?: string[];
      order?: "aired" | "dvd" | "absolute";
      language?: string;
      provider?: SeriesProvider;
      media?: "video" | "music";
      unpack?: boolean;
    }) => {
      const j = job.data!.job;
      const mode = extra.mode ?? config!.mode;
      return createJob({
        data: {
          paths: extra.paths ?? j.sourcePaths,
          mode,
          media: extra.media ?? j.config.media,
          formats: config?.formats,
          template: config?.template,
          rules: mode === "media" ? undefined : config?.rules,
          // By rules the files stay where they are; the lookup sorts into the library
          targetRoot: extra.mode ? undefined : j.config.targetRoot,
          targets: extra.mode ? (extra.mode === "rules" ? null : undefined) : (j.config.targets ?? null),
          order: extra.order ?? j.config.order,
          provider: extra.provider ?? j.config.provider,
          language: extra.language ?? j.config.language,
          unpack: extra.unpack ?? j.config.unpack,
        },
      });
    },
    onSuccess: ({ jobId: next }) => navigate({ to: "/rename", search: { job: next } }),
  });

  // The end of an analysis or a run (matching → ready, executing → done) brings new targets or states.
  const live = progress[jobId];
  const known = live?.status ?? job.data?.job.status;
  const lastStatus = useRef(known);
  /** Runs (and other work of the server) that ended while this page was open. */
  const [ended, setEnded] = useState(0);
  // biome-ignore lint/correctness/useExhaustiveDependencies: only the change of the status counts
  useEffect(() => {
    // The first one says nothing new: the list is on its way already
    if (lastStatus.current && known && known !== lastStatus.current && !BUSY.includes(known)) {
      void reload();
      setEnded((n) => n + 1);
    }
    lastStatus.current = known;
  }, [known]);

  const way: Way = (config?.mode ?? job.data?.job.config.mode) === "rules" ? "rules" : "media";
  const conflict = chosenConflict ?? job.data?.job.config.conflictPolicy ?? "skip";
  // A job made by hand is stored as a test run; the button names what it does, so it starts with the usual action
  const jobAction = job.data?.job.config.action;
  const action: Action =
    chosenAction ??
    (jobAction && jobAction !== "test" ? jobAction : way === "media" || job.data?.job.config.targetRoot ? "move" : "rename");
  const list = items.data ?? [];
  // Music: off unless asked for; kept like the other choices of the bar
  const [chosenTags, setChosenTags] = useState<boolean | undefined>(() => readMemory(jobId).tags);
  const [chosenCover, setChosenCover] = useState<boolean | undefined>(() => readMemory(jobId).cover);
  const isMusic = job.data?.job.config.media === "music";
  const tags = isMusic && (chosenTags ?? job.data?.job.config.tags ?? false);
  const cover = isMusic && (chosenCover ?? job.data?.job.config.cover ?? false);
  const [q, setQ] = useState("");
  const [chosenOnly, setOnly] = useState<Filter>("all");
  // The last skipped file was taken back: its filter is gone, and with it what it narrowed
  const only = chosenOnly === "skipped" && !list.some((i) => stateOf(i) === "skipped") ? "all" : chosenOnly;
  const filtering = q.trim() !== "" || only !== "all";
  /** After a run: the files one of the counts in the result line stands for. */
  const [picked, setPicked] = useState<Rest | "others">();
  /** The link of a refresh of the library: only the files it could not recognize for sure. */
  const [unsure, setUnsure] = useState(show === "unsure");

  /**
   * What stays in the source folders. Every answer walks them, so: once, and once more after each run, when it is over.
   */
  const leftovers = useQuery({
    queryKey: ["leftovers", jobId, ended],
    queryFn: () => getLeftovers({ data: { jobId } }),
    enabled: known !== undefined && !BUSY.includes(known),
    staleTime: Number.POSITIVE_INFINITY,
    gcTime: 0,
  });
  // How many files each count stands for; the button shows exactly these, both by `restOf`
  const rests = useMemo(() => {
    const counts = new Map<Rest | "others", number>();
    for (const i of list) {
      const rest = restOf(i);
      if (rest) counts.set(rest, (counts.get(rest) ?? 0) + 1);
    }
    const others = (leftovers.data ?? []).reduce((n, l) => n + l.count, 0);
    if (others) counts.set("others", others);
    return counts;
  }, [list, leftovers.data]);
  // Nothing of it left (tried again, approved): the list is whole again
  const view = picked && rests.has(picked) ? picked : undefined;

  const cards = useMemo(() => (way === "media" && !unsure ? list.filter(needsAnswer).slice(0, 3) : []), [list, way, unsure]);
  const shown = useMemo(() => {
    if (unsure) return list.filter(isUnsure);
    if (view) return list.filter((i) => restOf(i) === view);
    const onCards = new Set(cards.map((i) => i.id));
    return filterRows(list, q, only).filter((i) => !onCards.has(i.id));
  }, [list, q, only, cards, view, unsure]);
  const groups = useMemo(() => groupItems(shown, way), [shown, way]);
  const doubts = useMemo(
    () =>
      way === "media"
        ? groupItems(
            list.filter((i) => seasonDoubt(i)),
            way,
          )
        : [],
    [list, way],
  );

  const working = useIsMutating({ mutationKey: preview.mutationKey }) > 0;
  // A click that is answered at once does not have to say so
  const slow = useDebounced(working, 300) && working;

  // After an undo its button is gone: the note that took its place gets the focus
  const outcome = useRef<HTMLDivElement>(null);
  // What a run would do right now, also for a question that was asked some renders ago
  const plan = useRef((): string => "");
  const [overtaken, setOvertaken] = useState(false);
  const [checking, setChecking] = useState(false);
  const [refused, setRefused] = useState<unknown>();
  // A button that goes with what it did must not take the keyboard with it: on to the next question, the running
  // bar, then the result
  const refocus = useRef<"card" | "run">(undefined);
  const runningBar = useRef<HTMLDivElement>(null);
  const undone = undo.isSuccess;
  // biome-ignore lint/correctness/useExhaustiveDependencies: looked at once the undo and its new status are on screen
  useEffect(() => {
    if (undone && document.activeElement === document.body) outcome.current?.focus({ preventScroll: true });
  }, [undone, known]);

  // Looked at after every render: what takes the place of a button appears some renders after the click
  useEffect(() => {
    const from = refocus.current;
    if (!from || document.activeElement !== document.body) return;
    const to =
      from === "run"
        ? (outcome.current ?? runningBar.current)
        : (document.querySelector<HTMLElement>("[data-question] button") ?? document.querySelector<HTMLElement>('[role="grid"]'));
    to?.focus({ preventScroll: true });
  });

  // Asked only while a run is ahead: nothing is requested from anywhere, only the folders are looked at
  const covers = useQuery({
    queryKey: ["covers", jobId, ended, runFingerprint(list, conflict)],
    queryFn: () => getCoversDue({ data: { jobId } }),
    enabled: cover && known !== undefined && !BUSY.includes(known),
    gcTime: 0,
  });
  const coverDue = useMemo(() => new Set(cover ? covers.data : []), [cover, covers.data]);
  const extras = useQuery({
    queryKey: ["extras", jobId, ended, known],
    queryFn: () => getRunExtras({ data: { jobId } }),
    enabled: isMusic && known === "done",
    gcTime: 0,
  });

  const j = job.data?.job;
  if (job.error && !j) return <ErrorNote error={job.error} onRetry={reload} />;
  const status = known ?? "pending";
  const busy = BUSY.includes(status);
  const running = status === "executing";
  const analyzing = busy && !running;
  const music = j?.config.media === "music";
  const todo = runnable(list, way, conflict);
  const waiting = list.filter((i) => stateOf(i) === "waiting").length;
  const done = list.filter((i) => i.state === "done").length;
  const failed = list.filter((i) => i.state === "failed" && !i.excluded);
  /** After a run: what did not arrive, whole or in part. */
  const stayed = [...RESTS, "others" as const].filter((r) => rests.has(r));
  const finished = j !== undefined && !busy && status === "done" && (done > 0 || stayed.length > 0) && j.config.action !== "test";
  // Also a run that was cancelled or broke off says what it left behind
  const ran = finished || (!busy && status !== "undone" && (done > 0 || failed.length > 0));
  /** Only with everything known: an unanswered question about other files is no "nothing". */
  const allPlaced = !stayed.length && leftovers.data !== undefined && !leftovers.isError;

  // ---------- where to ----------
  const folders = settings.data?.folders ?? [];
  // Every allowed folder can take all files of the job; the one chosen stays listed even if no longer allowed.
  const fixedTargets = [...new Set([j?.config.targetRoot, ...folders.map((f) => f.path)].filter((t): t is string => Boolean(t)))];
  // Rules know no kinds: without a folder for all files they stay where they are.
  const targetChoice = j?.config.targetRoot ?? (j?.config.targets && way === "media" ? "library" : "");
  const libraryFolders = libraryTargets(j?.config.targets, settings.data);
  const library = libraryLabel(libraryFolders);
  // The kinds this job has files of, and those without a library folder: their files would stay in the source folder.
  const kinds = new Set<"movie" | "series" | "music">(
    music
      ? ["music"]
      : list.flatMap((i) => {
          const best = matchOf(i)?.best;
          return best?.kind === "movie" ? ["movie" as const] : best?.kind === "series" ? ["series" as const] : [];
        }),
  );
  const missingLibraries = way === "media" ? [...kinds].filter((k) => !libraryFolders[k]) : [];
  const noLibraryAtAll = kinds.size > 0 && missingLibraries.length === kinds.size;
  const targets = [
    ...(way === "media"
      ? // Without any library folder for this job's files "library" would only nest them in their source folder
        [{ value: "library", label: library, disabled: noLibraryAtAll && targetChoice !== "library" }]
      : []),
    { value: "", label: m.workbench_inPlace() },
    ...fixedTargets.map((t) => ({ value: t, label: t })),
  ];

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
  // Whatever narrows the list, a filter or a count: the button runs the files that are not in it too
  const narrowed = unsure || view || filtering;
  const inList = new Set((narrowed ? shown : list).map((i) => i.id));
  const hidden = narrowed ? todo.filter((i) => !inList.has(i.id)).length : 0;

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

  const switchWay = async (next: Way) => {
    if (next === way || !j) return;
    // The other way takes other files: it looks at the chosen ones again
    const audio = list.filter((i) => /\.(flac|mp3|m4a|m4b|ogg|opus|wav|aac|wma)$/i.test(i.sourcePath)).length;
    await startOver({ mode: next, media: next === "media" && audio > list.length / 2 ? "music" : "video" });
  };

  const where = targetChoice === "library" ? library : targetChoice || m.workbench_inPlace();
  plan.current = () => JSON.stringify([current, busy, where, conflict, action, runFingerprint(list, conflict)]);

  const actionWord = pickMsg(msgGroup.actions, action) ?? action;
  const stays = isMusic ? inPlaceWork(todo, tags, coverDue) : undefined;
  const runLabel =
    stays === "tags"
      ? m.workbench_runTags({ n: n(todo.length), count: todo.length })
      : stays === "cover"
        ? m.workbench_runCover()
        : stays === "both"
          ? m.workbench_runTagsCover()
          : m.workbench_run({ n: n(todo.length), count: todo.length, action });

  /** The question before a run that replaces files; `files`: how many run. */
  const askReplace = async (count: number, files: number) =>
    (await ask({
      title: m.confirm_runTitle({ action: pickMsg(msgGroup.actionVerbs, action) ?? action }),
      body: (
        <ul className="m-0 flex list-disc flex-col gap-1 pl-5">
          <li>{m.confirm_runFiles({ n: n(files), count: files, action })}</li>
          <li className="[overflow-wrap:anywhere]">{m.confirm_runTarget({ target: where })}</li>
          <li>
            {n(count)} {m.workbench_conflicts({ n: count })}: {pickMsg(msgGroup.conflictOutcomes, conflict)}
          </li>
          {waiting > 0 && <li>{m.workbench_notRun({ n: n(waiting), count: waiting })}</li>}
          {action === "move" && <li>{m.confirm_undoHint()}</li>}
        </ul>
      ),
      confirm: m.workbench_run({ n: n(files), count: files, action }),
    })) !== null;

  /**
   * The only way to a run. It asks first when a file would be replaced, and the server refuses it when the job holds
   * other names than `seen` by now.
   */
  const launch = async (itemIds: number[] | undefined, count: number, seen: string, stillSo = () => true) => {
    if (action !== "test" && replaces(conflict)) {
      const there = await getReplacements({ data: { jobId, itemIds } });
      if (there > 0 && !(await askReplace(there, count))) return;
      // Changed in another tab while the question was open: the answer was meant for something else
      if (!stillSo()) return setOvertaken(true);
    }
    execute.mutate({ action, conflictPolicy: conflict, itemIds, seen, ...(isMusic ? { tags, cover } : {}) });
  };

  /** Runs at once: names, number, target and what stays behind are on screen. */
  const run = async () => {
    setOvertaken(false);
    setRefused(undefined);
    refocus.current = "run";
    setChecking(true);
    const asked = plan.current();
    try {
      // By rules a file that keeps its name has nothing to do
      const ids = way === "rules" ? todo.map((i) => i.id) : undefined;
      await launch(ids, todo.length, runFingerprint(list, conflict), () => plan.current() === asked);
    } catch (error) {
      setRefused(error);
    } finally {
      setChecking(false);
    }
  };

  /**
   * Once more what failed, under the names on screen: computed again first (a full disk or a file in the way may be
   * gone by now), and if that gives other names, they are shown instead of run.
   */
  const tryFailed = async () => {
    setOvertaken(false);
    setRefused(undefined);
    const namesOf = (i: JobItem) => JSON.stringify([i.targetPath, i.companions.map((c) => c.to)]);
    const before = new Map(failed.map((i) => [i.id, namesOf(i)]));
    const ids = [...before.keys()];
    setChecking(true);
    try {
      await recomputePreview({ data: { jobId } });
      const fresh = await fetchAllItems(jobId, new AbortController().signal);
      await reload();
      if (fresh.some((i) => before.has(i.id) && namesOf(i) !== before.get(i.id))) return setOvertaken(true);
      await launch(ids, ids.length, runFingerprint(fresh, conflict));
    } catch (error) {
      setRefused(error);
    } finally {
      setChecking(false);
    }
  };

  const undoAsk = async () => {
    const ok = await ask({
      title: m.confirm_undoJobTitle({ id: jobId }),
      body: m.confirm_undoJobBody({ n: done, source: j?.sourcePaths.join(", ") ?? "" }),
      confirm: m.job_undoJob(),
    });
    if (ok !== null) undo.mutate();
  };

  const cancelSearch = async () => {
    await cancel.mutateAsync();
    await navigate({ to: "/rename", search: {} });
  };

  const transfer = transfers[jobId];
  const did = extras.data;
  const written = did?.tagged ? m.rename_tagsWritten({ n: n(did.tagged), count: did.tagged }) : "";
  const fetched = did?.cover ? m.rename_coverFetched() : "";
  const names = did?.along.slice(0, 3).join(", ");
  const more = (did?.along.length ?? 0) - 3;
  const taken = names ? m.rename_takenAlong({ files: more > 0 ? `${names} ${m.rename_andMore({ n: n(more) })}` : names }) : "";
  const moved =
    j?.config.action === "copy" ? m.rename_songsCopied : j?.config.action === "rename" ? m.rename_songsRenamed : m.rename_songsMoved;
  // An album that lay right already: nothing moved, so what was done in the files is the headline
  const inPlace = isMusic && did?.moved === 0 && Boolean(written || fetched);
  const capital = (text: string) => text && text[0]!.toUpperCase() + text.slice(1);
  const doneTitle = inPlace
    ? capital(written || fetched)
    : isMusic
      ? moved({ n: n(did?.moved ?? done), count: did?.moved ?? done })
      : m.rename_done({ n: n(done), count: done });
  const extraText = [inPlace ? "" : written, inPlace && !written ? "" : fetched, taken].filter(Boolean).join(", ");
  // English phrases start the line with a capital
  const extraLine = capital(extraText);
  const sourceFolders = new Set(list.map((i) => dirOf(i.sourcePath))).size;
  const bothKind = config?.mode === "both";

  // ---------- the fields ----------
  const formatKinds = (["series", "movie", "album"] as const).filter((k) =>
    k === "album" ? music : !music && kinds.has(k === "series" ? "series" : "movie"),
  );
  const activeRule = config ? rules.list.find((r) => sameSteps(r.steps, config.rules)) : undefined;
  const changedRule = rules.list.find((r) => r.id === ruleId);
  const ruleName = !config?.rules.length
    ? m.rules_choose()
    : (activeRule?.name ?? (changedRule ? m.rules_changedName({ name: changedRule.name }) : m.rules_onlyOnce()));
  const formatName = (kind: "series" | "movie" | "album") => {
    if (!config || !settings.data) return "";
    const template = config.template[kind === "series" ? "episode" : kind];
    const chosen = formatsOf(settings.data, kind).find((f) => f.id === config.formats[kind]);
    return !chosen ? m.template_custom() : chosen.template === template ? chosen.name : m.rules_changedName({ name: chosen.name });
  };
  const provider = pending.provider ?? j?.config.provider ?? settings.data?.seriesProvider ?? "tmdb";
  const language = pending.language ?? j?.config.language ?? settings.data?.language ?? "de-DE";
  const fields = [
    {
      id: "files",
      label: m.rename_fieldFiles(),
      value: m.rename_filesFrom({ n: n(list.length), count: sourceFolders, folders: n(sourceFolders) }),
    },
    ...(way === "rules"
      ? [{ id: "rule", label: m.rules_one(), value: ruleName }]
      : [
          {
            id: "format",
            label: m.template_format(),
            value: [...new Set((formatKinds.length ? formatKinds : ["movie" as const]).map(formatName))].join(" · "),
          },
          {
            id: "match",
            label: m.rename_fieldMatch(),
            value: `${music ? "MusicBrainz" : pickMsg(msgGroup.providers, provider)}, ${pickMsg(msgGroup.titleLanguages, language) ?? language}`,
          },
        ]),
  ];

  const counts = Object.fromEntries(FILTERS[way].map((f) => [f, list.filter((i) => isShownBy(i, f)).length])) as Record<Filter, number>;

  const restLabel = (rest: Rest | "others", count: string) =>
    rest === "unmatched" && way === "rules" ? m.rename_rest_unnamed({ n: count }) : REST_LABELS[rest]({ n: count });
  const restLine = stayed.length > 0 && (
    <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
      <span>{m.rename_stayed()}</span>
      {stayed.map((rest) => (
        <button
          key={rest}
          id={`rest-${rest}`}
          type="button"
          aria-pressed={view === rest}
          onClick={() => {
            setPicked(rest);
            setQ("");
            setOnly("all");
          }}
          className={cx(
            "min-h-11 cursor-pointer rounded-lg border px-3 text-[13px] font-medium",
            view === rest ? "border-dim bg-active text-strong" : "border-line-2 bg-panel-2 text-soft hover:border-line-hover",
          )}
        >
          {restLabel(rest, n(rests.get(rest)!))}
        </button>
      ))}
      {view && (
        <LinkButton
          onClick={() => {
            // This button goes: the keyboard stays on the count it came from
            document.getElementById(`rest-${view}`)?.focus();
            setPicked(undefined);
          }}
        >
          {m.rename_showAll()}
        </LinkButton>
      )}
    </div>
  );
  const templateOf = (item: JobItem) => {
    if (!config || way === "rules") return undefined;
    const kind = music ? "album" : (matchOf(item)?.best?.kind ?? (item.parsedJson as Parsed | null)?.kind.value);
    return config.template[kind === "movie" ? "movie" : kind === "album" ? "album" : "episode"];
  };
  const editable = !busy && status !== "undone";

  return (
    <>
      <Heading sub={running ? m.rename_subRunning() : finished ? m.rename_subDone() : analyzing ? m.rename_intro() : m.rename_subReady()} />

      <ErrorNote error={outdated} onRetry={onRetry} />
      <ErrorNote error={overtaken ? new Error(m.workbench_overtaken()) : null} />
      <ErrorNote error={refused} />
      <ErrorNote
        error={
          update.error ??
          match.error ??
          approve.error ??
          number.error ??
          execute.error ??
          rematch.error ??
          retarget.error ??
          undo.error ??
          saveAsFormat.error ??
          (j?.error ? new Error(j.error) : null)
        }
      />

      {analyzing && (
        <Card className="flex flex-wrap items-center gap-x-5 gap-y-2.5 px-4 py-4 sm:px-5">
          <div className="min-w-0 flex-[1_1_20rem]">
            <AnalysisProgress
              status={status}
              done={live?.done ?? j?.progressDone ?? 0}
              total={live?.total ?? j?.progressTotal ?? 0}
              mode={j?.config.mode}
            />
          </div>
          <Button size="lg" onClick={cancelSearch} disabled={cancel.isPending}>
            {m.common_cancel()}
          </Button>
        </Card>
      )}

      {finished && (
        <div
          ref={outcome}
          tabIndex={-1}
          role="status"
          className="flex flex-wrap items-center gap-x-4 gap-y-2.5 rounded-xl border border-ok/40 bg-ok/10 px-4 py-4 sm:px-5"
        >
          <div className="min-w-0 flex-[1_1_15rem]">
            <div className="text-base font-semibold text-ok">{doneTitle}</div>
            {extraLine && <div className="mt-1 text-[13px] text-soft [overflow-wrap:anywhere]">{extraLine}</div>}
            <div className="mt-1 text-[13px] text-muted">{allPlaced ? m.rename_allPlaced() : restLine}</div>
          </div>
          <Button size="lg" onClick={undoAsk} disabled={undo.isPending}>
            {extras.data?.tagged ? m.rename_undoAlsoTags() : m.common_undo()}
          </Button>
          <Link
            to="/history"
            className="inline-flex h-11 items-center rounded-[10px] border border-btn-line bg-panel-2 px-4 text-sm font-medium text-ink no-underline hover:border-line-hover"
          >
            {m.rename_toHistory()}
          </Link>
          <Button
            size="lg"
            variant="accent"
            onClick={() => {
              lastPick = undefined;
              void navigate({ to: "/rename", search: {} });
            }}
          >
            {m.rename_more()}
          </Button>
        </div>
      )}
      {ran && !finished && restLine && <Card className="px-4 py-3 text-[13px] text-muted sm:px-5">{restLine}</Card>}
      {!busy && failed.length > 0 && (
        <Card tone="bad" role="alert" className="flex flex-wrap items-center gap-x-4 gap-y-2.5 px-4 py-3.5 sm:px-5">
          <div className="min-w-0 flex-[1_1_15rem]">
            <div className="text-base font-semibold text-danger">{m.rename_failed({ n: n(failed.length), count: failed.length })}</div>
            <div className="text-[13px] text-muted [overflow-wrap:anywhere]">{localize(failed[0]!.error ?? "")}</div>
          </div>
          <Button size="lg" onClick={tryFailed} disabled={execute.isPending || checking}>
            {m.rename_tryAgain()}
          </Button>
        </Card>
      )}
      {undo.data && undo.data.failed.length > 0 && (
        <Card role="status" className="px-4 py-3 text-[13px] text-muted">
          {m.job_undoResult({ undone: undo.data.undone })}
          {m.job_undoFailed({ n: undo.data.failed.length, reason: localize(undo.data.failed[0]!.reason) })}
        </Card>
      )}
      {j && j.config.action !== "test" && status === "cancelled" && (
        <Card role="status" className="px-4 py-3 text-[13px] text-muted">
          {m.workbench_cancelled()}
        </Card>
      )}
      {/* Undone (here, on the dashboard or in the history): the job's files are back, nothing left to run */}
      {status === "undone" && (
        <div
          ref={outcome}
          tabIndex={-1}
          role="status"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-btn-line bg-panel px-4 py-3 text-[13px] text-muted"
        >
          <span>{m.workbench_undone({ n: n(list.filter((i) => i.state === "undone").length || list.length), count: list.length })}</span>
          <Link to="/history" search={{ state: "undone" }} className="font-medium no-underline">
            {m.dashboard_toHistory()}
          </Link>
          <Button size="sm" onClick={() => navigate({ to: "/rename", search: {} })}>
            {m.rename_more()}
          </Button>
        </div>
      )}

      {editable && !finished && config && (
        <>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
            <div role="radiogroup" aria-label={m.rename_how()} className={cx(segmentGroupClass(), "flex-wrap")}>
              {(["media", "rules"] as const).map((w) => (
                <button
                  key={w}
                  type="button"
                  role="radio"
                  aria-checked={way === w}
                  onClick={() => switchWay(w)}
                  className={segmentClass(way === w)}
                >
                  {w === "media" ? m.rename_wayMedia() : m.rename_wayRules()}
                </button>
              ))}
            </div>
            <span className="text-[13px] text-muted">
              {way === "rules" ? m.rename_wayRulesNote() : bothKind ? m.rename_rulesAfter() : m.rename_wayMediaNote()}
            </span>
          </div>
          <Fields fields={fields} open={field} onOpen={setField}>
            {field === "files" && j && (
              <FilesField
                paths={j.sourcePaths}
                unpack={Boolean(j.config.unpack)}
                canUnpack={way === "media"}
                onDone={async (paths, unpack) => {
                  const same = JSON.stringify([...paths].sort()) === JSON.stringify([...j.sourcePaths].sort());
                  if (same && unpack === Boolean(j.config.unpack)) return setField(undefined);
                  await startOver({ paths, unpack });
                }}
              />
            )}
            {field === "format" && (
              <FormatFold
                kinds={formatKinds.length ? formatKinds : ["movie"]}
                config={config}
                list={list}
                formats={settings.data ? (k) => formatsOf(settings.data!, k) : () => []}
                onChange={setConfig}
                onSaveAs={async (kind, template) => {
                  const name = await ask({
                    title: m.template_saveAsFormat(),
                    input: { label: m.template_saveAsName() },
                    confirm: m.common_save(),
                  });
                  if (name) saveAsFormat.mutate({ name, kind, template });
                }}
              />
            )}
            {field === "match" && (
              <div className="flex flex-wrap items-end gap-x-4 gap-y-3 px-4 py-4 text-xs text-muted sm:px-5">
                <div className="flex flex-col gap-1">
                  <label htmlFor="kind-of">{m.rename_kindOf()}</label>
                  <Select
                    id="kind-of"
                    className="h-11"
                    value={pending.media ?? j?.config.media ?? "video"}
                    onChange={(e) => setPending({ ...pending, media: e.target.value as "video" | "music" })}
                  >
                    <option value="video">{m.workbench_kindVideo()}</option>
                    <option value="music">{m.workbench_kindMusic()}</option>
                  </Select>
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="prov">{m.common_seriesSource()}</label>
                  <Select
                    id="prov"
                    className="h-11"
                    value={provider}
                    onChange={(e) => setPending({ ...pending, provider: e.target.value as SeriesProvider })}
                  >
                    {SERIES_SOURCES.map((p) => (
                      <option key={p} value={p}>
                        {pickMsg(msgGroup.providers, p)}
                      </option>
                    ))}
                  </Select>
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="order">{m.workbench_order()}</label>
                  <Select
                    id="order"
                    className="h-11"
                    aria-describedby="order-hint"
                    value={pending.order ?? j?.config.order ?? "aired"}
                    onChange={(e) => setPending({ ...pending, order: e.target.value as "aired" })}
                  >
                    <option value="aired">{m.workbench_orderAired()}</option>
                    <option value="dvd">{m.workbench_orderDvd()}</option>
                    <option value="absolute">{m.workbench_orderAbsolute()}</option>
                  </Select>
                </div>
                <div className="flex flex-col gap-1">
                  <label htmlFor="lang">{m.common_language()}</label>
                  <Select
                    id="lang"
                    className="h-11"
                    value={language}
                    onChange={(e) => setPending({ ...pending, language: e.target.value })}
                  >
                    {Object.entries(msgGroup.titleLanguages).map(([id, label]) => (
                      <option key={id} value={id}>
                        {label()}
                      </option>
                    ))}
                  </Select>
                </div>
                {/* Changed sources take effect here, not on every turn of a select (WCAG 3.2.2) */}
                <Button
                  size="lg"
                  variant={staged ? "marked" : "ghost"}
                  disabled={rematch.isPending}
                  onClick={async () => {
                    if (await startOver(pending)) setPending({});
                  }}
                >
                  {staged ? m.workbench_rematchStaged() : m.workbench_rematch()}
                </Button>
                <p id="order-hint" className="m-0 basis-full text-xs text-dim">
                  {staged ? m.workbench_stagedHint() : m.workbench_orderHint()}
                </p>
              </div>
            )}
            {field === "rule" && (
              <RuleChooser
                jobId={jobId}
                rules={config.rules}
                onChoose={(rules, id) => {
                  setRuleId(id);
                  remember(jobId, { rule: id });
                  setConfig({ ...config, rules });
                }}
              />
            )}
          </Fields>
        </>
      )}

      {!analyzing && (
        <>
          {editable &&
            !view &&
            cards.map((item) => (
              <QuestionCard
                key={item.id}
                item={item}
                busy={working}
                onPick={(candidate, keep) => {
                  refocus.current = "card";
                  return match.mutateAsync({ itemIds: [item.id], candidate, remember: keep });
                }}
                onLeave={() => {
                  refocus.current = "card";
                  update.mutate({ itemId: item.id, excluded: true });
                }}
              />
            ))}
          {editable &&
            !view &&
            doubts.map((group) => {
              const reason = seasonDoubt(group.items[0]!)!;
              return (
                <DoubtCard
                  key={group.key}
                  group={group}
                  reason={reason}
                  busy={working}
                  onApprove={() => approve.mutate(group.items.map((i) => i.id))}
                  onNumber={reason.includes('"jobs_doubt_seasonFits"') ? () => number.mutate(group.items[0]!.id) : undefined}
                />
              );
            })}

          {unsure && (
            <div className="flex flex-wrap items-center gap-3">
              <span role="status" className="text-[13px] text-muted">
                {m.workbench_unsure({ n: n(shown.length), total: n(list.length) })}
              </span>
              <Button size="sm" onClick={() => setUnsure(false)}>
                {m.workbench_unsureAll()}
              </Button>
            </div>
          )}
          {!unsure && !view && (list.length >= FILTER_FROM || filtering) && (
            <div className="flex flex-wrap items-center gap-2">
              <div role="group" aria-label={m.workbench_filterState()} className="flex flex-wrap gap-2">
                {FILTERS[way]
                  .filter((f) => f !== "skipped" || counts.skipped > 0)
                  .map((f) => (
                    <button
                      key={f}
                      type="button"
                      aria-pressed={only === f}
                      onClick={() => setOnly(f)}
                      className={cx(
                        "min-h-11 cursor-pointer rounded-lg border px-3 text-[13px] font-medium",
                        only === f ? "border-dim bg-active text-strong" : "border-line-2 bg-panel-2 text-soft hover:border-line-hover",
                      )}
                    >
                      {FILTER_LABELS[f]()} {n(counts[f])}
                    </button>
                  ))}
              </div>
              <span className="flex-grow" />
              {filtering && (
                <span role="status" className="text-xs text-muted">
                  {m.rename_shown({ n: n(filterRows(list, q, only).length), total: n(list.length) })}
                </span>
              )}
              <input
                type="search"
                aria-label={m.workbench_filter()}
                placeholder={m.workbench_filter()}
                spellCheck={false}
                autoComplete="off"
                className={cx(inputClass, "h-11 flex-[0_1_14rem]")}
                value={q}
                onChange={(e) => setQ(e.target.value)}
              />
            </div>
          )}
          {filtering && !shown.length ? (
            <p role="status" className="m-0 py-4 text-sm text-muted">
              {m.workbench_filterNone()}
            </p>
          ) : (
            items.data && (
              <RenameList
                groups={groups}
                leftovers={view === "others" || (!view && !filtering && way === "media") ? (leftovers.data ?? []) : []}
                way={way}
                jobId={jobId}
                template={templateOf}
                conflictPolicy={conflict}
                filter={`${unsure} ${view ?? ""} ${only} ${q.trim()}`}
                reveal={initialItem}
                busy={working}
                signs={running || (finished && !todo.length && !waiting)}
                writing={running ? transfer?.file : undefined}
                tags={tags}
                coverDue={coverDue}
                onToggle={
                  editable
                    ? (item) => update.mutate({ itemId: item.id, excluded: !(item.excluded || item.state === "skipped") })
                    : undefined
                }
                onApprove={editable ? (ids) => approve.mutate(ids) : undefined}
                onMatch={editable ? (itemIds, candidate, keep) => match.mutateAsync({ itemIds, candidate, remember: keep }) : undefined}
                onChange={editable ? (item, change) => update.mutate({ itemId: item.id, ...change }) : undefined}
              />
            )
          )}
        </>
      )}

      {running && (
        <div
          ref={runningBar}
          tabIndex={-1}
          role="status"
          className="sticky bottom-4 z-20 flex flex-wrap items-center gap-x-5 gap-y-2.5 rounded-xl border border-line bg-panel px-4 py-3.5 sm:px-5 phone:bottom-[calc(64px+env(safe-area-inset-bottom))]"
        >
          <div className="min-w-0 flex-[1_1_20rem]">
            <div className="mb-2 text-sm font-medium">
              {m.rename_running({
                action: actionWord,
                done: n(live?.done ?? j?.progressDone ?? 0),
                total: n(live?.total ?? j?.progressTotal ?? 0),
              })}
            </div>
            <TransferProgress transfer={transfer} done={live?.done ?? j?.progressDone ?? 0} total={live?.total ?? j?.progressTotal ?? 0} />
          </div>
          <Button size="lg" onClick={() => cancel.mutate()} disabled={cancel.isPending}>
            {m.common_cancel()}
          </Button>
        </div>
      )}

      {!busy && (!finished || todo.length > 0) && status !== "undone" && config && items.data && (
        <Bar
          action={action}
          onAction={(a) => {
            setChosenAction(a);
            remember(jobId, { action: a });
          }}
          conflict={conflict}
          onConflict={(c) => {
            setChosenConflict(c);
            remember(jobId, { conflict: c });
          }}
          // The one just chosen, while the names for it are on their way
          target={retarget.isPending ? retarget.variables : targetChoice}
          targets={targets}
          onTarget={(t) => retarget.mutate(t)}
          music={
            isMusic
              ? {
                  tags,
                  cover,
                  songs: todo.length,
                  onTags: (on) => {
                    setChosenTags(on);
                    remember(jobId, { tags: on });
                  },
                  onCover: (on) => {
                    setChosenCover(on);
                    remember(jobId, { cover: on });
                  },
                }
              : undefined
          }
          notes={
            <>
              {outdated ? (
                <span role="status" className="text-danger">
                  <ErrorText error={outdated} onRetry={onRetry} />
                </span>
              ) : stale || slow ? (
                <span role="status" className="text-muted">
                  {m.workbench_computing()}
                </span>
              ) : null}
              {list.some(testNote) && (
                <span role="status" className="text-ok">
                  {m.rename_tested()}
                </span>
              )}
              {waiting > 0 && way === "media" && (
                <span className="text-accent-soft">{m.rename_waiting({ n: n(waiting), count: waiting })}</span>
              )}
              {hidden > 0 && <span className="text-muted">{m.workbench_runsAll({ n: n(todo.length), count: todo.length })}</span>}
              {targetChoice === "library" && missingLibraries.length > 0 && (
                <span role="status" className="text-accent">
                  {m.workbench_noLibrary({ kinds: missingLibraries.map((k) => pickMsg(msgGroup.libraryKinds, k)).join(", ") })}{" "}
                  <Link to="/settings" search={{ tab: "folders" }}>
                    {m.targets_setUpLibrary()}
                  </Link>
                </span>
              )}
            </>
          }
        >
          <Button
            variant="accent"
            size="lg"
            className="max-sm:w-full"
            onClick={run}
            disabled={!todo.length || !current || execute.isPending || checking}
          >
            {runLabel}
          </Button>
        </Bar>
      )}

      {confirmDialog}
    </>
  );
}

const FILTER_LABELS: Record<Filter, () => string> = {
  all: m.job_all,
  ready: m.rename_filterReady,
  waiting: m.rename_filterWaiting,
  exists: m.rename_filterExists,
  changed: m.rename_filterChanged,
  unchanged: m.rename_filterUnchanged,
  skipped: m.rename_filterSkipped,
};

const REST_LABELS: Record<Rest | "others", (p: { n: string }) => string> = {
  failed: m.rename_rest_failed,
  partial: m.rename_rest_partial,
  skipped: m.rename_rest_skipped,
  unmatched: m.rename_rest_unmatched,
  waiting: m.rename_rest_waiting,
  open: m.rename_rest_open,
  others: m.rename_rest_others,
};

/** "Dateien" folded out: the tick list again, and what the choice makes of it with "Fertig". */
function FilesField({
  paths,
  unpack,
  canUnpack,
  onDone,
}: {
  paths: string[];
  unpack: boolean;
  canUnpack: boolean;
  onDone: (paths: string[], unpack: boolean) => void;
}) {
  const [selection, setSelection] = useState<Selection>(() => new Map(paths.map((p) => [p, { path: p }])));
  const [packed, setPacked] = useState(unpack);
  // The folder the first source lies in, so its tick is in view
  const start = dirOf(paths[0]!).slice(0, -1);
  return (
    <>
      <PickFiles selection={selection} onChange={setSelection} start={start} compact />
      <div className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 sm:px-5">
        <Button variant="accent" disabled={!selection.size} onClick={() => onDone([...selection.keys()], packed)}>
          {m.rename_finishPick()}
        </Button>
        <span className="text-[13px] text-muted">{m.rename_picked({ n: num(selection.size), count: selection.size })}</span>
        {canUnpack && <UnpackSwitch id="unpack" checked={packed} onChange={setPacked} />}
      </div>
    </>
  );
}

/** "Format" folded out: one format per kind the selection has. */
function FormatFold({
  kinds,
  config,
  list,
  formats,
  onChange,
  onSaveAs,
}: {
  kinds: readonly ("series" | "movie" | "album")[];
  config: Config;
  list: JobItem[];
  formats: (kind: "series" | "movie" | "album") => NameFormat[];
  onChange: (config: Config) => void;
  onSaveAs: (kind: "series" | "movie" | "album", template: string) => void;
}) {
  const [picked, setPicked] = useState<"series" | "movie" | "album">();
  const kind = picked && kinds.includes(picked) ? picked : kinds[0]!;
  const key = kind === "series" ? "episode" : kind;
  // The first file of this kind: the example below the field
  const file = list.find((i) => matchOf(i)?.best?.kind === kind) ?? list.find((i) => i.parsedJson != null);
  const sample = file?.parsedJson
    ? { parsed: file.parsedJson as Parsed, match: matchOf(file), original: fileOf(file.sourcePath) }
    : undefined;
  return (
    <div className="flex flex-col gap-3 px-4 py-4 sm:px-5">
      {kinds.length > 1 && (
        <div role="group" aria-label={m.rename_formatFor()} className={cx(segmentGroupClass(), "flex-wrap")}>
          {kinds.map((k) => (
            <button key={k} type="button" aria-pressed={k === kind} onClick={() => setPicked(k)} className={segmentClass(k === kind)}>
              {k === "series" ? m.common_series() : k === "movie" ? m.common_movies() : m.common_albums()}
            </button>
          ))}
        </div>
      )}
      <TemplateEditor
        key={kind}
        kind={kind === "series" ? "episode" : kind === "album" ? "track" : "movie"}
        value={config.template[key]}
        onChange={(v) => onChange({ ...config, template: { ...config.template, [key]: v } })}
        sample={sample}
        formats={{
          list: formats(kind),
          selected: config.formats[kind],
          onSelect: (f) =>
            onChange({ ...config, formats: { ...config.formats, [kind]: f.id }, template: { ...config.template, [key]: f.template } }),
          onSaveAs: () => onSaveAs(kind, config.template[key]),
        }}
      />
      <Link to="/formats" search={{ kind }} className="self-start text-[13px] font-medium no-underline">
        {m.rename_allBlocks()}
      </Link>
    </div>
  );
}
