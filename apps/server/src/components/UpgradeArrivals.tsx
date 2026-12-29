import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import type { Replacing } from "~/components/UpgradeReplaced";
import { Button, buttonClass, cx, ErrorNote, Panel, Poster, Progress } from "~/components/ui";
import { dismissArrivalFn, getUpgradeArrivals, replaceFilesFn } from "~/functions/upgrade.functions";
import { num } from "~/lib/format";
import { localeOf, useLocalize } from "~/lib/i18n";
import { languageName } from "~/lib/library-health";
import { formatName } from "~/lib/library-savings";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";
import type { Fact } from "~/server/replace-rule.server";

export type Arrival = Awaited<ReturnType<typeof getUpgradeArrivals>>[number];
type Candidate = Extract<Arrival, { state: "arrived" }>["files"][number];
type Facts = Candidate["next"];
type Judgement = Exclude<Candidate["judgement"], "new" | undefined>;

const two = (n: number) => String(n).padStart(2, "0");

/** "Title (year)", with the season or episode that was asked for. */
export const nameOf = (a: Arrival) => {
  const title = a.year ? `${a.title} (${a.year})` : a.title;
  if (a.season === undefined) return title;
  return a.episode === undefined ? `${title}, ${m.upgrade_season({ season: a.season })}` : `${title} S${two(a.season)}E${two(a.episode)}`;
};

const codeOf = (c: Candidate) =>
  c.season === undefined ? c.next.file : `S${two(c.season)}${c.episodes.map((e) => `E${two(e)}`).join("")}`;

/** Ticked in advance only what is better for sure. */
const sure = (c: Candidate) => c.judgement !== "new" && c.judgement?.verdict === "better";
const tickable = (c: Candidate) => Boolean(c.seen) && (c.judgement === "new" || c.judgement?.verdict !== "notBetter");

const languageOf = (code: string) => (code === "und" ? m.library_noLanguage() : languageName(code, localeOf()));

function lossText(loss: Judgement["losses"][number]): string {
  switch (loss.kind) {
    case "audio":
      return m.upgrade_lostAudio({ language: languageOf(loss.language) });
    case "subtitles":
      return loss.forced
        ? m.upgrade_lostForced({ language: languageOf(loss.language) })
        : m.upgrade_lostSubtitles({ language: languageOf(loss.language) });
    case "resolution":
      return m.upgrade_lostResolution();
    case "hdr":
      return m.upgrade_lostHdr();
    case "channels":
      return m.upgrade_lostChannels({ language: languageOf(loss.language) });
    case "codec":
      return m.upgrade_lostCodec({ language: languageOf(loss.language) });
    case "bitrate":
      return m.upgrade_lostBitrate();
    case "source":
      return m.upgrade_lostSource();
    case "sound":
      return m.upgrade_lostSound();
    case "cam":
      return m.upgrade_cam();
    case "commentary":
      return m.upgrade_lostCommentary({ language: languageOf(loss.language) });
    case "description":
      return m.upgrade_lostDescription({ language: languageOf(loss.language) });
    case "threeD":
      return m.upgrade_lost3d();
    case "dubbed":
      return m.upgrade_lostDubbed();
    case "screener":
      return m.upgrade_lostScreener();
    case "altered":
      return m.upgrade_lostAltered();
    case "shorter":
      return m.upgrade_lostShorter();
  }
}

