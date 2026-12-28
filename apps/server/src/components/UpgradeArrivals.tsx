import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useState } from "react";
import { useConfirm } from "~/components/ConfirmDialog";
import { Button, buttonClass, cx, ErrorNote, Panel, Progress } from "~/components/ui";
import { dismissArrivalFn, getUpgradeArrivals, replaceFilesFn } from "~/functions/upgrade.functions";
import { num } from "~/lib/format";
import { localeOf, useLocalize } from "~/lib/i18n";
import { languageName } from "~/lib/library-health";
import { formatName } from "~/lib/library-savings";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

type Arrival = Awaited<ReturnType<typeof getUpgradeArrivals>>[number];
type Candidate = Extract<Arrival, { state: "arrived" }>["files"][number];
type Facts = Candidate["next"];
type Judgement = Exclude<Candidate["judgement"], "new" | undefined>;

const two = (n: number) => String(n).padStart(2, "0");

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
    case "shorter":
      return m.upgrade_lostShorter();
  }
}

const DOUBTS = {
  short: m.upgrade_doubtShort,
  longer: m.upgrade_doubtLonger,
  noWanted: m.upgrade_doubtNoWanted,
  oldUnreadable: m.upgrade_doubtOldUnreadable,
};
const doubtsOf = (c: Candidate) => (c.judgement && c.judgement !== "new" ? (c.judgement.doubts ?? []) : []);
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

