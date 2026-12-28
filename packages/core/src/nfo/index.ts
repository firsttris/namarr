/**
 * The info file (`<video>.nfo`) of an episode, as Jellyfin, Emby and Kodi read it: `<episodedetails>`, one per episode
 * of the file, without a root element around several. Only what the metadata source says, never `lockdata`: the media
 * server keeps adding artwork and whatever the file leaves out.
 */

export type NfoEpisode = {
  title: string;
  season: number;
  episode: number;
  /** ISO date `YYYY-MM-DD`. */
  aired?: string;
  plot?: string;
  /** IDs of this episode (not of the series) in the source that filed it. */
  id?: { type: "tmdb" | "tvdb" | "tvmaze" | "anidb"; value: string };
};

/** What XML 1.0 does not allow at all, not even escaped. */
const FORBIDDEN = /[^\t\n\r\u0020-\uD7FF\uE000-\uFFFD\u{10000}-\u{10FFFF}]/gu;
const ENTITIES: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" };

export const escapeXml = (text: string): string => text.replace(FORBIDDEN, "").replace(/[&<>"']/g, (c) => ENTITIES[c]!);

const tag = (name: string, value: string | number) => `  <${name}>${escapeXml(String(value))}</${name}>`;

export function episodeNfo(episodes: NfoEpisode[]): string {
  const blocks = episodes.map((e) =>
    [
      "<episodedetails>",
      tag("title", e.title),
      tag("season", e.season),
      tag("episode", e.episode),
      ...(e.aired && /^\d{4}-\d{2}-\d{2}$/.test(e.aired) ? [tag("aired", e.aired)] : []),
      ...(e.plot?.trim() ? [tag("plot", e.plot.trim())] : []),
      ...(e.id ? [`  <uniqueid type="${e.id.type}" default="true">${escapeXml(e.id.value)}</uniqueid>`] : []),
      "</episodedetails>",
    ].join("\n"),
  );
  return `<?xml version="1.0" encoding="utf-8" standalone="yes"?>\n${blocks.join("\n")}\n`;
}

/** The titles written in an info file, as they stand there, block by block. */
export const titlesInNfo = (text: string): string[] => [...text.matchAll(/<title>([\s\S]*?)<\/title>/g)].map(([, title]) => title!);

/** The season and episode numbers written in an info file, block by block. */
export function numbersInNfo(text: string): { season: number; episode: number }[] {
  return [...text.matchAll(/<episodedetails>([\s\S]*?)<\/episodedetails>/g)].map(([, block]) => ({
    season: Number(/<season>(\d+)<\/season>/.exec(block!)?.[1]),
    episode: Number(/<episode>(\d+)<\/episode>/.exec(block!)?.[1]),
  }));
}
