/** The naming tokens as the formats page and the template field show them: their group, colour and name. */
import { type Problem, TOKEN_NAMES } from "@namarr/core/formatter";
import type { FormatKind } from "@namarr/db/types";
import * as m from "~/paraglide/messages";
import { pickMsg } from "./i18n";
import { msgGroup } from "./msg-groups";

export const GROUPS = ["name", "num", "title", "qual", "info", "id", "file"] as const;
export type Group = (typeof GROUPS)[number];

const MEMBERS: Record<Group, string[]> = {
  name: ["n", "y", "albumartist", "album", "artist"],
  num: ["s", "s00", "e", "e00", "s00e00", "sxe", "absolute", "abs", "d", "part", "disc", "discs", "track"],
  title: ["t", "title", "edition"],
  qual: ["vf", "vc", "hdr", "ac", "af", "source", "lang", "group"],
  info: ["collection", "genre", "genres", "director", "rating", "certification", "network"],
  id: ["tvdb", "tmdb", "imdb", "id", "provider", "mbid"],
  file: ["orig", "ext", "kind"],
};
const GROUP_OF = new Map(GROUPS.flatMap((g) => MEMBERS[g].map((t) => [t, g] as const)));
export const groupOf = (token: string): Group | undefined => GROUP_OF.get(token);

/** Spelled out, so the styles are built. */
export const GROUP_TEXT: Record<Group, string> = {
  name: "text-tok-name",
  num: "text-tok-num",
  title: "text-tok-title",
  qual: "text-tok-qual",
  info: "text-tok-info",
  id: "text-tok-id",
  file: "text-tok-file",
};
/** The marked place: tint and a line below, so colour is not the only sign. */
export const GROUP_HOT: Record<Group, string> = {
  name: "bg-tok-name/15 shadow-[inset_0_-2px_0] shadow-tok-name",
  num: "bg-tok-num/15 shadow-[inset_0_-2px_0] shadow-tok-num",
  title: "bg-tok-title/15 shadow-[inset_0_-2px_0] shadow-tok-title",
  qual: "bg-tok-qual/15 shadow-[inset_0_-2px_0] shadow-tok-qual",
  info: "bg-tok-info/15 shadow-[inset_0_-2px_0] shadow-tok-info",
  id: "bg-tok-id/15 shadow-[inset_0_-2px_0] shadow-tok-id",
  file: "bg-tok-file/15 shadow-[inset_0_-2px_0] shadow-tok-file",
};

export const tokenClass = (token: string | undefined, hot: string) => {
  const group = token ? groupOf(token) : undefined;
  return group ? `${GROUP_TEXT[group]} ${token === hot ? GROUP_HOT[group] : ""}` : "text-ink";
};

export const tokenLabel = (token: string): string => pickMsg(msgGroup.template_tokens, token) ?? token;

/** The blocks shown right away, and those behind "n more". */
export const PALETTE: Record<FormatKind, { first: string[]; more: string[] }> = {
  series: {
    first: ["n", "y", "s", "s00", "s00e00", "sxe", "t", "vf", "vc", "hdr", "ac", "source", "lang", "group", "tvdb", "imdb"],
    more: [
      "e",
      "e00",
      "absolute",
      "abs",
      "part",
      "d",
      "edition",
      "af",
      "genre",
      "genres",
      "network",
      "rating",
      "certification",
      "tmdb",
      "id",
      "provider",
      "orig",
      "ext",
      "kind",
    ],
  },
  movie: {
    first: ["n", "y", "part", "edition", "vf", "vc", "hdr", "ac", "source", "lang", "group", "tmdb", "imdb"],
    more: ["af", "collection", "genre", "genres", "director", "rating", "certification", "tvdb", "id", "provider", "orig", "ext", "kind"],
  },
  album: {
    first: ["albumartist", "album", "y", "disc", "track", "title"],
    more: ["artist", "discs", "edition", "mbid", "id", "provider", "orig", "ext", "kind"],
  },
};

/** Tokens this kind never has a value for: not offered while typing. */
const NOT_FOR: Record<FormatKind, string[]> = {
  // A film's title is its name, {n}: {t} is an episode's, {title} a track's
  movie: ["network", "t", "title"],
  series: ["collection", "director", "title"],
  album: ["collection", "genre", "genres", "director", "certification", "network"],
};

/** The token this kind means where somebody reaches for one that is not its own. */
const MEANT: Record<FormatKind, Partial<Record<string, string>>> = {
  movie: { t: "n", title: "n" },
  series: { title: "t" },
  album: {},
};

/** Tokens for what is typed after `{`: the code itself first, then codes that begin with it, then plain names. */
export function suggestions(kind: FormatKind, query: string): string[] {
  const q = query.trim().toLowerCase();
  // "title" and "Titel" are what a film's name is looked for with
  const forName = kind === "movie" && q !== "" && ("title".startsWith(q) || "titel".startsWith(q));
  const rank = (t: string) =>
    t === "n" && forName ? -1 : t === q ? 0 : t.startsWith(q) ? 1 : q && tokenLabel(t).toLowerCase().includes(q) ? 2 : 3;
  return TOKEN_NAMES.filter((t) => !NOT_FOR[kind].includes(t) && rank(t) < 3)
    .sort((a, b) => rank(a) - rank(b))
    .slice(0, 8);
}

/** A mistake of the format in plain words. */
export function problemText(problem: Problem, kind: FormatKind): string {
  const name = problem.value ?? "";
  switch (problem.code) {
    case "missingClose":
      return m.mistake_missingClose();
    case "unexpectedClose":
      return m.mistake_unexpectedClose();
    case "endWithoutBlock":
      return m.mistake_endWithoutBlock();
    case "unclosedBlock":
      return m.mistake_unclosedBlock({ name });
    case "unknownFilter":
      return m.mistake_unknownFilter({ name });
    case "unknownToken": {
      const meant = problem.suggestion && (MEANT[kind][problem.suggestion] ?? problem.suggestion);
      return [m.mistake_unknownToken({ name }), meant && m.mistake_didYouMean({ name: meant })].filter(Boolean).join(" ");
    }
    default:
      return m.mistake_invalid({ name });
  }
}

/**
 * Somebody is still typing this: the caret stands in the braces, or right behind a `{` that is not closed yet.
 */
export function beingTyped(problem: Problem, template: string, caret: number | null): boolean {
  if (caret === null) return false;
  if (problem.code === "missingClose") return caret > problem.start && !/[{}]/.test(template.slice(problem.start + 1, caret));
  if (problem.code === "unclosedBlock") return caret > problem.start && caret <= problem.end;
  return caret > problem.start && caret < problem.end;
}