const DOUBTS = {
  short: m.upgrade_doubtShort,
  longer: m.upgrade_doubtLonger,
  noWanted: m.upgrade_doubtNoWanted,
  oldUnreadable: m.upgrade_doubtOldUnreadable,
  noRuntime: m.upgrade_doubtNoRuntime,
};
const doubtsOf = (c: Candidate) => (c.judgement && c.judgement !== "new" ? (c.judgement.doubts ?? []) : []);
/** What is not proven equal or better, in plain words. */
const OPEN: Record<Exclude<Fact, "words">, () => string> = {
  runtime: m.upgrade_open_runtime,
  resolution: m.upgrade_open_resolution,
  bitrate: m.upgrade_open_bitrate,
  hdr: m.upgrade_open_hdr,
  audio: m.upgrade_open_audio,
  subtitles: m.upgrade_open_subtitles,
  edition: m.upgrade_open_edition,
  threeD: m.upgrade_open_threeD,
  parts: m.upgrade_open_parts,
  identity: m.upgrade_open_identity,
  warnings: m.upgrade_open_warnings,
  claims: m.upgrade_open_claims,
  bitDepth: m.upgrade_open_bitDepth,
  frameRate: m.upgrade_open_frameRate,
  shape: m.upgrade_open_shape,
  interlaced: m.upgrade_open_interlaced,
  chapters: m.upgrade_open_chapters,
  fonts: m.upgrade_open_fonts,
  source: m.upgrade_open_source,
};
const openText = (c: Candidate, fact: Fact) =>
  fact === "words" ? m.upgrade_open_words({ words: (c.words ?? []).join(", ") }) : OPEN[fact]();
/** Said where it looks better, so that the question does not come out of nowhere. */
const openOf = (c: Candidate) => (c.judgement !== "new" && c.judgement?.verdict === "better" ? (c.asks ?? []) : []);
const DAMAGED = { unreadable: m.upgrade_newUnreadable, truncated: m.upgrade_newTruncated, short: m.upgrade_newShort };
const OBSTACLES = {
  unsure: m.upgrade_obstacleUnsure,
  packed: m.upgrade_obstaclePacked,
  several: m.upgrade_obstacleSeveral,
  double: m.upgrade_obstacleDouble,
  oldGone: m.upgrade_obstacleOldGone,
  gone: m.upgrade_obstacleGone,
  link: m.upgrade_obstacleLink,
};
const VERDICTS = {
  better: m.upgrade_verdictBetter,
  unsure: m.upgrade_verdictUnsure,
  unknown: m.upgrade_verdictUnknown,
  notBetter: m.upgrade_verdictNotBetter,
};

function verdictOf(c: Candidate) {
  if (!c.judgement) return undefined;
  if (c.judgement === "new") return { text: m.upgrade_verdictNew(), tone: "text-muted" };
  const { verdict } = c.judgement;
  if (openOf(c).length) return { text: m.upgrade_verdictBetterOpen(), tone: "text-accent" };
  return {
    text: VERDICTS[verdict](),
    tone: verdict === "better" ? "text-ok" : verdict === "notBetter" ? "text-danger" : "text-accent",
  };
}

function rows(old: Facts | undefined, next: Facts, locale: string) {
  const audio = (f: Facts) =>
    f.audio.map((a) => [languageOf(a.language), a.channels && formatChannels(a.channels)].filter(Boolean).join(" ")).join(", ");
  const subtitles = (f: Facts) =>
    f.subtitles.map((s) => (s.forced ? m.library_trackForced({ language: languageOf(s.language) }) : languageOf(s.language))).join(", ");
  const minutes = (f: Facts) => (f.duration ? `${num(Math.round(f.duration / 60), locale)} min` : "");
  const all: [string, (f: Facts) => string | undefined][] = [
    [m.upgrade_propResolution(), (f) => f.resolution],
    [m.upgrade_propLanguage(), audio],
    [m.upgrade_propSubtitles(), subtitles],
    [m.upgrade_propSource(), (f) => f.source],
    [m.upgrade_propCodec(), (f) => f.videoCodec && formatName(f.videoCodec)],
    [m.upgrade_propHdr(), (f) => f.hdr],
    [m.upgrade_propDuration(), minutes],
    [m.upgrade_propSize(), (f) => formatBytes(f.size, locale)],
  ];
  return all.map(([name, of]) => ({ name, old: (old && of(old)) || "", next: of(next) || "" })).filter((r) => r.old || r.next);
}

const formatChannels = (n: number) => (n === 6 ? "5.1" : n === 8 ? "7.1" : `${n}.0`);

