import type { TagDiff as Diff, Field, TagValues } from "@namarr/core/tags";
import type { JobItem } from "@namarr/db/types";
import { useQuery } from "@tanstack/react-query";
import { getTagPreview } from "~/functions/rename.functions";
import { useLocalize } from "~/lib/i18n";
import * as m from "~/paraglide/messages";
import { ErrorNote } from "../ui";

const ROWS = [
  ["title", m.tags_title],
  ["artist", m.tags_artist],
  ["album", m.tags_album],
  ["albumArtist", m.tags_albumArtist],
  ["track", m.tags_number],
  ["disc", m.tags_disc],
  ["date", m.tags_year],
] as const;
const IDS: Field[] = ["recordingId", "releaseTrackId", "releaseId", "releaseGroupId", "artistIds", "albumArtistIds"];
/** A number and its total are one row. */
const TOTAL = { track: "trackTotal", disc: "discTotal" } as const;

type Row = { key: string; label: string; from: string; to: string };

function rowsOf(diff: Diff[], current: TagValues): Row[] {
  const by = new Map(diff.map((d) => [d.field, d]));
  const show = (value: unknown) => (Array.isArray(value) ? value.join(", ") : value === null || value === undefined ? "" : String(value));
  const rows: Row[] = ROWS.flatMap(([field, label]) => {
    const total = field === "track" || field === "disc" ? by.get(TOTAL[field]) : undefined;
    const own = by.get(field);
    if (!own && !total) return [];
    const side = (which: "from" | "to") => {
      // What does not change of a number and its total is as the file has it
      const at = (d: Diff | undefined, f: Field) => (d ? d[which] : current[f]);
      const [n, of] = field === "track" || field === "disc" ? [at(own, field), at(total, TOTAL[field])] : [own?.[which], undefined];
      return n && of ? m.tags_numberOf({ n: show(n), total: show(of) }) : show(n ?? of);
    };
    return [{ key: field, label: label(), from: side("from"), to: side("to") }];
  });
  const ids = IDS.flatMap((field) => by.get(field) ?? []);
  if (ids.length)
    rows.push({
      key: "ids",
      label: m.tags_ids(),
      from: ids.some((d) => d.from !== null) ? m.tags_idsOther() : "",
      to: m.tags_idsNew(),
    });
  return rows;
}

/** In an opened file: old and new of each tag a run would change. */
export function TagDiff({ item }: { item: JobItem }) {
  const localize = useLocalize();
  const preview = useQuery({
    queryKey: ["tags", item.jobId, item.id, item.targetPath, item.matchJson?.best?.id, item.matchJson?.track],
    queryFn: () => getTagPreview({ data: { jobId: item.jobId, itemId: item.id } }),
    // The file may have changed since the row was last open
    gcTime: 0,
  });
  if (preview.error) return <ErrorNote error={preview.error} />;
  if (!preview.data) return null;
  const { diff, current, problem } = preview.data;
  const rows = rowsOf(diff, current);
  return (
    <section aria-label={m.tags_heading()} className="flex min-w-0 flex-col gap-1.5">
      <h3 className="m-0 text-[13px] font-semibold text-strong">{m.tags_heading()}</h3>
      {problem ? (
        <p className="m-0 text-[13px] text-accent-soft">{localize(problem)}</p>
      ) : rows.length === 0 ? (
        <p className="m-0 text-[13px] text-muted">{m.tags_same()}</p>
      ) : (
        <table className="w-full border-collapse text-left text-[13px]">
          <tbody>
            {rows.map((row) => (
              <tr key={row.key} className="align-top">
                <th scope="row" className="w-[8.5rem] py-0.5 pr-3 text-left font-normal text-muted">
                  {row.label}
                </th>
                <td className="py-0.5 pr-2 font-mono text-muted [overflow-wrap:anywhere]">{row.from || m.tags_empty()}</td>
                <td aria-hidden="true" className="w-4 py-0.5 pr-2 text-faint">
                  →
                </td>
                <td className="py-0.5 font-mono text-strong [overflow-wrap:anywhere]">{row.to || m.tags_empty()}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {!problem && rows.length > 0 && <p className="m-0 text-xs text-muted">{m.tags_kept()}</p>}
    </section>
  );
}
