import type { ProbeInfo } from "@namarr/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import { ContentCheck, useStartContentCheck } from "~/components/ContentCheck";
import { ConvertDialog } from "~/components/ConvertDialog";
import { ExternalPlayerDialog } from "~/components/ExternalPlayerDialog";
import { CheckProgress, useTitleCheck } from "~/components/FileCheck";
import { needsBetter, wantedAudio } from "~/components/FileCondition";
import { conversionOf, FileConversion, takesOver, useConversionsEnd } from "~/components/FileConversion";
import { FilmCollection } from "~/components/FilmCollection";
import { InfoFiles } from "~/components/InfoFiles";
import { IntroFinder, useStartIntro } from "~/components/IntroFinder";
import { type FileActions, LibraryFiles } from "~/components/LibraryFileCard";
import { episodeCode, LibrarySeasons, type SeasonView } from "~/components/LibrarySeasons";
import { ArtworkPickerDialog, type PlayTarget, ReassignTitleDialog, VideoPreviewDialog } from "~/components/LibraryTitleModals";
import type { MenuEntry } from "~/components/Menu";
import { Menu } from "~/components/Menu";
import { QuasarrResults } from "~/components/QuasarrResults";
import { RemoveTracksDialog } from "~/components/RemoveTracksDialog";
import { SubtitleCheck, SubtitleCheckButton, useStartSubtitleCheck } from "~/components/SubtitleCheck";
import { TitleFilesOutcome, useTitleFiles } from "~/components/TitleFiles";
import { TitleHead } from "~/components/TitleHead";
import { TitleRatings } from "~/components/TitleRatings";
import { TrackTasks } from "~/components/TrackTasks";
import { Button, buttonClass, cx, ErrorNote, Panel, StatusNote } from "~/components/ui";
import {
  archiveDuplicateFileFn,
  archiveSidecarFileFn,
  askCriticsFn,
  fetchFileSubtitlesFn,
  getTitleDetailFn,
  probeLibraryFileFn,
  refreshSeriesFn,
  renameTitleFn,
  type SidecarSubtitle,
  searchQuasarrFn,
  setEpisodeIgnoredFn,
  setSeasonIgnoredFn,
  setTitleIgnoredFn,
} from "~/functions/collection.functions";
import { listConversionsFn } from "~/functions/convert.functions";
import { checkNfoFn } from "~/functions/nfo.functions";
import { type CleanupSearch, cleanupSearch } from "~/lib/cleanup";
import { localeOf, useLocalize } from "~/lib/i18n";
import { bestFirst } from "~/lib/library-copies";
import { type Filtered, filteredSearch } from "~/lib/library-health";
import { type Space, searchSpace } from "~/lib/library-space";
import { removedText } from "~/lib/removed-text";
import { type Search, searchNumber } from "~/lib/search";
import { shiftText } from "~/lib/subsync";
import { episodeOutcomeText } from "~/lib/title-outcome";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

export const Route = createFileRoute("/library_/$titleId")({
  validateSearch: (s: Search): Filtered & CleanupSearch & { season?: SeasonView; from?: "storage" | "cleanup"; space?: Space } => ({
    // Where the title was opened from, for the way back
    from: s.from === "storage" || s.from === "cleanup" ? s.from : undefined,
    ...cleanupSearch(s),
    space: searchSpace(s.space),
    ...filteredSearch(s),
    season: s.season === "issues" ? "issues" : searchNumber(s.season),
  }),
  loader: ({ params }) => getTitleDetailFn({ data: { titleId: Number(params.titleId) } }),
  component: LibraryTitlePage,
});

/** A button of the head: large enough for a finger everywhere, readable on the picture. */
const headButton = buttonClass({ size: "lg" });
/** A further ID of the title, where no rating carries the link to it. */
const source =
  "inline-flex min-h-6 items-center text-ink underline underline-offset-3 hover:text-strong pointer-coarse:min-h-11 pointer-coarse:px-1";
const quiet =
  "cursor-pointer rounded-md border-0 bg-transparent px-2 py-1.5 text-[13px] text-muted no-underline hover:bg-hover hover:text-strong disabled:opacity-60 pointer-coarse:py-3";

/** `at`: where on the page the results open, next to the button. */
type SearchTarget = { at: string; label: string; season?: number; episode?: number; absoluteEpisode?: number };
type ProbeState = { loading?: boolean; available?: boolean; info?: ProbeInfo; error?: string };

