import type { MediaCandidate, Parsed } from "@namarr/core/types";
import type { JobItem } from "@namarr/db/types";
import { useState } from "react";
import { useLocalize } from "~/lib/i18n";
import { fileOf, type Group, matchOf } from "~/lib/rename-view";
import * as m from "~/paraglide/messages";
import { Button } from "../ui";
import { Hit, TitleSearch } from "./TitleSearch";
import { Card, LinkButton } from "./ui";

/** A file only the user can name: the matcher's guesses, the search, or leaving it where it is. */
export function QuestionCard({
  item,
  onPick,
  onLeave,
  busy,
}: {
  item: JobItem;
  onPick: (candidate: MediaCandidate, remember: boolean) => Promise<unknown>;
  onLeave: () => void;
  busy?: boolean;
}) {
  const [search, setSearch] = useState(false);
  const match = matchOf(item);
  const parsed = item.parsedJson as Parsed | undefined;
  const kind = parsed?.kind.value === "track" ? "album" : (match?.best?.kind ?? (parsed?.kind.value === "movie" ? "movie" : "series"));
  const title = kind === "album" ? m.rename_whichAlbum() : kind === "series" ? m.rename_whichSeries() : m.rename_whichMovie();
  const guesses = [match?.best, ...(match?.alternatives.map((a) => a.candidate) ?? [])]
    .filter((c, i, all): c is MediaCandidate => c !== undefined && all.findIndex((o) => o?.id === c.id) === i)
    .slice(0, 3);
  const file = fileOf(item.sourcePath);
  return (
    <Card tone="ask" label={`${title} ${file}`} question>
      <div className="px-4 pt-3.5 sm:px-5">
        <h2 className="m-0 text-base font-semibold text-accent-soft">{title}</h2>
        <div className="font-mono text-xs text-muted [overflow-wrap:anywhere]">{file}</div>
      </div>
      {guesses.length > 0 && !search && (
        <div className="flex flex-wrap gap-2.5 px-4 pt-2.5 sm:px-5">
          {guesses.map((c) => (
            <Hit key={c.id} candidate={c} busy={busy} onClick={() => void onPick(c, false)} />
          ))}
        </div>
      )}
      {search && (
        <div className="px-4 pt-2.5 sm:px-5">
          <TitleSearch jobId={item.jobId} parsed={parsed} alternatives={guesses} onPick={onPick} autoFocus />
        </div>
      )}
      <div className="flex flex-wrap gap-x-5 px-4 pt-1 pb-2 sm:px-5">
        <LinkButton aria-expanded={search} onClick={() => setSearch(!search)}>
          {m.rename_searchSelf()}
        </LinkButton>
        <LinkButton onClick={onLeave} disabled={busy}>
          {m.rename_dontRename()}
        </LinkButton>
      </div>
    </Card>
  );
}

/** A season whose numbers may be wrong: why, and the two answers. */
export function DoubtCard({
  group,
  reason,
  onApprove,
  onNumber,
  busy,
}: {
  group: Group;
  reason: string;
  onApprove: () => void;
  /** Only where the season's episodes are used up exactly. */
  onNumber?: () => void;
  busy?: boolean;
}) {
  const localize = useLocalize();
  const title = group.match!.best!.title;
  const times = /"times":(\d+)/.exec(reason)?.[1];
  return (
    <Card tone="ask" label={m.rename_doubtTitle({ title })} className="flex flex-wrap items-center gap-x-5 gap-y-2.5 px-4 py-3.5 sm:px-5">
      <div className="min-w-0 flex-[1_1_22rem]">
        <h2 className="m-0 text-base font-semibold text-accent-soft">{m.rename_doubtTitle({ title })}</h2>
        <p className="m-0 mt-0.5 text-[13px] text-soft">{localize(reason)}</p>
      </div>
      <Button size="lg" disabled={busy} onClick={onApprove}>
        {m.rename_namesFit()}
      </Button>
      {onNumber && (
        <Button size="lg" variant="accent" disabled={busy} onClick={onNumber}>
          {times === "2" || !times ? m.rename_twoEach() : m.rename_manyEach({ n: times })}
        </Button>
      )}
    </Card>
  );
}
