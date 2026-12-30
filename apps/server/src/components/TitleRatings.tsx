/** The ratings of a film or series, large, each under the name of whoever gave it and linked to its page there. */
import { Link } from "@tanstack/react-router";
import { cx } from "~/components/ui";
import { localeOf, pickMsg } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import type { MissingRatings, TitleRatings as Ratings, TitleRating } from "~/lib/ratings";
import * as m from "~/paraglide/messages";

const SERVERS = { plex: "Plex", jellyfin: "Jellyfin", emby: "Emby" };

const DOTS: Partial<Record<TitleRating["source"], string>> = {
  imdb: "bg-accent-fill",
  tomatoes: "bg-danger",
  metacritic: "bg-ok",
  server: "bg-muted",
};

const MISSING: Record<MissingRatings, () => string> = {
  both: m.ratings_enableBoth,
  imdb: m.ratings_enableImdb,
  critics: m.ratings_enableCritics,
  key: m.ratings_enterKey,
};

function parts({ source, value, votes, server }: TitleRating) {
  const locale = localeOf();
  const ten = () => new Intl.NumberFormat(locale, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(value);
  const audience = () => (votes ? m.ratings_audienceVotes({ votes: new Intl.NumberFormat(locale).format(votes) }) : m.ratings_audience());
  if (source === "tomatoes") {
    const who = server ? m.ratings_criticsFrom({ source: SERVERS[server] }) : m.ratings_critics();
    return { value: String(value), unit: "%", name: "Rotten Tomatoes", who };
  }
  if (source === "metacritic") return { value: String(value), unit: "/ 100", name: "Metacritic", who: m.ratings_critics() };
  if (source === "server")
    return { value: String(value), unit: "/ 100", name: m.ratings_server(), who: m.ratings_from({ source: SERVERS[server!] }) };
  const name = source === "imdb" ? "IMDb" : pickMsg(msgGroup.providers, source);
  return { value: ten(), unit: "/ 10", name, who: audience() };
}

export function TitleRatings({ ratings }: { ratings: Ratings }) {
  const { list, missing } = ratings;
  if (!list.length && !missing) return null;
  const item = "border-line-2 pl-3.5 max-sm:odd:border-l-0 max-sm:odd:pl-0 sm:pl-6 sm:first:pl-0 border-l sm:first:border-l-0 sm:pr-6";
  return (
    <ul aria-label={m.ratings_label()} className="m-0 grid list-none grid-cols-2 gap-y-4 p-0 sm:flex sm:flex-wrap sm:gap-y-3">
      {list.map((rating) => {
        const { value, unit, name, who } = parts(rating);
        const body = (
          <>
            <span className="block text-[26px] leading-tight font-semibold tracking-[-0.01em] text-strong sm:text-3xl">
              {value}
              <span className="text-[15px] font-normal tracking-normal text-ink"> {unit}</span>
            </span>
            <span className="mt-1 flex items-center gap-[7px] text-sm font-medium text-ink group-hover:underline">
              <span aria-hidden="true" className={cx("h-[9px] w-[9px] rounded-[3px]", DOTS[rating.source] ?? "bg-info")} />
              {name}
            </span>
            <span className="block text-[13px] text-ink">{who}</span>
          </>
        );
        return (
          <li key={rating.source} className={item}>
            {rating.url ? (
              <a
                href={rating.url}
                target="_blank"
                rel="noopener noreferrer"
                // Says that it does not lead to the title's page but to a search
                aria-label={rating.search ? m.ratings_search({ shown: `${value} ${unit} ${name}, ${who}`, source: name }) : undefined}
                className="group block text-ink no-underline"
              >
                {body}
              </a>
            ) : (
              <div>{body}</div>
            )}
          </li>
        );
      })}
      {missing && (
        <li className={cx(item, "flex items-center")}>
          <Link
            to="/settings"
            // The key has its field, the two sources their switches further down
            hash={missing === "key" ? "s-omdb" : "ratings"}
            className="inline-flex min-h-6 items-center text-sm font-medium text-accent no-underline hover:underline pointer-coarse:min-h-11"
          >
            {MISSING[missing]()} <span aria-hidden="true">&nbsp;›</span>
          </Link>
        </li>
      )}
    </ul>
  );
}
