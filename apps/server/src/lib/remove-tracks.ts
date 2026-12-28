import type { TrackPreview } from "~/server/tracks.server";

/** What the dialog for removing tracks makes of the preview. */
export type Preview = TrackPreview;
export type ScanPreview = Extract<TrackPreview, { seen: string }>;
export type RefusedPreview = Extract<TrackPreview, { refused: string }>;
type Track = ScanPreview["tracks"][number];

export type Group = { key: string; files: ScanPreview[] };

/** Files with the same tracks are one decision: all that the dialog says about a track has to be the same. */
const layout = (p: ScanPreview) =>
  JSON.stringify([
    p.tracks.map((t) => [
      ...[t.index, t.type, t.codec, t.profile, t.channels, t.language, t.title, t.default, t.forced],
      ...[t.commentary, t.visualImpaired, t.hearingImpaired, t.descriptions, t.original, t.other],
    ]),
    p.suggested,
    p.noKept,
  ]);

export function groupPreviews(previews: Preview[]): { groups: Group[]; refused: RefusedPreview[] } {
  const groups = new Map<string, Group>();
  const refused: RefusedPreview[] = [];
  for (const p of previews) {
    if ("refused" in p) {
      refused.push(p);
      continue;
    }
    const key = layout(p);
    const group = groups.get(key) ?? { key, files: [] };
    group.files.push(p);
    groups.set(key, group);
  }
  return { groups: [...groups.values()], refused };
}

/** The tracks of a group as its files all have them: a bit rate only where it is the same in every one. */
export const sharedTracks = (files: ScanPreview[]): Track[] =>
  files[0]!.tracks.map((t, i) => (files.every((f) => f.tracks[i]?.bitRate === t.bitRate) ? t : { ...t, bitRate: undefined }));

/** What a file gets smaller, by bit rate and running time; `unknown`: a sound track does not say its bit rate. */
export function freed(file: ScanPreview, remove: number[]): { bytes: number; unknown: boolean } {
  const gone = file.tracks.filter((t) => remove.includes(t.index));
  const bytes = gone.reduce((sum, t) => sum + ((t.bitRate ?? 0) * (file.duration ?? 0)) / 8, 0);
  // Subtitles take next to nothing
  const unknown = gone.some((t) => t.type === "audio" && (!t.bitRate || !file.duration));
  return { bytes: Math.round(bytes), unknown };
}

/** What the files together get smaller; `none`: every one has a second name, so nothing is freed. */
export function freedByAll(files: ScanPreview[], remove: number[]): { bytes: number; unknown: boolean; none: boolean } {
  const own = files.filter((f) => !f.hardlinked);
  const sum = own.reduce(
    (all, f) => {
      const one = freed(f, remove);
      return { bytes: all.bytes + one.bytes, unknown: all.unknown || one.unknown };
    },
    { bytes: 0, unknown: false },
  );
  return { ...sum, none: !own.length };
}

/** Parts no larger than a call takes. */
export const chunks = <T>(list: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(list.length / size) }, (_, i) => list.slice(i * size, (i + 1) * size));

export const keptAudio = (tracks: Track[], remove: number[]) =>
  tracks.filter((t) => t.type === "audio" && !remove.includes(t.index)).length;
