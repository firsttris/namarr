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

export const leftOutText = (counts: [LeftOut, number][], locale: string) =>
  new Intl.ListFormat(locale).format(counts.map(([why, n]) => WHY[why]({ n })));
