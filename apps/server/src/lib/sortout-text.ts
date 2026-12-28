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
        ];
      case "givenUp":
        return [m.sort_givenUp({ date: date.format(r.date) })];
      case "language":
        return [m.sort_language({ languages: r.audio.map((l) => languageName(l, locale)).join(", ") })];
      case "never":
        return [m.sort_never({ date: date.format(r.since) })];
      case "long":
        return [(r.once ? m.sort_seenOnce : m.gone_lastSeen)({ date: date.format(r.date) })];
      case "quality":
        return [m.sort_quality({ resolution: r.resolution })];
    }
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

  /** Why, then what else is worth knowing, then the size. */
  const line = (i: SortItem, data: SortOverview) => {
    const parts = i.reasons.flatMap(one);
    if (i.kind === "movie") {
      if (!i.reasons.some((r) => r.kind === "rating") && data.ratings.enabled)
        parts.push(i.rating === undefined || i.votes! < data.settings.minVotes ? m.sort_ratingUnknown() : rating(i.rating, i.votes!));
      if (i.plays) parts.push(m.sort_plays({ n: i.plays }));
      if (i.addedUnknown) parts.push(m.sort_addedUnknown());
      if (i.part) parts.push(m.sort_part(i.part));
    } else parts.push(m.library_fileCount({ n: i.files }));
    parts.push(sizeText(i.size));
    return parts.join(" · ");
  };

  return { one, rating, watch, line };
}
