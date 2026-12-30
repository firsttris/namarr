/** What the three views and the opened card of the library are made of. */
import { cx, tileStyle } from "~/components/ui";
import { localeOf, pickMsg } from "~/lib/i18n";
import { affected, type HealthFilter, languageName } from "~/lib/library-health";
import { formatName } from "~/lib/library-savings";
import { msgGroup } from "~/lib/msg-groups";
import * as m from "~/paraglide/messages";
import type { LibraryTitleSummary } from "~/server/library.server";
import type { TitleCard } from "~/server/library-cards.server";

export type Hint = {
  id: "health" | "format" | "damaged" | "missing" | "duplicates" | "wrong" | "upcoming" | "ignored" | "cover" | "tags";
  text: string;
};

export const HINT_TONE: Record<Hint["id"], string> = {
  health: "text-ink",
  format: "text-ink",
  damaged: "text-danger",
  missing: "text-accent",
  duplicates: "text-danger",
  wrong: "text-accent",
  upcoming: "text-info",
  ignored: "text-dim",
  cover: "text-ink",
  tags: "text-ink",
};

export type TitleFiltered = {
  health?: HealthFilter;
  /** The language looked for in sound and subtitles. */
  soundLanguage: string;
  format?: string;
};

/** All there is to say about a title, also what only the chosen filter asks for. */
export function titleHints(t: LibraryTitleSummary, { health, soundLanguage, format }: TitleFiltered): Hint[] {
  const hints: (Hint | false)[] = [];
  if (health && health !== "damaged" && t.fileCount > 1) {
    const n = affected(t.health, health, soundLanguage);
    const text = {
      audio: () => m.library_badgeAudio({ n, language: languageName(soundLanguage, localeOf()) }),
      subtitles: () => m.library_badgeSubtitles({ n }),
      untagged: () => m.library_badgeUntagged({ n }),
      lowres: () => m.library_badgeLowRes({ n }),
    }[health]();
    hints.push({ id: "health", text });
  }
  if (format && t.fileCount > 1) {
    const n = t.health.formats.find((f) => f.codec === format)?.files ?? 0;
    hints.push({ id: "format", text: `${n} × ${formatName(format)}` });
  }
  hints.push(
    t.health.damaged > 0 && { id: "damaged", text: m.library_damagedBadge({ n: t.health.damaged }) },
    t.missingCount > 0 && { id: "missing", text: m.library_albumMissing({ n: t.missingCount, count: t.missingCount }) },
    t.duplicateCount > 0 && { id: "duplicates", text: m.library_duplicatesBadge({ n: t.duplicateCount, count: t.duplicateCount }) },
    t.wrongNameCount > 0 && { id: "wrong", text: m.library_wrongBadge({ n: t.wrongNameCount, count: t.wrongNameCount }) },
    t.upcomingCount > 0 && { id: "upcoming", text: m.library_upcomingCount({ n: t.upcomingCount }) },
    t.ignored && { id: "ignored", text: m.library_ignoredBadge() },
  );
  return hints.filter((h): h is Hint => h !== false);
}

/** How much of a series is there, in percent; null: a film, or nothing known about its episodes. */
export const progressOf = (t: LibraryTitleSummary) =>
  t.kind === "series" && t.totalEpisodes > 0 ? Math.min(100, Math.round((t.haveEpisodes / t.totalEpisodes) * 100)) : null;

export function ProgressBar({ title }: { title: LibraryTitleSummary }) {
  const percent = progressOf(title);
  if (percent === null) return null;
  return (
    <span aria-hidden="true" className="absolute inset-x-0 bottom-0 block h-[5px] bg-black/60">
      <span
        className={cx("block h-full", title.missingCount === 0 && !title.ignored ? "bg-ok" : "bg-accent-fill")}
        style={{ width: `${percent}%` }}
      />
    </span>
  );
}

