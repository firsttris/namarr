import type { ChecksumSettings } from "@namarr/db/types";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Field, inputClass, Select } from "~/components/ui";
import { getChecksumsFn } from "~/functions/checksums.functions";
import { localeOf } from "~/lib/i18n";
import { roundPlan } from "~/lib/night";
import { formatBytes } from "~/lib/transfer";
import * as m from "~/paraglide/messages";

export const CHECK_DEFAULTS: ChecksumSettings = { enabled: false, from: "01:00", to: "06:00", days: 90 };

const DAYS = [30, 90, 180, 365];
const SPEEDS = [10, 25, 50, 100];

const duration = (seconds: number) => {
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes < 60
    ? m.checksum_minutes({ n: minutes })
    : m.checksum_hours({ n: new Intl.NumberFormat(localeOf(), { maximumFractionDigits: 1 }).format(seconds / 3600) });
};

/** The nightly check of the files: when it reads, how fast, and what it has covered. */
export function ChecksumSettingsPanel({
  value,
  onChange,
  told,
}: {
  value: ChecksumSettings;
  onChange: (value: ChecksumSettings) => void;
  /** Whether some notification target is sent the findings. */
  told: boolean;
}) {
  const status = useQuery({ queryKey: ["checksums"], queryFn: () => getChecksumsFn() }).data;
  const set = (patch: Partial<ChecksumSettings>) => onChange({ ...value, ...patch });
  const locale = localeOf();
  const limit = value.mbPerSec ? value.mbPerSec * 1e6 : undefined;
  const measured = status?.run?.rate;
  const rate = limit && measured ? Math.min(limit, measured) : (limit ?? measured);
  const plan = status && value.from && value.to ? roundPlan(status.coverage.bytes, value.days, value, rate) : undefined;
  return (
    <>
      <h2 className="m-0 text-base font-semibold">{m.checksum_title()}</h2>
      <p className="m-0 text-[13px] text-muted">{m.checksum_intro()}</p>
      <label className="flex min-h-8 items-center gap-2 text-[13px] text-soft pointer-coarse:min-h-11">
        <input type="checkbox" className="h-4 w-4" checked={value.enabled} onChange={(e) => set({ enabled: e.target.checked })} />
        {m.checksum_enable()}
      </label>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label={m.checksum_from()} htmlFor="s-check-from">
          <input
            id="s-check-from"
            type="time"
            required
            className={inputClass}
            value={value.from}
            onChange={(e) => set({ from: e.target.value })}
          />
        </Field>
        <Field label={m.checksum_to()} htmlFor="s-check-to">
          <input
            id="s-check-to"
            type="time"
            required
            className={inputClass}
            value={value.to}
            onChange={(e) => set({ to: e.target.value })}
          />
        </Field>
        <Field label={m.checksum_days()} htmlFor="s-check-days">
          <Select id="s-check-days" value={String(value.days)} onChange={(e) => set({ days: Number(e.target.value) })}>
            {[...new Set([...DAYS, value.days])].map((n) => (
              <option key={n} value={n}>
                {n === 1 ? m.checksum_daysValue_one() : m.checksum_daysValue({ n })}
              </option>
            ))}
          </Select>
        </Field>
        <Field label={m.checksum_speed()} htmlFor="s-check-speed">
          <Select
            id="s-check-speed"
            value={String(value.mbPerSec ?? 0)}
            onChange={(e) => set({ mbPerSec: Number(e.target.value) || undefined })}
          >
            <option value="0">{m.checksum_speedFull()}</option>
            {SPEEDS.map((n) => (
              <option key={n} value={n}>
                {n} MB/s
              </option>
            ))}
          </Select>
        </Field>
      </div>
      {status && (
        <p className="m-0 text-[13px] text-muted">
          {m.checksum_serverTime({
            zone: status.timeZone,
            time: new Intl.DateTimeFormat(locale, { timeStyle: "short", timeZone: status.timeZone }).format(status.now),
          })}
        </p>
      )}
      {plan && status && status.coverage.files > 0 && (
        <div className="flex flex-col gap-1 text-[13px]">
          <p className="m-0 text-ink">
            {m.checksum_perNight({ bytes: formatBytes(plan.perNight), total: formatBytes(status.coverage.bytes) })}{" "}
            {plan.seconds === undefined ? m.checksum_speedUnknown() : m.checksum_takes({ time: duration(plan.seconds) })}
          </p>
          {plan.realDays && (
            <p role="status" className="m-0 font-medium text-accent">
              {m.checksum_tooShort({ n: plan.realDays })}
            </p>
          )}
        </div>
      )}
      <p className="m-0 text-[13px] text-muted">{m.checksum_pauses()}</p>
      {value.enabled && !told && <p className="m-0 text-[13px] text-accent">{m.checksum_noTarget()}</p>}
      {status && status.coverage.files > 0 && (status.run || status.live.running) && <Status status={status} days={value.days} />}
    </>
  );
}

function Status({ status, days }: { status: Awaited<ReturnType<typeof getChecksumsFn>>; days: number }) {
  const { coverage, run, live } = status;
  const locale = localeOf();
  const percent = coverage.bytes ? Math.floor((coverage.covered.bytes / coverage.bytes) * 100) : 0;
  const found = (coverage.found.damaged ?? 0) + (coverage.found.unreadable ?? 0);
  return (
    <div className="flex flex-col gap-1 border-t border-row pt-3 text-[13px] text-muted">
      <h3 className="m-0 text-[13px] font-semibold text-soft">{m.checksum_status()}</h3>
      <p className="m-0">
        {coverage.files === 1
          ? m.checksum_covered_one({ percent, n: coverage.covered.files, days })
          : m.checksum_covered({ percent, n: coverage.covered.files, total: coverage.files, days })}
      </p>
      {run?.lastAt && (
        <p className="m-0">
          {(run.files === 1 ? m.checksum_lastRun_one : m.checksum_lastRun)({
            // The server's time, as the window above
            when: new Intl.DateTimeFormat(locale, { dateStyle: "medium", timeStyle: "short", timeZone: status.timeZone }).format(
              run.lastAt,
            ),
            n: run.files,
            bytes: formatBytes(run.bytes),
            found: run.findings,
          })}
        </p>
      )}
      {found > 0 && (
        <p className="m-0">
          <Link to="/library" search={{ health: "damaged" }} className="text-danger underline">
            {found === 1 ? m.checksum_broken_one() : m.checksum_broken({ n: found })}
          </Link>
        </p>
      )}
      {(coverage.found.unstable ?? 0) > 0 && <p className="m-0 text-accent">{m.checksum_shaky({ n: coverage.found.unstable! })}</p>}
      {run?.stopped?.map((folder) => (
        <p key={folder} className="m-0 break-all text-danger">
          {m.checksum_stopped({ folder })}
        </p>
      ))}
      {live.running && (
        <p role="status" className="m-0 break-all text-ink">
          {live.paused
            ? live.paused === "job"
              ? m.checksum_pausedJob()
              : m.checksum_pausedVideo()
            : m.checksum_reading({ file: live.file ?? "" })}
        </p>
      )}
    </div>
  );
}
