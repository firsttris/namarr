import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import { Button, buttonClass, cx, ErrorNote, PageHeader, Panel } from "~/components/ui";
import {
  archiveDuplicateFileFn,
  fetchFileSubtitlesFn,
  getTitleDetailFn,
  grabQuasarrFn,
  refreshSeriesFn,
  renameTitleFn,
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
type PlayTarget = { id: number; label: string; path: string; quality: string | null; size: number };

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

  const [queuedSubs, setQueuedSubs] = useState<Set<number>>(new Set());
  const fetchSubs = useMutation({
    mutationFn: (jobItemId: number) => fetchFileSubtitlesFn({ data: { jobItemId } }),
    onSuccess: (_, jobItemId) => setQueuedSubs((prev) => new Set([...prev, jobItemId])),
  });

  const [playingFile, setPlayingFile] = useState<PlayTarget | null>(null);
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

  const { detail, meta, subtitlesEnabled, subtitleFileIds, quasarrConfigured } = query.data;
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
  const subSet = new Set(subtitleFileIds);
  const canSearch = quasarrConfigured && Boolean(title.imdbId);
  const fmtDate = new Intl.DateTimeFormat(localeOf(), { dateStyle: "medium" });
  const totalBytes = files.reduce((sum, f) => sum + f.size, 0);
  const duplicateCount =
    title.kind === "movie"
      ? Math.max(0, files.length - 1)
      : seasons.reduce((sum, s) => sum + s.episodes.filter((e) => e.files.length > 1).length, 0);
  const relativePath = (p: string) => {
    const prefix = title.rootFolder.endsWith("/") ? title.rootFolder : `${title.rootFolder}/`;
    return p.startsWith(prefix) ? p.slice(prefix.length) : p;
  };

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

  return (
    <>
      <div className="flex items-center gap-3">
        <Link to="/library" search={{ tab: "overview" }} className={buttonClass({ size: "sm" })}>
          ← {m.library_backToLibrary()}
        </Link>
      </div>

      <PageHeader
        title={title.title}
        subtitle={[title.year ? String(title.year) : undefined, title.imdbId, title.rootFolder].filter(Boolean).join(" · ")}
      />

      <Panel className="relative overflow-hidden p-4 sm:p-5">
        {meta?.backdrop && (
          <div aria-hidden="true" className="pointer-events-none absolute inset-0 overflow-hidden">
            <img src={meta.backdrop} alt="" className="h-full w-full object-cover opacity-20" />
            <div className="absolute inset-0 bg-gradient-to-r from-panel via-panel/90 to-panel/75" />
          </div>
        )}
        <div className="relative flex flex-wrap items-start gap-5">
          {title.poster ? (
            <img
              src={title.poster.replace("/t/p/w185/", "/t/p/w500/")}
              alt=""
              className="aspect-[2/3] w-24 flex-shrink-0 rounded-lg border border-line-2 object-cover shadow-sm sm:w-32"
            />
          ) : (
            <div className="poster-tile flex aspect-[2/3] w-24 flex-shrink-0 items-center justify-center rounded-lg font-mono text-2xl font-bold sm:w-32">
              {title.title.slice(0, 2).toUpperCase()}
            </div>
          )}
          <div className="flex min-w-0 flex-grow basis-64 flex-col gap-3">
            {meta && (meta.genres?.length || meta.certification || meta.network || meta.directors?.length) && (
              <div className="flex flex-wrap items-center gap-1.5 text-xs">
                {meta.certification && (
                  <span className="rounded border border-line-2 bg-panel-2 px-1.5 py-0.5 font-mono text-strong">{meta.certification}</span>
                )}
                {meta.network && <span className="rounded bg-panel-2 px-2 py-0.5 text-muted">{meta.network}</span>}
                {meta.genres?.map((g) => (
                  <span key={g} className="rounded bg-panel-2 px-2 py-0.5 text-muted">
                    {g}
                  </span>
                ))}
                {meta.directors?.length ? <span className="text-muted">· {meta.directors.join(", ")}</span> : null}
              </div>
            )}
            {meta?.overview && <p className="m-0 max-w-3xl text-sm leading-relaxed text-ink">{meta.overview}</p>}
            <div className="flex flex-wrap gap-2">
              {title.kind === "series" && (
                <Button size="sm" onClick={() => refreshSeries.mutate()} disabled={refreshSeries.isPending}>
                  {m.library_refreshEpisodes()}
                </Button>
              )}
              <Button size="sm" onClick={() => toggleTitle.mutate(!title.ignored)} disabled={toggleTitle.isPending}>
                {title.ignored ? m.library_unignoreTitle() : m.library_ignoreTitle()}
              </Button>
              {title.kind === "movie" && canSearch && (
                <Button size="sm" variant="accent" onClick={() => startSearch({ label: title.title })} disabled={search.isPending}>
                  {m.quasarr_search()}
                </Button>
              )}
            </div>
            <ErrorNote
              error={toggleTitle.error ?? refreshSeries.error ?? openWorkbench.error ?? archiveDuplicate.error ?? fetchSubs.error}
            />
          </div>
        </div>
      </Panel>

      {files.length > 0 && (
        <Panel className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 sm:px-5">
          <div className="flex min-w-0 flex-col gap-1">
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className="font-semibold text-strong">{m.library_filesHeading()}</span>
              <span className="text-xs text-muted">
                {m.library_fileCount({ n: files.length })} · {formatBytes(totalBytes)}
              </span>
              {detail.wrongNameCount === 0 && duplicateCount === 0 ? (
                <span className="rounded bg-panel-2 px-2 py-0.5 text-xs font-medium text-ok">{m.library_allNamedCorrectly()}</span>
              ) : (
                <>
                  {detail.wrongNameCount > 0 && (
                    <span className="rounded bg-panel-2 px-2 py-0.5 text-xs font-medium text-accent">
                      {m.library_wrongBadge({ n: detail.wrongNameCount })}
                    </span>
                  )}
                  {duplicateCount > 0 && (
                    <span className="rounded bg-panel-2 px-2 py-0.5 text-xs font-medium text-danger">
                      {m.library_duplicatesBadge({ n: duplicateCount })}
                    </span>
                  )}
                </>
              )}
            </div>
            <span className="truncate font-mono text-xs text-dim" title={title.rootFolder}>
              {title.rootFolder}
            </span>
          </div>
          <Button
            size="sm"
            variant={detail.wrongNameCount > 0 ? "accent" : undefined}
            onClick={() => openWorkbench.mutate()}
            disabled={openWorkbench.isPending}
          >
            {m.library_openTitleWorkbench()}
          </Button>
        </Panel>
      )}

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
        <Panel className="flex flex-col">
          <ul className="m-0 flex list-none flex-col p-0">
            {files.map((f) => {
              const hasSub = subSet.has(f.id);
              const subQueued = Boolean(f.jobItemId && queuedSubs.has(f.jobItemId));
              return (
                <li key={f.id} className="flex flex-col gap-1 border-0 border-b border-solid border-row px-4 py-3 text-xs sm:px-5">
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                    <span className="min-w-0 flex-grow break-all font-mono text-strong">{f.path}</span>
                    {f.quality && <span className="text-muted">{f.quality}</span>}
                    <span className="font-mono text-muted">{formatBytes(f.size)}</span>
                    {subtitlesEnabled &&
                      (hasSub ? (
                        <span className="rounded bg-panel-2 px-1.5 py-0.5 text-[11px] text-ok">{m.library_subtitlePresent()}</span>
                      ) : f.jobItemId ? (
                        <Button size="sm" disabled={subQueued || fetchSubs.isPending} onClick={() => fetchSubs.mutate(f.jobItemId!)}>
                          {subQueued ? m.library_subtitleQueued() : m.library_subtitleFetch()}
                        </Button>
                      ) : null)}
                    <Button
                      size="sm"
                      onClick={() => setPlayingFile({ id: f.id, label: title.title, path: f.path, quality: f.quality, size: f.size })}
                    >
                      ▶ {m.library_play()}
                    </Button>
                    {files.length > 1 && (
                      <Button size="sm" disabled={archiveDuplicate.isPending} onClick={() => void confirmArchive(f.id, f.path)}>
                        {m.library_archiveDuplicate()}
                      </Button>
                    )}
                  </div>
                  {f.wrongTarget && <div className="break-all font-mono text-[11px] text-accent">→ {f.wrongTarget}</div>}
                </li>
              );
            })}
          </ul>
        </Panel>
      ) : (
        seasons.map((s) => (
          <Panel key={s.season} className="flex flex-col">
            <div className="flex flex-wrap items-center gap-3 border-b border-row px-4 py-3 sm:px-5">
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
                onClick={() => toggleSeason.mutate({ season: s.season, ignored: !s.ignored })}
                disabled={toggleSeason.isPending}
              >
                {s.ignored ? m.library_unignoreSeason() : m.library_ignoreSeason()}
              </Button>
            </div>
            <ul className="m-0 flex list-none flex-col p-0">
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
                const hasWrong = ep.files.some((f) => Boolean(f.wrongTarget));
                const firstFile = ep.files[0];
                const epHasSub = ep.files.some((f) => subSet.has(f.id));
                const epSubItemId = firstFile?.jobItemId;
                const epSubQueued = Boolean(epSubItemId && queuedSubs.has(epSubItemId));
                const epPlayLabel = `${title.title} ${code}${ep.title ? ` – ${ep.title}` : ""}`;
                return (
                  <li key={code} className="flex flex-col gap-1.5 border-0 border-b border-solid border-row px-4 py-2.5 text-sm sm:px-5">
                    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                      <span className="w-16 flex-shrink-0 font-mono text-xs text-muted">{code}</span>
                      <span className="min-w-0 flex-grow truncate text-strong">{ep.title ?? "—"}</span>
                      {ep.airDate && (
                        <span className="font-mono text-xs text-dim">{fmtDate.format(new Date(`${ep.airDate}T00:00:00Z`))}</span>
                      )}
                      {isDupe && (
                        <span className="rounded bg-panel-2 px-1.5 py-0.5 font-mono text-[11px] text-danger">
                          {m.library_duplicatesBadge({ n: ep.files.length })}
                        </span>
                      )}
                      {subtitlesEnabled &&
                        ep.status === "have" &&
                        (epHasSub ? (
                          <span className="rounded bg-panel-2 px-1.5 py-0.5 text-[11px] text-ok">{m.library_subtitlePresent()}</span>
                        ) : epSubItemId ? (
                          <Button size="sm" disabled={epSubQueued || fetchSubs.isPending} onClick={() => fetchSubs.mutate(epSubItemId)}>
                            {epSubQueued ? m.library_subtitleQueued() : m.library_subtitleFetch()}
                          </Button>
                        ) : null)}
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
                          onClick={() => toggleEpisode.mutate({ season: ep.season, episode: ep.episode, ignored: !ep.ignored })}
                          disabled={toggleEpisode.isPending}
                        >
                          {ep.ignored ? m.library_unignoreEpisode() : m.library_ignoreEpisode()}
                        </Button>
                      )}
                    </div>
                    {ep.files.length > 0 &&
                      (isDupe || hasWrong ? (
                        <ul className="m-0 flex list-none flex-col gap-1 pl-0 text-xs sm:pl-[4.75rem]">
                          {ep.files.map((f) => (
                            <li key={f.id} className="flex flex-col gap-0.5 rounded bg-panel-2 px-2.5 py-1.5">
                              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                                <span className="min-w-0 flex-grow break-all font-mono text-ink" title={f.path}>
                                  {f.path}
                                </span>
                                {f.quality && <span className="text-muted">{f.quality}</span>}
                                <span className="font-mono text-muted">{formatBytes(f.size)}</span>
                                <Button
                                  size="sm"
                                  onClick={() =>
                                    setPlayingFile({ id: f.id, label: epPlayLabel, path: f.path, quality: f.quality, size: f.size })
                                  }
                                >
                                  ▶ {m.library_play()}
                                </Button>
                                {isDupe && (
                                  <Button size="sm" disabled={archiveDuplicate.isPending} onClick={() => void confirmArchive(f.id, f.path)}>
                                    {m.library_archiveDuplicate()}
                                  </Button>
                                )}
                              </div>
                              {f.wrongTarget && <span className="break-all font-mono text-[11px] text-accent">→ {f.wrongTarget}</span>}
                            </li>
                          ))}
                        </ul>
                      ) : (
                        <ul className="m-0 flex list-none flex-col gap-0.5 pl-0 text-xs text-muted sm:pl-[4.75rem]">
                          {ep.files.map((f) => (
                            <li key={f.id} className="flex flex-wrap items-center gap-x-3 gap-y-1">
                              <span className="min-w-0 flex-grow truncate font-mono text-dim" title={f.path}>
                                {relativePath(f.path)}
                              </span>
                              {f.quality && <span>{f.quality}</span>}
                              <span className="font-mono">{formatBytes(f.size)}</span>
                              <Button
                                size="sm"
                                variant="ghost"
                                onClick={() =>
                                  setPlayingFile({ id: f.id, label: epPlayLabel, path: f.path, quality: f.quality, size: f.size })
                                }
                              >
                                ▶ {m.library_play()}
                              </Button>
                            </li>
                          ))}
                        </ul>
                      ))}
                  </li>
                );
              })}
            </ul>
          </Panel>
        ))
      )}
      {playingFile && <VideoPreviewDialog file={playingFile} onClose={() => setPlayingFile(null)} />}
      {confirmDialog}
    </>
  );
}

