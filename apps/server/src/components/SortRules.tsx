/** What counts as a reason, and IMDb's and the critics' ratings, which are off until turned on. */
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useId, useState } from "react";
import { Button, ErrorNote, inputClass, Panel, Select } from "~/components/ui";
import { saveSort, setCritics, setRatings } from "~/functions/sortout.functions";
import { localeOf, useLocalize } from "~/lib/i18n";
import { languageName } from "~/lib/library-health";
import { REASONS, type ReasonKind, type SortSettings } from "~/lib/sortout";
import { NEVER_YEARS, SEEN_YEARS } from "~/lib/watched";
import * as m from "~/paraglide/messages";
import type { SortOverview } from "~/server/sortout.server";

const CHECK = "flex min-h-8 items-center gap-2 text-sm pointer-coarse:min-h-11";

/** A threshold, saved when left or with Enter. */
function Threshold({
  label,
  value,
  min,
  max,
  step = 1,
  onSave,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  onSave: (value: number) => Promise<unknown>;
}) {
  const id = useId();
  const [typed, setTyped] = useState<string>();
  const commit = () => {
    const n = Number(typed);
    if (typed === undefined) return;
    const fits = typed.trim() !== "" && n >= min && n <= max && (step < 1 || Number.isInteger(n));
    // What does not fit is taken back
    if (!fits) return setTyped(undefined);
    void onSave(n).then(
      () => setTyped(undefined),
      () => {},
    );
  };
  return (
    <span className="flex items-center gap-2">
      <label htmlFor={id}>{label}</label>
      <input
        id={id}
        type="number"
        min={min}
        max={max}
        step={step}
        value={typed ?? value}
        onChange={(e) => setTyped(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => e.key === "Enter" && commit()}
        className={`${inputClass} w-20`}
      />
    </span>
  );
}

export function SortRules({ data }: { data: SortOverview }) {
  const qc = useQueryClient();
  const locale = localeOf();
  const localize = useLocalize();
  const ids = { rating: useId(), votes: useId(), seen: useId(), never: useId() };
  const { settings, ratings } = data;
  // Typed, not yet saved: the count follows at once
  const [rating, setRating] = useState<string>();
  const [votes, setVotes] = useState<string>();
  const reload = () => qc.invalidateQueries({ queryKey: ["sortout"] });
  const save = useMutation({ mutationFn: (patch: Partial<SortSettings>) => saveSort({ data: patch }), onSuccess: reload });
  const critics = data.critics;
  // What OMDb said stays in use without the key, and its terms with it
  const omdbShown = data.items.some((i) => i.critics?.metascore !== undefined || i.critics?.percent?.from === "omdb");
  const critic = useMutation({ mutationFn: (enabled: boolean) => setCritics({ data: { enabled } }), onSuccess: reload });
  const turn = useMutation({ mutationFn: (enabled: boolean) => setRatings({ data: { enabled } }), onSuccess: reload });

  const minRating = Number(rating ?? settings.minRating);
  const minVotes = Number(votes ?? settings.minVotes);
  const below = data.rated.filter(([r, v]) => r < minRating && v >= minVotes).length;
  const commit = () => {
    const patch: Partial<SortSettings> = {};
    if (rating !== undefined && minRating >= 0 && minRating <= 10) patch.minRating = minRating;
    if (votes !== undefined && Number.isInteger(minVotes) && minVotes >= 0) patch.minVotes = minVotes;
    if (Object.keys(patch).length)
      save.mutate(patch, {
        onSuccess: () => {
          setRating(undefined);
          setVotes(undefined);
        },
      });
  };
  const understood = settings.languages ?? [];
  const languages = [...new Set([...data.languages, ...understood])].sort();
  const NAMES: Record<ReasonKind, string> = {
    rating: m.sort_filterRating(),
    critics: m.sort_reasonCritics(),
    givenUp: m.sort_filterGivenUp(),
    language: m.sort_reasonLanguage(),
    never: m.gone_never(),
    long: m.sort_filterLong(),
    quality: m.sort_reasonQuality(),
  };
  const date = ratings.at && new Intl.DateTimeFormat(locale, { dateStyle: "medium" }).format(ratings.at);

  return (
    <Panel className="flex flex-col">
      <div className="flex flex-col gap-2 px-4 py-3 text-[13px] sm:px-5">
        <div className="flex flex-wrap items-center gap-3">
          <span className="min-w-0 flex-grow basis-64 text-muted">
            {!ratings.enabled ? m.sort_imdbOff() : ratings.busy ? m.sort_imdbLoading() : date ? m.sort_imdbAt({ date }) : m.sort_imdbNone()}
          </span>
          {ratings.enabled && ratings.error && (
            <Button size="sm" disabled={turn.isPending || ratings.busy} onClick={() => turn.mutate(true)}>
              {m.sort_imdbRetry()}
            </Button>
          )}
          <Button size="sm" disabled={turn.isPending} onClick={() => turn.mutate(!ratings.enabled)}>
            {ratings.enabled ? m.sort_imdbDisable() : m.sort_imdbEnable()}
          </Button>
        </div>
        {ratings.enabled && ratings.error && <span className="text-danger">{localize(ratings.error)}</span>}
        <span className="text-muted">
          {m.sort_imdbTerms()}{" "}
          <a href="https://developer.imdb.com/non-commercial-datasets/" target="_blank" rel="noreferrer">
            {m.sort_imdbTermsLink()}
          </a>
        </span>
        {ratings.enabled && <span className="text-muted">{m.sort_imdbCredit()}</span>}
        {data.info.busy && data.info.total > 0 && (
          <span className="text-muted">{m.sort_reading({ done: data.info.done, total: data.info.total })}</span>
        )}
        <ErrorNote error={turn.error ?? save.error} />
      </div>
      <div className="flex flex-col gap-2 border-t border-row px-4 py-3 text-[13px] sm:px-5">
        <div className="flex flex-wrap items-center gap-3">
          <span className="min-w-0 flex-grow basis-64 text-muted">{critics ? m.sort_criticsOn() : m.sort_criticsOff()}</span>
          {critics?.error && (
            <Button size="sm" disabled={critic.isPending || critics.busy} onClick={() => critic.mutate(true)}>
              {m.sort_imdbRetry()}
            </Button>
          )}
          <Button size="sm" disabled={critic.isPending} onClick={() => critic.mutate(!critics)}>
            {critics ? m.sort_imdbDisable() : m.sort_criticsEnable()}
          </Button>
        </div>
        {critics && data.configured && (
          <span className="text-muted">{critics.hasKey ? m.sort_criticsFromBoth() : m.sort_criticsFromServer()}</span>
        )}
        {critics && !critics.hasKey && (
          <span className="text-muted">
            {m.sort_criticsNoKey()} <Link to="/settings">{m.sort_criticsKeyLink()}</Link>
          </span>
        )}
        {critics?.hasKey && (
          <span className="text-muted" role="status">
            {[
              m.sort_criticsLoaded({ loaded: critics.loaded, wanted: critics.wanted }),
              critics.waiting ? m.sort_criticsTomorrow() : critics.busy ? m.sort_criticsLoading() : "",
            ]
              .filter(Boolean)
              .join(" ")}
          </span>
        )}
        {critics?.error && <span className="text-danger">{localize(critics.error)}</span>}
        {critics && (critics.hasKey || omdbShown) && (
          <span className="text-muted">
            {m.sort_criticsTerms()}{" "}
            <a href="https://www.omdbapi.com" target="_blank" rel="noreferrer">
              {m.sort_criticsTermsLink()}
            </a>
          </span>
        )}
        {critics && !ratings.enabled && <span className="text-accent">{m.sort_criticsNeedImdb()}</span>}
        <ErrorNote error={critic.error} />
      </div>
      <details className="border-t border-row">
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold sm:px-5 pointer-coarse:py-4">{m.sort_rules()}</summary>
        <div className="flex flex-col gap-4 border-t border-row px-4 py-4 sm:px-5">
          <fieldset className="m-0 flex flex-wrap items-center gap-x-5 border-0 p-0">
            <legend className="mb-2 p-0 text-[13px] font-medium text-muted">{m.sort_rulesReasons()}</legend>
            {REASONS.filter((r) => r !== "critics" || critics).map((r) => (
              <label key={r} className={CHECK}>
                <input
                  type="checkbox"
                  checked={!settings.off.includes(r)}
                  disabled={save.isPending}
                  onChange={(e) => save.mutate({ off: e.target.checked ? settings.off.filter((o) => o !== r) : [...settings.off, r] })}
                />
                {NAMES[r]}
              </label>
            ))}
          </fieldset>
          {ratings.enabled && (
            <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
              <label htmlFor={ids.rating}>{m.sort_minRating()}</label>
              <input
                id={ids.rating}
                type="number"
                min={0}
                max={10}
                step={0.1}
                value={rating ?? settings.minRating}
                onChange={(e) => setRating(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => e.key === "Enter" && commit()}
                className={`${inputClass} w-20`}
              />
              <label htmlFor={ids.votes}>{m.sort_minVotes()}</label>
              <input
                id={ids.votes}
                type="number"
                min={0}
                step={100}
                value={votes ?? settings.minVotes}
                onChange={(e) => setVotes(e.target.value)}
                onBlur={commit}
                onKeyDown={(e) => e.key === "Enter" && commit()}
                className={`${inputClass} w-28`}
              />
              <span role="status" className="text-ink">
                {m.sort_below({ n: below })}
              </span>
            </div>
          )}
          {critics && (
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 text-[13px] text-muted">
              <Threshold
                label={m.sort_criticBelow()}
                value={settings.criticBelow}
                min={0}
                max={100}
                onSave={(criticBelow) => save.mutateAsync({ criticBelow })}
              />
              <Threshold
                label={m.sort_metaBelow()}
                value={settings.metaBelow}
                min={0}
                max={100}
                onSave={(metaBelow) => save.mutateAsync({ metaBelow })}
              />
              <Threshold
                label={m.sort_goodRating()}
                value={settings.goodRating}
                min={0}
                max={10}
                step={0.1}
                onSave={(goodRating) => save.mutateAsync({ goodRating })}
              />
              <Threshold label={m.sort_apart()} value={settings.apart} min={1} max={100} onSave={(apart) => save.mutateAsync({ apart })} />
            </div>
          )}
          <div className="flex flex-wrap items-center gap-2 text-[13px] text-muted">
            <label htmlFor={ids.seen}>{m.gone_seenSince()}</label>
            <Select id={ids.seen} value={settings.seenYears} onChange={(e) => save.mutate({ seenYears: Number(e.target.value) })}>
              {[...SEEN_YEARS]
                .sort((a, b) => a - b)
                .map((n) => (
                  <option key={n} value={n}>
                    {n < 1 ? m.gone_halfYear() : m.gone_ago({ n })}
                  </option>
                ))}
            </Select>
            <label htmlFor={ids.never}>{m.gone_neverSince()}</label>
            <Select id={ids.never} value={settings.neverYears} onChange={(e) => save.mutate({ neverYears: Number(e.target.value) })}>
              {[...NEVER_YEARS]
                .sort((a, b) => a - b)
                .map((n) => (
                  <option key={n} value={n}>
                    {m.gone_here({ n })}
                  </option>
                ))}
            </Select>
          </div>
          <fieldset className="m-0 flex flex-wrap items-center gap-x-5 border-0 p-0">
            <legend className="mb-2 p-0 text-[13px] font-medium text-muted">{m.sort_languages()}</legend>
            {languages.length === 0 && <span className="text-[13px] text-muted">{m.sort_languagesNone()}</span>}
            {languages.map((l) => (
              <label key={l} className={CHECK}>
                <input
                  type="checkbox"
                  checked={understood.includes(l)}
                  disabled={save.isPending}
                  onChange={(e) => save.mutate({ languages: e.target.checked ? [...understood, l] : understood.filter((x) => x !== l) })}
                />
                {languageName(l, locale)}
              </label>
            ))}
          </fieldset>
          {data.languagesPrefilled && <span className="text-[13px] text-muted">{m.sort_languagesPrefilled()}</span>}
          {!understood.length && <span className="text-[13px] text-accent">{m.sort_languagesUnset()}</span>}
        </div>
      </details>
    </Panel>
  );
}
