import { WATCH_ACTIONS } from "@namarr/core/fileops";
import { FORMAT_KINDS, formatsOf, resolveFormats, type WatchFolder } from "@namarr/db/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute } from "@tanstack/react-router";
import { useState } from "react";
import { useConfirm, useLeaveGuard } from "~/components/ConfirmDialog";
import { ExistingFiles } from "~/components/ExistingFiles";
import { PathInput } from "~/components/PathInput";
import { TargetFields } from "~/components/TargetFields";
import { UnpackSwitch } from "~/components/UnpackSwitch";
import { Button, Chip, cx, ErrorNote, Field, inputClass, PageHeader, Panel, Select } from "~/components/ui";
import { getSettingsFn, getWatchFolders, removeWatchFolder, saveWatchFolder } from "~/functions/library.functions";
import { ago, pct } from "~/lib/format";
import { pickMsg, useLocalize } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import { SERIES_SOURCES } from "~/lib/providers";
import * as m from "~/paraglide/messages";

export const Route = createFileRoute("/watch")({
  loader: () => getWatchFolders(),
  component: Watch,
});

type Draft = Pick<WatchFolder, "name" | "path" | "targets" | "options" | "autoThreshold" | "stableSeconds" | "enabled"> & {
  id?: number;
};
const EMPTY: Draft = { name: "", path: "", targets: {}, options: {}, autoThreshold: 0.9, stableSeconds: 30, enabled: true };