const splitPath = (fullPath: string): { dir: string; name: string } => {
  const slash = fullPath.lastIndexOf("/");
  if (slash < 0) return { dir: "", name: fullPath };
  return { dir: fullPath.slice(0, slash) || "/", name: fullPath.slice(slash + 1) };
};

const formatRuntime = (minutes: number) => {
  const h = Math.floor(minutes / 60);
  const min = minutes % 60;
  return h > 0 ? m.library_runtime({ h, min }) : m.library_runtimeMinutes({ min });
};

const subtitleLabel = (sub: SidecarSubtitle) =>
  [sub.language ?? sub.ext.toUpperCase(), sub.forced ? "forced" : undefined, sub.language ? sub.ext : undefined]
    .filter(Boolean)
    .join(" · ");

function LibraryTitlePage() {
  const initial = Route.useLoaderData();
  const { titleId } = Route.useParams();
  const { season: seasonView, from, space, kind, genre, year, note, sort, ...filtered } = Route.useSearch();
  const cleanup = { kind, genre, year, note, sort };
  const numericId = Number(titleId);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [ask, confirmDialog] = useConfirm();
  const conversions = useQuery({
    queryKey: ["convert"],
    queryFn: () => listConversionsFn(),
    // For the remaining time, also where an event got lost
    refetchInterval: (q) => (q.state.data?.items.some((i) => i.state === "running") ? 5000 : false),
  });
  useConversionsEnd(conversions.data);

  const query = useQuery({
    queryKey: ["library", "title", numericId],
    queryFn: () => getTitleDetailFn({ data: { titleId: numericId } }),
    initialData: initial,
  });

  // Reads every info file: on its own, after the page
  const nfoCheck = useQuery({
    queryKey: ["library", "title", numericId, "nfo"],
    queryFn: () => checkNfoFn({ data: { titleId: numericId } }),
    enabled: Boolean(query.data.infoFiles && query.data.detail?.title.kind === "series"),
  });

  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ["library", "title", numericId] });
    void qc.invalidateQueries({ queryKey: ["library", "overview"] });
  };

  const toggleTitle = useMutation({
    mutationFn: (ignored: boolean) => setTitleIgnoredFn({ data: { titleId: numericId, ignored } }),
    onSuccess: refresh,
  });
  const toggleSeason = useMutation({
    mutationFn: ({ season, ignored }: { season: number; ignored: boolean }) =>
      setSeasonIgnoredFn({ data: { titleId: numericId, season, ignored } }),
    onSuccess: refresh,
  });
  const toggleEpisode = useMutation({
    mutationFn: ({ season, episode, ignored }: { season: number; episode: number; ignored: boolean }) =>
      setEpisodeIgnoredFn({ data: { titleId: numericId, season, episode, ignored } }),
    onSuccess: refresh,
  });
  const refreshSeries = useMutation({
    mutationFn: () => refreshSeriesFn({ data: { titleId: numericId } }),
    onSuccess: refresh,
  });
  const titleFiles = useTitleFiles(numericId, refresh);
  const openWorkbench = useMutation({
    mutationFn: () => renameTitleFn({ data: { titleId: numericId } }),
    onSuccess: ({ jobId }) => navigate({ to: "/rename", search: { job: jobId } }),
  });
  const archiveDuplicate = useMutation({
    mutationFn: (fileId: number) => archiveDuplicateFileFn({ data: { titleId: numericId, fileId } }),
    onSuccess: refresh,
  });
  const archiveSidecar = useMutation({
    mutationFn: (sidecarPath: string) => archiveSidecarFileFn({ data: { titleId: numericId, sidecarPath } }),
    onSuccess: refresh,
  });

  /** The info files looked at; `only`: those of these videos. */
  const [infoFiles, setInfoFiles] = useState<{ only?: number[] } | null>(null);
  const [queuedSubs, setQueuedSubs] = useState<Set<number>>(new Set());
  const fetchSubs = useMutation({
    mutationFn: (jobItemId: number) => fetchFileSubtitlesFn({ data: { jobItemId } }),
    onSuccess: (_, jobItemId) => setQueuedSubs((prev) => new Set([...prev, jobItemId])),
  });

  const [probes, setProbes] = useState<Record<number, ProbeState>>({});
  const toggleProbe = async (fileId: number) => {
    if (probes[fileId]) {
      setProbes((prev) => {
        const next = { ...prev };
        delete next[fileId];
        return next;
      });
      return;
    }
    setProbes((prev) => ({ ...prev, [fileId]: { loading: true } }));
    try {
      const res = await probeLibraryFileFn({ data: { titleId: numericId, fileId } });
      setProbes((prev) => ({ ...prev, [fileId]: { available: res.available, info: res.info } }));
    } catch (err) {
      setProbes((prev) => ({ ...prev, [fileId]: { error: err instanceof Error ? err.message : String(err) } }));
    }
  };

  const checking = useTitleCheck(numericId);
  const [playingFile, setPlayingFile] = useState<PlayTarget | null>(null);
  const [external, setExternal] = useState<PlayTarget | null>(null);
  const [artworkOpen, setArtworkOpen] = useState(false);
  const [reassignOpen, setReassignOpen] = useState(false);
  const [removing, setRemoving] = useState<{ fileIds: number[]; name: string } | null>(null);
  const [converting, setConverting] = useState<{ fileId: number; name: string } | null>(null);
  const [searchTarget, setSearchTarget] = useState<SearchTarget | null>(null);

  const contentStart = useStartContentCheck(numericId);
  const subtitleStart = useStartSubtitleCheck(numericId);
  const introStart = useStartIntro(numericId);
  const localize = useLocalize();
  /** The seasons on the page: what concerns one of them stands there. */
  const [shownSeasons, setShownSeasons] = useState<number[]>([]);

  // OMDb is asked about this title once the page is there; its answer comes with the next look
  const askedCritics = useRef<number>(undefined);
  const askCritics = query.data.askCritics;
  // biome-ignore lint/correctness/useExhaustiveDependencies: once per title
  useEffect(() => {
    if (!askCritics || askedCritics.current === numericId) return;
    askedCritics.current = numericId;
    // Nothing to tell where it fails: the settings say what is wrong with OMDb
    void askCriticsFn({ data: { titleId: numericId } })
      .then(refresh)
      .catch(() => {});
  }, [askCritics, numericId]);

  const search = useMutation({
    mutationFn: (target: SearchTarget) =>
      searchQuasarrFn({
        data: {
          titleId: numericId,
          season: target.season,
          episode: target.episode,
          absoluteEpisode: target.absoluteEpisode,
        },
      }),
  });

  const { detail, meta, ratings, collection, subtitlesEnabled, sidecars, history, language, quasarrConfigured, tracks } = query.data;
  if (!detail) {
    return (
      <Panel className="flex flex-col gap-3 p-5">
        <p className="m-0 text-sm text-muted">{m.common_notFound()}</p>
        {/* All its files were gone: the title went with them, and this says why */}
        <TitleFilesOutcome files={titleFiles} />
        <div>
          <Link to="/library" className={buttonClass()}>
            {m.library_backToLibrary()}
          </Link>
        </div>
      </Panel>
    );
  }

  const { title, seasons, files } = detail;
  // The stored one for a title TheTVDB has no trailer of: it came from TMDB
  const trailerUrl = meta?.trailerUrl ?? title.trailerUrl;
  const canSearch = quasarrConfigured && Boolean(title.imdbId);
  const fmtDateTime = new Intl.DateTimeFormat(localeOf(), { dateStyle: "short", timeStyle: "short" });
  const rated = (from: string) => ratings?.list.some((r) => r.source === from && r.url);
  // The link must not get lost with the rating: then it stands in the line of facts
  const tmdbUrl =
    title.provider === "tmdb" && /^\d+$/.test(title.externalId) && !rated("tmdb")
      ? `https://www.themoviedb.org/${title.kind === "movie" ? "movie" : "tv"}/${title.externalId}`
      : undefined;
  const imdbUrl =
    title.imdbId && /^tt\d+$/.test(title.imdbId) && !rated("imdb") ? `https://www.imdb.com/title/${title.imdbId}/` : undefined;

  const startSearch = (target: SearchTarget) => {
    if (search.isPending && searchTarget?.at === target.at) return;
    setSearchTarget(target);
    search.mutate(target);
  };
  const resultsAt = (at: string) =>
    searchTarget?.at === at && (
      <QuasarrResults
        key={searchTarget.label}
        label={searchTarget.label}
        search={search}
        category={title.kind === "movie" ? "movies" : "tv"}
        about={{ titleId: numericId, season: searchTarget.season, episode: searchTarget.episode }}
        onClose={() => setSearchTarget(null)}
        plain={at !== "title"}
      />
    );
  const wanted = wantedAudio(language, filtered);
  const primaryMovieFile = title.kind === "movie" ? bestFirst(files, wanted, detail.tooShort).files[0] : undefined;
  const primaryTarget: PlayTarget | undefined = primaryMovieFile && {
    id: primaryMovieFile.id,
    label: title.title,
    path: primaryMovieFile.path,
    quality: primaryMovieFile.quality,
    size: primaryMovieFile.size,
  };
  /** Which of several it is: `2160p DE` */
  const primaryKind =
    files.length > 1 &&
    [
      primaryMovieFile?.media?.resolution ?? primaryMovieFile?.quality,
      ...new Set(primaryMovieFile?.media?.audio.flatMap((a) => a.language?.toUpperCase() ?? [])),
    ]
      .filter(Boolean)
      .join(" ");
  const counted = seasons.filter((s) => !s.ignored);
  const sum = (key: "haveCount" | "totalAiredCount") => counted.reduce((n, s) => n + s[key], 0);
  // Only what the last click led to
  const rowError = [toggleSeason, toggleEpisode, archiveDuplicate, archiveSidecar, fetchSubs].reduce((a, b) =>
    b.submittedAt > a.submittedAt ? b : a,
  ).error;
  /** Every file of it is damaged or lacks the language; next to a good one, a bad one can just go. */
  const wantsBetter = (some: typeof files) => some.length > 0 && some.every((f) => needsBetter(f, wanted, detail.tooShort[f.id]));

  const confirmArchive = async (fileId: number, filePath: string) => {
    const ok = await ask({
      title: m.library_archiveDuplicateTitle(),
      body: `${m.library_archiveDuplicateBody()}\n\n${filePath}`,
      confirm: m.library_archiveDuplicate(),
    });
    if (ok !== null) archiveDuplicate.mutate(fileId);
  };

  const confirmArchiveSidecar = async (sub: SidecarSubtitle) => {
    const ok = await ask({
      title: m.library_removeSubtitleTitle(),
      body: `${m.library_removeSubtitleBody()}\n\n${sub.name}`,
      confirm: m.library_archiveDuplicate(),
    });
    if (ok !== null) archiveSidecar.mutate(sub.path);
  };

  const renderSubtitleChips = (fileId: number) => {
    const subs = sidecars.subtitlesByFileId[fileId] ?? [];
    if (!subs.length) return null;
    return (
      <div className="flex flex-wrap items-center gap-1.5">
        {subs.map((sub) => (
          <span
            key={sub.path}
            title={sub.name}
            className="inline-flex items-center gap-1 rounded-md border border-line-2/70 bg-panel px-2 py-0.5 font-mono text-[11px] text-ok"
          >
            <span>
              {m.library_subtitlePresent()}: {subtitleLabel(sub)}
            </span>
            <button
              type="button"
              aria-label={`${m.library_archiveDuplicate()}: ${sub.name}`}
              disabled={archiveSidecar.isPending}
              onClick={() => void confirmArchiveSidecar(sub)}
              className="-my-0.5 -mr-1.5 min-h-6 min-w-6 cursor-pointer border-0 bg-transparent p-0 text-xs leading-none pointer-coarse:min-h-11 pointer-coarse:min-w-11 text-muted hover:text-danger"
            >
              ×
            </button>
          </span>
        ))}
      </div>
    );
  };

  /** Text subtitles with times namarr can change. */
  const canRetime = (fileId: number) => (sidecars.subtitlesByFileId[fileId] ?? []).some((s) => /\.(srt|vtt|ass|ssa)$/i.test(s.name));

  const actions: FileActions = {
    root: title.rootFolder,
    // Files of a series without a number are no copies of each other, and the server removes none of them
    all: title.kind === "series" ? files.filter((f) => f.episode !== null) : files,
    language,
    filtered,
    tooShort: detail.tooShort,
    long: detail.long,
    probes,
    toggleProbe: (id) => void toggleProbe(id),
    play: setPlayingFile,
    external: setExternal,
    archive: (id, file) => void confirmArchive(id, file),
    archiving: archiveDuplicate.isPending,
    subtitles: subtitlesEnabled ? { queued: queuedSubs, fetch: fetchSubs.mutate, pending: fetchSubs.isPending } : undefined,
    sidecars: renderSubtitleChips,
    // For one episode; a film has the button above
    checkSubtitles:
      title.kind === "series"
        ? (id, name) =>
            canRetime(id) && <SubtitleCheckButton titleId={numericId} fileId={id} name={name} className={buttonClass({ size: "sm" })} />
        : undefined,
    check: {
      busy: checking.busy,
      again: checking.start,
      accept: async (fileId, path) => {
        const ok = await ask({
          title: m.checksum_acceptTitle(),
          body: `${m.checksum_acceptBody()}\n\n${path}`,
          confirm: m.checksum_accept(),
        });
        if (ok !== null) checking.accept(fileId);
      },
    },
    // Without ffprobe there is nothing to offer; the storage page says why
    removeTracks: tracks.available ? (id, name) => setRemoving({ fileIds: [id], name }) : undefined,
    sample: (fileId, label) => setConverting({ fileId, name: title.kind === "movie" && title.year ? `${label} (${title.year})` : label }),
    conversion: (file, name) => {
      const item = conversionOf(conversions.data, file.id);
      if (!item) return undefined;
      const play = () => setPlayingFile({ id: file.id, label: name, path: file.path, quality: file.quality, size: file.size });
      return {
        instead: takesOver(item),
        box: <FileConversion item={item} waiting={conversions.data?.waiting} name={name} onPlay={play} />,
      };
    },
  };

  const size = files.reduce((n, f) => n + f.size, 0);
  const have = sum("haveCount");
  const total = sum("totalAiredCount");
  const wrong = detail.wrongNameCount;
  const hasTextSubtitles = title.kind === "movie" && files.some((f) => canRetime(f.id));
  const menu = (
    <Menu
      label={m.nav_more()}
      className={headButton}
      items={[
        files.length > 0 &&
          !wrong && { label: m.library_openTitleWorkbench(), disabled: openWorkbench.isPending, onSelect: () => openWorkbench.mutate() },
        {
          label: m.library_readFiles(),
          disabled: titleFiles.busy,
          onSelect: () => {
            refreshSeries.reset();
            titleFiles.start();
          },
        },
        title.kind === "series" && {
          label: m.library_refreshEpisodes(),
          disabled: refreshSeries.isPending,
          onSelect: () => {
            titleFiles.clear();
            refreshSeries.mutate();
          },
        },
        title.provider === "tmdb" && { label: m.library_changeArtwork(), onSelect: () => setArtworkOpen(true) },
        title.kind === "series" && files.length > 0 && query.data.infoFiles && { label: m.nfo_open(), onSelect: () => setInfoFiles({}) },
        "line",
        { label: m.content_check(), disabled: contentStart.isPending, onSelect: () => contentStart.mutate(undefined) },
        hasTextSubtitles && { label: m.subsync_button(), disabled: subtitleStart.isPending, onSelect: () => subtitleStart.mutate({}) },
        files.length > 0 && { label: m.checksum_checkNow(), disabled: checking.busy, onSelect: () => checking.start() },
        "line",
        { label: m.library_reassign(), onSelect: () => setReassignOpen(true) },
        {
          label: title.ignored ? m.library_unignoreTitle() : m.library_ignoreTitle(),
          disabled: toggleTitle.isPending,
          onSelect: () => toggleTitle.mutate(!title.ignored),
        },
      ]}
    />
  );

  const here = (season?: number) => season !== undefined && title.kind === "series" && shownSeasons.includes(season);
  const elsewhere = (season?: number) => !here(season);
  /** A check of one file is that of its season. */
  const seasonOf = (season: number | undefined, fileIds: number[]) =>
    season ?? (fileIds.length === 1 ? (files.find((f) => f.id === fileIds[0])?.season ?? undefined) : undefined);
  const subtitleTargets = files.map((f) => ({ id: f.id, label: title.title, path: f.path, quality: f.quality, size: f.size }));
  const seasonFiles = (season: number) => files.filter((f) => f.season === season).map((f) => f.id);
  const placed = new Set(shownSeasons.flatMap(seasonFiles));
  const otherFiles = files.filter((f) => !placed.has(f.id)).map((f) => f.id);

  const seasonItems = (season: number): MenuEntry[] => [
    { label: m.content_check(), disabled: contentStart.isPending, onSelect: () => contentStart.mutate(season) },
    files.some((f) => f.season === season && /\.mkv$/i.test(f.path)) && {
      label: m.intro_find(),
      disabled: introStart.isPending,
      onSelect: () => introStart.mutate(season),
    },
    files.some((f) => f.season === season && canRetime(f.id)) && {
      label: m.subsync_button(),
      disabled: subtitleStart.isPending,
      onSelect: () => subtitleStart.mutate({ season }),
    },
  ];

  const below = (season: number) => (
    <>
      <ErrorNote error={contentStart.variables === season ? contentStart.error : null} />
      <ErrorNote error={introStart.variables === season && introStart.error ? localize(introStart.error.message) : null} />
      <ErrorNote error={subtitleStart.variables?.season === season ? subtitleStart.error : null} />
      <ContentCheck titleId={numericId} shows={(s) => s === season} />
      <IntroFinder titleId={numericId} shows={(s) => s === season} />
      <SubtitleCheck titleId={numericId} files={subtitleTargets} shows={(s, ids) => seasonOf(s, ids) === season} />
      <TrackTasks fileIds={seasonFiles(season)} />
      <TrackTasks kind="chapters" fileIds={seasonFiles(season)} />
    </>
  );

  return (
    <div className="flex flex-col gap-10">
      <TitleHead
        title={title.title}
        tagline={meta?.tagline}
        poster={title.poster}
        backdrop={meta?.backdrop}
        overview={meta?.overview}
        back={
          <Link
            to="/library"
            search={
              from === "storage"
                ? { tab: "storage", space }
                : from === "cleanup"
                  ? { tab: "cleanup", ...cleanup }
                  : { tab: "overview", ...filtered }
            }
            // The overview and "Clean up" come back to where they were; the overview scrolls there itself
            resetScroll={from !== "storage" && from !== "cleanup" ? false : undefined}
            aria-label={m.library_backToLibrary()}
            className="inline-flex min-h-10 items-center rounded-full bg-bg/80 px-3.5 text-[13px] font-medium text-strong no-underline hover:bg-bg pointer-coarse:min-h-11"
          >
            <span aria-hidden="true">‹&nbsp;</span>
            {m.nav_library()}
          </Link>
        }
        facts={
          <>
            {title.year && <b className="font-semibold text-strong">{title.year}</b>}
            {meta?.certification && (
              <span className="rounded-[5px] border border-line-3 px-[7px] py-px text-[13px] font-semibold text-strong">
                {meta.certification}
              </span>
            )}
            {title.kind === "movie"
              ? meta?.runtime && <span>{formatRuntime(meta.runtime)}</span>
              : counted.length > 0 && <span>{m.library_seasonCount({ n: counted.length })}</span>}
            {meta?.genres?.length ? <span>{meta.genres.join(", ")}</span> : null}
            {meta?.directors?.length ? <span>{m.library_directedBy({ names: meta.directors.join(", ") })}</span> : null}
            {meta?.network && <span>{meta.network}</span>}
            {imdbUrl && (
              <a href={imdbUrl} target="_blank" rel="noopener noreferrer" className={source}>
                IMDb ↗
              </a>
            )}
            {tmdbUrl && (
              <a href={tmdbUrl} target="_blank" rel="noopener noreferrer" className={source}>
                TMDB ↗
              </a>
            )}
          </>
        }
        ratings={ratings && <TitleRatings ratings={ratings} />}
        progress={
          title.kind === "series" &&
          files.length > 0 && (
            <div className="mt-4 flex items-center gap-3.5 text-sm text-ink">
              <span aria-hidden="true" className="h-1.5 flex-1 overflow-hidden rounded-[3px] bg-line-3/40 sm:w-60 sm:flex-none">
                <span className="block h-full bg-accent-fill" style={{ width: `${total ? Math.min(100, (have / total) * 100) : 100}%` }} />
              </span>
              <span>
                {[counted.length > 0 && m.library_episodesProgress({ have, total }), formatBytes(size, localeOf())]
                  .filter(Boolean)
                  .join(", ")}
              </span>
            </div>
          )
        }
      >
        <div className="flex flex-wrap gap-2.5">
          {primaryTarget && (
            <>
              <Button
                size="lg"
                variant="accent"
                className="max-sm:h-12.5 max-sm:w-full sm:px-6.5"
                onClick={() => setPlayingFile(primaryTarget)}
              >
                ▶ {[m.library_play(), primaryKind].filter(Boolean).join(" · ")}
              </Button>
              <Button size="lg" onClick={() => setExternal(primaryTarget)}>
                {m.player_short()}
              </Button>
            </>
          )}
          {wrong > 0 && files.length > 0 && (
            <Button
              size="lg"
              variant={primaryTarget ? undefined : "accent"}
              className={cx(!primaryTarget && "max-sm:h-12.5 max-sm:w-full sm:px-6.5")}
              onClick={() => openWorkbench.mutate()}
              disabled={openWorkbench.isPending}
            >
              {m.library_fixNames({ n: wrong })}
            </Button>
          )}
          {trailerUrl && (
            <a href={trailerUrl} target="_blank" rel="noopener noreferrer" className={headButton}>
              {m.library_trailer()}
            </a>
          )}
          {title.kind === "movie" && canSearch && (
            <Button size="lg" onClick={() => startSearch({ at: "title", label: title.title })}>
              {wantsBetter(files) ? m.library_betterVersion() : m.quasarr_search()}
            </Button>
          )}
          {menu}
        </div>

        {(refreshSeries.isPending || refreshSeries.data) && (
          <StatusNote>
            {refreshSeries.data && !refreshSeries.isPending ? episodeOutcomeText(refreshSeries.data) : m.library_episodesLoading()}
          </StatusNote>
        )}
        <TitleFilesOutcome files={titleFiles} />
        <ErrorNote error={toggleTitle.error ?? refreshSeries.error ?? openWorkbench.error ?? contentStart.error ?? subtitleStart.error} />
      </TitleHead>

      <div className="flex flex-col gap-5 empty:hidden">
        <CheckProgress titleId={numericId} check={checking} />
        <ContentCheck titleId={numericId} shows={elsewhere} />
        <SubtitleCheck titleId={numericId} files={subtitleTargets} shows={(s, ids) => elsewhere(seasonOf(s, ids))} />
        {title.kind === "series" && <IntroFinder titleId={numericId} shows={elsewhere} />}
      </div>

      {resultsAt("title")}

      {nfoCheck.data && !infoFiles && (
        <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 px-1 text-[13px] text-muted">
          <span>
            {[
              nfoCheck.data.wrong.length && m.nfo_checkWrong({ n: nfoCheck.data.wrong.length }),
              nfoCheck.data.missing.length && m.nfo_checkMissing({ n: nfoCheck.data.missing.length }),
            ]
              .filter(Boolean)
              .join(" ")}
          </span>
          <button
            type="button"
            className={quiet}
            aria-label={`${m.nfo_checkShow()}: ${m.nfo_title()}`}
            onClick={() => setInfoFiles({ only: [...nfoCheck.data!.wrong, ...nfoCheck.data!.missing] })}
          >
            {m.nfo_checkShow()}
          </button>
        </p>
      )}

      {infoFiles && (
        <InfoFiles key={infoFiles.only?.join() ?? "all"} titleId={numericId} only={infoFiles.only} onClose={() => setInfoFiles(null)} />
      )}

      {/* Of files whose season is not on the page */}
      <TrackTasks fileIds={otherFiles} />
      {title.kind === "series" && <TrackTasks kind="chapters" fileIds={otherFiles} />}

      {title.kind === "movie" ? (
        <>
          <ErrorNote error={rowError} />
          {files.length > 0 && <LibraryFiles files={files} label={title.title} actions={actions} film />}
          {collection && (
            <FilmCollection
              key={collection.id}
              series={collection}
              titleId={numericId}
              canSearch={quasarrConfigured && !collection.ignored && !title.ignored}
              link={filtered}
            />
          )}
        </>
      ) : (
        <LibrarySeasons
          doubtful={detail.doubtful}
          key={titleId}
          error={rowError}
          seasonItems={seasonItems}
          below={below}
          onShown={setShownSeasons}
          seasons={seasons}
          files={files}
          title={title.title}
          view={seasonView}
          onView={(season) => {
            // What was found would come up again with the season, and take the focus
            setSearchTarget(null);
            search.reset();
            void navigate({
              to: "/library/$titleId",
              params: { titleId },
              search: { ...filtered, ...cleanup, from, space, season },
              replace: true,
              resetScroll: false,
            });
          }}
          actions={actions}
          canSearch={canSearch}
          onSearchSeason={(s) =>
            startSearch({ at: `S${s.season}`, label: `${title.title} S${String(s.season).padStart(2, "0")}`, season: s.season })
          }
          onSearchEpisode={(ep) => {
            const at = episodeCode(ep);
            startSearch(
              title.order === "absolute" && ep.absolute
                ? { at, label: `${title.title} #${ep.absolute}`, absoluteEpisode: ep.absolute }
                : { at, label: `${title.title} ${at}`, season: ep.season, episode: ep.episode },
            );
          }}
          onIgnoreSeason={(s) => toggleSeason.mutate({ season: s.season, ignored: !s.ignored })}
          onIgnoreEpisode={(ep) => toggleEpisode.mutate({ season: ep.season, episode: ep.episode, ignored: !ep.ignored })}
          ignoring={toggleSeason.isPending || toggleEpisode.isPending}
          resultsAt={resultsAt}
          onRemoveTracks={
            tracks.available
              ? (s, fileIds) => setRemoving({ fileIds, name: `${title.title} · ${m.library_season({ n: s.season })}` })
              : undefined
          }
        />
      )}

      {(sidecars.extras.length > 0 || history.length > 0) && (
        <div className="grid gap-8 lg:grid-cols-2 lg:gap-10">
          {sidecars.extras.length > 0 && (
            <section className="flex min-w-0 flex-col gap-3.5">
              <h2 className="m-0 text-[19px] font-semibold text-strong">{m.library_sidecarsHeading()}</h2>
              <div className="flex flex-wrap gap-2">
                {sidecars.extras.map((ex) => (
                  <span
                    key={ex.path}
                    title={ex.path}
                    className="rounded-[7px] bg-panel-2 px-2.5 py-1 font-mono text-[13px] [overflow-wrap:anywhere] text-muted"
                  >
                    {ex.name}
                  </span>
                ))}
              </div>
            </section>
          )}
          {history.length > 0 && (
            <section className="flex min-w-0 flex-col gap-3.5">
              <div className="flex items-center justify-between gap-2">
                <h2 className="m-0 text-[19px] font-semibold text-strong">{m.library_historyHeading()}</h2>
                <Link to="/history" className={buttonClass({ variant: "ghost", size: "sm" })}>
                  {m.library_historyOpen()} →
                </Link>
              </div>
              <ul className="m-0 flex list-none flex-col divide-y divide-row p-0 text-[13px]">
                {history.map((op) => (
                  <li key={op.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-2">
                    <span className="rounded bg-panel-2 px-1.5 py-0.5 font-mono text-[11px] text-muted uppercase">
                      {op.action === "chapters"
                        ? m.intro_history()
                        : op.action === "convert"
                          ? m.actions_convert()
                          : op.action === "tracks" && op.removed
                            ? removedText(op.removed)
                            : op.action === "retime"
                              ? m.actions_retime()
                              : op.action}
                      {op.shift && ` · ${shiftText(op.shift, localeOf())}`}
                    </span>
                    <span className="min-w-0 flex-grow basis-40 truncate font-mono text-ink" title={`${op.fromPath} → ${op.toPath}`}>
                      {splitPath(op.fromPath).name} → {splitPath(op.toPath).name}
                    </span>
                    {op.undoneAt && (
                      <span className="rounded bg-panel-2 px-1.5 py-0.5 text-[11px] text-dim">{m.library_historyUndone()}</span>
                    )}
                    <span className="font-mono whitespace-nowrap text-muted">{fmtDateTime.format(new Date(op.createdAt))}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </div>
      )}

      {playingFile && (
        <VideoPreviewDialog
          file={playingFile}
          onClose={() => setPlayingFile(null)}
          onExternal={() => {
            setPlayingFile(null);
            setExternal(playingFile);
          }}
        />
      )}
      {external && <ExternalPlayerDialog file={external} onClose={() => setExternal(null)} />}
      {artworkOpen && (
        <ArtworkPickerDialog
          titleId={numericId}
          currentPoster={title.poster}
          currentBackdrop={meta?.backdrop}
          onSaved={refresh}
          onClose={() => setArtworkOpen(false)}
        />
      )}
      {reassignOpen && (
        <ReassignTitleDialog
          titleId={numericId}
          initialQuery={title.title}
          currentExternalId={title.externalId}
          onReassigned={(nextId) => {
            void qc.invalidateQueries({ queryKey: ["library"] });
            if (nextId !== numericId) {
              void navigate({ to: "/library/$titleId", params: { titleId: String(nextId) }, search: filtered, replace: true });
            } else {
              refresh();
            }
          }}
          onClose={() => setReassignOpen(false)}
        />
      )}
      {removing && (
        <RemoveTracksDialog
          fileIds={removing.fileIds}
          name={removing.name}
          backupDays={tracks.backupDays}
          hasKeep={tracks.hasKeep}
          onClose={() => setRemoving(null)}
        />
      )}
      {converting && <ConvertDialog fileIds={[converting.fileId]} name={converting.name} onClose={() => setConverting(null)} />}
      {confirmDialog}
    </div>
  );
}
