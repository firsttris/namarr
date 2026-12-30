/**
 * Trailers as the sources list them. Only YouTube watch links leave here, rebuilt from the video's ID: what a source
 * stores is typed in by its users, and programs open the link.
 */
export type Trailer = {
  url: string;
  /** As the source writes it: `de` (TMDB), `deu` (TheTVDB). */
  language?: string;
  official?: boolean;
  teaser?: boolean;
};

const VIDEO_ID = /^[\w-]{11}$/;

export const youtubeUrl = (id?: string | null): string | undefined =>
  id && VIDEO_ID.test(id) ? `https://www.youtube.com/watch?v=${id}` : undefined;

/** `https://www.youtube.com/watch?v=…` of an https link to a YouTube video, also its short form `youtu.be/…`. */
export function youtubeWatchUrl(link?: string | null): string | undefined {
  if (!link || !URL.canParse(link)) return undefined;
  const url = new URL(link);
  if (url.protocol !== "https:" || url.port || url.username || url.password) return undefined;
  if (url.hostname === "youtu.be") return youtubeUrl(url.pathname.slice(1));
  if (!["www.youtube.com", "youtube.com", "m.youtube.com"].includes(url.hostname) || url.pathname !== "/watch") return undefined;
  return youtubeUrl(url.searchParams.get("v"));
}

/**
 * The language decides first (the wanted one, then English, then any other), then official before unofficial,
 * then trailer before teaser. `wanted` and `english` are written as the source does.
 */
export function bestTrailer<T extends Trailer>(trailers: T[], wanted: string, english: string): T | undefined {
  const rank = (t: T) => (t.language === wanted ? 0 : t.language === english ? 1 : 2) * 4 + (t.official ? 0 : 2) + (t.teaser ? 1 : 0);
  return [...trailers].sort((a, b) => rank(a) - rank(b))[0];
}
