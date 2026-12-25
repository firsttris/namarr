import type { FolderKind, LibraryFolder, SeriesProvider, WatchFolder } from "@namarr/db/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ReactNode, useId, useState } from "react";
import { getSettingsFn, hideFirstSteps, saveSettings, saveWatchFolder } from "~/functions/library.functions";
import { pickMsg } from "~/lib/i18n";
import { msgGroup } from "~/lib/msg-groups";
import * as m from "~/paraglide/messages";
import { ExistingFiles, useExisting } from "./ExistingFiles";
import { PathInput } from "./PathInput";
import { type Access, SourceAccess } from "./SourceAccess";
import { Button, buttonClass, cx, ErrorNote, Field, Panel, Select } from "./ui";

export type Steps = { source: boolean; library: boolean; watch: boolean };

/** Sources for the first start: AniDB is one for a single watch folder, and TVmaze knows no movies. */
const SOURCES = ["tmdb", "tvdb"] as const;
const nameOf = (p: string) => p.split("/").filter(Boolean).at(-1) ?? p;

/** Adds folders to the settings as they are now; one that is there already gets the kind. */
async function addFolders(add: { path: string; kind: FolderKind }[]) {
  const { folders } = await getSettingsFn();
  const next: LibraryFolder[] = [...folders];
  for (const { path: raw, kind } of add) {
    const path = raw.trim().replace(/(.)\/+$/, "$1");
    // One folder may hold series and movies: then it is listed once for each
    const at = next.findIndex((f) => f.path === path && (kind === "folder" || f.kind === "folder" || f.kind === kind));
    const isDefault = kind !== "folder" && !next.some((f) => f.kind === kind && f.default);
    if (at < 0) next.push({ path, name: nameOf(path), kind, default: isDefault || undefined });
    else if (kind !== "folder") next[at] = { ...next[at]!, kind, default: isDefault || undefined };
  }
  await saveSettings({ data: { folders: next } });
}

/** The first start, on the start page: source, library, watch folder, one after the other. */
export function FirstSteps({ steps }: { steps: Steps }) {
  const qc = useQueryClient();
  const headingId = useId();
  const settings = useQuery({ queryKey: ["settings"], queryFn: () => getSettingsFn() });
  const refresh = () => {
    qc.invalidateQueries({ queryKey: ["dashboard"] });
    qc.invalidateQueries({ queryKey: ["settings"] });
    qc.invalidateQueries({ queryKey: ["watch"] });
  };
  const hide = useMutation({ mutationFn: () => hideFirstSteps(), onSuccess: refresh });
  const [watched, setWatched] = useState<WatchFolder>();
  const existing = useExisting(watched?.id);
  const current = !steps.source ? "source" : !steps.library ? "library" : !steps.watch ? "watch" : null;
  const list = [
    { id: "source", title: m.first_source(), text: m.first_sourceText() },
    { id: "library", title: m.first_library(), text: m.first_libraryText() },
    { id: "watch", title: m.first_watch(), text: m.first_watchText() },
  ] as const;

  return (
    <Panel aria-labelledby={headingId} className="flex flex-col border-accent/40">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-line px-4 py-4 sm:px-5">
        <div className="flex min-w-0 flex-grow basis-60 flex-col gap-1">
          <h2 id={headingId} className="m-0 text-base font-semibold">
            {current ? m.first_title() : m.first_doneTitle()}
          </h2>
          <p className="m-0 text-[13px] text-muted">{current ? m.first_intro() : m.first_doneText()}</p>
        </div>
        {/* With files in the new folder their preview is the way on, not an empty workbench */}
        {!current && !existing.isLoading && !existing.data && (
          <Link to="/rename" className={buttonClass({ variant: "accent" })}>
            {m.first_toWorkbench()}
          </Link>
        )}
        <Button onClick={() => hide.mutate()} disabled={hide.isPending}>
          {current ? m.first_hide() : m.common_close()}
        </Button>
      </div>
      <ErrorNote error={hide.error} />
      {!current && watched && (
        <div className="border-b border-line px-4 py-3 empty:hidden sm:px-5">
          <ExistingFiles folder={watched} primary />
        </div>
      )}
      <ol className="m-0 flex list-none flex-col p-0">
        {list.map(({ id, title, text }, i) => (
          <li
            key={id}
            aria-current={id === current ? "step" : undefined}
            className="flex gap-3.5 border-b border-row px-4 py-4 last:border-b-0 sm:px-5"
          >
            <span
              aria-hidden="true"
              className={cx(
                "flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-full text-[13px] font-semibold",
                steps[id] ? "bg-ok/15 text-ok" : id === current ? "bg-accent-fill text-accent-ink" : "bg-active text-muted",
              )}
            >
              {steps[id] ? "✓" : i + 1}
            </span>
            <div className="flex min-w-0 flex-grow flex-col gap-3">
              <div className="flex flex-col gap-0.5 pt-0.5">
                <h3 className={cx("m-0 text-sm font-semibold", id !== current && "text-muted")}>
                  {title}
                  {steps[id] && <span className="sr-only"> ({m.first_stepDone()})</span>}
                </h3>
                {id === current && <p className="m-0 text-[13px] text-muted">{text}</p>}
              </div>
              {id === current && settings.data && (
                <>
                  {id === "source" && <SourceStep stored={settings.data} onDone={refresh} />}
                  {id === "library" && <LibraryStep onDone={refresh} />}
                  {id === "watch" && (
                    <WatchStep
                      onDone={(folder) => {
                        setWatched(folder);
                        refresh();
                      }}
                    />
                  )}
                </>
              )}
            </div>
          </li>
        ))}
      </ol>
    </Panel>
  );
}

