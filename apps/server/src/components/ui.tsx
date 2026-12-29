import type { ButtonHTMLAttributes, ReactNode, Ref, SelectHTMLAttributes } from "react";
import { useLocalize } from "~/lib/i18n";
import { useTitle } from "~/lib/title";
import * as m from "~/paraglide/messages";

const cx = (...c: (string | false | null | undefined)[]) => c.filter(Boolean).join(" ");

export { cx };

type ButtonStyle = {
  /** accent: the one filled (amber) action of a view; ghost: everything else; marked: ghost with an accent frame (something waits to be applied). */
  variant?: "accent" | "ghost" | "marked";
  size?: "sm" | "md" | "lg";
  className?: string;
};

/**
 * The look of a button (haul's .btn), for <button> and for links that act like one: a <Link>
 * takes these classes itself instead of wrapping a <Button> (one tab stop, one name).
 */
export function buttonClass({ variant = "ghost", size = "md", className }: ButtonStyle = {}) {
  return cx(
    "inline-flex cursor-pointer items-center justify-center gap-2 border font-medium whitespace-nowrap no-underline transition-colors disabled:cursor-not-allowed disabled:opacity-50",
    // Touch screens: at least 44 px high (WCAG 2.5.5)
    size === "sm" && "h-8 rounded-lg px-3 text-xs pointer-coarse:h-11",
    size === "md" && "h-9 rounded-lg px-3.5 text-[13px] pointer-coarse:h-11",
    size === "lg" && "h-11 rounded-[10px] px-[18px] text-sm",
    variant === "accent" &&
      "border-accent-fill bg-accent-fill font-semibold text-accent-ink hover:border-accent-fill-hover hover:bg-accent-fill-hover hover:text-accent-ink",
    variant === "ghost" && "border-btn-line bg-panel-2 text-ink hover:border-line-hover hover:bg-btn-hover hover:text-strong",
    variant === "marked" && "border-accent bg-accent/10 text-accent hover:bg-accent/15 hover:text-accent-soft",
    className,
  );
}

type ButtonProps = ButtonHTMLAttributes<HTMLButtonElement> & ButtonStyle & { ref?: Ref<HTMLButtonElement> };

export function Button({ variant, size, className, type = "button", ...rest }: ButtonProps) {
  return <button type={type} className={buttonClass({ variant, size, className })} {...rest} />;
}

export function Select({ className, children, ...rest }: SelectHTMLAttributes<HTMLSelectElement>) {
  return (
    <select
      className={cx(
        // One line: a long path ends before the arrow instead of wrapping out of the field
        "h-9 max-w-full min-w-0 overflow-clip rounded-lg text-ellipsis whitespace-nowrap [overflow-clip-margin:content-box] border border-line-3 bg-field pr-8 pl-3 text-[13px] text-ink focus:border-accent pointer-coarse:h-11",
        className,
      )}
      {...rest}
    >
      {children}
    </select>
  );
}

/**
 * The look of a group of segments (mode, tabs, language, theme): one base, so hover, the chosen
 * segment and the frame are the same everywhere. The chosen one is raised and framed (haul's
 * switches), not only a shade darker.
 */
export const segmentGroupClass = (size: "sm" | "md" = "md") =>
  cx("flex max-w-full border border-line-2 bg-card", size === "md" ? "w-fit rounded-[10px] p-1" : "self-start rounded-lg p-0.5");

export const segmentClass = (active: boolean, size: "sm" | "md" = "md") =>
  cx(
    // One weight for all: a bolder chosen one is wider and pushes the others around
    "flex flex-shrink-0 cursor-pointer items-center justify-center border-0 font-medium whitespace-nowrap transition-colors",
    size === "md" ? "h-9 rounded-[7px] px-4 text-[13px] pointer-coarse:h-11" : "h-7 rounded-md text-xs pointer-coarse:h-10",
    active
      ? "bg-panel text-strong ring-1 ring-dim ring-inset forced-colors:bg-[Highlight] forced-colors:text-[HighlightText] forced-colors:forced-color-adjust-none"
      : "bg-transparent text-muted hover:bg-hover hover:text-strong",
  );

export function Panel({ children, className, ...rest }: { children: ReactNode; className?: string } & React.HTMLAttributes<HTMLElement>) {
  return (
    <section className={cx("rounded-xl border border-line bg-panel", className)} {...rest}>
      {children}
    </section>
  );
}

export function PanelHeader({ title, id, children }: { title: string; id?: string; children?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-3 border-b border-line px-4 py-3.5 sm:px-5 sm:py-4">
      <h2 id={id} className="m-0 flex-grow text-base font-semibold">
        {title}
      </h2>
      {children}
    </div>
  );
}

