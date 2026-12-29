import { explainName } from "@namarr/core/formatter/explain";
import type { MatchResult } from "@namarr/core/matcher";
import type { Parsed } from "@namarr/core/types";
import type { JobItem } from "@namarr/db/types";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";
import { getEpisodes, getTakenCompanions } from "~/functions/rename.functions";
import { pct } from "~/lib/format";
import { pickMsg, useLocalize } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import { companionName, fileOf } from "~/lib/rename-view";
import * as m from "~/paraglide/messages";
import { Why } from "../format/Why";
import { PathInput } from "../PathInput";
import { Button, ErrorNote, Select } from "../ui";
import { TagDiff } from "./TagDiff";

type Props = {
  item: JobItem;
  /** Looked up (media); by rules there is no title to tell about. */
  media: boolean;
  template?: string;
  /** Without it the file can only be looked at. */
  onChange?: (change: { targetPath?: string | null; episodes?: { season: number; episode: number }[] }) => void;
  busy?: boolean;
  /** Another title for this file alone. */
  onSearch?: () => void;
  /** A run is still ahead and leaves alone what is at the target. */
  skipsTaken?: boolean;
  /** Music: a run would write tags. */
  tags?: boolean;
};

export const explanationOf = (item: JobItem, template: string | undefined) => {
  const match = item.matchJson as MatchResult | null;
  const parsed = item.parsedJson as Parsed | null;
  if (!template || !parsed || !match?.best) return undefined;
  try {
    return explainName(
      template,
      { parsed, match: match.best, episodes: match.episodes, track: match.track, original: fileOf(item.sourcePath) },
      item.sourcePath,
    );
  } catch {
    // A broken template: the format field says so
    return undefined;
  }
};

const code = (e: { season: number; episode: number }) => `S${String(e.season).padStart(2, "0")}E${String(e.episode).padStart(2, "0")}`;

/** Below a file: where the parts of its new name come from, what goes with it, another episode, another folder. */
export function FileDetails({ item, media, template, onChange, busy, onSearch, skipsTaken, tags }: Props) {
  const localize = useLocalize();
  const [hot, setHot] = useState("");
  const [episode, setEpisode] = useState(false);
  const [folder, setFolder] = useState(false);
  const [draft, setDraft] = useState("");
  const match = item.matchJson as MatchResult | null;
  const parsed = item.parsedJson as Parsed | null;
  const explanation = useMemo(() => (media ? explanationOf(item, template) : undefined), [item, template, media]);
  const taken = useQuery({
    queryKey: ["taken", item.jobId, item.id, ...item.companions.map((c) => c.to)],
    queryFn: () => getTakenCompanions({ data: { jobId: item.jobId, itemId: item.id } }),
    enabled: skipsTaken && item.companions.some((c) => c.to),
    // The disk may have changed since the row was last open
    gcTime: 0,
  });
  const series = match?.best?.kind === "series";
  const episodes = useQuery({
    queryKey: ["episodes", item.jobId, item.id, match?.best?.id],
    queryFn: () => getEpisodes({ data: { jobId: item.jobId, itemId: item.id } }),
    enabled: episode,
  });
  const release = [
    parsed?.release.resolution,
    parsed?.release.videoCodec,
    parsed?.release.languages.map((l) => pickMsg(msgGroup.releaseLanguages, l)).join(", "),
  ].filter(Boolean);
  const current = match?.episodes[0];

  return (
    <div className="flex min-w-0 flex-col gap-2.5 px-4 pt-1 pb-3.5 sm:pl-14">
      {explanation && template && <Why explanation={explanation} template={template} unloaded={[]} hot={hot} onHot={setHot} />}
      <p className="m-0 font-mono text-xs text-dim [overflow-wrap:anywhere]">{item.sourcePath}</p>
      {item.targetPath && <p className="m-0 font-mono text-xs text-dim [overflow-wrap:anywhere]">→ {item.targetPath}</p>}
      {media && (
        <p className="m-0 text-[13px] text-muted">
          {[release.join(" · "), item.confidence > 0 ? m.workbench_confidence({ pct: pct(item.confidence) }) : ""]
            .filter(Boolean)
            .join(" · ")}
        </p>
      )}
      {item.reasons.length > 0 && <p className="m-0 text-[13px] text-muted">{localize(item.reasons.join(" · "))}</p>}
      {item.error && <p className="m-0 text-[13px] text-danger [overflow-wrap:anywhere]">{localize(item.error)}</p>}
      {tags && match?.track && !match.extraTrack && item.state !== "done" && <TagDiff item={item} />}
      {/* The files of the album have rows of their own at its end */}
      {item.companions.some((c) => !c.album) && (
        <p className="m-0 text-[13px] text-muted [overflow-wrap:anywhere]">
          {m.rename_comesAlong({
            files: item.companions
              .filter((c) => !c.album)
              .map((c) => companionName(item, c))
              .join(", "),
          })}
        </p>
      )}
      {skipsTaken &&
        taken.data?.map((file) => (
          <p key={file} className="m-0 text-[13px] text-accent-soft [overflow-wrap:anywhere]">
            {m.rename_companionTaken({ file })}
          </p>
        ))}
      {onChange && (
        <>
          <div className="flex flex-wrap gap-2">
            {onSearch && (
              <Button onClick={onSearch}>
                {m.rename_otherMatch()} <span className="font-normal text-muted">{m.rename_onlyThisFile()}</span>
              </Button>
            )}
            {media && series && (
              <Button aria-expanded={episode} onClick={() => setEpisode(!episode)}>
                {m.rename_otherEpisode()}
              </Button>
            )}
            <Button aria-expanded={folder} onClick={() => setFolder(!folder)}>
              {m.rename_otherFolder()}
            </Button>
            {item.overrideTarget && (
              <Button onClick={() => onChange({ targetPath: null })} disabled={busy}>
                {m.rename_folderReset()}
              </Button>
            )}
          </div>
          {episode && (
            <>
              <ErrorNote error={episodes.error} />
              <Select
                aria-label={m.rename_otherEpisode()}
                className="h-11 w-full max-w-lg"
                disabled={busy || !episodes.data}
                value={current ? code(current) : ""}
                onChange={(e) => {
                  const chosen = episodes.data?.find((x) => code(x) === e.target.value);
                  if (chosen) onChange({ episodes: [{ season: chosen.season, episode: chosen.episode }] });
                }}
              >
                {!episodes.data && <option value="">{m.folders_loading()}</option>}
                {episodes.data?.map((e) => (
                  <option key={code(e)} value={code(e)}>
                    {code(e)} {e.title}
                  </option>
                ))}
              </Select>
            </>
          )}
          {folder && (
            <form
              className="flex max-w-xl flex-col gap-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (draft) onChange({ targetPath: draft });
                setDraft("");
              }}
            >
              <label htmlFor={`target-${item.id}`} className="text-xs font-medium text-muted">
                {m.workbench_targetOverride()}
              </label>
              <PathInput
                id={`target-${item.id}`}
                label={m.workbench_targetOverride()}
                fileName={fileOf(draft || item.targetPath || item.sourcePath)}
                placeholder={m.workbench_targetPlaceholder()}
                value={draft}
                onChange={setDraft}
              />
              <Button size="sm" type="submit" className="self-end" disabled={busy || !draft}>
                {m.workbench_set()}
              </Button>
            </form>
          )}
        </>
      )}
    </div>
  );
}