/** One step's form: saving goes on to the next step, a refusal stays here with its reason. */
function StepForm({ save, disabled, children }: { save: () => Promise<unknown>; disabled: boolean; children: ReactNode }) {
  const mutation = useMutation({ mutationFn: save });
  return (
    <form
      className="flex flex-col gap-3.5"
      onSubmit={(e) => {
        e.preventDefault();
        mutation.mutate();
      }}
    >
      {children}
      <ErrorNote error={mutation.error} />
      <div>
        <Button type="submit" variant="accent" disabled={disabled || mutation.isPending}>
          {m.first_next()}
        </Button>
      </div>
    </form>
  );
}

function SourceStep({ stored, onDone }: { stored: Awaited<ReturnType<typeof getSettingsFn>>; onDone: () => void }) {
  const [source, setSource] = useState<SeriesProvider>("tmdb");
  const [access, setAccess] = useState<Access>({ tmdbApiKey: "", tvdbApiKey: "", tvdbPin: "", anidbClient: "", anidbClientVersion: "" });
  return (
    <StepForm
      disabled={source === "tvdb" ? !access.tvdbApiKey && !stored.hasTvdbKey : !access.tmdbApiKey && !stored.hasTmdbKey}
      save={async () => {
        await saveSettings({
          data: {
            seriesProvider: source,
            movieProvider: source === "tvdb" ? "tvdb" : "tmdb",
            tmdbApiKey: access.tmdbApiKey || undefined,
            tvdbApiKey: access.tvdbApiKey || undefined,
            tvdbPin: access.tvdbPin || undefined,
          },
        });
        onDone();
      }}
    >
      <Field label={m.first_sourceLabel()} htmlFor="first-source" hint={pickMsg(msgGroup.settings_providerHint, source)}>
        <Select id="first-source" value={source} onChange={(e) => setSource(e.target.value as SeriesProvider)}>
          {SOURCES.map((p) => (
            <option key={p} value={p}>
              {pickMsg(msgGroup.providers, p)}
            </option>
          ))}
        </Select>
      </Field>
      <SourceAccess source={source} access={access} stored={stored} onChange={(patch) => setAccess((a) => ({ ...a, ...patch }))} />
    </StepForm>
  );
}

function LibraryStep({ onDone }: { onDone: () => void }) {
  const [series, setSeries] = useState("");
  const [movies, setMovies] = useState("");
  return (
    <StepForm
      disabled={!series.trim() && !movies.trim()}
      save={async () => {
        await addFolders([
          ...(series.trim() ? [{ path: series, kind: "series" as const }] : []),
          ...(movies.trim() ? [{ path: movies, kind: "movies" as const }] : []),
        ]);
        onDone();
      }}
    >
      <Field label={m.first_seriesFolder()} htmlFor="first-series">
        <PathInput id="first-series" scope="all" value={series} onChange={setSeries} placeholder="/tv" label={m.first_seriesFolder()} />
      </Field>
      <Field label={m.first_moviesFolder()} htmlFor="first-movies">
        <PathInput id="first-movies" scope="all" value={movies} onChange={setMovies} placeholder="/movies" label={m.first_moviesFolder()} />
      </Field>
    </StepForm>
  );
}

function WatchStep({ onDone }: { onDone: (folder?: WatchFolder) => void }) {
  const [path, setPath] = useState("");
  return (
    <StepForm
      disabled={!path.trim()}
      save={async () => {
        const folder = path.trim().replace(/(.)\/+$/, "$1");
        await addFolders([{ path: folder, kind: "folder" }]);
        // Nothing moves unasked at the start: every file waits in the inbox until the user trusts the matches.
        const saved = await saveWatchFolder({
          data: { name: nameOf(folder), path: folder, targets: {}, options: {}, autoThreshold: null, stableSeconds: 30, enabled: true },
        });
        onDone(saved);
      }}
    >
      <Field label={m.first_watchFolder()} htmlFor="first-watch" hint={m.first_watchHint()}>
        <PathInput id="first-watch" scope="all" value={path} onChange={setPath} placeholder="/downloads" label={m.first_watchFolder()} />
      </Field>
    </StepForm>
  );
}