/** The head row of a table: small capitals on the table head colour, like haul's tables. */
export const tableHeadClass = "bg-panel-3 text-xs font-semibold tracking-[0.05em] text-dim uppercase";

export function Chip({ children, mono, tone }: { children: ReactNode; mono?: boolean; tone?: "ok" | "muted" }) {
  return (
    <span
      className={cx(
        "rounded-md px-2 py-[3px] text-[11px] whitespace-nowrap",
        tone === "ok" ? "bg-ok/15 text-ok" : tone === "muted" ? "border border-line-3 text-soft" : "bg-chip text-chip-ink",
        mono && "font-mono",
      )}
    >
      {children}
    </span>
  );
}

/** A bar with a name for assistive technology; `text` says the value in words (e.g. "3 / 4"). */
export function Progress({
  value = 0,
  indeterminate = false,
  tone = "accent",
  label,
  text,
}: {
  value?: number;
  indeterminate?: boolean;
  tone?: "accent" | "info";
  label: string;
  text?: string;
}) {
  const percent = Math.round(Math.min(1, Math.max(0, value)) * 100);
  const fill = tone === "accent" ? "bg-accent" : "bg-info";
  return (
    <div
      className="h-1.5 flex-grow overflow-hidden rounded-[3px] bg-line-2"
      role="progressbar"
      aria-label={label}
      aria-valuenow={indeterminate ? undefined : percent}
      aria-valuemin={0}
      aria-valuemax={100}
      aria-valuetext={text}
    >
      {indeterminate ? (
        <div className={cx("progress-indeterminate h-1.5 rounded-[3px]", fill)} />
      ) : (
        <div
          className={cx("h-1.5 w-full origin-left rounded-[3px] transition-transform duration-150 motion-reduce:transition-none", fill)}
          style={{ transform: `scaleX(${percent / 100})` }}
        />
      )}
    </div>
  );
}

/** Dark tile with light initials; light swaps the pair (pale tile, dark initials). */
const POSTER_TONES = [
  ["#2b3a55", "#cfe0ff"],
  ["#3a3226", "#f3dcb8"],
  ["#26383a", "#c4ecef"],
  ["#3d2f22", "#f6d2ad"],
  ["#33284a", "#ddd0ff"],
];

const POSTER_SIZES = { sm: [22, 32, "h-8 w-[22px]"], md: [44, 64, "h-16 w-11"], lg: [56, 84, "h-[84px] w-14"] } as const;

/** The colours of a `poster-tile`, always the same for a title. */
export function tileStyle(title: string): React.CSSProperties {
  const [bg, fg] = POSTER_TONES[[...title].reduce((a, c) => a + c.charCodeAt(0), 0) % POSTER_TONES.length]!;
  return { "--tile-dark": bg, "--tile-light": fg } as React.CSSProperties;
}