function CandidateCard({ c, ticked, onTick }: { c: Candidate; ticked: boolean; onTick: (on: boolean) => void }) {
  const locale = localeOf();
  const localize = useLocalize();
  const verdict = verdictOf(c);
  const name = codeOf(c);
  const j = c.judgement !== "new" ? c.judgement : undefined;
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
      {c.obstacle && <p className="m-0 text-xs text-accent">{OBSTACLES[c.obstacle]()}</p>}
      {j?.damaged && <p className="m-0 text-xs font-medium text-danger">{DAMAGED[j.damaged]()}</p>}
      {c.deleted && <p className="m-0 text-xs text-accent">{m.upgrade_oldDeleted()}</p>}
      {c.otherEdition && <p className="m-0 text-xs text-accent">{m.upgrade_otherEdition()}</p>}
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
      {c.label && <p className="m-0 text-xs text-accent">{m.upgrade_staleLabel({ label: c.label })}</p>}
      {c.error && <p className="m-0 text-xs text-danger">{localize(c.error)}</p>}
      <table className="w-full table-fixed border-collapse text-left text-xs">
        <thead>
          <tr className="text-dim">
            <th className="w-[26%] py-0.5 pr-2 font-medium" />
            <th className="py-0.5 pr-2 font-medium">{m.upgrade_now()}</th>
            <th className="py-0.5 font-medium">{m.upgrade_new()}</th>
          </tr>
        </thead>
        <tbody>
          {rows(c.old, c.next, locale).map((r) => (
            <tr key={r.name} className="align-top">
              <th className="py-0.5 pr-2 font-normal text-muted">{r.name}</th>
              <td className="py-0.5 pr-2 text-muted [overflow-wrap:anywhere]">{r.old || "–"}</td>
              <td className={cx("py-0.5 [overflow-wrap:anywhere]", r.old === r.next ? "text-muted" : "font-medium text-ink")}>
                {r.next || "–"}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </li>
  );
}

/** A download that was put away, for the note that says where its files are. */
type Put = Pick<Arrival, "release" | "folder">;

function ArrivalPanel({
  arrival,
  wanted,
  onPut,
}: {
  arrival: Extract<Arrival, { state: "arrived" }>;
  wanted?: string;
  onPut: (put: Put) => void;
}) {
  const qc = useQueryClient();
  const localize = useLocalize();
  const [ask, dialog] = useConfirm();
  const [chosen, setChosen] = useState<Record<number, boolean>>({});
  const isTicked = (c: Candidate) => tickable(c) && (chosen[c.itemId] ?? sure(c));
  const picked = arrival.files.filter(isTicked);
  const refresh = () => qc.invalidateQueries({ queryKey: ["library"] });
  const replace = useMutation({
    mutationFn: (files: Candidate[]) =>
      replaceFilesFn({ data: { downloadId: arrival.downloadId, wanted, picks: files.map((c) => ({ itemId: c.itemId, seen: c.seen! })) } }),
    onSettled: () => {
      setChosen({});
      void refresh();
    },
  });
  const dismiss = useMutation({
    mutationFn: () => dismissArrivalFn({ data: { downloadId: arrival.downloadId } }),
    onSuccess: () => {
      onPut(arrival);
      return refresh();
    },
  });

  const confirm = async () => {
    const losses = picked.flatMap((c) =>
      c.judgement && c.judgement !== "new" ? c.judgement.losses.map((l) => `${codeOf(c)}: ${lossText(l)}`) : [],
    );
    // What is not clearly better is said again before anything moves
    const open = picked.flatMap((c) => {
      const unclear = c.judgement && c.judgement !== "new" && c.judgement.verdict !== "better";
      const notes = [
        ...(unclear ? [verdictOf(c)!.text] : []),
        ...doubtsOf(c).map((d) => DOUBTS[d]()),
        ...(c.deleted ? [m.upgrade_oldDeleted()] : []),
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
    if (ok !== null) replace.mutate(picked);
  };

  return (
    <Panel>
      <Head arrival={arrival} />
      {arrival.files.length === 0 ? (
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
        <div className="flex flex-wrap items-center gap-2">
          <Button variant="accent" size="sm" disabled={!picked.length || replace.isPending} onClick={() => void confirm()}>
            {replace.isPending ? m.upgrade_replacing() : m.upgrade_replace({ n: picked.length })}
          </Button>
          <Button size="sm" disabled={dismiss.isPending} onClick={() => dismiss.mutate()}>
            {m.upgrade_keepOld()}
          </Button>
          {arrival.jobId && (
            <Link to="/jobs/$jobId" params={{ jobId: String(arrival.jobId) }} className={buttonClass({ size: "sm" })}>
              {m.upgrade_job()}
            </Link>
          )}
          <span className="text-xs text-dim">{m.upgrade_keepOldHint()}</span>
        </div>
      </div>
      {dialog}
    </Panel>
  );
}

const Head = ({ arrival }: { arrival: Arrival }) => (
  <div className="flex flex-col gap-0.5 px-4 py-3 sm:px-5">
    <h3 className="m-0 text-sm font-semibold">
      {arrival.titleId ? (
        <Link to="/library/$titleId" params={{ titleId: String(arrival.titleId) }} className="text-strong">
          {arrival.title}
        </Link>
      ) : (
        arrival.title
      )}
    </h3>
    <span className="font-mono text-xs text-muted [overflow-wrap:anywhere]">{arrival.release}</span>
  </div>
);

/** Still on its way, or not coming: then it says why and can be put away. */
function Loading({ arrival, onPut }: { arrival: Extract<Arrival, { state: "loading" }>; onPut: (put: Put) => void }) {
  const qc = useQueryClient();
  const localize = useLocalize();
  const dismiss = useMutation({
    mutationFn: () => dismissArrivalFn({ data: { downloadId: arrival.downloadId } }),
    onSuccess: () => {
      onPut(arrival);
      return qc.invalidateQueries({ queryKey: ["library"] });
    },
  });
  return (
    <div role="status" className="flex flex-col items-start gap-1.5 px-4 pb-3 text-xs text-muted sm:px-5">
      {arrival.gone ? (
        <span className="text-danger">{m.upgrade_downloadGone()}</span>
      ) : arrival.failed ? (
        <span className="text-danger">{m.upgrade_downloadFailed()}</span>
      ) : arrival.progress === null ? (
        m.upgrade_waiting()
      ) : (
        <>
          <span>{m.upgrade_waitingPercent({ percent: Math.round(arrival.progress) })}</span>
          <div className="w-full">
            <Progress value={arrival.progress / 100} label={arrival.title} />
          </div>
        </>
      )}
      {arrival.error && <span className="text-danger [overflow-wrap:anywhere]">{localize(arrival.error)}</span>}
      <ErrorNote error={dismiss.error} />
      <Button
        size="sm"
        aria-label={m.upgrade_dismissName({ name: arrival.release })}
        disabled={dismiss.isPending}
        onClick={() => dismiss.mutate()}
      >
        {m.upgrade_dismiss()}
      </Button>
    </div>
  );
}

/** The downloads asked for here: what still loads, and what arrived to be compared. Gone once there is none. */
export function UpgradeArrivals({ wanted }: { wanted?: string }) {
  const query = useQuery({
    queryKey: ["library", "upgrade", "arrivals", wanted],
    queryFn: () => getUpgradeArrivals({ data: { wanted } }),
    refetchInterval: (q) => (q.state.data?.some((a) => a.state !== "arrived") ? 5000 : 30_000),
  });
  const [put, setPut] = useState<Put>();
  const arrivals = query.data ?? [];
  const note = put && (
    <p role="status" className="m-0 text-xs text-muted [overflow-wrap:anywhere]">
      {put.folder ? m.upgrade_dismissed({ name: put.release, folder: put.folder }) : m.upgrade_dismissedLater({ name: put.release })}
    </p>
  );
  if (!arrivals.length)
    return (
      <>
        {note}
        <ErrorNote error={query.error} />
      </>
    );
  return (
    <section aria-label={m.upgrade_arrivals()} className="flex flex-col gap-2.5">
      <h2 className="m-0 text-base font-semibold">{m.upgrade_arrivals()}</h2>
      {note}
      {arrivals.map((a) =>
        a.state === "arrived" ? (
          <ArrivalPanel key={a.downloadId} arrival={a} wanted={wanted} onPut={setPut} />
        ) : (
          <Panel key={a.downloadId}>
            <Head arrival={a} />
            {a.state === "reading" ? (
              <p role="status" className="m-0 px-4 pb-3 text-xs text-muted sm:px-5">
                {m.upgrade_reading()}
              </p>
            ) : (
              <Loading arrival={a} onPut={setPut} />
            )}
          </Panel>
        ),
      )}
    </section>
  );
}
