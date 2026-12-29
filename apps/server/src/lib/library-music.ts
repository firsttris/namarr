/** What the overview lists of the music library: narrowing, counting and sorting of albums. */
import type { OverviewFilter } from "~/lib/library-health";
import { OVERVIEW_FILTERS } from "~/lib/library-health";
import { type AlbumLack, type AlbumSort, sortKey, type Years } from "~/lib/library-list";
import type { AlbumSummary } from "~/server/music-overview.server";

export type AlbumSelection = Years & {
  q?: string;
  lack?: AlbumLack;
  format?: string;
  status: OverviewFilter;
};

/** What is amiss, in the order the one badge of a tile names it. */
export type AlbumIssue = "missing" | "duplicates" | "wrong" | "cover" | "tags" | "ignored";

export const albumIssue = (a: AlbumSummary): AlbumIssue | undefined => {
  if (a.ignored) return "ignored";
  if (a.missing) return "missing";
  if (a.duplicates) return "duplicates";
  if (a.wrongNames) return "wrong";
  if (!a.cover) return "cover";
  return a.tagsMissing ? "tags" : undefined;
};

const lacking: Record<AlbumLack, (a: AlbumSummary) => boolean> = {
  cover: (a) => !a.cover,
  tags: (a) => a.tagsMissing > 0,
  damaged: (a) => a.damaged > 0,
};

/** One per album: thousands of them are searched at every key. */
const haystacks = new WeakMap<AlbumSummary, string>();
const haystack = (a: AlbumSummary) => {
  let found = haystacks.get(a);
  if (found === undefined) {
    found = `${a.title}\n${a.artist ?? ""}\n${a.titles}`.toLowerCase();
    haystacks.set(a, found);
  }
  return found;
};

/** Everything but the state, which counts within this. */
export function narrowAlbums(albums: AlbumSummary[], by: AlbumSelection): AlbumSummary[] {
  const needle = by.q?.trim().toLowerCase();
  return albums.filter(
    (a) =>
      (!needle || haystack(a).includes(needle)) &&
      (by.year === undefined || (a.year != null && a.year >= by.year && a.year <= (by.until ?? by.year))) &&
      (!by.lack || lacking[by.lack](a)) &&
      (!by.format || a.formats.includes(by.format)),
  );
}

/** `held`: asked for a format or a state; what has it is listed, ignored or not. */
function withStatus(albums: AlbumSummary[], status: OverviewFilter, held: boolean): AlbumSummary[] {
  return albums.filter((a) => {
    if (status === "incomplete") return !a.ignored && a.missing > 0;
    if (status === "duplicates") return a.duplicates > 0;
    if (status === "wrong") return a.wrongNames > 0;
    if (status === "ignored") return a.ignored;
    return held || !a.ignored;
  });
}

const held = (by: AlbumSelection) => Boolean(by.format || by.lack);

export const listedAlbums = (albums: AlbumSummary[], by: AlbumSelection) => withStatus(narrowAlbums(albums, by), by.status, held(by));

export function countAlbums(albums: AlbumSummary[], by: AlbumSelection): Record<OverviewFilter, number> {
  const narrowed = narrowAlbums(albums, by);
  return Object.fromEntries(OVERVIEW_FILTERS.map((s) => [s, withStatus(narrowed, s, held(by)).length])) as Record<OverviewFilter, number>;
}

const down = (a: number | null, b: number | null) => (b ?? -Infinity) - (a ?? -Infinity) || 0;
const issues = (a: AlbumSummary) => a.damaged * 5 + a.wrongNames * 4 + a.duplicates * 3 + a.missing + a.tagsMissing + (a.cover ? 0 : 1);

/** What the letters go by: the artist where sorted by artist. */
export const albumName = (a: AlbumSummary, sort: AlbumSort) => (sort === "artist" ? (a.artist ?? "") : a.title);

export function sortAlbums(albums: AlbumSummary[], sort: AlbumSort, language: string): AlbumSummary[] {
  const before: Record<AlbumSort, (a: AlbumSummary, b: AlbumSummary) => number> = {
    az: () => 0,
    artist: () => 0,
    year: (a, b) => down(a.year, b.year),
    added: (a, b) => down(a.added, b.added),
    issues: (a, b) => issues(b) - issues(a),
  };
  const collator = new Intl.Collator();
  return albums
    .map((album) => ({ album, key: sortKey(albumName(album, sort), language), title: sortKey(album.title, language) }))
    .sort((a, b) => before[sort](a.album, b.album) || collator.compare(a.key, b.key) || collator.compare(a.title, b.title))
    .map(({ album }) => album);
}
