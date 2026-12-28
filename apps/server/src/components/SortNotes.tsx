/** What to know about a film before deciding, the same in the list, one by one and in the overview. */
import { isClear } from "~/lib/sortout";
import * as m from "~/paraglide/messages";
import type { SortItem } from "~/server/sortout.server";

export function SortNotes({ item }: { item: SortItem }) {
  return (
    <>
      {item.unsure && <span className="text-xs text-accent">{m.sort_unsure()}</span>}
      {item.undated && <span className="text-xs text-accent">{m.sort_undated()}</span>}
      {item.opinion === "differ" && <span className="text-xs text-info">{m.sort_differ()}</span>}
      {item.download && <span className="text-xs text-info">{m.sort_download()}</span>}
      {item.choice === "later" && <span className="text-xs text-info">{m.sort_putOff()}</span>}
      {item.reasons.length > 0 && !item.unsure && !item.undated && !isClear(item.reasons, item) && (
        <span className="text-xs text-dim">{m.sort_hint()}</span>
      )}
    </>
  );
}
