import type { ProbeInfo } from "@namarr/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import { ContentCheck, ContentCheckButton } from "~/components/ContentCheck";
import { ConvertDialog } from "~/components/ConvertDialog";
import { ExternalPlayerDialog } from "~/components/ExternalPlayerDialog";
import { CheckProgress, useTitleCheck } from "~/components/FileCheck";
import { needsBetter, wantedAudio } from "~/components/FileCondition";
import { conversionOf, FileConversion, takesOver, useConversionsEnd } from "~/components/FileConversion";
import { InfoFiles } from "~/components/InfoFiles";
import { FindIntroButton, IntroFinder } from "~/components/IntroFinder";
import { type FileActions, LibraryFiles } from "~/components/LibraryFileCard";
import { episodeCode, LibrarySeasons, type SeasonView } from "~/components/LibrarySeasons";
import { ArtworkPickerDialog, type PlayTarget, ReassignTitleDialog, VideoPreviewDialog } from "~/components/LibraryTitleModals";
import { QuasarrResults } from "~/components/QuasarrResults";
import { RemoveTracksDialog } from "~/components/RemoveTracksDialog";
import { SubtitleCheck, SubtitleCheckButton } from "~/components/SubtitleCheck";
import { TitleFilesOutcome, useTitleFiles } from "~/components/TitleFiles";
import { TrackTasks } from "~/components/TrackTasks";
import { Button, buttonClass, ErrorNote, Panel, StatusNote, tileStyle } from "~/components/ui";
import {
  archiveDuplicateFileFn,
  archiveSidecarFileFn,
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
import { localeOf } from "~/lib/i18n";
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

const source =
  "inline-flex items-center text-muted underline-offset-2 hover:text-strong hover:underline pointer-coarse:min-h-11 pointer-coarse:px-1";

/** The seldom needed actions of a title. */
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
  return h > 0 ? `${h} h ${min} min` : `${min} min`;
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

  const { detail, meta, subtitlesEnabled, sidecars, history, language, quasarrConfigured, tracks } = query.data;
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
  const tmdbUrl =
    title.provider === "tmdb" && /^\d+$/.test(title.externalId)
      ? `https://www.themoviedb.org/${title.kind === "movie" ? "movie" : "tv"}/${title.externalId}`
      : undefined;
  const imdbUrl = title.imdbId && /^tt\d+$/.test(title.imdbId) ? `https://www.imdb.com/title/${title.imdbId}/` : undefined;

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

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-3">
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
          className={buttonClass({ variant: "ghost", size: "sm" })}
        >
          ← {m.library_backToLibrary()}
        </Link>
      </div>

      {/* Cinema Hero */}
      <Panel className="relative overflow-hidden p-0">
        {meta?.backdrop && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
            <img src={meta.backdrop} alt="" className="h-full w-full object-cover object-center opacity-45" />
            <div className="absolute inset-0 bg-gradient-to-t from-panel via-panel/75 to-panel/25" />
            <div className="absolute inset-0 bg-gradient-to-r from-panel/95 via-panel/70 to-transparent" />
          </div>
        )}
        <div className="relative grid grid-cols-[5rem_minmax(0,1fr)] gap-x-4 gap-y-4 p-4 sm:grid-cols-[11rem_minmax(0,1fr)] sm:grid-rows-[1fr_auto] sm:gap-x-6 sm:gap-y-3 sm:p-7">
          {title.poster ? (
            <img
              src={title.poster.replace("/t/p/w185/", "/t/p/w500/")}
              alt=""
              className="aspect-[2/3] w-full self-end rounded-xl border border-line-2 object-cover shadow-lg sm:row-span-2"
            />
          ) : (
            <div
              style={tileStyle(title.title)}
              className="poster-tile flex aspect-[2/3] w-full items-center justify-center self-end rounded-xl font-mono text-xl font-bold shadow-lg sm:row-span-2 sm:text-3xl"
            >
              {title.title.slice(0, 2).toUpperCase()}
            </div>
          )}

          <div className="flex min-w-0 flex-col gap-2 self-center sm:gap-3 sm:self-end">
            <div className="flex flex-col gap-1">
              <h1 className="m-0 text-2xl font-bold tracking-tight text-strong sm:text-3xl">{title.title}</h1>
              {meta?.tagline && <p className="m-0 text-sm italic text-muted">{meta.tagline}</p>}
            </div>

            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1.5 text-xs text-muted">
              {title.year && <span className="font-mono font-medium text-strong">{title.year}</span>}
              {meta?.certification && (
                <span className="rounded border border-line-2 bg-panel-2/90 px-1.5 py-0.5 font-mono text-[11px] font-semibold text-strong">
                  {meta.certification}
                </span>
              )}
              {meta?.runtime && <span className="font-mono">{formatRuntime(meta.runtime)}</span>}
              {meta?.rating && (
                <span className="inline-flex items-center gap-1 font-mono font-semibold text-accent">★ {meta.rating.toFixed(1)}</span>
              )}
              {meta?.network && <span className="rounded bg-panel-2/90 px-2 py-0.5 text-ink">{meta.network}</span>}
              {meta?.directors?.length ? <span>· {meta.directors.join(", ")}</span> : null}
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
            </div>
            {files.length > 0 && (
              <p className="m-0 text-xs text-ink">
                {[
                  counted.length > 0 && m.library_seasonCount({ n: counted.length }),
                  counted.length > 0 && m.library_episodesProgress({ have: sum("haveCount"), total: sum("totalAiredCount") }),
                  formatBytes(files.reduce((n, f) => n + f.size, 0)),
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            )}
          </div>

          <div className="col-span-2 flex min-w-0 flex-col gap-3 sm:col-span-1">
            {meta?.genres && meta.genres.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {meta.genres.map((g) => (
                  <span
                    key={g}
                    className="rounded-full border border-line-2/70 bg-panel-2/80 px-2.5 py-0.5 text-xs text-ink backdrop-blur-xs"
                  >
                    {g}
                  </span>
                ))}
              </div>
            )}

            {meta?.overview && <p className="m-0 max-w-2xl text-sm leading-relaxed text-ink">{meta.overview}</p>}

            <div className="flex flex-wrap items-center gap-2 pt-1">
              {primaryTarget && (
                <>
                  <Button size="sm" variant="accent" onClick={() => setPlayingFile(primaryTarget)}>
                    ▶ {[m.library_play(), primaryKind].filter(Boolean).join(" · ")}
                  </Button>
                  <Button size="sm" onClick={() => setExternal(primaryTarget)}>
                    {m.player_short()}
                  </Button>
                </>
              )}
              {trailerUrl && (
                <a href={trailerUrl} target="_blank" rel="noopener noreferrer" className={buttonClass({ size: "sm" })}>
                  ▶ {m.library_trailer()}
                </a>
              )}
              {files.length > 0 && (
                <Button
                  size="sm"
                  variant={detail.wrongNameCount > 0 && !primaryMovieFile ? "accent" : undefined}
                  onClick={() => openWorkbench.mutate()}
                  disabled={openWorkbench.isPending}
                >
                  {detail.wrongNameCount > 0 ? m.library_fixNames({ n: detail.wrongNameCount }) : m.library_openTitleWorkbench()}
                </Button>
              )}
              {title.kind === "movie" && canSearch && (
                <Button size="sm" onClick={() => startSearch({ at: "title", label: title.title })}>
                  {wantsBetter(files) ? m.library_betterVersion() : m.quasarr_search()}
                </Button>
              )}
            </div>
            {/* Seldom needed: there, but quieter than what the page is for */}
            <div className="-ml-2 flex flex-wrap items-center gap-x-1">
              {title.kind === "series" && (
                <button
                  type="button"
                  // Not `disabled` meanwhile, that would drop the focus
                  className={`${quiet} aria-disabled:opacity-60`}
                  aria-disabled={refreshSeries.isPending}
                  onClick={() => {
                    if (refreshSeries.isPending) return;
                    titleFiles.clear();
                    refreshSeries.mutate();
                  }}
                >
                  {m.library_refreshEpisodes()}
                </button>
              )}
              <button
                type="button"
                className={`${quiet} aria-disabled:opacity-60`}
                aria-disabled={titleFiles.busy}
                onClick={() => {
                  if (titleFiles.busy) return;
                  refreshSeries.reset();
                  titleFiles.start();
                }}
              >
                {m.library_readFiles()}
              </button>
              {title.provider === "tmdb" && (
                <button type="button" className={quiet} onClick={() => setArtworkOpen(true)}>
                  {m.library_changeArtwork()}
                </button>
              )}
              {title.kind === "series" && files.length > 0 && query.data.infoFiles && (
                <button type="button" className={quiet} onClick={() => setInfoFiles({})}>
                  {m.nfo_open()}
                </button>
              )}
              <ContentCheckButton titleId={numericId} className={quiet} />
              {title.kind === "movie" && files.some((f) => canRetime(f.id)) && (
                <SubtitleCheckButton titleId={numericId} className={quiet} />
              )}
              {files.length > 0 && (
                <button
                  type="button"
                  // Not `disabled` meanwhile, that would drop the focus
                  className={`${quiet} aria-disabled:opacity-60`}
                  aria-disabled={checking.busy}
                  onClick={() => checking.busy || checking.start()}
                >
                  {m.checksum_checkNow()}
                </button>
              )}
              <button type="button" className={quiet} onClick={() => setReassignOpen(true)}>
                {m.library_reassign()}
              </button>
              <button type="button" className={quiet} onClick={() => toggleTitle.mutate(!title.ignored)} disabled={toggleTitle.isPending}>
                {title.ignored ? m.library_unignoreTitle() : m.library_ignoreTitle()}
              </button>
            </div>

            {(refreshSeries.isPending || refreshSeries.data) && (
              <StatusNote>
                {refreshSeries.data && !refreshSeries.isPending ? episodeOutcomeText(refreshSeries.data) : m.library_episodesLoading()}
              </StatusNote>
            )}
            <TitleFilesOutcome files={titleFiles} />
            <ErrorNote error={toggleTitle.error ?? refreshSeries.error ?? openWorkbench.error} />
          </div>
        </div>
      </Panel>

      <CheckProgress titleId={numericId} check={checking} />

      <ContentCheck titleId={numericId} />

      <SubtitleCheck
        titleId={numericId}
        files={files.map((f) => ({ id: f.id, label: title.title, path: f.path, quality: f.quality, size: f.size }))}
      />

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

      {title.kind === "series" && <IntroFinder titleId={numericId} />}

      <TrackTasks fileIds={files.map((f) => f.id)} />
      {title.kind === "series" && <TrackTasks kind="chapters" fileIds={files.map((f) => f.id)} />}

      {title.kind === "movie" ? (
        <>
          <ErrorNote error={rowError} />
          {files.length > 0 && (
            <Panel className="px-4 py-3.5 sm:px-5">
              <LibraryFiles files={files} label={title.title} actions={actions} />
            </Panel>
          )}
        </>
      ) : (
        <LibrarySeasons
          doubtful={detail.doubtful}
          key={titleId}
          error={rowError}
          seasonAction={(season) => (
            <>
              <ContentCheckButton titleId={numericId} season={season} className={buttonClass({ size: "sm" })} />
              {files.some((f) => f.season === season && /\.mkv$/i.test(f.path)) && (
                <FindIntroButton titleId={numericId} season={season} className={buttonClass({ size: "sm" })} />
              )}
              {files.some((f) => f.season === season && canRetime(f.id)) && (
                <SubtitleCheckButton
                  titleId={numericId}
                  season={season}
                  name={m.library_season({ n: season })}
                  className={buttonClass({ size: "sm" })}
                />
              )}
            </>
          )}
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

      {sidecars.extras.length > 0 && (
        <Panel className="flex flex-col gap-2.5 px-4 py-3.5 sm:px-5">
          <h2 className="m-0 text-xs font-semibold tracking-wider text-muted uppercase">{m.library_sidecarsHeading()}</h2>
          <div className="flex flex-wrap gap-1.5">
            {sidecars.extras.map((ex) => (
              <span
                key={ex.path}
                title={ex.path}
                className="rounded-md border border-line-2/70 bg-panel-2 px-2 py-0.5 font-mono text-xs text-muted"
              >
                {ex.name}
              </span>
            ))}
          </div>
        </Panel>
      )}

      {history.length > 0 && (
        <Panel className="flex flex-col overflow-hidden">
          <div className="flex items-center justify-between gap-2 border-b border-row bg-panel-2/40 px-4 py-2.5 sm:px-5">
            <h2 className="m-0 text-xs font-semibold tracking-wider text-muted uppercase">{m.library_historyHeading()}</h2>
            <Link to="/history" className={buttonClass({ variant: "ghost", size: "sm" })}>
              {m.library_historyOpen()} →
            </Link>
          </div>
          <ul className="m-0 flex list-none flex-col divide-y divide-row p-0 text-xs">
            {history.map((op) => (
              <li key={op.id} className="flex flex-wrap items-center gap-x-3 gap-y-1 px-4 py-2 sm:px-5">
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
                <span className="min-w-0 flex-grow truncate font-mono text-ink" title={`${op.fromPath} → ${op.toPath}`}>
                  {splitPath(op.fromPath).name} → {splitPath(op.toPath).name}
                </span>
                {op.undoneAt && <span className="rounded bg-panel-2 px-1.5 py-0.5 text-[11px] text-dim">{m.library_historyUndone()}</span>}
                <span className="font-mono text-dim">{fmtDateTime.format(new Date(op.createdAt))}</span>
              </li>
            ))}
          </ul>
        </Panel>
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
