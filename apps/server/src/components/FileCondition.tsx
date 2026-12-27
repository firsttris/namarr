import type { getTitleDetailFn } from "~/functions/collection.functions";
import { localeOf } from "~/lib/i18n";
import { lacks, languageName } from "~/lib/library-health";
import * as m from "~/paraglide/messages";

type File = NonNullable<Awaited<ReturnType<typeof getTitleDetailFn>>["detail"]>["files"][number];

const minutes = (seconds: number) => Math.round(seconds / 60);
const audioOf = (f: File) => [...new Set(f.media?.audio.map((a) => a.language ?? "und"))];

/** Damaged, too short or without the language: worth looking for another version. */
export const needsBetter = (f: File, language: string, expected?: number) =>
  Boolean(f.media && (f.media.problem || expected || (f.media.audio.length > 0 && lacks(audioOf(f), language))));

/** What is wrong with a file, and which languages it has. `expected`: the seconds it should run, when it is too short. */
export function FileCondition({ file, expected }: { file: File; expected?: number }) {
  const { media } = file;
  if (!media) return null;
  const locale = localeOf();
  const names = (codes: string[]) => codes.map((c) => (c === "und" ? m.library_noLanguage() : languageName(c, locale))).join(", ");
  const subtitles = [...new Set([...media.subtitles.filter((s) => !s.forced).map((s) => s.language ?? "und"), ...(file.sidecars ?? [])])];
  const problem =
    media.problem === "unreadable"
      ? m.library_problemUnreadable()
      : media.problem === "truncated"
        ? m.library_problemTruncated()
        : expected && media.duration
          ? m.library_problemShort({ actual: minutes(media.duration), expected: minutes(expected) })
          : undefined;
  return (
    <div className="flex flex-col gap-0.5 text-xs text-muted">
      {problem && <span className="font-medium text-danger">{problem}</span>}
      {media.audio.length > 0 && (
        <span>
          {m.library_tracksAudio()}: {names(audioOf(file))} · {m.library_tracksSubs()}:{" "}
          {subtitles.length ? names(subtitles) : m.library_noSubtitles()}
        </span>
      )}
    </div>
  );
}