/** What is on a picture: what is missing stands out, the rest is quiet. */
export function Flags({ hints }: { hints: Hint[] }) {
  return (
    <span className="absolute top-2 left-2 flex max-w-[calc(100%-1rem)] flex-col items-start gap-1">
      {hints.map((h) => (
        <span
          key={h.id}
          className={cx(
            "rounded-md px-2 py-0.5 text-xs font-semibold shadow-sm",
            h.id === "missing" ? "bg-accent-fill text-accent-ink" : cx("bg-panel/90", HINT_TONE[h.id]),
          )}
        >
          {h.text}
        </span>
      ))}
    </span>
  );
}

/** The small dot next to a title whose files are named wrongly, or else not as the format wants. */
export function Dot({ label }: { label: string }) {
  return (
    <span title={label} className="h-2 w-2 flex-none self-center rounded-full bg-accent-fill">
      <span className="sr-only">{label}</span>
    </span>
  );
}

/** A poster or cover; without one the tile with initials and name. */
export function Picture({ src, title, className }: { src: string | undefined; title: string; className?: string }) {
  if (src)
    return <img src={src} alt="" width={342} height={513} loading="lazy" decoding="async" className={cx("object-cover", className)} />;
  return (
    <span aria-hidden="true" style={tileStyle(title)} className={cx("poster-tile @container block overflow-hidden", className)}>
      {/* A small tile has room for the initials only */}
      <span className="flex h-full flex-col items-center justify-center gap-1 p-1 text-center">
        <span className="font-mono text-[clamp(0.625rem,28cqw,1.5rem)] font-bold tracking-tight">{title.slice(0, 2).toUpperCase()}</span>
        <span className="line-clamp-3 text-[11px] opacity-75 @max-[5rem]:hidden">{title}</span>
      </span>
    </span>
  );
}

/** The wide picture behind a card; without one the poster or cover, blurred. Fills its parent. */
export function Wide({ src, fallback, title }: { src: string | undefined; fallback: string | undefined; title: string }) {
  if (src)
    return (
      <img
        src={src}
        alt=""
        width={780}
        height={439}
        loading="lazy"
        decoding="async"
        className="absolute inset-0 h-full w-full object-cover"
      />
    );
  if (fallback)
    return (
      <img
        src={fallback}
        alt=""
        width={342}
        height={513}
        loading="lazy"
        decoding="async"
        className="absolute inset-0 h-full w-full scale-125 object-cover blur-2xl saturate-150"
      />
    );
  return <span aria-hidden="true" style={tileStyle(title)} className="poster-tile absolute inset-0 block opacity-60" />;
}

const oneDecimal = (value: number) => value.toLocaleString(localeOf(), { minimumFractionDigits: 1, maximumFractionDigits: 1 });

export const Star = ({ rating }: { rating: number }) => (
  <span className="whitespace-nowrap font-semibold text-accent">★ {oneDecimal(rating)}</span>
);

/** The large number, under the name of whoever gave it. */
export function BigRating({ rating, className }: { rating: NonNullable<TitleCard["rating"]>; className?: string }) {
  return (
    <span className={cx("font-semibold leading-none tracking-tight whitespace-nowrap text-accent", className)}>
      {oneDecimal(rating.value)}
      <span className="ml-1.5 text-[13px] font-medium tracking-normal text-ink">
        {rating.source === "imdb" ? "IMDb" : pickMsg(msgGroup.providers, rating.source)}
      </span>
    </span>
  );
}

export const resolutionsOf = (t: LibraryTitleSummary) => t.health.resolutions.map((r) => r.resolution).join(", ");

const episodesOf = (t: LibraryTitleSummary) =>
  t.kind === "series" && t.totalEpisodes > 0
    ? m.library_episodesProgress({ have: t.haveEpisodes, total: t.totalEpisodes })
    : t.fileCount > 1
      ? m.library_fileCount({ n: t.fileCount })
      : undefined;

