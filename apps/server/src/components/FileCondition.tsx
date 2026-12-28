import { useState } from "react";
import { cx } from "~/components/ui";
import type { getTitleDetailFn } from "~/functions/collection.functions";
import { localeOf } from "~/lib/i18n";
import { isBroken } from "~/lib/library-copies";
import { type Filtered, lacks, languageName } from "~/lib/library-health";
import { audioText, trackNotes, videoDetails } from "~/lib/tracks";
import * as m from "~/paraglide/messages";

type File = NonNullable<Awaited<ReturnType<typeof getTitleDetailFn>>["detail"]>["files"][number];

const minutes = (seconds: number) => Math.round(seconds / 60);
const audioOf = (f: File) => [...new Set(f.media?.audio.map((a) => a.language ?? "und"))];

/** The language a file should be spoken in: the one filtered for, but only where the filter is about the audio. */
export const wantedAudio = (language: string, filtered: Filtered) => (filtered.health === "audio" && filtered.language) || language;

/** Damaged, too short or without the language: worth looking for another version. */
export const needsBetter = (f: File, language: string, expected?: number) =>
  isBroken(f) || Boolean(f.media && (f.media.problem || expected || (f.media.audio.length > 0 && lacks(audioOf(f), language))));

/** So many tracks are listed; with more, the rest is folded away. */
const TRACKS = 4;

/** What is wrong with a file, what is in its video and each audio track, and its subtitle languages; amber where the title's language or what was filtered for is missing. `expected`: the seconds it should run, when it is too short. */
export function FileCondition(props: { file: File; expected?: number; language: string; filtered: Filtered }) {
  const { file, expected, filtered } = props;
  const language = wantedAudio(props.language, filtered);
  const { media } = file;
  const [all, setAll] = useState(false);
  if (!media) return null;
  const locale = localeOf();
  const name = (code: string) => (code === "und" ? m.library_noLanguage() : languageName(code, locale));
  const subtitles = [...new Set([...media.subtitles.filter((s) => !s.forced).map((s) => s.language ?? "und"), ...(file.sidecars ?? [])])];
  // Only for foreign parts: listed, but no help to whoever needs subtitles
  const forced = [...new Set(media.subtitles.filter((s) => s.forced).map((s) => s.language ?? "und"))];
  const listed = [...subtitles.map(name), ...forced.map((code) => m.library_trackForced({ language: name(code) }))];
  const audio = audioOf(file);
  const noAudio = lacks(audio, language) || (filtered.health === "untagged" && audio.includes("und"));
  const noSubtitles = filtered.health === "subtitles" && lacks(subtitles, filtered.language ?? props.language);
  const problem =
    media.problem === "unreadable"
      ? m.library_problemUnreadable()
      : media.problem === "truncated"
        ? m.library_problemTruncated()
        : expected && media.duration
          ? m.library_problemShort({ actual: minutes(media.duration), expected: minutes(expected) })
          : undefined;
  // The wanted language first, so that it is not among the folded away; else as in the file
  const tracks = [...media.audio].sort((a, b) => Number(b.language === language) - Number(a.language === language));
  // Folding away a single one saves nothing
  const folds = tracks.length > TRACKS + 1;
  const video = videoDetails(media, locale);
  return (
    <div className="flex flex-col gap-1 text-xs text-muted">
      {problem && <span className="font-medium text-danger">{problem}</span>}
      {(video.length > 0 || media.audio.length > 0 || listed.length > 0) && (
        <dl className="m-0 grid grid-cols-[auto_minmax(0,1fr)] items-baseline gap-x-3 gap-y-1">
          {video.length > 0 && (
            <>
              <dt>{m.library_tracksVideo()}</dt>
              <dd className="m-0 font-mono">{video.join(" · ")}</dd>
            </>
          )}
          {media.audio.length > 0 && (
            <>
              <dt className={cx(noAudio && "font-medium text-accent")}>{m.library_tracksAudio()}</dt>
              <dd className="m-0 flex min-w-0 flex-col items-start gap-1">
                <ul className="m-0 flex max-w-full list-none flex-col gap-0.5 p-0">
                  {(folds && !all ? tracks.slice(0, TRACKS) : tracks).map((a, i) => (
                    // Two tracks may be the same in all of this
                    <li key={i} className="max-w-full [overflow-wrap:anywhere]">
                      <span className={cx("font-medium", noAudio ? "text-accent" : "text-ink")}>{name(a.language ?? "und")}</span>{" "}
                      <span className="font-mono">{audioText(a, locale)}</span>
                      {trackNotes(a).map((note) => (
                        <span key={note}> · {note}</span>
                      ))}
                    </li>
                  ))}
                </ul>
                {lacks(audio, language) && (
                  <span className="font-medium text-accent">{m.library_healthAudio({ language: languageName(language, locale) })}</span>
                )}
                {folds && (
                  <button
                    type="button"
                    aria-expanded={all}
                    onClick={() => setAll(!all)}
                    className="min-h-6 cursor-pointer border-0 bg-transparent p-0 text-xs text-muted underline hover:text-strong pointer-coarse:min-h-11"
                  >
                    {all ? m.library_trackFewer() : m.library_trackMore({ n: tracks.length - TRACKS })}
                  </button>
                )}
              </dd>
            </>
          )}
          {(media.audio.length > 0 || listed.length > 0) && (
            <>
              <dt className={cx(noSubtitles && "font-medium text-accent")}>{m.library_tracksSubs()}</dt>
              <dd className={cx("m-0", noSubtitles && "font-medium text-accent")}>
                {listed.length ? listed.join(", ") : m.library_noSubtitles()}
              </dd>
            </>
          )}
        </dl>
      )}
    </div>
  );
}
