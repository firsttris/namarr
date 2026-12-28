/**
 * The info file (`<video>.nfo`) of an episode, as Jellyfin, Emby and Kodi read it: `<episodedetails>`, one per episode
 * of the file, without a root element around several. Only what the metadata source says, never `lockdata`: the media
 * server keeps adding artwork and whatever the file leaves out.
 */

export type NfoEpisode = {
  /** Left out only when a file of namarr's own is written anew and the source has none. */
  title?: string;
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
      ...(e.title ? [tag("title", e.title)] : []),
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

/** The season and episode numbers written in an info file, block by block. */
export function numbersInNfo(text: string): { season: number; episode: number }[] {
  return [...text.matchAll(/<episodedetails>([\s\S]*?)<\/episodedetails>/g)].map(([, block]) => ({
    season: Number(/<season>(\d+)<\/season>/.exec(block!)?.[1]),
    episode: Number(/<episode>(\d+)<\/episode>/.exec(block!)?.[1]),
  }));
}

/** The same file with these numbers, block by block; undefined when the count of episodes does not fit. */
export function renumberNfo(text: string, numbers: { season: number; episode: number }[]): string | undefined {
  if (numbersInNfo(text).length !== numbers.length) return undefined;
  let at = 0;
  return text.replace(/<episodedetails>[\s\S]*?<\/episodedetails>/g, (block) => {
    const { season, episode } = numbers[at++]!;
    return block
      .replace(/<season>\d+<\/season>/, `<season>${season}</season>`)
      .replace(/<episode>\d+<\/episode>/, `<episode>${episode}</episode>`);
  });
}