/** Resolution, episodes and hints, in one line that breaks. */
export function FileFacts({ title, hints, className }: { title: LibraryTitleSummary; hints: Hint[]; className?: string }) {
  const episodes = episodesOf(title);
  return (
    <span className={cx("flex flex-wrap gap-x-3.5 gap-y-1 text-[13px] text-ink", className)}>
      {resolutionsOf(title) && <span>{resolutionsOf(title)}</span>}
      {episodes && <span>{episodes}</span>}
      {hints.map((h) => (
        <span key={h.id} className={cx("font-medium", HINT_TONE[h.id])}>
          {h.text}
        </span>
      ))}
    </span>
  );
}

/** "3:12" */
export const songLength = (seconds: number) =>
  `${Math.floor(Math.round(seconds) / 60)}:${String(Math.round(seconds) % 60).padStart(2, "0")}`;

export function Songs({ songs }: { songs: { number: number | null; title: string; length: number | null }[] }) {
  return (
    <span className="flex flex-col text-[13px] text-ink">
      {songs.map((s, i) => (
        // Two files may carry the same number and title
        <span key={`${i}-${s.title}`} className="flex justify-between gap-3 py-0.5">
          <span className="min-w-0 truncate">
            {s.number !== null && <span className="mr-2 tabular-nums">{s.number}</span>}
            {s.title}
          </span>
          {s.length !== null && <span className="tabular-nums text-soft">{songLength(s.length)}</span>}
        </span>
      ))}
    </span>
  );
}

/**
 * The walls of posters and covers: 3, 4, 6 and 7 side by side, in blocks of 84. `--tile`: how high one is, from how
 * wide the wall is; `square`: a cover, else a poster.
 */
export const WALL = {
  size: 84,
  columns: "grid grid-cols-3 gap-x-2.5 gap-y-5 sm:grid-cols-4 sm:gap-x-3.5 lg:grid-cols-6 min-[94rem]:grid-cols-7",
  poster:
    "[--tile:calc((100cqw-1.25rem)/3*1.5+3rem)] sm:[--tile:calc((100cqw-2.625rem)/4*1.5+3rem)] lg:[--tile:calc((100cqw-4.375rem)/6*1.5+3rem)] min-[94rem]:[--tile:calc((100cqw-5.25rem)/7*1.5+3rem)]",
  cover:
    "[--tile:calc((100cqw-1.25rem)/3+3rem)] sm:[--tile:calc((100cqw-2.625rem)/4+3rem)] lg:[--tile:calc((100cqw-4.375rem)/6+3rem)] min-[94rem]:[--tile:calc((100cqw-5.25rem)/7+3rem)]",
  /** 28, 21, 14 or 12 rows of a block, with the gaps between them. */
  height:
    "[contain-intrinsic-size:auto_calc(28*var(--tile)+27*1.25rem)] sm:[contain-intrinsic-size:auto_calc(21*var(--tile)+20*1.25rem)] lg:[contain-intrinsic-size:auto_calc(14*var(--tile)+13*1.25rem)] min-[94rem]:[contain-intrinsic-size:auto_calc(12*var(--tile)+11*1.25rem)]",
};

/** Cards: 1, 2 or 3 side by side, each 13rem high, from 640px up 14.75rem, with 0.875rem between them. */
export const CARDS = {
  size: 24,
  columns: "grid grid-cols-1 gap-3.5 md:grid-cols-2 min-[94rem]:grid-cols-3",
  height:
    "[contain-intrinsic-size:auto_calc(24*13.875rem-0.875rem)] sm:[contain-intrinsic-size:auto_calc(24*15.625rem-0.875rem)] md:[contain-intrinsic-size:auto_calc(12*15.625rem-0.875rem)] min-[94rem]:[contain-intrinsic-size:auto_calc(8*15.625rem-0.875rem)]",
};

/** Rows of a list: 4rem each, from 640px up 3rem, and the line between two. */
export const ROWS = {
  size: 40,
  height: "[contain-intrinsic-size:auto_calc(40*4rem)] sm:[contain-intrinsic-size:auto_calc(40*3rem)]",
};
