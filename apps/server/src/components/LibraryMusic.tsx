/** The overview with "Music" chosen: the same bar, and below it the albums. */
import { useMutation } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import { useMemo } from "react";
import { LibraryAlbums } from "~/components/LibraryAlbums";
import { type Chip, type Choice, chosen, FilterField, LibraryBar, type LibraryHead, type ViewMode } from "~/components/LibraryBar";
import { LetterColumn, LetterStrip, showLetter } from "~/components/LibraryLetters";
import type { Folder } from "~/components/LibraryRefresh";
import { Button, cx, ErrorNote, Panel, Select } from "~/components/ui";
import { renameAlbumsFn } from "~/functions/music.functions";
import { num } from "~/lib/format";
import { localeOf } from "~/lib/i18n";
import { type Filtered, OVERVIEW_FILTERS, type OverviewFilter } from "~/lib/library-health";
import { ALBUM_LACKS, ALBUM_SORTS, type AlbumLack, type AlbumSort, type Kind, letterOf } from "~/lib/library-list";
import { albumName, countAlbums, listedAlbums, sortAlbums } from "~/lib/library-music";
import * as m from "~/paraglide/messages";
import type { AlbumSummary } from "~/server/music-overview.server";

export function LibraryMusic({
  albums,
  search,
  query,
  appliedQuery,
  onQuery,
  onQueryLeft,
  onClearQuery,
  view,
  onView,
  kinds,
  onKind,
  onChange,
  link,
  onOpen,
  language,
  folders,
  head,
}: {
  albums: AlbumSummary[];
  search: Filtered;
  query: string;
  appliedQuery: string;
  onQuery: (query: string) => void;
  onQueryLeft: () => void;
  onClearQuery: () => void;
  view: ViewMode;
  onView: (view: ViewMode) => void;
  kinds: Choice<Kind>[];
  onKind: (kind: Kind) => void;
  onChange: (next: Partial<Filtered>) => void;
  link: Filtered;
  onOpen: () => void;
  language: string;
  folders: Folder[];
  head: LibraryHead;
}) {
  const locale = localeOf();
  const navigate = useNavigate();
  const { since: year, until, format, lack } = search;
  const status: OverviewFilter = OVERVIEW_FILTERS.find((s) => s === search.filter) ?? "all";
  const sort: AlbumSort = ALBUM_SORTS.find((s) => s === search.rank) ?? "az";
  const selection = useMemo(
    () => ({ q: appliedQuery, year, until, format, lack, status }),
    [appliedQuery, year, until, format, lack, status],
  );
  const listed = useMemo(() => sortAlbums(listedAlbums(albums, selection), sort, language), [albums, selection, sort, language]);
  const counts = useMemo(() => countAlbums(albums, selection), [albums, selection]);

  const byName = sort === "az" || sort === "artist";
  const firstByLetter = useMemo(() => {
    const first = new Map<string, number>();
    for (const a of listed) {
      const letter = letterOf(albumName(a, sort), language);
      if (!first.has(letter)) first.set(letter, a.id);
    }
    return first;
  }, [listed, sort, language]);
  const letters = useMemo(() => new Set(firstByLetter.keys()), [firstByLetter]);
  const anchors = useMemo(() => new Map([...firstByLetter].map(([letter, id]) => [id, letter])), [firstByLetter]);
  const pickLetter = (letter: string) => {
    // Letters only stand together in their own order: sort first
    if (!byName) onChange({ rank: undefined });
    requestAnimationFrame(() => showLetter(letter));
  };

  const years = new Set(albums.flatMap((a) => (a.year ? [a.year] : [])));
  const formats = [...new Set([...albums.flatMap((a) => a.formats), ...(format ? [format] : [])])].sort((a, b) =>
    a.localeCompare(b, locale),
  );
  const LACK_NAMES: Record<AlbumLack, string> = {
    cover: m.library_musicNoCover(),
    tags: m.library_musicTags(),
    damaged: m.library_musicDamaged(),
  };
  const STATUS_NAMES: Record<OverviewFilter, string> = {
    all: m.library_filterAll(),
    incomplete: m.library_filterIncomplete(),
    duplicates: m.library_filterDuplicates(),
    wrong: m.library_filterWrong(),
    ignored: m.library_filterIgnored(),
  };
  const SORT_NAMES: Record<AlbumSort, string> = {
    az: m.library_sortAlpha(),
    artist: m.library_sortArtist(),
    year: m.library_sortYear(),
    added: m.library_sortAdded(),
    issues: m.library_sortIssues(),
  };
  const chips: Chip[] = [
    ...(query.trim() ? [{ name: m.library_chipSearch({ query: query.trim() }), remove: onClearQuery }] : []),
    ...(year === undefined
      ? []
      : [
          {
            name: until && until !== year ? m.clean_yearSpan({ from: year, to: until }) : String(year),
            remove: () => onChange({ since: undefined, until: undefined }),
          },
        ]),
    ...(lack ? [{ name: LACK_NAMES[lack], remove: () => onChange({ lack: undefined }) }] : []),
    ...(format ? [{ name: format.toUpperCase(), remove: () => onChange({ format: undefined }) }] : []),
  ];

  const rename = useMutation({
    mutationFn: (v: { albumIds: number[]; tags: boolean; cover: boolean; root: string }) => renameAlbumsFn({ data: v }),
    onSuccess: ({ jobId }) => navigate({ to: "/rename", search: { job: jobId } }),
  });
  /** One button per music folder, as the check of films has: each job has one library to move into. */
  const actions =
    lack === "cover"
      ? { hint: m.library_hintNoCover(), label: m.library_loadCovers(), tags: false, cover: true }
      : lack === "tags"
        ? { hint: m.library_hintTags(), label: m.library_completeTags(), tags: true, cover: false }
        : status === "wrong"
          ? { hint: m.library_wrongAlbumsHint(), label: m.library_fixWrongNames(), tags: false, cover: false }
          : undefined;
  const roots = [...new Set(listed.map((a) => a.rootFolder))];
  const folderName = (root: string) => folders.find((f) => f.path === root)?.name ?? root;

  return (
    <div className="flex flex-col gap-4">
      <LibraryBar
        head={head}
        placeholder={m.library_searchMusic()}
        query={query}
        onQuery={onQuery}
        onQueryLeft={onQueryLeft}
        view={view}
        onView={onView}
        kinds={kinds}
        kind="music"
        onKind={onKind}
        years={years}
        period={{ year, until }}
        onPeriod={(next) => onChange({ since: next.year, until: next.until })}
        fileFilters={
          <>
            <FilterField label={m.library_fieldState()}>
              <Select
                aria-label={m.library_musicState()}
                className={cx("w-full", chosen(Boolean(lack)))}
                value={lack ?? ""}
                onChange={(e) => onChange({ lack: (e.target.value || undefined) as AlbumLack | undefined })}
              >
                <option value="">{m.library_musicStateAny()}</option>
                {ALBUM_LACKS.map((id) => (
                  <option key={id} value={id}>
                    {LACK_NAMES[id]}
                  </option>
                ))}
              </Select>
            </FilterField>
            {formats.length > 0 && (
              <FilterField label={m.library_filterFormat()}>
                <Select
                  aria-label={m.library_filterFormat()}
                  className={cx("w-full", chosen(Boolean(format)))}
                  value={format ?? ""}
                  onChange={(e) => onChange({ format: e.target.value || undefined })}
                >
                  <option value="">{m.library_formatAny()}</option>
                  {formats.map((f) => (
                    <option key={f} value={f}>
                      {f.toUpperCase()}
                    </option>
                  ))}
                </Select>
              </FilterField>
            )}
          </>
        }
        states={OVERVIEW_FILTERS.map((id) => ({ id, label: STATUS_NAMES[id], count: counts[id], width: albums.length }))}
        state={status}
        onState={(next) => onChange({ filter: next === "all" ? undefined : next })}
        sorts={ALBUM_SORTS.map((id) => ({ id, label: SORT_NAMES[id] }))}
        sort={sort}
        onSort={(next) => onChange({ rank: next === "az" ? undefined : next })}
        chips={chips}
        result={m.library_resultAlbums({ count: listed.length, n: num(listed.length, locale) })}
        onClear={() => {
          onClearQuery();
          onChange({ find: undefined, filter: undefined, since: undefined, until: undefined, lack: undefined, format: undefined });
        }}
      />

      {actions && listed.length > 0 && (
        <Panel className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm">
          <span className="text-muted">{actions.hint}</span>
          <span className="flex flex-wrap gap-2">
            {roots.map((root) => (
              <Button
                key={root}
                size="sm"
                variant="accent"
                disabled={rename.isPending}
                onClick={() =>
                  rename.mutate({
                    albumIds: listed.filter((a) => a.rootFolder === root).map((a) => a.id),
                    tags: actions.tags,
                    cover: actions.cover,
                    root,
                  })
                }
              >
                {roots.length > 1 ? `${actions.label}: ${folderName(root)}` : actions.label}
              </Button>
            ))}
          </span>
        </Panel>
      )}
      <ErrorNote error={rename.error} />

      {listed.length > 0 && <LetterStrip letters={letters} onPick={pickLetter} />}
      <div className="relative flex items-start gap-3">
        <div className="min-w-0 flex-grow">
          {listed.length === 0 ? (
            <Panel className="px-5 py-6 text-center text-sm text-muted">{m.library_noMatches()}</Panel>
          ) : (
            <LibraryAlbums
              albums={listed}
              view={view}
              firstIdByLetter={anchors}
              link={link}
              onOpen={onOpen}
              sort={sort}
              onSort={(next) => onChange({ rank: next === "az" ? undefined : next })}
            />
          )}
        </div>
        {listed.length > 0 && <LetterColumn letters={letters} onPick={pickLetter} />}
      </div>
    </div>
  );
}
