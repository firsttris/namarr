import { TOKEN_NAMES } from "@namarr/core/formatter";
import type { ConditionRow, Explanation, TokenRow, ValueSource } from "@namarr/core/formatter/explain";
import { GROUP_HOT, GROUP_TEXT, groupOf, tokenLabel } from "~/lib/format-tokens";
import { pickMsg } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import * as m from "~/paraglide/messages";
import { cx, Panel } from "../ui";
import type { HotProps } from "./Coloured";

const sourceName = (provider: string | undefined) => {
  if (provider === "musicbrainz") return "MusicBrainz";
  return provider ? (pickMsg(msgGroup.providers, provider) ?? provider) : "";
};

function said(source: ValueSource, foundBy: string | undefined): string {
  const { from, quote } = source;
  if (from === "name") return quote ? m.why_name({ quote }) : m.why_nameOnly();
  if (from === "folder") return quote ? m.why_folder({ quote }) : m.why_folderOnly();
  if (from === "media") return m.why_media();
  if (from === "read") return m.why_read();
  if (from === "file") return m.why_file();
  if (from === "fallback") return m.why_fallback();
  const name = sourceName(source.provider);
  return foundBy ? m.why_sourceFound({ source: name, quote: foundBy }) : m.why_source({ source: name });
}

type Shown = { key: string; code: string; token: string; label: string; value: string; faded: boolean; missing: boolean; why: string };

function tokenEntry(row: TokenRow, code: string, unloaded: string[]): Shown {
  const known = (TOKEN_NAMES as readonly string[]).includes(row.name);
  const filters = row.filters.map((f) => pickMsg(msgGroup.why_filters, f)).filter(Boolean);
  const gone = !row.value;
  const waiting = gone && unloaded.includes(row.name);
  const why = !known
    ? m.why_unknown()
    : waiting
      ? m.why_unloaded()
      : !row.source
        ? m.why_missing()
        : [
            said(row.source, row.foundBy),
            row.changed === "characters" ? m.why_characters() : row.changed === "shortened" ? m.why_shortened() : "",
          ]
            .filter(Boolean)
            .join(". ");
  return {
    key: code,
    code,
    token: row.name,
    label: [known ? tokenLabel(row.name) : row.name, ...filters].join(", "),
    value: waiting ? m.formats_unloaded() : gone ? m.formats_missing() : row.value,
    faded: false,
    missing: gone,
    why,
  };
}

function conditionEntry(row: ConditionRow): Shown {
  const name = tokenLabel(row.name);
  const code = `{${row.negate ? "!" : "?"}${row.name}} … {/}`;
  return {
    key: code,
    code,
    token: row.name,
    label: m.why_condition(),
    value: row.used ? m.why_used() : m.why_unused(),
    faded: !row.used,
    missing: false,
    why: row.negate ? m.why_onlyIfNot({ name }) : m.why_onlyIf({ name }),
  };
}

/** One row for every token and condition that counts for the file. */
export function Why({
  explanation,
  template,
  unloaded,
  hot,
  onHot,
}: {
  explanation: Explanation;
  template: string;
  unloaded: string[];
} & HotProps) {
  const rows = explanation.rows.map((row) =>
    row.type === "if" ? conditionEntry(row) : tokenEntry(row, template.slice(row.start, row.end), unloaded),
  );
  const unique = [...new Map(rows.map((r) => [r.key, r])).values()];
  return (
    <Panel aria-labelledby="why-h" className="overflow-hidden">
      <h2 id="why-h" className="m-0 px-4 pt-3.5 pb-2.5 text-base font-semibold sm:px-5">
        {m.formats_why()}
      </h2>
      {unique.length === 0 && <p className="m-0 px-4 pb-4 text-[13px] text-muted sm:px-5">{m.formats_whyEmpty()}</p>}
      <ul className="m-0 list-none p-0">
        {unique.map((row) => {
          const group = groupOf(row.token);
          return (
            <li key={row.key} className="border-t border-row">
              {/* A button, so the keyboard and a tap can mark its place too */}
              <button
                type="button"
                onMouseEnter={() => onHot(row.token)}
                onMouseLeave={() => onHot("")}
                onFocus={() => onHot(row.token)}
                onBlur={() => onHot("")}
                onClick={() => onHot(row.token)}
                className={cx(
                  "flex w-full cursor-default flex-wrap items-baseline gap-x-4 gap-y-1 border-0 px-4 py-2 text-left text-[13px] sm:px-5",
                  hot === row.token ? "bg-hover" : "bg-transparent",
                )}
              >
                <code
                  className={cx(
                    "w-[118px] flex-none rounded-sm font-mono [overflow-wrap:anywhere]",
                    group ? GROUP_TEXT[group] : "text-muted",
                    group && hot === row.token && GROUP_HOT[group],
                  )}
                >
                  {row.code}
                </code>
                <span className="w-[118px] flex-none text-soft">{row.label}</span>
                <span
                  className={cx(
                    "min-w-0 flex-[1_1_10rem] font-medium [overflow-wrap:anywhere]",
                    row.missing ? "text-danger" : row.faded ? "text-muted" : "text-strong",
                  )}
                >
                  {row.value}
                </span>
                <span className="min-w-0 flex-[1_1_13rem] text-muted [overflow-wrap:anywhere]">{row.why}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </Panel>
  );
}