/** Everything that gets lost or stays open, said before the facts. */
function Notes({ c }: { c: Candidate }) {
  const localize = useLocalize();
  const j = c.judgement !== "new" ? c.judgement : undefined;
  return (
    <>
      {c.obstacle && <p className="m-0 text-xs text-accent">{OBSTACLES[c.obstacle]()}</p>}
      {j?.damaged && <p className="m-0 text-xs font-medium text-danger">{DAMAGED[j.damaged]()}</p>}
      {c.deleted && <p className="m-0 text-xs text-accent">{m.upgrade_oldDeleted()}</p>}
      {c.otherEdition && <p className="m-0 text-xs text-accent">{m.upgrade_otherEdition()}</p>}
      {c.onePart && <p className="m-0 text-xs text-accent">{m.upgrade_onePart()}</p>}
      {j && j.losses.length > 0 && (
        <ul className="m-0 flex list-none flex-col gap-0.5 rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs font-medium text-danger">
          {j.losses.map((loss) => (
            <li key={JSON.stringify(loss)}>{lossText(loss)}</li>
          ))}
        </ul>
      )}
      {doubtsOf(c).map((d) => (
        <p key={d} className="m-0 text-xs text-accent">
          {DOUBTS[d]()}
        </p>
      ))}
      {openOf(c).map((fact) => (
        <p key={fact} className="m-0 text-xs text-accent">
          {openText(c, fact)}
        </p>
      ))}
      {c.label && <p className="m-0 text-xs text-accent">{m.upgrade_staleLabel({ label: c.label })}</p>}
      {c.error && <p className="m-0 text-xs text-danger">{localize(c.error)}</p>}
    </>
  );
}