function VideoPreviewDialog({ file, onClose }: { file: PlayTarget; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const opener = useRef<Element | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    opener.current = document.activeElement;
    dialog.current?.showModal();
    return () => {
      if (opener.current instanceof HTMLElement) opener.current.focus();
    };
  }, []);

  return (
    // biome-ignore lint/a11y/useKeyWithClickEvents: native <dialog showModal> handles Escape keyboard dismissal
    <dialog
      ref={dialog}
      aria-label={file.label}
      onClose={onClose}
      onClick={(e) => {
        if (e.target === dialog.current) dialog.current?.close();
      }}
      className="m-auto w-[min(960px,calc(100vw-32px))] rounded-[14px] border border-btn-line bg-panel p-0 text-ink"
    >
      <div className="flex flex-col gap-3 p-4 sm:p-5">
        <div className="flex flex-wrap items-start justify-between gap-2">
          <div className="flex min-w-0 flex-col gap-0.5">
            <h2 className="m-0 truncate text-base font-semibold text-strong">{file.label}</h2>
            <div className="flex flex-wrap items-center gap-2 font-mono text-xs text-muted">
              <span className="break-all">{file.path}</span>
              {file.quality && <span>· {file.quality}</span>}
              <span>· {formatBytes(file.size)}</span>
            </div>
          </div>
          <Button size="sm" onClick={() => dialog.current?.close()}>
            {m.common_close()}
          </Button>
        </div>
        {failed ? (
          <p role="alert" className="m-0 rounded-lg bg-panel-2 px-4 py-6 text-center text-sm text-accent">
            {m.library_playUnsupported()}
          </p>
        ) : (
          // biome-ignore lint/a11y/useMediaCaption: local user media preview without sidecar WebVTT tracks
          <video
            key={file.id}
            controls
            autoPlay
            playsInline
            preload="metadata"
            src={`/api/library/files/${file.id}/stream`}
            onError={() => setFailed(true)}
            className="max-h-[70vh] w-full rounded-lg bg-black"
          />
        )}
        <p className="m-0 text-xs text-muted">{m.library_playHint()}</p>
      </div>
    </dialog>
  );
}