function Watch() {
  const localize = useLocalize();
  const initial = Route.useLoaderData();
  const qc = useQueryClient();
  const { data = initial } = useQuery({ queryKey: ["watch"], queryFn: () => getWatchFolders(), initialData: initial });
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => getSettingsFn() });
  const folders = settings.data?.folders ?? [];
  const stored = { formats: settings.data?.formats ?? [], defaultFormats: settings.data?.defaultFormats ?? {} };
  /** Where a watch folder's files go, for its card: its own folders, else the defaults. */
  const targetsOf = (f: Pick<WatchFolder, "targets" | "options">) => {
    const fallback = (kind: "movies" | "series" | "music") => folders.find((x) => x.kind === kind && x.default)?.path;
    const movie = f.targets.movie ?? fallback("movies");
    const series = f.targets.series ?? fallback("series");
    if (f.options.media === "music") return f.targets.music ?? fallback("music") ?? "–";
    return movie === series ? (movie ?? "–") : `${m.targets_movies()} ${movie ?? "–"} · ${m.targets_series()} ${series ?? "–"}`;
  };
  const setOptions = (d: Draft, options: Partial<Draft["options"]>) => setDraft({ ...d, options: { ...d.options, ...options } });
  const [draft, setDraft] = useState<Draft | null>(null);
  const done = () => {
    qc.invalidateQueries({ queryKey: ["watch"] });
    qc.invalidateQueries({ queryKey: ["dashboard"] });
    setDraft(null);
  };
  const [created, setCreated] = useState<WatchFolder | null>(null);
  const save = useMutation({
    mutationFn: (d: Draft) => saveWatchFolder({ data: d }),
    onSuccess: (saved, d) => {
      done();
      if (!d.id && saved) setCreated(saved);
    },
  });
  const remove = useMutation({ mutationFn: (id: number) => removeWatchFolder({ data: { id } }), onSuccess: done });
  const [ask, confirmDialog] = useConfirm();
  // The form as it was opened: leaving it changed asks first.
  const [opened, setOpened] = useState<string | null>(null);
  const dirty = draft !== null && JSON.stringify(draft) !== opened;
  useLeaveGuard(dirty, ask);
  const open = (d: Draft) => {
    setDraft(d);
    setOpened(JSON.stringify(d));
  };
  const askRemove = async (f: WatchFolder) => {
    const ok = await ask({ title: m.watch_confirmRemove({ name: f.name }), body: m.watch_confirmRemoveBody(), confirm: m.common_remove() });
    if (ok !== null) remove.mutate(f.id);
  };

  return (
    <>
      <PageHeader title={m.watch_title()} subtitle={m.watch_subtitle()}>
        <Button variant="accent" size="lg" onClick={() => open({ ...EMPTY })}>
          {m.watch_create()}
        </Button>
      </PageHeader>
      <ErrorNote error={save.error ?? remove.error} />
      {created && !draft && data.some((f) => f.id === created.id) && <ExistingFiles folder={created} />}
      {draft && (
        <Panel>
          <form
            className="grid gap-4 p-4 sm:p-5 md:grid-cols-2"
            onSubmit={(e) => {
              e.preventDefault();
              save.mutate(draft);
            }}
          >
            <Field label={m.common_name()} htmlFor="w-name">
              <input
                id="w-name"
                className={inputClass}
                value={draft.name}
                onChange={(e) => setDraft({ ...draft, name: e.target.value })}
                required
              />
            </Field>
            <Field label={m.watch_folder()} htmlFor="w-path">
              <PathInput
                id="w-path"
                label={m.watch_folder()}
                placeholder="/data/downloads/tv"
                value={draft.path}
                onChange={(path) => setDraft({ ...draft, path })}
                required
              />
            </Field>
            <Field label={m.watch_media()} htmlFor="w-media">
              <Select
                id="w-media"
                value={draft.options.media ?? "video"}
                onChange={(e) => setOptions(draft, { media: e.target.value === "music" ? "music" : undefined })}
              >
                <option value="video">{m.media_video()}</option>
                <option value="music">{m.media_music()}</option>
              </Select>
            </Field>
            <TargetFields
              idPrefix="w-target"
              mode="media"
              media={draft.options.media ?? "video"}
              targets={draft.targets}
              folders={folders}
              onChange={(targets) => setDraft({ ...draft, targets })}
            />
            {FORMAT_KINDS.filter((kind) => (kind === "album") === (draft.options.media === "music")).map((kind) => (
              <Field
                key={kind}
                label={kind === "movie" ? m.watch_formatMovies() : kind === "series" ? m.watch_formatSeries() : m.watch_formatAlbums()}
                htmlFor={`w-format-${kind}`}
              >
                <Select
                  id={`w-format-${kind}`}
                  value={draft.options.formats?.[kind] ?? ""}
                  onChange={(e) => setOptions(draft, { formats: { ...draft.options.formats, [kind]: e.target.value || undefined } })}
                >
                  <option value="">{m.common_fromSettings({ name: resolveFormats(stored)[kind].name })}</option>
                  {formatsOf(stored, kind).map((f) => (
                    <option key={f.id} value={f.id}>
                      {f.name}
                    </option>
                  ))}
                </Select>
              </Field>
            ))}
            <Field label={m.watch_ruleSet()} htmlFor="w-rules" hint={m.watch_ruleSetHint()}>
              <Select
                id="w-rules"
                value={draft.options.ruleSet ?? ""}
                onChange={(e) => setOptions(draft, { ruleSet: e.target.value || undefined })}
              >
                <option value="">{m.watch_ruleSetNone()}</option>
                {(settings.data?.ruleSets ?? []).map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={m.common_seriesSource()} htmlFor="w-provider">
              <Select
                id="w-provider"
                value={draft.options.provider ?? ""}
                onChange={(e) => setOptions(draft, { provider: (e.target.value || undefined) as Draft["options"]["provider"] })}
              >
                <option value="">
                  {m.common_fromSettings({ name: pickMsg(msgGroup.providers, settings.data?.seriesProvider ?? "tmdb") })}
                </option>
                {SERIES_SOURCES.map((p) => (
                  <option key={p} value={p}>
                    {pickMsg(msgGroup.providers, p)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={m.common_action()} htmlFor="w-action">
              <Select
                id="w-action"
                value={draft.options.action ?? "move"}
                onChange={(e) => setOptions(draft, { action: e.target.value as Draft["options"]["action"] })}
              >
                {WATCH_ACTIONS.map((a) => (
                  <option key={a} value={a}>
                    {pickMsg(msgGroup.actions, a)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={m.common_conflicts()} htmlFor="w-conflict">
              <Select
                id="w-conflict"
                value={draft.options.conflictPolicy ?? "skip"}
                onChange={(e) => setOptions(draft, { conflictPolicy: e.target.value as Draft["options"]["conflictPolicy"] })}
              >
                {Object.entries(msgGroup.conflictPolicies).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v()}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={m.watch_autoFrom()} htmlFor="w-auto">
              <Select
                id="w-auto"
                value={draft.autoThreshold === null ? "never" : String(draft.autoThreshold)}
                onChange={(e) => setDraft({ ...draft, autoThreshold: e.target.value === "never" ? null : Number(e.target.value) })}
              >
                <option value="0.95">{pct(0.95)}</option>
                <option value="0.9">{m.watch_recommended({ pct: pct(0.9) })}</option>
                <option value="0.8">{pct(0.8)}</option>
                <option value="never">{m.watch_alwaysReview()}</option>
              </Select>
            </Field>
            <Field label={m.watch_stable()} htmlFor="w-stable">
              <input
                id="w-stable"
                type="number"
                min={1}
                max={3600}
                required
                className={inputClass}
                value={draft.stableSeconds}
                onChange={(e) => setDraft({ ...draft, stableSeconds: Number(e.target.value) })}
              />
            </Field>
            <Field label={m.watch_poll()} htmlFor="w-poll" hint={m.watch_pollHint()}>
              <Select
                id="w-poll"
                value={draft.options.poll ? "always" : ""}
                onChange={(e) => setOptions(draft, { poll: e.target.value === "always" || undefined })}
              >
                <option value="">{m.watch_pollAuto()}</option>
                <option value="always">{m.watch_pollAlways()}</option>
              </Select>
            </Field>
            <UnpackSwitch
              id="w-unpack"
              checked={draft.options.unpack === true}
              onChange={(on) => setOptions(draft, { unpack: on || undefined })}
            />
            {draft.options.media === "music" && (
              <>
                <label className="flex min-h-9 items-center gap-2 text-[13px] text-soft">
                  <input
                    type="checkbox"
                    checked={draft.options.tags === true}
                    onChange={(e) => setOptions(draft, { tags: e.target.checked || undefined })}
                  />
                  {m.watch_writeTags()}
                </label>
                <label className="flex min-h-9 items-center gap-2 text-[13px] text-soft">
                  <input
                    type="checkbox"
                    checked={draft.options.cover === true}
                    onChange={(e) => setOptions(draft, { cover: e.target.checked || undefined })}
                  />
                  {m.watch_loadCover()}
                </label>
              </>
            )}
            <label className="flex min-h-9 items-center gap-2 text-[13px] text-soft">
              <input type="checkbox" checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} />
              {m.watch_enabled()}
            </label>
            <div className="flex flex-wrap items-center gap-2 md:col-span-2">
              <Button type="submit" variant="accent" size="lg" disabled={save.isPending}>
                {m.common_save()}
              </Button>
              <Button size="lg" onClick={() => setDraft(null)}>
                {m.common_cancel()}
              </Button>
              {dirty && (
                <span role="status" className="text-sm text-accent">
                  {m.unsaved_note()}
                </span>
              )}
            </div>
          </form>
        </Panel>
      )}
      {/* One row per folder over the full width, like the jobs on the dashboard and the history. */}
      {data.length === 0 && !draft && <Panel className="p-6 text-sm text-muted">{m.watch_none()}</Panel>}
      {confirmDialog}
      {data.length > 0 && (
        <Panel aria-label={m.watch_title()}>
          {data.map((f) => (
            <div
              key={f.id}
              className="grid gap-3 border-b border-row px-4 py-4 last:border-b-0 sm:px-5 lg:grid-cols-[minmax(0,1fr)_auto_auto] lg:items-center lg:gap-6"
            >
              <div className="flex min-w-0 flex-col gap-1">
                <div className="flex flex-wrap items-center gap-2">
                  <span className={cx("h-2 w-2 flex-shrink-0 rounded-full", f.enabled ? "bg-ok" : "bg-faint")} />
                  <span className="text-sm font-semibold">{f.name}</span>
                  <span className="text-xs text-muted">
                    {!f.enabled ? m.watch_paused() : f.lastEventAt ? m.watch_lastEvent({ when: ago(f.lastEventAt) }) : m.watch_never()}
                  </span>
                </div>
                <div className="font-mono text-xs [overflow-wrap:anywhere] text-soft" title={`${f.path} → ${targetsOf(f)}`}>
                  {f.path} → {targetsOf(f)}
                </div>
                {f.problem && (
                  <p role="alert" className="m-0 text-[13px] text-danger [overflow-wrap:anywhere]">
                    {localize(f.problem)}
                  </p>
                )}
              </div>
              <div className="flex flex-wrap gap-1.5">
                <Chip>{f.autoThreshold === null ? m.watch_alwaysReview() : m.dashboard_autoFrom({ pct: pct(f.autoThreshold) })}</Chip>
                <Chip>{m.dashboard_stableSeconds({ n: f.stableSeconds })}</Chip>
                <Chip>{pickMsg(msgGroup.actions, f.options.action ?? "move")}</Chip>
                {f.options.unpack && <Chip>{m.watch_unpack()}</Chip>}
                <Chip>
                  {(() => {
                    const fm = resolveFormats(stored, f.options.formats);
                    if (f.options.media === "music") return fm.album.name;
                    return fm.movie.name === fm.series.name ? fm.movie.name : `${fm.movie.name} · ${fm.series.name}`;
                  })()}
                </Chip>
              </div>
              <div className="flex flex-wrap gap-2 lg:justify-end">
                <Button size="sm" onClick={() => open({ ...f })}>
                  {m.common_edit()}
                </Button>
                <Button size="sm" onClick={() => save.mutate({ ...f, enabled: !f.enabled })}>
                  {f.enabled ? m.watch_pause() : m.watch_activate()}
                </Button>
                <Button size="sm" onClick={() => askRemove(f)} aria-label={m.folders_remove({ name: f.name })}>
                  {m.common_remove()}
                </Button>
              </div>
            </div>
          ))}
        </Panel>
      )}
    </>
  );
}
