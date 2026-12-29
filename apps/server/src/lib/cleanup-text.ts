/** How many films of which kind, in words: "2 favourites and 1 film watched recently". */
import type { LeftOut } from "~/lib/cleanup";
import * as m from "~/paraglide/messages";

const WHY: Record<LeftOut, (inputs: { n: number }) => string> = {
  favorite: m.clean_countFavorite,
  recent: m.clean_countRecent,
  unsure: m.clean_countUnsure,
  undated: m.clean_countUndated,
  fresh: m.clean_countFresh,
};

/** A favourite season cannot be ticked, so there is none to count. */
const SEASONS: Record<LeftOut, (inputs: { n: number }) => string> = {
  favorite: m.clean_countFavorite,
  recent: m.clean_seasonCountRecent,
  unsure: m.clean_seasonCountUnsure,
  undated: m.clean_seasonCountUndated,
  fresh: m.clean_seasonCountFresh,
};

export const leftOutText = (counts: [LeftOut, number][], locale: string, seasons = false) =>
  new Intl.ListFormat(locale).format(counts.map(([why, n]) => (seasons ? SEASONS : WHY)[why]({ n })));
