import { tokensOf, type Values } from "@namarr/core/formatter";
import type { FormatKind } from "@namarr/db/types";
import { useState } from "react";
import { GROUP_HOT, GROUP_TEXT, GROUPS, groupOf, PALETTE, tokenLabel } from "~/lib/format-tokens";
import { pickMsg } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import * as m from "~/paraglide/messages";
import { COLLECTION_FOLDER } from "../TemplateEditor";
import { Button, cx, Panel } from "../ui";
import type { HotProps } from "./Coloured";
import { valueText } from "./FormatField";

type Props = {
  kind: FormatKind;
  template: string;
  values?: Values;
  unloaded?: string[];
  readOnly: boolean;
  onInsert: (token: string) => void;
  onCollection: () => void;
} & HotProps;

/** The tokens by group, each with its value for the file shown; a click puts it at the cursor. */
export function Blocks({ kind, template, values, unloaded, readOnly, onInsert, onCollection, hot, onHot }: Props) {
  const [all, setAll] = useState(false);
  const { first, more } = PALETTE[kind];
  const tokens = all ? [...first, ...more] : first;
  return (
    <Panel aria-labelledby="blocks-h" className="min-w-0 flex-[1_1_16rem] px-2 pt-3.5 pb-2">
      <h2 id="blocks-h" className="m-0 px-3 text-base font-semibold">
        {m.formats_blocks()}
      </h2>
      <p className="m-0 px-3 pt-0.5 pb-1.5 text-[13px] text-muted">{readOnly ? m.formats_blocksLook() : m.formats_blocksClick()}</p>
      {GROUPS.map((group) => {
        const items = tokens.filter((t) => groupOf(t) === group);
        return items.length ? (
          <div key={group} className="pt-2">
            <h3 className={cx("m-0 px-3 pb-0.5 text-xs font-medium", GROUP_TEXT[group])}>{pickMsg(msgGroup.token_groups, group)}</h3>
            {items.map((t) => (
              <button
                key={t}
                type="button"
                // A built-in format: to look at, and to find its token in the name
                aria-disabled={readOnly || undefined}
                title={`{${t}}`}
                onClick={() => {
                  onHot(t);
                  if (!readOnly) onInsert(t);
                }}
                onMouseEnter={() => onHot(t)}
                onMouseLeave={() => onHot("")}
                onFocus={() => onHot(t)}
                onBlur={() => onHot("")}
                className={cx(
                  "flex min-h-9 w-full items-center gap-2.5 rounded-lg border-0 bg-transparent px-3 py-1 text-left text-[13px] text-ink pointer-coarse:min-h-11",
                  readOnly ? "cursor-default" : "cursor-pointer hover:bg-hover",
                  hot === t && GROUP_HOT[group],
                )}
              >
                <span className="flex-grow">{tokenLabel(t)}</span>
                <span className="min-w-0 text-right text-xs text-muted [overflow-wrap:anywhere]">{valueText(t, values, unloaded)}</span>
              </button>
            ))}
          </div>
        ) : null;
      })}
      <div className="flex flex-col gap-2 px-3 pt-2.5 pb-1.5">
        <Button size="lg" aria-expanded={all} onClick={() => setAll(!all)}>
          {all ? m.formats_less() : m.formats_more({ n: more.length })}
        </Button>
        {kind === "movie" && !readOnly && !tokensOf(template).has("collection") && (
          <Button size="lg" onClick={onCollection} className="h-auto min-h-11 py-2 !whitespace-normal" title={COLLECTION_FOLDER}>
            {m.template_collectionFolder()}
          </Button>
        )}
      </div>
    </Panel>
  );
}
