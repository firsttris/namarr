import * as m from "~/paraglide/messages";
import type { EpisodeChanges } from "~/server/library.server";
import type { TitleCheckOutcome } from "~/server/title-check.server";

const parts = (counts: [number, (inputs: { n: number }) => string][]) => counts.filter(([n]) => n > 0).map(([n, text]) => text({ n }));

/** "2 neue Folgen, 1 Titel geändert" */
export const episodeOutcomeText = (c: EpisodeChanges): string =>
  parts([
    [c.added, m.library_episodesNew],
    [c.removed, m.library_episodesGone],
    [c.titled, m.library_episodesTitled],
    [c.dated, m.library_episodesDated],
  ]).join(", ") || m.library_noChanges();

/** "3 neue Dateien, 1 fehlt", with a sentence for what could not be settled. */
export function titleCheckText(o: TitleCheckOutcome): string {
  const counted = parts([
    [o.added, m.library_filesNew],
    [o.renamed, m.library_filesRenamed],
    [o.removed, m.library_filesMissing],
    [o.changed, m.library_filesChanged],
    [o.elsewhere, m.library_filesElsewhere],
    [o.unrecognized, m.library_filesUnrecognized],
  ]).join(", ");
  const notes = [
    ...(o.noSource ? [m.library_filesNoSource()] : []),
    ...(o.unreachable ? [m.library_filesUnreachable({ n: o.unreachable })] : []),
  ];
  return [counted || (notes.length ? "" : m.library_noChanges()), ...notes].filter(Boolean).join(". ");
}
