import type { JobItem } from "@namarr/db/types";
import { useState } from "react";
import { num } from "~/lib/format";
import { companionName } from "~/lib/rename-view";
import * as m from "~/paraglide/messages";
import { Button } from "../ui";

/** A few rows; a folder of scans can hold hundreds. */
const SHOWN = 5;

/** The end of a group's list: the files of the album itself, or the theme song of a film or series. */
export function AlbumFiles({ items, cover, rowIndex }: { items: JobItem[]; cover: boolean; rowIndex: number }) {
  const [all, setAll] = useState(false);
  const files = items.flatMap((item) => item.companions.filter((c) => c.album).map((c) => ({ item, c })));
  const shown = all ? files : files.slice(0, SHOWN);
  const line = (key: string, from: string, to: string, note: string) => (
    <li key={key} className="flex flex-wrap items-center gap-x-3 gap-y-0.5 border-t border-row py-2 pr-4 pl-14 font-mono text-[13px]">
      <span className="min-w-0 flex-[1_1_15rem] text-muted [overflow-wrap:anywhere]">{from}</span>
      <span aria-hidden="true" className="flex-none text-faint">
        →
      </span>
      <span className="min-w-0 flex-[1_1_15rem] text-strong [overflow-wrap:anywhere]">
        {to} <span className="font-sans text-muted">{note}</span>
      </span>
    </li>
  );
  return (
    <div role="row" aria-rowindex={rowIndex} className="rounded-b-xl border-x border-b border-line bg-panel">
      <div role="gridcell">
        <ul className="m-0 list-none p-0">
          {cover && line("cover", m.rename_coverNone(), "cover.jpg", m.rename_coverWill())}
          {shown.map(({ item, c }) => line(c.from, companionName(item, c), companionName(item, c), m.rename_along()))}
        </ul>
        {files.length > shown.length && (
          <div className="border-t border-row py-2 pr-4 pl-14">
            <Button size="sm" onClick={() => setAll(true)}>
              {m.rename_moreFiles({ n: num(files.length - shown.length) })}
            </Button>
          </div>
        )}
      </div>
    </div>
  );
}
