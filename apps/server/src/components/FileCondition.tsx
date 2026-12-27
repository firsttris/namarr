import { cx } from "~/components/ui";
import type { getTitleDetailFn } from "~/functions/collection.functions";
import { localeOf } from "~/lib/i18n";
import { type HealthFilter, lacks, languageName } from "~/lib/library-health";
import * as m from "~/paraglide/messages";

type File = NonNullable<Awaited<ReturnType<typeof getTitleDetailFn>>["detail"]>["files"][number];

const minutes = (seconds: number) => Math.round(seconds / 60);
const audioOf = (f: File) => [...new Set(f.media?.audio.map((a) => a.language ?? "und"))];

/** Damaged, too short or without the language: worth looking for another version. */
export const needsBetter = (f: File, language: string, expected?: number) =>
  Boolean(f.media && (f.media.problem || expected || (f.media.audio.length > 0 && lacks(audioOf(f), language))));

/** What is wrong with a file, and which languages it has; amber where the title's language or what was filtered for is missing. `expected`: the seconds it should run, when it is too short. */
export function FileCondition(props: { file: File; expected?: number; language: string; filter?: HealthFilter }) {
  const { file, expected, language, filter } = props;
  const { media } = file;
  if (!media) return null;
  const locale = localeOf();
  const names = (codes: string[]) => codes.map((c) => (c === "und" ? m.library_noLanguage() : languageName(c, locale))).join(", ");
  const subtitles = [...new Set([...media.subtitles.filter((s) => !s.forced).map((s) => s.language ?? "und"), ...(file.sidecars ?? [])])];
  const audio = audioOf(file);
  const noAudio = lacks(audio, language) || (filter === "untagged" && audio.includes("und"));
  const noSubtitles = filter === "subtitles" && lacks(subtitles, language);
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
          <span className={cx(noAudio && "font-medium text-accent")}>
            {m.library_tracksAudio()}: {names(audio)}
            {lacks(audio, language) && ` (${m.library_healthAudio({ language: languageName(language, locale) })})`}
          </span>{" "}
          ·{" "}
          <span className={cx(noSubtitles && "font-medium text-accent")}>
            {m.library_tracksSubs()}: {subtitles.length ? names(subtitles) : m.library_noSubtitles()}
          </span>
        </span>
      )}
    </div>
  );
}