/** Poster image, or a colored tile with initials like in the design. */
export function Poster({ title, src, size = "md" }: { title?: string; src?: string; size?: "sm" | "md" | "lg" }) {
  const [width, height, dims] = POSTER_SIZES[size];
  if (src)
    return (
      <img src={src} alt="" width={width} height={height} className={cx(dims, "flex-shrink-0 rounded-md object-cover")} loading="lazy" />
    );
  const t = title ?? "?";
  const initials =
    t
      .replace(/^(the|der|die|das)\s+/i, "")
      .split(/[\s\-:]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((w) => w[0]!.toUpperCase())
      .join("") || "?";
  return (
    <div
      className={cx(dims, "poster-tile flex flex-shrink-0 items-end rounded-md p-1.5 text-[10px] font-semibold")}
      style={tileStyle(t)}
      aria-hidden="true"
    >
      {size !== "sm" && initials}
    </div>
  );
}

type PageHeaderProps = {
  title: string;
  /** The name in the browser tab, if the title is not one (the greeting). */
  tab?: string;
  subtitle?: ReactNode;
  children?: ReactNode;
};

export function PageHeader({ title, tab, subtitle, children }: PageHeaderProps) {
  useTitle(tab ?? title);
  return (
    <header className="flex flex-wrap items-center gap-3 sm:gap-4">
      <div className="flex min-w-0 flex-grow basis-64 flex-col gap-1">
        <h1 className="m-0 text-[24px] font-semibold tracking-[-0.02em] sm:text-[26px]">{title}</h1>
        {subtitle && <div className="text-sm text-dim">{subtitle}</div>}
      </div>
      {children}
    </header>
  );
}

type ErrorProps = { error: unknown /** The way out, where trying the same again can help. */; onRetry?: () => void };

/** An error from the server, in the viewer's language. */
export function ErrorNote({ error, onRetry }: ErrorProps) {
  if (!error) return null;
  return (
    <div role="alert" className="rounded-[10px] border border-danger/40 bg-danger/10 px-4 py-3 text-[13px] text-danger">
      <ErrorText error={error} onRetry={onRetry} />
    </div>
  );
}

/** What went wrong and the way out of it, as a line of text. */
export function ErrorText({ error, onRetry }: ErrorProps) {
  const localize = useLocalize();
  // The session ended while the page was open: the way back in, to this same page
  if (String(error).includes("auth_error_notSignedIn") && typeof window !== "undefined")
    return (
      <>
        {m.auth_sessionExpired()}{" "}
        <a
          href={`/login?next=${encodeURIComponent(window.location.pathname + window.location.search)}`}
          className="inline-flex items-center font-semibold pointer-coarse:min-h-11"
        >
          {m.auth_signInAgain()}
        </a>
      </>
    );
  return (
    <>
      {errorTexts(error).map(localize).join(" ")}
      {onRetry && (
        <>
          {" "}
          <button
            type="button"
            onClick={onRetry}
            className="inline-flex min-h-6 cursor-pointer items-center border-0 bg-transparent p-0 text-[length:inherit] font-semibold text-accent underline underline-offset-2 hover:text-accent-soft pointer-coarse:min-h-11"
          >
            {m.common_tryAgain()}
          </button>
        </>
      )}
    </>
  );
}

/** Input the server refuses arrives as the list of issues in JSON. */
function errorTexts(error: unknown): string[] {
  const text = error instanceof Error ? error.message : String(error);
  if (!text.startsWith("[")) return [text];
  try {
    return [...new Set((JSON.parse(text) as { message: string }[]).map((i) => i.message))];
  } catch {
    return [text];
  }
}

/** The outcome of an action, read out by screen readers when it appears (haul's .notice.info). */
export function StatusNote({
  children,
  tone,
  className,
  ref,
}: {
  children: ReactNode;
  tone?: "ok" | "muted";
  className?: string;
  /** For a note that takes over the focus from a button that is gone. */
  ref?: Ref<HTMLDivElement>;
}) {
  return (
    <div
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      role="status"
      className={cx(
        "flex flex-wrap items-center gap-x-4 gap-y-1 rounded-[10px] border border-btn-line bg-panel px-4 py-3 text-[13px]",
        tone === "ok" ? "text-ok" : "text-muted",
        className,
      )}
    >
      {children}
    </div>
  );
}

export function Field({ label, htmlFor, children, hint }: { label: string; htmlFor: string; children: ReactNode; hint?: ReactNode }) {
  return (
    <div className="flex min-w-0 flex-col gap-1.5">
      <label htmlFor={htmlFor} className="text-[13px] font-medium text-muted">
        {label}
      </label>
      {children}
      {hint && <div className="text-xs text-dim">{hint}</div>}
    </div>
  );
}

/**
 * A path as folder and file name: the file name stays whole, the folder gives way and is cut at
 * its start ("…/Season 02/"), so the part that tells files apart is never the one cut off.
 */
export function PathName({
  path,
  dir,
  file,
  dirClassName = "text-accent-soft",
  fileClassName,
  children,
}: {
  /** The whole path, for the tooltip. */
  path: string;
  dir: string;
  file: string;
  dirClassName?: string;
  fileClassName?: string;
  /** Replaces the plain file name (e.g. with the changed words marked). */
  children?: ReactNode;
}) {
  return (
    <span className="flex min-w-0 items-baseline" title={path}>
      {dir && (
        // Cut at the start: right-to-left for the overflow only; <bdi> keeps the path itself left-to-right
        <span className={cx("min-w-[2ch] flex-shrink truncate [direction:rtl]", dirClassName)}>
          <bdi>{dir}</bdi>
        </span>
      )}
      {/* The file name keeps its width; only a name longer than the column wraps */}
      <span className={cx("max-w-[calc(100%-2ch)] flex-shrink-0 [overflow-wrap:anywhere]", !dir && "max-w-full", fileClassName)}>
        {children ?? file}
      </span>
    </span>
  );
}

/** Splits a path into folder (with the trailing slash) and file name. */
export function splitPath(p: string): { dir: string; file: string } {
  const slash = p.lastIndexOf("/");
  return slash < 0 ? { dir: "", file: p } : { dir: p.slice(0, slash + 1), file: p.slice(slash + 1) };
}

/** A field (haul's .input): framed in --color-line-3 (3:1), the accent while focused. */
export const inputClass =
  "h-9 min-w-0 rounded-lg border border-line-3 bg-field px-3 text-[13px] text-ink placeholder:text-faint focus:border-accent pointer-coarse:h-11";
