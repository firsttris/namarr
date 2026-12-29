import { formatPath, TemplateError, tokensOf, traceValues } from "@namarr/core/formatter";
import type { MatchResult } from "@namarr/core/matcher";
import type { Parsed } from "@namarr/core/types";
import type { NameFormat } from "@namarr/db/types";
import { useMemo, useState } from "react";
import { tokenLabel } from "~/lib/format-tokens";
import { useLocalize } from "~/lib/i18n";
import * as m from "~/paraglide/messages";
import { FormatField } from "./format/FormatField";
import { useFormatField } from "./format/useFormatField";
import { Button, cx, Select } from "./ui";

export type Sample = { parsed: Parsed; match?: MatchResult | null; original: string };

type Props = {
  kind: "movie" | "episode" | "track";
  value: string;
  onChange: (template: string) => void;
  sample?: Sample;
  /** A picker for the formats of this kind; picking one replaces the template. */
  formats?: { list: NameFormat[]; selected?: string; onSelect: (format: NameFormat) => void; onSaveAs?: () => void };
  title?: string;
};

/** The tokens with a button of their own; typing `{` offers all of them. */
const CHIPS = {
  movie: ["n", "y", "vf", "lang", "edition", "collection", "genre", "director"],
  episode: ["n", "y", "t", "s00e00", "vf", "lang", "edition", "genre", "network"],
  track: ["n", "y", "t", "s00e00", "vf", "lang", "edition"],
};
/** In front of any movie format: the films of a series share a folder, the others stay as they are. */
export const COLLECTION_FOLDER = "{?collection}{collection}/{/}";

const inputOf = ({ parsed, match, original }: Sample) => ({
  parsed,
  match: match?.best,
  episodes: match?.episodes,
  track: match?.track,
  original,
});

/** The path the template gives the sample; throws a TemplateError when it is broken. */
export const renderSample = (template: string, sample: Sample) => formatPath(template, inputOf(sample));

/** Template field with token chips, `{` autocompletion and a live example at the selected file. */
export function TemplateEditor({ kind, value, onChange, sample, formats, title }: Props) {
  const localize = useLocalize();
  const field = useFormatField(kind === "movie" ? "movie" : kind === "track" ? "album" : "series", value, onChange);
  const [hot, setHot] = useState("");
  const chosen = formats?.list.find((f) => f.id === formats.selected);
  // Edited here: no longer the chosen format, until it is saved as one.
  const changed = Boolean(formats) && chosen?.template !== value;
  const values = useMemo(() => sample && traceValues(inputOf(sample)).values, [sample]);

  // While a token is being typed the example stays what it was
  const shownTemplate = field.error ? value : (field.lastValid ?? value);
  const example = useMemo(() => {
    if (!sample) return { text: m.template_pickFile(), error: false };
    try {
      return { text: renderSample(shownTemplate, sample), error: false };
    } catch (e) {
      return { text: localize(e instanceof TemplateError ? e.message : String(e)), error: true };
    }
  }, [shownTemplate, sample, localize]);

  return (
    <section aria-labelledby="fmt-h" className="flex flex-col gap-3 rounded-[14px] border border-line bg-panel p-4">
      <div className="flex items-center gap-2">
        <h2 id="fmt-h" className="m-0 flex-grow text-[15px] font-semibold">
          {title ?? m.template_format()}{" "}
          <span className="text-xs font-normal text-muted">
            {kind === "episode" ? m.common_series() : kind === "track" ? m.common_albums() : m.common_movies()}
          </span>
        </h2>
        {formats && (
          <Select
            aria-label={m.template_preset()}
            value={changed ? "" : (chosen?.id ?? "")}
            onChange={(e) => {
              const f = formats.list.find((x) => x.id === e.target.value);
              if (f) formats.onSelect(f);
            }}
            className="h-8 max-w-48 text-xs"
          >
            {changed && <option value="">{m.template_custom()}</option>}
            {formats.list.map((f) => (
              <option key={f.id} value={f.id}>
                {f.name}
              </option>
            ))}
          </Select>
        )}
      </div>
      <FormatField field={field} id="tpl" hot={hot} onHot={setHot} values={values} />
      <div className="flex flex-wrap gap-1.5">
        {CHIPS[kind].map((t) => (
          <button
            key={t}
            type="button"
            onClick={() => field.insert(t)}
            className="min-h-6 cursor-pointer rounded-md border-0 bg-chip px-[7px] py-[3px] font-mono text-[11px] text-chip-ink hover:bg-hover hover:text-strong pointer-coarse:min-h-11 pointer-coarse:px-3"
          >
            {`{${t}}`} {tokenLabel(t)}
          </button>
        ))}
      </div>
      {kind === "movie" && !tokensOf(value).has("collection") && (
        <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
          <Button size="sm" onClick={() => field.insertAtStart(COLLECTION_FOLDER)}>
            {m.template_collectionFolder()}
          </Button>
          <code className="font-mono text-[11px]">{COLLECTION_FOLDER}</code>
        </div>
      )}
      {/* No live region: it would read the example out at every key press */}
      <div className="flex flex-col gap-1 rounded-lg bg-panel-2 px-3 py-2.5">
        <div className="text-[11px] text-muted">{m.template_example()}</div>
        <div className={cx("font-mono text-xs leading-normal [overflow-wrap:anywhere]", example.error && "text-danger")}>
          {example.error ? example.text : breakAtSlashes(example.text)}
        </div>
      </div>
      {changed && formats?.onSaveAs && !example.error && (
        <div>
          <Button size="sm" onClick={formats.onSaveAs}>
            {m.template_saveAsFormat()}
          </Button>
        </div>
      )}
    </section>
  );
}

/** A path may break after each "/" (and at spaces), not in the middle of a name. */
function breakAtSlashes(text: string) {
  return text.split("/").map((part, i, all) => (
    <span key={i}>
      {part}
      {i < all.length - 1 && (
        <>
          /<wbr />
        </>
      )}
    </span>
  ));
}
