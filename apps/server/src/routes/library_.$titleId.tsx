import type { ProbeInfo } from "@namarr/core";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import {
  ArtworkPickerDialog,
  type PlayTarget,
  ProbeTrackSummary,
  ReassignTitleDialog,
  VideoPreviewDialog,
} from "~/components/LibraryTitleModals";
import { Button, buttonClass, cx, ErrorNote, Panel } from "~/components/ui";
import {
  archiveDuplicateFileFn,
  archiveSidecarFileFn,
  fetchFileSubtitlesFn,
  getTitleDetailFn,
  grabQuasarrFn,
  probeLibraryFileFn,
  refreshSeriesFn,
  renameTitleFn,
  type SidecarSubtitle,
  searchQuasarrFn,
  setEpisodeIgnoredFn,
  setSeasonIgnoredFn,
  setTitleIgnoredFn,
} from "~/functions/collection.functions";
import { localeOf } from "~/lib/i18n";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

export const Route = createFileRoute("/library_/$titleId")({
  loader: ({ params }) => getTitleDetailFn({ data: { titleId: Number(params.titleId) } }),
  component: LibraryTitlePage,
});

type SearchTarget = { label: string; season?: number; episode?: number; absoluteEpisode?: number };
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
  const numericId = Number(titleId);
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [ask, confirmDialog] = useConfirm();

  const query = useQuery({
    queryKey: ["library", "title", numericId],
    queryFn: () => getTitleDetailFn({ data: { titleId: numericId } }),
    initialData: initial,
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

  const [playingFile, setPlayingFile] = useState<PlayTarget | null>(null);
  const [artworkOpen, setArtworkOpen] = useState(false);
  const [reassignOpen, setReassignOpen] = useState(false);
  const [searchTarget, setSearchTarget] = useState<SearchTarget | null>(null);
  const [grabbedIds, setGrabbedIds] = useState<Set<string>>(new Set());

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

  const grab = useMutation({
    mutationFn: (input: { releaseId: string; title: string; category: "tv" | "movies"; season?: number; episode?: number }) =>
      grabQuasarrFn({ data: { ...input, titleId: numericId } }),
    onSuccess: (_, vars) => {
      setGrabbedIds((prev) => new Set([...prev, vars.releaseId]));
      void qc.invalidateQueries({ queryKey: ["quasarr", "downloads"] });
    },
  });

  const { detail, meta, subtitlesEnabled, sidecars, history, quasarrConfigured } = query.data;
  if (!detail) {
    return (
      <Panel className="flex flex-col gap-3 p-5">
        <p className="m-0 text-sm text-muted">{m.common_notFound()}</p>
        <div>
          <Link to="/library" className={buttonClass()}>
            {m.library_backToLibrary()}
          </Link>
        </div>
      </Panel>
    );
  }

  const { title, seasons, files } = detail;
  const canSearch = quasarrConfigured && Boolean(title.imdbId);
  const fmtDate = new Intl.DateTimeFormat(localeOf(), { dateStyle: "medium" });
  const fmtDateTime = new Intl.DateTimeFormat(localeOf(), { dateStyle: "short", timeStyle: "short" });
  const tmdbUrl =
    title.provider === "tmdb" && /^\d+$/.test(title.externalId)
      ? `https://www.themoviedb.org/${title.kind === "movie" ? "movie" : "tv"}/${title.externalId}`
      : undefined;
  const imdbUrl = title.imdbId && /^tt\d+$/.test(title.imdbId) ? `https://www.imdb.com/title/${title.imdbId}/` : undefined;
  const primaryMovieFile = title.kind === "movie" ? files[0] : undefined;

  const startSearch = (target: SearchTarget) => {
    setSearchTarget(target);
    search.mutate(target);
  };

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
              className="ml-0.5 cursor-pointer border-0 bg-transparent p-0 text-xs leading-none text-muted hover:text-danger"
            >
              ×
            </button>
          </span>
        ))}
      </div>
    );
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex items-center justify-between gap-3">
        <Link to="/library" search={{ tab: "overview" }} className={buttonClass({ variant: "ghost", size: "sm" })}>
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
        <div className="relative flex flex-col gap-6 p-5 sm:flex-row sm:items-end sm:p-7">
          {title.poster ? (
            <img
              src={title.poster.replace("/t/p/w185/", "/t/p/w500/")}
              alt=""
              className="aspect-[2/3] w-32 flex-shrink-0 rounded-xl border border-line-2 object-cover shadow-lg sm:w-44"
            />
          ) : (
            <div className="poster-tile flex aspect-[2/3] w-32 flex-shrink-0 items-center justify-center rounded-xl font-mono text-3xl font-bold shadow-lg sm:w-44">
              {title.title.slice(0, 2).toUpperCase()}
            </div>
          )}

          <div className="flex min-w-0 flex-grow flex-col gap-3">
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
            </div>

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
              {primaryMovieFile && (
                <Button
                  size="sm"
                  variant="accent"
                  onClick={() =>
                    setPlayingFile({
                      id: primaryMovieFile.id,
                      label: title.title,
                      path: primaryMovieFile.path,
                      quality: primaryMovieFile.quality,
                      size: primaryMovieFile.size,
                    })
                  }
                >
                  ▶ {m.library_play()}
                </Button>
              )}
              {meta?.trailerUrl && (
                <a href={meta.trailerUrl} target="_blank" rel="noopener noreferrer" className={buttonClass({ size: "sm" })}>
                  ▶ {m.library_trailer()}
                </a>
              )}
              {title.kind === "series" && (
                <Button size="sm" onClick={() => refreshSeries.mutate()} disabled={refreshSeries.isPending}>
                  {m.library_refreshEpisodes()}
                </Button>
              )}
              {title.kind === "series" && files.length > 0 && (
                <Button
                  size="sm"
                  variant={detail.wrongNameCount > 0 ? "accent" : undefined}
                  onClick={() => openWorkbench.mutate()}
                  disabled={openWorkbench.isPending}
                >
                  {m.library_openTitleWorkbench()}
                </Button>
              )}
              {title.kind === "movie" && canSearch && (
                <Button size="sm" onClick={() => startSearch({ label: title.title })} disabled={search.isPending}>
                  {m.quasarr_search()}
                </Button>
              )}
              {title.provider === "tmdb" && (
                <Button size="sm" variant="ghost" onClick={() => setArtworkOpen(true)}>
                  {m.library_changeArtwork()}
                </Button>
              )}
              <Button size="sm" variant="ghost" onClick={() => setReassignOpen(true)}>
                {m.library_reassign()}
              </Button>
              {imdbUrl && (
                <a href={imdbUrl} target="_blank" rel="noopener noreferrer" className={buttonClass({ variant: "ghost", size: "sm" })}>
                  IMDb ↗
                </a>
              )}
              {tmdbUrl && (
                <a href={tmdbUrl} target="_blank" rel="noopener noreferrer" className={buttonClass({ variant: "ghost", size: "sm" })}>
                  TMDB ↗
                </a>
              )}
              <Button size="sm" variant="ghost" onClick={() => toggleTitle.mutate(!title.ignored)} disabled={toggleTitle.isPending}>
                {title.ignored ? m.library_unignoreTitle() : m.library_ignoreTitle()}
              </Button>
            </div>

            <ErrorNote
              error={
                toggleTitle.error ??
                refreshSeries.error ??
                openWorkbench.error ??
                archiveDuplicate.error ??
                archiveSidecar.error ??
                fetchSubs.error
              }
            />
          </div>
        </div>
      </Panel>

      {searchTarget && (
        <Panel className="flex flex-col gap-3 p-4 sm:p-5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="m-0 text-base font-semibold">
              {m.settings_quasarr()}: {searchTarget.label}
            </h2>
            <Button size="sm" onClick={() => setSearchTarget(null)}>
              {m.common_close()}
            </Button>
          </div>
          {search.isPending && <p className="m-0 text-sm text-muted">{m.quasarr_searching()}</p>}
          <ErrorNote error={search.error ?? grab.error} />
          {search.data && !search.data.complete && (
            <p role="status" className="m-0 rounded-lg bg-panel-2 px-3 py-2 text-xs text-accent">
              {m.quasarr_partialResults()}
            </p>
          )}
          {search.data && search.data.items.length === 0 && <p className="m-0 text-sm text-muted">{m.quasarr_noResults()}</p>}
          {search.data && search.data.items.length > 0 && (
            <ul className="m-0 flex list-none flex-col p-0">
              {search.data.items.map((rel) => {
                const grabbed = grabbedIds.has(rel.id);
                const mismatchText =
                  rel.mismatch === "wrong_title"
                    ? m.quasarr_mismatchTitle()
                    : rel.mismatch === "wrong_season"
                      ? m.quasarr_mismatchSeason()
                      : rel.mismatch === "wrong_episode"
                        ? m.quasarr_mismatchEpisode()
                        : undefined;
                return (
                  <li
                    key={rel.id}
                    className="flex flex-wrap items-center gap-x-4 gap-y-2 border-0 border-b border-solid border-row py-2.5 text-sm"
                  >
                    <div className="flex min-w-0 flex-grow flex-col gap-0.5">
                      <span className="break-all font-mono text-xs text-strong">{rel.title}</span>
                      <div className="flex flex-wrap gap-2 text-xs text-muted">
                        {rel.resolution && <span>{rel.resolution}</span>}
                        {rel.source && <span>{rel.source}</span>}
                        {rel.videoCodec && <span>{rel.videoCodec}</span>}
                        {rel.languages.length > 0 && <span>{rel.languages.join(", ").toUpperCase()}</span>}
                        {rel.sizeBytes !== null && <span>{formatBytes(rel.sizeBytes)}</span>}
                        {rel.sourceKey && <span className="font-mono">[{rel.sourceKey}]</span>}
                        {mismatchText && <span className="text-danger">{mismatchText}</span>}
                      </div>
                    </div>
                    <Button
                      size="sm"
                      variant={grabbed ? undefined : "accent"}
                      disabled={grabbed || grab.isPending}
                      onClick={() =>
                        grab.mutate({
                          releaseId: rel.id,
                          title: rel.title,
                          category: title.kind === "movie" ? "movies" : "tv",
                          season: searchTarget.season,
                          episode: searchTarget.episode,
                        })
                      }
                    >
                      {grabbed ? m.quasarr_downloaded() : m.quasarr_download()}
                    </Button>
                  </li>
                );
              })}
            </ul>
          )}
        </Panel>
      )}

      {title.kind === "movie" ? (
        <Panel className="flex flex-col overflow-hidden">
          <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
            {files.map((f) => {
              const { dir, name } = splitPath(f.path);
              const subQueued = Boolean(f.jobItemId && queuedSubs.has(f.jobItemId));
              const probeState = probes[f.id];
              return (
                <li key={f.id} className="flex flex-col gap-2.5 px-4 py-3.5 sm:px-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex min-w-0 flex-grow flex-col gap-1">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="break-all font-mono text-sm font-medium text-strong">{name}</span>
                        {f.wrongTarget ? (
                          <span className="rounded-md bg-panel-2 px-2 py-0.5 text-[11px] font-medium text-accent">
                            {m.library_filterWrong()}
                          </span>
                        ) : (
                          <span className="rounded-md bg-panel-2 px-2 py-0.5 text-[11px] font-medium text-ok">
                            ✓ {m.library_namedCorrectly()}
                          </span>
                        )}
                        {files.length > 1 && (
                          <span className="rounded-md bg-panel-2 px-2 py-0.5 text-[11px] font-medium text-danger">
                            {m.library_filterDuplicates()}
                          </span>
                        )}
                      </div>
                      {dir && <span className="break-all font-mono text-xs text-dim">{dir}</span>}
                      {f.wrongTarget && <span className="break-all font-mono text-xs text-accent">→ {f.wrongTarget}</span>}
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                      {f.quality && (
                        <span className="rounded-md border border-line-2 bg-panel-2 px-2 py-0.5 font-mono text-xs text-muted">
                          {f.quality}
                        </span>
                      )}
                      <span className="font-mono text-xs text-muted">{formatBytes(f.size)}</span>
                      <Button size="sm" variant="ghost" onClick={() => void toggleProbe(f.id)}>
                        {m.library_tracks()}
                      </Button>
                      {subtitlesEnabled && f.jobItemId && (
                        <Button size="sm" disabled={subQueued || fetchSubs.isPending} onClick={() => fetchSubs.mutate(f.jobItemId!)}>
                          {subQueued ? m.library_subtitleQueued() : m.library_subtitleFetch()}
                        </Button>
                      )}
                      <Button
                        size="sm"
                        onClick={() => setPlayingFile({ id: f.id, label: title.title, path: f.path, quality: f.quality, size: f.size })}
                      >
                        ▶ {m.library_play()}
                      </Button>
                      <Button
                        size="sm"
                        variant={f.wrongTarget ? "accent" : undefined}
                        onClick={() => openWorkbench.mutate()}
                        disabled={openWorkbench.isPending}
                      >
                        {m.library_openTitleWorkbench()}
                      </Button>
                      {files.length > 1 && (
                        <Button size="sm" disabled={archiveDuplicate.isPending} onClick={() => void confirmArchive(f.id, f.path)}>
                          {m.library_archiveDuplicate()}
                        </Button>
                      )}
                    </div>
                  </div>
                  {renderSubtitleChips(f.id)}
                  {probeState && <ProbeTrackSummary state={probeState} />}
                </li>
              );
            })}
          </ul>
        </Panel>
      ) : (
        seasons.map((s) => (
          <Panel key={s.season} className="flex flex-col overflow-hidden">
            <div className="flex flex-wrap items-center gap-3 border-b border-row bg-panel-2/40 px-4 py-3 sm:px-5">
              <h2 className="m-0 flex-grow text-base font-semibold">
                {m.library_season({ n: s.season })}{" "}
                <span className="text-xs font-normal text-muted">
                  ({m.library_episodesProgress({ have: s.haveCount, total: s.totalAiredCount })})
                </span>
              </h2>
              {canSearch && s.missingCount > 0 && !s.ignored && (
                <Button
                  size="sm"
                  onClick={() =>
                    startSearch({
                      label: `${title.title} S${String(s.season).padStart(2, "0")}`,
                      season: s.season,
                    })
                  }
                  disabled={search.isPending}
                >
                  {m.quasarr_searchSeason()}
                </Button>
              )}
              <Button
                size="sm"
                variant="ghost"
                onClick={() => toggleSeason.mutate({ season: s.season, ignored: !s.ignored })}
                disabled={toggleSeason.isPending}
              >
                {s.ignored ? m.library_unignoreSeason() : m.library_ignoreSeason()}
              </Button>
            </div>
            <ul className="m-0 flex list-none flex-col divide-y divide-row p-0">
              {s.episodes.map((ep) => {
                const code = `S${String(ep.season).padStart(2, "0")}E${String(ep.episode).padStart(2, "0")}`;
                const statusColor =
                  ep.status === "have"
                    ? "text-ok"
                    : ep.status === "missing"
                      ? "text-accent"
                      : ep.status === "upcoming"
                        ? "text-info"
                        : "text-dim";
                const statusLabel =
                  ep.status === "have"
                    ? m.library_statusHave()
                    : ep.status === "missing"
                      ? m.library_statusMissing()
                      : ep.status === "upcoming"
                        ? m.library_statusUpcoming()
                        : m.library_statusIgnored();
                const isDupe = ep.files.length > 1;
                const firstFile = ep.files[0];
                const epSubItemId = firstFile?.jobItemId;
                const epSubQueued = Boolean(epSubItemId && queuedSubs.has(epSubItemId));
                const epPlayLabel = `${title.title} ${code}${ep.title ? ` – ${ep.title}` : ""}`;
                return (
                  <li key={code} className="flex flex-col gap-2 px-4 py-3 text-sm sm:px-5">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="w-16 flex-shrink-0 font-mono text-xs font-medium text-muted">{code}</span>
                      <span className="min-w-0 flex-grow truncate font-medium text-strong">{ep.title ?? "—"}</span>
                      {ep.airDate && (
                        <span className="font-mono text-xs text-dim">{fmtDate.format(new Date(`${ep.airDate}T00:00:00Z`))}</span>
                      )}
                      {isDupe && (
                        <span className="rounded bg-panel-2 px-1.5 py-0.5 font-mono text-[11px] text-danger">
                          {m.library_duplicatesBadge({ n: ep.files.length })}
                        </span>
                      )}
                      {subtitlesEnabled && ep.status === "have" && epSubItemId && (
                        <Button size="sm" disabled={epSubQueued || fetchSubs.isPending} onClick={() => fetchSubs.mutate(epSubItemId)}>
                          {epSubQueued ? m.library_subtitleQueued() : m.library_subtitleFetch()}
                        </Button>
                      )}
                      <span className={cx("text-xs font-medium", statusColor)}>{statusLabel}</span>
                      {ep.status === "missing" && canSearch && (
                        <Button
                          size="sm"
                          variant="accent"
                          onClick={() =>
                            startSearch(
                              title.order === "absolute" && ep.absolute
                                ? {
                                    label: `${title.title} #${ep.absolute}`,
                                    absoluteEpisode: ep.absolute,
                                  }
                                : {
                                    label: `${title.title} ${code}`,
                                    season: ep.season,
                                    episode: ep.episode,
                                  },
                            )
                          }
                          disabled={search.isPending}
                        >
                          {m.quasarr_search()}
                        </Button>
                      )}
                      {ep.status !== "have" && (
                        <Button
                          size="sm"
                          variant="ghost"
                          onClick={() => toggleEpisode.mutate({ season: ep.season, episode: ep.episode, ignored: !ep.ignored })}
                          disabled={toggleEpisode.isPending}
                        >
                          {ep.ignored ? m.library_unignoreEpisode() : m.library_ignoreEpisode()}
                        </Button>
                      )}
                    </div>
                    {ep.files.length > 0 && (
                      <ul className="m-0 flex list-none flex-col gap-1.5 pl-0 text-xs sm:pl-[4.75rem]">
                        {ep.files.map((f) => {
                          const { dir, name } = splitPath(f.path);
                          const needsAttention = isDupe || Boolean(f.wrongTarget);
                          const probeState = probes[f.id];
                          return (
                            <li
                              key={f.id}
                              className={cx(
                                "flex flex-col gap-1.5 rounded-lg px-3 py-2",
                                needsAttention ? "border border-line-2 bg-panel-2" : "bg-panel-2/40",
                              )}
                            >
                              <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
                                <span className="min-w-0 flex-grow break-all font-mono text-ink" title={f.path}>
                                  {name}
                                </span>
                                {f.wrongTarget ? (
                                  <span className="rounded bg-panel px-1.5 py-0.5 text-[11px] font-medium text-accent">
                                    {m.library_filterWrong()}
                                  </span>
                                ) : (
                                  <span className="text-[11px] text-ok">✓</span>
                                )}
                                {f.quality && <span className="font-mono text-muted">{f.quality}</span>}
                                <span className="font-mono text-muted">{formatBytes(f.size)}</span>
                                <Button size="sm" variant="ghost" onClick={() => void toggleProbe(f.id)}>
                                  {m.library_tracks()}
                                </Button>
                                <Button
                                  size="sm"
                                  variant="ghost"
                                  onClick={() =>
                                    setPlayingFile({ id: f.id, label: epPlayLabel, path: f.path, quality: f.quality, size: f.size })
                                  }
                                >
                                  ▶ {m.library_play()}
                                </Button>
                                {f.wrongTarget && (
                                  <Button
                                    size="sm"
                                    variant="accent"
                                    onClick={() => openWorkbench.mutate()}
                                    disabled={openWorkbench.isPending}
                                  >
                                    {m.library_openTitleWorkbench()}
                                  </Button>
                                )}
                                {isDupe && (
                                  <Button size="sm" disabled={archiveDuplicate.isPending} onClick={() => void confirmArchive(f.id, f.path)}>
                                    {m.library_archiveDuplicate()}
                                  </Button>
                                )}
                              </div>
                              {dir && <span className="truncate font-mono text-[11px] text-dim">{dir}</span>}
                              {f.wrongTarget && <span className="break-all font-mono text-[11px] text-accent">→ {f.wrongTarget}</span>}
                              {renderSubtitleChips(f.id)}
                              {probeState && <ProbeTrackSummary state={probeState} />}
                            </li>
                          );
                        })}
                      </ul>
                    )}
                  </li>
                );
              })}
            </ul>
          </Panel>
        ))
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
                <span className="rounded bg-panel-2 px-1.5 py-0.5 font-mono text-[11px] text-muted uppercase">{op.action}</span>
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

      {playingFile && <VideoPreviewDialog file={playingFile} onClose={() => setPlayingFile(null)} />}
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
              void navigate({ to: "/library/$titleId", params: { titleId: String(nextId) }, replace: true });
            } else {
              refresh();
            }
          }}
          onClose={() => setReassignOpen(false)}
        />
      )}
      {confirmDialog}
    </div>
  );
}
