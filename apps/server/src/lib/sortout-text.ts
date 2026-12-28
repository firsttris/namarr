/** The reasons of "Sort out" in words. */
import { localeOf } from "~/lib/i18n";
import { languageName } from "~/lib/library-health";
import type { Reason } from "~/lib/sortout";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";
import type { SortItem, SortOverview } from "~/server/sortout.server";

export const sizeText = (bytes: number) => formatBytes(bytes, localeOf());

export function useReasonText() {
  const locale = localeOf();
  const date = new Intl.DateTimeFormat(locale, { dateStyle: "medium" });
  const number = new Intl.NumberFormat(locale);
  const rating = (rating: number, votes: number) =>
    m.sort_imdb({ rating: rating.toLocaleString(locale, { minimumFractionDigits: 1 }), votes: number.format(votes) });

  const one = (r: Reason): string[] => {
    switch (r.kind) {
      case "rating":
        return [
          rating(r.rating, r.votes),
          ...(r.genre ? [r.usual ? m.sort_usualFor({ genre: r.genre }) : m.sort_weakFor({ genre: r.genre })] : []),
          ...(r.critics ? [m.sort_criticsBoth()] : []),
        ];
      case "critics":
        return [m.sort_criticsWeak()];
      case "givenUp":
        return [m.sort_givenUp({ date: date.format(r.date) })];
      case "language":
        return [m.sort_language({ languages: r.audio.map((l) => languageName(l, locale)).join(", ") })];
      case "never":
        if (r.added === undefined) return [m.sort_neverCounted({ date: date.format(r.since) })];
        return [
          r.since > r.added
            ? m.sort_neverSinceCounted({ added: date.format(r.added), date: date.format(r.since) })
            : m.sort_never({ date: date.format(r.added) }),
        ];
      case "long":
        return [(r.once ? m.sort_seenOnce : m.gone_lastSeen)({ date: date.format(r.date) })];
      case "quality":
        return [m.sort_quality({ resolution: r.resolution })];
    }
  };

  /** "Critics: 23% positive (Jellyfin), Metascore 31 (OMDb)": each value with where it is from. */
  const critics = ({ critics: c }: SortItem) => {
    if (!c) return "";
    const source = {
      omdb: m.sort_criticsVia({ via: "OMDb" }),
      plex: m.sort_criticsVia({ via: "Plex" }),
      jellyfin: "Jellyfin",
      emby: "Emby",
    };
    const values = [
      // Only OMDb and Plex say that it is the share of positive reviews
      ...(c.percent
        ? [
            (c.percent.from === "omdb" || c.percent.from === "plex" ? m.sort_criticsPercent : m.sort_criticsNumber)({
              n: c.percent.value,
              source: source[c.percent.from],
            }),
          ]
        : []),
      ...(c.metascore === undefined ? [] : [m.sort_criticsMetascore({ n: c.metascore })]),
    ];
    return m.sort_criticsLine({ values: values.join(", ") });
  };

  /** Whether a film was seen, as far as anybody knows. */
  const watch = (i: SortItem) =>
    i.watch === "unknown"
      ? m.sort_watchUnknown()
      : i.watch === "never"
        ? m.sort_watchNever()
        : i.watch === "started"
          ? m.sort_watchStarted()
          : m.sort_watchSeen();

  /** How often, where it was seen and more than once. */
  const plays = (i: SortItem) => (i.plays ? (i.starts ? m.sort_starts : m.sort_plays)({ n: i.plays }) : "");

  /** Why, then what else is worth knowing, then the size. */
  const line = (i: SortItem, data: SortOverview) => {
    const parts = i.reasons.flatMap(one);
    if (i.kind === "movie") {
      // Before the file of IMDb was read nothing is said
      if (!i.reasons.some((r) => r.kind === "rating") && data.ratings.enabled && data.ratings.at)
        parts.push(i.rating === undefined ? m.sort_ratingUnknown() : rating(i.rating, i.votes!));
      if (i.critics) parts.push(critics(i));
      if (i.plays) parts.push(plays(i));
      if (i.addedUnknown) parts.push(m.sort_addedUnknown());
      if (i.part) parts.push(m.sort_part(i.part));
    } else parts.push(m.library_fileCount({ n: i.files }));
    parts.push(sizeText(i.size));
    return parts.join(" · ");
  };

  return { one, rating, critics, watch, plays, line };
}
