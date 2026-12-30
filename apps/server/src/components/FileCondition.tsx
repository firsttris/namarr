import { type ReactNode, useState } from "react";
import { cx } from "~/components/ui";
import type { getTitleDetailFn } from "~/functions/collection.functions";
import { localeOf } from "~/lib/i18n";
import { isBroken } from "~/lib/library-copies";
import { type Filtered, lacks, languageName } from "~/lib/library-health";
import { formatName } from "~/lib/library-savings";
import { audioText, trackNotes, videoDetails } from "~/lib/tracks";
import { formatBytes } from "~/lib/transfer";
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

/** One of the four: its name, what matters most large, the rest below. */
function Field(props: { name: string; value: string; marked?: boolean; children?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col bg-panel px-3.5 py-3.5 sm:px-5 sm:py-4">
      <dt className={cx("text-[13px]", props.marked ? "font-medium text-accent" : "text-muted")}>{props.name}</dt>
      <dd className="m-0 flex min-w-0 flex-col items-start gap-0.5 text-[13px] text-muted [overflow-wrap:anywhere]">
        <span className={cx("text-xl leading-tight font-semibold sm:text-2xl", props.marked ? "text-accent" : "text-strong")}>
          {props.value}
        </span>
        {props.children}
      </dd>
    </div>
  );
}

/**
 * A file at a glance: picture, audio, subtitles and size. Above it what is wrong with it; amber where the title's
 * language or what was filtered for is missing. `expected`: the seconds it should run, when it is too short.
 */
export function FileCondition(props: { file: File; expected?: number; language: string; filtered: Filtered }) {
  const { file, expected, filtered } = props;
  const language = wantedAudio(props.language, filtered);
  const { media } = file;
  const [all, setAll] = useState(false);
  const locale = localeOf();
  const name = (code: string) => (code === "und" ? m.library_noLanguage() : languageName(code, locale));
  const inside = [...new Set((media?.subtitles ?? []).filter((s) => !s.forced).map((s) => s.language ?? "und"))];
  const subtitles = [...new Set([...inside, ...(file.sidecars ?? [])])];
  // Only for foreign parts: listed, but no help to whoever needs subtitles
  const forced = [...new Set((media?.subtitles ?? []).filter((s) => s.forced).map((s) => s.language ?? "und"))];
  const listed = [...subtitles.map(name), ...forced.map((code) => m.library_trackForced({ language: name(code) }))];
  const audio = audioOf(file);
  const noAudio = Boolean(media) && (lacks(audio, language) || (filtered.health === "untagged" && audio.includes("und")));
  const noSubtitles = Boolean(media) && filtered.health === "subtitles" && lacks(subtitles, filtered.language ?? props.language);
  const problem =
    media?.problem === "unreadable"
      ? m.library_problemUnreadable()
      : media?.problem === "truncated"
        ? m.library_problemTruncated()
        : expected && media?.duration
          ? m.library_problemShort({ actual: minutes(media.duration), expected: minutes(expected) })
          : undefined;
  // The wanted language first, so that it is not among the folded away; else as in the file
  const tracks = [...(media?.audio ?? [])].sort((a, b) => Number(b.language === language) - Number(a.language === language));
  // Folding away a single one saves nothing
  const folds = tracks.length > TRACKS + 1;
  const resolution = media?.resolution ?? file.quality ?? undefined;
  const picture = media
    ? [media.videoCodec && formatName(media.videoCodec), ...videoDetails({ ...media, videoBitRate: undefined, size: undefined }, locale)]
    : [];
  // The bit rate stands with the size, and nothing else that this reads is given to it
  const rate =
    media && videoDetails({ size: media.size, duration: media.duration, videoBitRate: media.videoBitRate, problem: media.problem }, locale);
  const where = [inside.length || forced.length ? m.library_fieldInVideo() : "", file.sidecars?.length ? m.library_fieldAsFile() : ""];
  return (
    <div className="flex flex-col gap-2.5">
      {problem && <span className="text-[13px] font-medium text-danger">{problem}</span>}
      {/* The gap shows the line colour behind: lines between the fields, however many stand side by side */}
      <dl className="m-0 grid grid-cols-2 gap-px overflow-hidden rounded-[14px] border border-line bg-line lg:grid-cols-4">
        <Field name={m.library_fieldPicture()} value={resolution ?? "–"}>
          <span>{picture.filter(Boolean).join(" · ")}</span>
        </Field>
        <Field name={m.library_fieldAudio()} value={tracks[0] ? name(tracks[0].language ?? "und") : "–"} marked={noAudio}>
          {tracks.length > 0 && (
            <ul className="m-0 flex max-w-full list-none flex-col gap-0.5 p-0">
              {(folds && !all ? tracks.slice(0, TRACKS) : tracks).map((a, i) => (
                // Two tracks may be the same in all of this
                <li key={i} className="max-w-full [overflow-wrap:anywhere]">
                  {/* One track: its language stands above */}
                  {tracks.length > 1 && <span className="font-medium text-ink">{name(a.language ?? "und")} </span>}
                  <span>{audioText(a, locale)}</span>
                  {trackNotes(a).map((note) => (
                    <span key={note}> · {note}</span>
                  ))}
                </li>
              ))}
            </ul>
          )}
          {media && media.audio.length > 0 && lacks(audio, language) && (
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
        </Field>
        <Field name={m.library_tracksSubs()} value={listed[0] ?? (media ? m.library_fieldNone() : "–")} marked={noSubtitles}>
          {listed.length > 1 && <span>{m.library_fieldAnd({ names: listed.slice(1).join(", ") })}</span>}
          <span>{where.filter(Boolean).join(", ")}</span>
        </Field>
        <Field name={m.library_fieldSize()} value={formatBytes(file.size, locale)}>
          <span>{rate?.join(" · ")}</span>
        </Field>
      </dl>
    </div>
  );
}
