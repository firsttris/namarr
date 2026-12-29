import type { Action, ConflictPolicy } from "@namarr/core/fileops";
import { type ReactNode, useState } from "react";
import { num } from "~/lib/format";
import { pickMsg } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import * as m from "~/paraglide/messages";
import { cx, Select } from "../ui";

type Props = {
  action: Action;
  onAction: (a: Action) => void;
  conflict: ConflictPolicy;
  onConflict: (c: ConflictPolicy) => void;
  target: string;
  /** Value and label; "": next to the source. */
  targets: { value: string; label: string; disabled?: boolean }[];
  onTarget: (t: string) => void;
  /** Music: what a run does to the files besides moving them. */
  music?: {
    tags: boolean;
    cover: boolean;
    /** How many songs the button runs. */
    songs: number;
    onTags: (on: boolean) => void;
    onCover: (on: boolean) => void;
  };
  /** What waits, what is being computed, what is missing. */
  notes?: ReactNode;
  children: ReactNode;
};

/** The bar that stays at the bottom: what happens to the files, where to, and the button that does it. */
export function Bar({ action, onAction, conflict, onConflict, target, targets, onTarget, music, notes, children }: Props) {
  // A phone has no room for three selects above the list: they are behind one line
  const [open, setOpen] = useState(false);
  const chosen = targets.find((t) => t.value === target);
  // What a run does inside the files is said even while the choices are folded away
  const inFiles = [music?.tags && m.rename_summaryTags(), music?.cover && m.rename_summaryCover()];
  const summary = [...inFiles, msgGroup.actions[action](), chosen?.label, msgGroup.conflictPolicies[conflict]()]
    .filter(Boolean)
    .join(" · ");
  return (
    <div className="sticky bottom-4 z-20 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border border-line bg-panel px-4 py-3 shadow-[0_10px_30px_var(--color-shadow)] max-sm:px-3 max-sm:py-2 phone:bottom-[calc(64px+env(safe-area-inset-bottom))]">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-h-11 w-full min-w-0 cursor-pointer items-center gap-2 border-0 bg-transparent p-0 text-left text-[13px] text-soft sm:hidden"
      >
        <span className="min-w-0 flex-1 truncate">{summary}</span>
        <span aria-hidden="true">{open ? "▾" : "▴"}</span>
      </button>
      {music && (
        <div className={cx("flex w-full flex-wrap items-center gap-x-5", !open && "max-sm:hidden")}>
          <label className="flex min-h-9 items-center gap-2 text-[13px] text-soft">
            <input type="checkbox" checked={music.tags} onChange={(e) => music.onTags(e.target.checked)} />
            {m.rename_writeTags({ n: num(music.songs), count: music.songs })}
          </label>
          <label className="flex min-h-9 items-center gap-2 text-[13px] text-soft">
            <input type="checkbox" checked={music.cover} onChange={(e) => music.onCover(e.target.checked)} />
            {m.rename_loadCover()}
          </label>
        </div>
      )}
      <div className={cx("flex min-w-0 flex-[1_1_26rem] flex-wrap items-center gap-2", !open && "max-sm:hidden")}>
        <Select aria-label={m.common_action()} className="h-11" value={action} onChange={(e) => onAction(e.target.value as Action)}>
          {Object.entries(msgGroup.actions).map(([k, v]) => (
            <option key={k} value={k}>
              {v()}
            </option>
          ))}
        </Select>
        <Select
          aria-label={m.common_target()}
          className="h-11 max-w-full flex-[0_1_18rem]"
          value={target}
          title={chosen?.label}
          onChange={(e) => onTarget(e.target.value)}
        >
          {targets.map((t) => (
            <option key={t.value} value={t.value} disabled={t.disabled}>
              {t.label}
            </option>
          ))}
        </Select>
        <Select
          aria-label={m.common_conflicts()}
          className="h-11"
          value={conflict}
          onChange={(e) => onConflict(e.target.value as ConflictPolicy)}
        >
          {Object.keys(msgGroup.conflictPolicies).map((k) => (
            <option key={k} value={k}>
              {m.rename_whenThere({ what: pickMsg(msgGroup.conflictPolicies, k)! })}
            </option>
          ))}
        </Select>
      </div>
      {children}
      {notes && <div className="order-last flex basis-full flex-col gap-1 text-[13px] empty:hidden">{notes}</div>}
    </div>
  );
}