/** What there is and what arrived, property by property. */
function Facts({ c }: { c: Candidate }) {
  const locale = localeOf();
  return (
    <table className="w-full max-w-3xl table-fixed border-collapse text-left text-[13px]">
      <thead>
        <tr className="text-muted">
          <td className="w-[26%] py-1 pr-2" />
          <th scope="col" className="py-1 pr-2 font-medium">
            {m.upgrade_now()}
          </th>
          <th scope="col" className="py-1 font-medium">
            {m.upgrade_new()}
          </th>
        </tr>
      </thead>
      <tbody>
        {rows(c.old, c.next, locale).map((r) => (
          <tr key={r.name} className="border-t border-row align-top">
            <th scope="row" className="py-1.5 pr-2 font-normal text-muted">
              {r.name}
            </th>
            <td className="py-1.5 pr-2 text-soft [overflow-wrap:anywhere]">{r.old || "–"}</td>
            <td className={cx("py-1.5 [overflow-wrap:anywhere]", r.old === r.next ? "text-soft" : "font-medium text-strong")}>
              {r.next || "–"}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

/** One of several files, with its tick. */
function CandidateCard({ c, ticked, onTick }: { c: Candidate; ticked: boolean; onTick: (on: boolean) => void }) {
  const verdict = verdictOf(c);
  const name = codeOf(c);
  return (
    <li className="flex flex-col gap-2 border-t border-row px-4 py-3 sm:px-5">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        {tickable(c) ? (
          <label className="flex min-w-0 cursor-pointer items-center gap-2 pointer-coarse:min-h-11">
            <input
              type="checkbox"
              checked={ticked}
              aria-label={c.judgement === "new" ? m.upgrade_tickNew({ name }) : m.upgrade_tick({ name })}
              onChange={(e) => onTick(e.target.checked)}
              className="size-4"
            />
            <span className="min-w-0 font-mono text-xs text-strong [overflow-wrap:anywhere]">{name}</span>
          </label>
        ) : (
          <span className="min-w-0 font-mono text-xs text-strong [overflow-wrap:anywhere]">{name}</span>
        )}
        {verdict && <span className={cx("text-sm font-semibold", verdict.tone)}>{verdict.text}</span>}
      </div>
      <Notes c={c} />
      <Facts c={c} />
    </li>
  );
}

/** A download that was put away, for the note that says where its files are. */
type Put = Pick<Arrival, "release" | "folder">;

function ArrivalPanel({
  arrival,
  wanted,
  onPut,
  onReplacing,
  onAct,
}: {
  arrival: Extract<Arrival, { state: "arrived" }>;
  wanted?: string;
  onPut: (put: Put) => void;
  onReplacing: (r: Replacing) => void;
  /** The button that was used is about to go away: the focus moves on. */
  onAct: () => void;
}) {
  const qc = useQueryClient();
  const localize = useLocalize();
  const [ask, dialog] = useConfirm();
  const [chosen, setChosen] = useState<Record<number, boolean>>({});
  // Where only one file arrived, the card is about it: no tick, the button says it
  const single = arrival.files.length === 1 ? arrival.files[0] : undefined;
  const isTicked = (c: Candidate) => tickable(c) && (Boolean(single) || (chosen[c.itemId] ?? sure(c)));
  const picked = arrival.files.filter(isTicked);
  const refresh = () => qc.invalidateQueries({ queryKey: ["library"] });
  const replace = useMutation({
    mutationFn: ({ files, confirmed }: { files: Candidate[]; confirmed: boolean }) =>
      replaceFilesFn({
        data: { downloadId: arrival.downloadId, wanted, picks: files.map((c) => ({ itemId: c.itemId, seen: c.seen! })), confirmed },
      }),
    onMutate: onAct,
    onError: (error, { files }) => {
      if (/upgrade_error_(changed|confirm)/.test(String(error))) setRefused(JSON.stringify(files.map((c) => c.seen)));
    },
    onSuccess: (_, { files }) =>
      onReplacing({ downloadId: arrival.downloadId, itemIds: files.map((c) => c.itemId), name: nameOf(arrival) }),
    onSettled: () => {
      setChosen({});
      void refresh();
    },
  });
  const dismiss = useMutation({
    mutationFn: () => dismissArrivalFn({ data: { downloadId: arrival.downloadId } }),
    onMutate: onAct,
    onSuccess: () => {
      onPut(arrival);
      return refresh();
    },
  });

  // What was on the card when the server refused it: once the card shows something else, the question is put again
  const [refused, setRefused] = useState<string>();
  const shown = JSON.stringify(picked.map((c) => c.seen));
  useEffect(() => {
    if (refused === undefined || !picked.length || shown === refused) return;
    setRefused(undefined);
    void confirm(true);
  });

  const confirm = async (always = false) => {
    // A click on a card that loses nothing is the answer; what was seen still holds for exactly these two files
    if (!always && picked.length === 1 && picked[0]!.free) return replace.mutate({ files: picked, confirmed: false });
    const losses = picked.flatMap((c) =>
      c.judgement && c.judgement !== "new" ? c.judgement.losses.map((l) => `${codeOf(c)}: ${lossText(l)}`) : [],
    );
    // What is not clearly better is said again before anything moves
    const open = picked.flatMap((c) => {
      const unclear = c.judgement && c.judgement !== "new" && c.judgement.verdict !== "better";
      const notes = [
        ...(unclear ? [verdictOf(c)!.text] : []),
        ...doubtsOf(c).map((d) => DOUBTS[d]()),
        ...openOf(c).map((fact) => openText(c, fact)),
        ...(c.deleted ? [m.upgrade_oldDeleted()] : []),
        ...(c.otherEdition ? [m.upgrade_otherEdition()] : []),
        ...(c.onePart ? [m.upgrade_onePart()] : []),
        ...(c.label ? [m.upgrade_staleLabel({ label: c.label })] : []),
      ];
      return notes.length ? [`${codeOf(c)}: ${notes.join(" · ")}`] : [];
    });
    const ok = await ask({
      title: m.upgrade_confirmTitle(),
      body: (
        <>
          <p className="m-0">{m.upgrade_confirmBody({ n: picked.length })}</p>
          {open.length > 0 && (
            <ul className="mt-3 mb-0 pl-5 text-accent">
              {open.map((o) => (
                <li key={o}>{o}</li>
              ))}
            </ul>
          )}
          {losses.length > 0 && (
            <>
              <p className="mt-3 mb-1 font-semibold text-danger">{m.upgrade_confirmLosses()}</p>
              <ul className="m-0 pl-5 text-danger">
                {losses.map((l) => (
                  <li key={l}>{l}</li>
                ))}
              </ul>
            </>
          )}
        </>
      ),
      confirm: m.upgrade_confirm(),
    });
    if (ok !== null) replace.mutate({ files: picked, confirmed: true });
  };

  const verdict = single && verdictOf(single);
  const name = nameOf(arrival);
  return (
    <Panel aria-label={name} className="overflow-hidden border-accent/50">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3.5 sm:px-5">
        <Poster title={arrival.title} src={arrival.poster ?? undefined} />
        <div className="flex min-w-0 flex-grow basis-56 flex-col gap-0.5">
          <h2 className="m-0 text-[17px] font-semibold [overflow-wrap:anywhere]">
            {arrival.titleId ? (
              <Link to="/library/$titleId" params={{ titleId: String(arrival.titleId) }} className="text-strong no-underline">
                {m.upgrade_arrivedHead({ name })}
              </Link>
            ) : (
              m.upgrade_arrivedHead({ name })
            )}
          </h2>
          <span className="font-mono text-xs text-muted [overflow-wrap:anywhere]">{arrival.release}</span>
        </div>
        {verdict && <span className={cx("text-[15px] font-semibold", verdict.tone)}>{verdict.text}</span>}
      </div>
      {single ? (
        <div className="flex flex-col gap-2 border-t border-row px-4 py-3 sm:px-5">
          <Notes c={single} />
          <Facts c={single} />
        </div>
      ) : arrival.files.length === 0 ? (
        <p className={cx("m-0 px-4 pb-3 text-[13px] sm:px-5", arrival.error ? "text-danger" : "text-muted")}>
          {arrival.error ? m.upgrade_nothing({ why: localize(arrival.error) }) : m.upgrade_noFiles()}
        </p>
      ) : (
        <ul className="m-0 flex list-none flex-col p-0">
          {arrival.files.map((c) => (
            <CandidateCard key={c.itemId} c={c} ticked={isTicked(c)} onTick={(on) => setChosen({ ...chosen, [c.itemId]: on })} />
          ))}
        </ul>
      )}
      <div className="flex flex-col gap-2 border-t border-line px-4 py-3 sm:px-5">
        <ErrorNote error={replace.error ?? dismiss.error} />
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <span className="flex-grow basis-64 text-[13px] text-muted">
            {m.upgrade_backupStays()} {m.upgrade_keepOldHint()}
          </span>
          {arrival.jobId && (
            <Link to="/jobs/$jobId" params={{ jobId: String(arrival.jobId) }} className={buttonClass({ size: "sm" })}>
              {m.upgrade_job()}
            </Link>
          )}
          <Button size="sm" disabled={dismiss.isPending} onClick={() => dismiss.mutate()}>
            {m.upgrade_keepOld()}
          </Button>
          <Button variant="accent" size="sm" disabled={!picked.length || replace.isPending} onClick={() => void confirm()}>
            {replace.isPending ? m.upgrade_replacing() : single ? m.upgrade_replaceOne() : m.upgrade_replace({ n: picked.length })}
          </Button>
        </div>
      </div>
      {dialog}
    </Panel>
  );
}

/** Still on its way, or not coming: then it says why and can be put away. */
function Loading({
  arrival,
  onPut,
  onAct,
}: {
  arrival: Exclude<Arrival, { state: "arrived" }>;
  onPut: (put: Put) => void;
  onAct: () => void;
}) {
  const qc = useQueryClient();
  const localize = useLocalize();
  const dismiss = useMutation({
    mutationFn: () => dismissArrivalFn({ data: { downloadId: arrival.downloadId } }),
    onMutate: onAct,
    onSuccess: () => {
      onPut(arrival);
      return qc.invalidateQueries({ queryKey: ["library"] });
    },
  });
  const loading = arrival.state === "loading" ? arrival : undefined;
  const coming = loading && !loading.failed && !loading.gone;
  const name = nameOf(arrival);
  return (
    <Panel role="status" className="flex flex-wrap items-center gap-x-5 gap-y-2 px-4 py-3 sm:px-5">
      <div className="flex min-w-0 flex-grow basis-56 flex-col gap-0.5">
        <span className="font-medium text-strong [overflow-wrap:anywhere]">{name}</span>
        <span className="font-mono text-xs text-muted [overflow-wrap:anywhere]">{arrival.release}</span>
      </div>
      <div className="flex min-w-0 flex-grow basis-56 flex-col gap-1.5 text-[13px] text-muted">
        {!loading ? (
          <span>{m.upgrade_reading()}</span>
        ) : loading.gone ? (
          <span className="text-danger">{m.upgrade_downloadGone()}</span>
        ) : loading.failed ? (
          <span className="text-danger">{m.upgrade_downloadFailed()}</span>
        ) : loading.progress === null ? (
          <span>{m.upgrade_waiting()}</span>
        ) : (
          <>
            <span>{m.upgrade_waitingPercent({ percent: Math.round(loading.progress) })}</span>
            <Progress value={loading.progress / 100} label={name} tone="info" />
          </>
        )}
        {arrival.error && <span className="text-danger [overflow-wrap:anywhere]">{localize(arrival.error)}</span>}
      </div>
      {coming && <span className="text-[13px] text-muted">{m.upgrade_thenCompare()}</span>}
      {loading && (
        <Button
          size="sm"
          aria-label={m.upgrade_dismissName({ name: arrival.release })}
          disabled={dismiss.isPending}
          onClick={() => dismiss.mutate()}
        >
          {m.upgrade_dismiss()}
        </Button>
      )}
      <ErrorNote error={dismiss.error} />
    </Panel>
  );
}

/** The downloads asked for here, asked for once: the table and the cards above it read the same. */
export function useArrivals(wanted?: string) {
  return useQuery({
    queryKey: ["library", "upgrade", "arrivals", wanted],
    queryFn: () => getUpgradeArrivals({ data: { wanted } }),
    refetchInterval: (q) => (q.state.data?.some((a) => a.state !== "arrived") ? 5000 : 30_000),
  });
}

/** What still loads, and what arrived to be compared. Gone once there is none. */
export function UpgradeArrivals(props: { wanted?: string; onReplacing: (r: Replacing) => void; onAct: () => void }) {
  const { wanted, onReplacing, onAct } = props;
  const query = useArrivals(wanted);
  const [put, setPut] = useState<Put>();
  const arrivals = query.data ?? [];
  const arrived = arrivals.flatMap((a) => (a.state === "arrived" ? [a] : []));
  return (
    <>
      {put && (
        <p role="status" className="m-0 text-xs text-muted [overflow-wrap:anywhere]">
          {put.folder ? m.upgrade_dismissed({ name: put.release, folder: put.folder }) : m.upgrade_dismissedLater({ name: put.release })}
        </p>
      )}
      <ErrorNote error={query.error} />
      {arrived.length > 0 && (
        <section aria-label={m.upgrade_arrivals()} className="flex flex-col gap-2.5">
          {arrived.map((a) => (
            <ArrivalPanel key={a.downloadId} arrival={a} wanted={wanted} onPut={setPut} onReplacing={onReplacing} onAct={onAct} />
          ))}
        </section>
      )}
      {arrivals.map((a) => a.state !== "arrived" && <Loading key={a.downloadId} arrival={a} onPut={setPut} onAct={onAct} />)}
    </>
  );
}
