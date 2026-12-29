/** The old and the new name, coloured by the tokens that read and write them. */
import type { Explanation, NameMark } from "@namarr/core/formatter/explain";
import { Fragment } from "react";
import { tokenClass } from "~/lib/format-tokens";
import { cx } from "../ui";

export type HotProps = { hot: string; onHot: (token: string) => void };

/** Which tokens read a field of the name: the one of the format counts, else the first. */
const READS: Record<NameMark["field"], string[]> = {
  title: ["n", "title"],
  year: ["y"],
  season: ["s00e00", "sxe", "s00", "s"],
  episode: ["s00e00", "sxe", "e00", "e"],
  absolute: ["absolute", "abs"],
  date: ["d"],
  resolution: ["vf"],
  source: ["source"],
  videoCodec: ["vc"],
  audioCodec: ["ac"],
  audioChannels: ["af"],
  hdr: ["hdr"],
  languages: ["lang"],
  edition: ["edition"],
  group: ["group"],
  part: ["part"],
  ids: ["tvdb", "tmdb", "imdb"],
  track: ["track"],
};

/** Hover, focus or tap marks the token everywhere. */
export const pointer = (token: string | undefined, onHot: HotProps["onHot"]) =>
  token ? { onMouseEnter: () => onHot(token), onMouseLeave: () => onHot(""), onClick: () => onHot(token) } : {};

export function OldName({ explanation, hot, onHot }: { explanation: Explanation } & HotProps) {
  const { fileName, marks, rows } = explanation;
  const used = new Set(rows.flatMap((r) => (r.type === "token" ? [r.name] : [])));
  const found = marks
    .map((mark) => ({ ...mark, token: READS[mark.field].find((t) => used.has(t)) ?? READS[mark.field][0]! }))
    // Where two read the same words, the one the format uses
    .sort((a, b) => a.start - b.start || Number(used.has(b.token)) - Number(used.has(a.token)));
  const parts: { text: string; token?: string; also?: boolean }[] = [];
  let at = 0;
  for (const { start, end, token } of found) {
    if (start < at) continue;
    if (start > at) parts.push({ text: fileName.slice(at, start) });
    parts.push({ text: fileName.slice(start, end), token, also: found.some((f) => f.start === start && f.token === hot) });
    at = end;
  }
  if (at < fileName.length) parts.push({ text: fileName.slice(at) });
  return (
    <>
      {parts.map((part, i) => (
        <span
          key={i}
          className={cx("rounded-sm", part.token ? tokenClass(part.token, part.also ? part.token : hot) : "text-muted")}
          {...pointer(part.token, onHot)}
        >
          {part.text}
        </span>
      ))}
    </>
  );
}

/** A path may break after each "/". */
export function NewName({ explanation, hot, onHot }: { explanation: Explanation } & HotProps) {
  return (
    <>
      {explanation.pieces.map((piece, i) => (
        <span key={i} className={cx("rounded-sm", tokenClass(piece.token, hot))} {...pointer(piece.token, onHot)}>
          {piece.text.split("/").map((part, j, all) => (
            <Fragment key={j}>
              {part}
              {j < all.length - 1 && (
                <>
                  /<wbr />
                </>
              )}
            </Fragment>
          ))}
        </span>
      ))}
    </>
  );
}
