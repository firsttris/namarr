import type { ChecksumSettings, LibraryFolder, MovieProvider, NotificationEvent, SeriesProvider, Settings } from "@namarr/db/types";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { createFileRoute, useNavigate, useRouter } from "@tanstack/react-router";
import { useRef, useState } from "react";
import { AcoustIdSettings } from "~/components/AcoustIdSettings";
import { ApiTokens } from "~/components/ApiTokens";
import { CHECK_DEFAULTS, ChecksumSettingsPanel } from "~/components/ChecksumSettings";
import { ClaudeConnector } from "~/components/ClaudeConnector";
import { useConfirm, useLeaveGuard } from "~/components/ConfirmDialog";
import { FolderList } from "~/components/FolderList";
import { ChevronIcon, XIcon } from "~/components/icons";
import { KeepLanguages } from "~/components/KeepLanguages";
import { ScanOptions } from "~/components/LibraryRefresh";
import { RatingSources } from "~/components/RatingSources";
import { RememberedMatches } from "~/components/RememberedMatches";
import { SegmentSources } from "~/components/SegmentSources";
import { type Access, SourceAccess } from "~/components/SourceAccess";
import { SubtitleSettings } from "~/components/SubtitleSettings";
import { Tabs, tabId, tabPanelId } from "~/components/Tabs";
import { ThemeSongs } from "~/components/ThemeSongs";
import { Button, cx, ErrorNote, Field, inputClass, PageHeader, Panel, Select } from "~/components/ui";
import { WatchPeople } from "~/components/WatchPeople";
import { authStatus, changePassword } from "~/functions/auth.functions";
import { desktopInfo, quitDesktop, setDesktopAutostart } from "~/functions/desktop.functions";
import { getSettingsFn, saveSettings, testLibraryRefresh, testNotification, testQuasarrFn } from "~/functions/library.functions";
import { LANGS, type Lang, pickMsg, useLang, useLocalize } from "~/lib/i18n";
import { useListKeys } from "~/lib/keys";
import { msgGroup } from "~/lib/msg-groups";
import { MOVIE_SOURCES, SERIES_SOURCES } from "~/lib/providers";
import { type Search, searchEnum } from "~/lib/search";
import * as m from "~/paraglide/messages";

const NOTIFY_EVENTS: [NotificationEvent, () => string][] = [
  ["job", m.settings_notifyJob],
  ["inbox", m.settings_notifyInbox],
  ["damage", m.settings_notifyDamage],
];
type Target = Settings["notifications"][number];
/** Unset events: every event (targets from before the choice). */
const wants = (t: Target, event: NotificationEvent) => (t.events ?? NOTIFY_EVENTS.map(([e]) => e)).includes(event);
const toggleEvent = (t: Target, event: NotificationEvent, on: boolean): NotificationEvent[] =>
  NOTIFY_EVENTS.map(([e]) => e).filter((e) => (e === event ? on : wants(t, e)));

const TABS = [
  "metadata",
  "folders",
  "subtitles",
  "tracks",
  "check",
  "quasarr",
  "refresh",
  "notifications",
  "account",
  "api",
  "desktop",
] as const;
type Tab = (typeof TABS)[number];
const searchTab = searchEnum(TABS);

/** The props that make a panel the content of its tab; hidden panels keep their state and stay in the form. */
const tabPanel = (id: Tab, current: Tab) => ({
  role: "tabpanel",
  id: tabPanelId("settings", id),
  "aria-labelledby": tabId("settings", id),
  hidden: id !== current,
});

export const Route = createFileRoute("/settings")({
  validateSearch: (s: Search): { tab?: Tab } => ({ tab: searchTab(s.tab) }),
  // The account's name too: its tab is there from the first render on
  loader: async () => {
    const [settings, auth] = await Promise.all([getSettingsFn(), authStatus()]);
    return { ...settings, account: auth.user };
  },
  component: SettingsPage,
});

/** Stored keys are never sent to the browser: their fields start empty and keep what is stored. */
const NO_SECRETS = { tmdbApiKey: "", tvdbApiKey: "", tvdbPin: "" };

function SettingsPage() {
  const { lang, setLang } = useLang();
  const initial = Route.useLoaderData();
  const router = useRouter();
  const navigate = useNavigate({ from: Route.fullPath });
  const desktop = useQuery({ queryKey: ["desktop"], queryFn: () => desktopInfo() });
  const tabs: { id: Tab; label: string }[] = [
    { id: "metadata", label: m.settings_metadata() },
    { id: "folders", label: m.settings_folders() },
    { id: "subtitles", label: m.subtitles_title() },
    { id: "tracks", label: m.settings_tracks() },
    { id: "check", label: m.checksum_title() },
    { id: "quasarr", label: m.settings_quasarr() },
    { id: "refresh", label: m.settings_refresh() },
    { id: "notifications", label: m.settings_notifications() },
    // The account of a server installation; the desktop app and a proxy-only login have none
    ...(initial.account ? [{ id: "account" as const, label: m.settings_account() }] : []),
    { id: "api", label: m.settings_api() },
    ...(desktop.data?.desktop ? [{ id: "desktop" as const, label: m.settings_desktop() }] : []),
  ];
  const requested = Route.useSearch().tab ?? "metadata";
  const tab = tabs.some((t) => t.id === requested) ? requested : "metadata";
  const qc = useQueryClient();
  const [seriesProvider, setSeriesProvider] = useState<SeriesProvider>(initial.seriesProvider ?? "tmdb");
  const [movieProvider, setMovieProvider] = useState<MovieProvider>(initial.movieProvider ?? "tmdb");
  const [access, setAccess] = useState<Access>({
    ...NO_SECRETS,
    anidbClient: initial.anidbClient ?? "",
    anidbClientVersion: initial.anidbClientVersion ?? "1",
  });
  const editAccess = (patch: Partial<Access>) => setAccess((a) => ({ ...a, ...patch }));
  const [omdbApiKey, setOmdbApiKey] = useState("");
  const [acoustId, setAcoustId] = useState({ apiKey: "", userKey: "" });
  const [otherOpen, setOtherOpen] = useState(false);
  const [language, setLanguage] = useState(initial.language);
  const [folders, setFolders] = useState<LibraryFolder[]>(initial.folders);
  const [notifications, setNotifications] = useState<Settings["notifications"]>(initial.notifications);
  const [publicUrl, setPublicUrl] = useState(initial.publicUrl ?? "");
  const [refresh, setRefresh] = useState<Settings["libraryRefresh"]>(initial.libraryRefresh);
  const [subtitles, setSubtitles] = useState<Settings["subtitles"]>(initial.subtitles);
  const [keepLanguages, setKeepLanguages] = useState(initial.keepLanguages ?? []);
  const [checksums, setChecksums] = useState<ChecksumSettings>(initial.checksums ?? CHECK_DEFAULTS);
  const [themeDownload, setThemeDownload] = useState(initial.themeDownload ?? false);
  const [libraryScanHours, setLibraryScanHours] = useState<number>(initial.libraryScanHours ?? 0);
  const [quasarrUrl, setQuasarrUrl] = useState(initial.quasarr?.url ?? "");
  const [quasarrApiKey, setQuasarrApiKey] = useState("");
  const [quasarrPathMap, setQuasarrPathMap] = useState<[string, string][]>(initial.quasarr?.pathMap ?? []);
  const [quasarrAfterImport, setQuasarrAfterImport] = useState<"keep" | "remove" | "delete">(initial.quasarr?.afterImport ?? "keep");
  const [quasarrTest, setQuasarrTest] = useState<Awaited<ReturnType<typeof testQuasarrFn>> | "pending">();
  const localize = useLocalize();
  const [ask, confirmDialog] = useConfirm();
  const refreshKeys = useListKeys(refresh.length);
  const notificationKeys = useListKeys(notifications.length);
  // What the form holds against what was saved last: leaving with changes asks first.
  const snapshot = JSON.stringify({
    access,
    omdbApiKey,
    acoustId,
    seriesProvider,
    movieProvider,
    language,
    folders,
    notifications,
    publicUrl,
    refresh,
    subtitles,
    keepLanguages,
    checksums,
    themeDownload,
    libraryScanHours,
    quasarrUrl,
    quasarrApiKey,
    quasarrPathMap,
    quasarrAfterImport,
  });
  const [savedSnapshot, setSavedSnapshot] = useState(snapshot);
  const invalidSeen = useRef(false);
  const dirty = snapshot !== savedSnapshot;
  useLeaveGuard(dirty, ask);
  // Connection test per server row; an edit of the row clears its result.
  const [checks, setChecks] = useState<Record<number, Awaited<ReturnType<typeof testLibraryRefresh>> | "pending">>({});
  const editRefresh = (i: number, patch: Partial<Settings["libraryRefresh"][number]>) => {
    setRefresh(refresh.map((x, k) => (k === i ? { ...x, ...patch } : x)));
    setChecks(({ [i]: _, ...rest }) => rest);
  };
  const testRefresh = async (i: number) => {
    setChecks((c) => ({ ...c, [i]: "pending" }));
    const result = await testLibraryRefresh({ data: refresh[i]! }).catch((e: Error) => ({ ok: false as const, reason: e.message }));
    setChecks((c) => ({ ...c, [i]: result }));
  };

  const runQuasarrTest = async () => {
    setQuasarrTest("pending");
    const result = await testQuasarrFn({ data: { url: quasarrUrl.trim(), apiKey: quasarrApiKey.trim() } }).catch((e: Error) => ({
      ok: false as const,
      error: e.message,
    }));
    setQuasarrTest(result);
  };

  // The same for a test message, per notification row
  const [sent, setSent] = useState<Record<number, Awaited<ReturnType<typeof testNotification>> | "pending">>({});
  const editNotification = (i: number, patch: Partial<Target>) => {
    setNotifications(notifications.map((x, k) => (k === i ? { ...x, ...patch } : x)));
    setSent(({ [i]: _, ...rest }) => rest);
  };
  const sendTest = async (i: number) => {
    setSent((c) => ({ ...c, [i]: "pending" }));
    const result = await testNotification({ data: notifications[i]! }).catch((e: Error) => ({ ok: false as const, reason: e.message }));
    setSent((c) => ({ ...c, [i]: result }));
  };

  // A chosen source without credentials only fails at the next job: say so here already.
  const configured: Record<SeriesProvider, boolean> = {
    tmdb: initial.hasTmdbKey || Boolean(access.tmdbApiKey) || initial.demo,
    tvdb: initial.hasTvdbKey || Boolean(access.tvdbApiKey),
    tvmaze: true,
    anidb: Boolean(access.anidbClient),
  };
  const chosen = [...new Set<SeriesProvider>([seriesProvider, movieProvider])];
  const others = SERIES_SOURCES.filter((p) => !chosen.includes(p) && p !== "tvmaze");
  const missing = chosen.filter((p) => !configured[p]);

  const save = useMutation({
    mutationFn: () =>
      saveSettings({
        data: {
          ...access,
          tmdbApiKey: access.tmdbApiKey || undefined,
          tvdbApiKey: access.tvdbApiKey || undefined,
          tvdbPin: access.tvdbPin || undefined,
          omdbApiKey: omdbApiKey.trim() || undefined,
          acoustidApiKey: acoustId.apiKey.trim() || undefined,
          acoustidUserKey: acoustId.userKey.trim() || undefined,
          seriesProvider,
          movieProvider,
          language,
          folders: folders.filter((f) => f.path.trim()).map((f) => ({ ...f, path: f.path.trim(), name: f.name.trim() || f.path.trim() })),
          notifications,
          publicUrl: publicUrl.trim(),
          libraryRefresh: refresh,
          subtitles,
          keepLanguages,
          checksums,
          themeDownload,
          libraryScanHours,
          quasarr: {
            url: quasarrUrl.trim(),
            apiKey: quasarrApiKey.trim(),
            pathMap: quasarrPathMap.filter(([a, b]) => a.trim() && b.trim()).map(([a, b]) => [a.trim(), b.trim()] as [string, string]),
            afterImport: quasarrAfterImport,
          },
        },
      }),
    onSuccess: () => {
      setAccess({ ...access, ...NO_SECRETS });
      setQuasarrApiKey("");
      setOmdbApiKey("");
      setAcoustId({ apiKey: "", userKey: "" });
      const saved = { access: { ...access, ...NO_SECRETS }, omdbApiKey: "", acoustId: { apiKey: "", userKey: "" }, quasarrApiKey: "" };
      setSavedSnapshot(JSON.stringify({ ...JSON.parse(snapshot), ...saved }));
      qc.invalidateQueries();
      router.invalidate();
    },
  });

  return (
    <>
      <PageHeader title={m.settings_title()} subtitle={m.settings_subtitle()} />
      <Tabs
        label={m.settings_title()}
        prefix="settings"
        tabs={tabs}
        value={tab}
        onChange={(next) => navigate({ search: { tab: next === "metadata" ? undefined : next }, replace: true })}
      />
      <form
        className={cx("flex flex-col gap-5", (tab === "desktop" || tab === "account" || tab === "api") && "hidden")}
        // The browser cannot show its message on a field in a hidden tab and would refuse to save
        // without a word: open the tab of the first refused field, then let the browser say why.
        onInvalidCapture={(e) => {
          if (invalidSeen.current) return;
          invalidSeen.current = true;
          setTimeout(() => {
            invalidSeen.current = false;
          });
          const field = e.target as HTMLInputElement;
          const panel = field.closest<HTMLElement>('[role="tabpanel"]');
          const id = panel?.hidden ? TABS.find((t) => tabPanelId("settings", t) === panel.id) : undefined;
          if (id)
            navigate({ search: { tab: id === "metadata" ? undefined : id }, replace: true }).then(() =>
              requestAnimationFrame(() => field.reportValidity()),
            );
        }}
        onSubmit={(e) => {
          e.preventDefault();
          save.mutate();
        }}
      >
        <Panel className="flex flex-col gap-4 p-5" {...tabPanel("metadata", tab)}>
          <h2 className="m-0 text-base font-semibold">{m.settings_metadata()}</h2>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={m.settings_seriesProvider()} htmlFor="s-series" hint={pickMsg(msgGroup.settings_providerHint, seriesProvider)}>
              <Select id="s-series" value={seriesProvider} onChange={(e) => setSeriesProvider(e.target.value as SeriesProvider)}>
                {SERIES_SOURCES.map((p) => (
                  <option key={p} value={p}>
                    {pickMsg(msgGroup.providers, p)}
                  </option>
                ))}
              </Select>
            </Field>
            <Field label={m.settings_movieProvider()} htmlFor="s-movies">
              <Select id="s-movies" value={movieProvider} onChange={(e) => setMovieProvider(e.target.value as MovieProvider)}>
                {MOVIE_SOURCES.map((p) => (
                  <option key={p} value={p}>
                    {pickMsg(msgGroup.providers, p)}
                  </option>
                ))}
              </Select>
            </Field>
          </div>
          {missing.length > 0 && (
            <p role="status" className="m-0 text-[13px] text-accent">
              {missing.map((p) => m.settings_missingAccess({ name: pickMsg(msgGroup.providers, p) })).join(" ")}
            </p>
          )}
          {chosen.map((p) => (
            <SourceAccess key={p} source={p} access={access} stored={initial} onChange={editAccess} />
          ))}
          {/* A watch folder can ask another source than the default, so its access stays within reach */}
          <details className="group" open={otherOpen} onToggle={(e) => setOtherOpen(e.currentTarget.open)}>
            <summary className="flex min-h-9 w-fit cursor-pointer items-center gap-1.5 text-[13px] font-medium text-accent">
              <span className="group-open:rotate-180">
                <ChevronIcon />
              </span>
              {m.settings_otherSources()}
            </summary>
            <div className="flex flex-col gap-4 pt-2">
              <p className="m-0 text-[13px] text-muted">{m.settings_otherSourcesHint()}</p>
              {others.map((p) => (
                <SourceAccess key={p} source={p} access={access} stored={initial} onChange={editAccess} />
              ))}
            </div>
          </details>
          <Field label={m.settings_omdbKey()} htmlFor="s-omdb" hint={initial.hasOmdbKey ? m.settings_omdbStored() : m.settings_omdbHelp()}>
            <input
              id="s-omdb"
              type="password"
              autoComplete="off"
              className={inputClass}
              value={omdbApiKey}
              onChange={(e) => setOmdbApiKey(e.target.value)}
            />
          </Field>
          <Field label={m.settings_titleLanguage()} htmlFor="s-lang">
            <Select id="s-lang" value={language} onChange={(e) => setLanguage(e.target.value)}>
              {Object.entries(msgGroup.titleLanguages).map(([id, label]) => (
                <option key={id} value={id}>
                  {label()}
                </option>
              ))}
            </Select>
          </Field>
          <Field label={m.settings_uiLanguage()} htmlFor="s-ui-lang">
            <Select id="s-ui-lang" value={lang} onChange={(e) => setLang(e.target.value as Lang)}>
              {LANGS.map((l) => (
                <option key={l.id} value={l.id}>
                  {l.label}
                </option>
              ))}
            </Select>
          </Field>
          <AcoustIdSettings
            value={acoustId}
            hasKey={initial.hasAcoustidKey}
            hasUserKey={initial.hasAcoustidUserKey}
            onChange={setAcoustId}
          />
          <ThemeSongs checked={themeDownload} onChange={setThemeDownload} />
        </Panel>

        <Panel className="flex flex-col gap-4 p-5" {...tabPanel("folders", tab)}>
          <h2 className="m-0 text-base font-semibold">{m.settings_folders()}</h2>
          <p className="m-0 text-[13px] text-muted">{m.settings_foldersIntro()}</p>
          <FolderList folders={folders} onChange={setFolders} />
          <Field label={m.settings_libraryScanHours()} htmlFor="s-scan-hours" hint={m.settings_libraryScanHoursHint()}>
            <Select id="s-scan-hours" value={String(libraryScanHours)} onChange={(e) => setLibraryScanHours(Number(e.target.value))}>
              <ScanOptions />
            </Select>
          </Field>
        </Panel>

        <Panel className="flex flex-col gap-4 p-5" {...tabPanel("subtitles", tab)}>
          <h2 className="m-0 text-base font-semibold">{m.subtitles_title()}</h2>
          <SubtitleSettings value={subtitles} titleLanguage={language} onChange={setSubtitles} />
        </Panel>

        <Panel className="flex flex-col gap-4 p-5" {...tabPanel("tracks", tab)}>
          <KeepLanguages value={keepLanguages} onChange={setKeepLanguages} />
        </Panel>
        <Panel className="flex flex-col gap-4 p-5" {...tabPanel("check", tab)}>
          <ChecksumSettingsPanel value={checksums} onChange={setChecksums} told={notifications.some((n) => wants(n, "damage"))} />
        </Panel>
        <Panel className="flex flex-col gap-4 p-5" {...tabPanel("quasarr", tab)}>
          <h2 className="m-0 text-base font-semibold">{m.settings_quasarr()}</h2>
          <p className="m-0 text-[13px] text-muted">{m.settings_quasarrHint()}</p>
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label={m.settings_quasarrUrl()} htmlFor="s-quasarr-url">
              <input
                id="s-quasarr-url"
                type="url"
                spellCheck={false}
                autoCapitalize="off"
                autoComplete="off"
                className={inputClass}
                placeholder="http://quasarr:8080"
                value={quasarrUrl}
                onChange={(e) => {
                  setQuasarrUrl(e.target.value);
                  setQuasarrTest(undefined);
                }}
              />
            </Field>
            <Field label={m.settings_quasarrKey()} htmlFor="s-quasarr-key" hint={m.settings_quasarrKeyHint()}>
              <input
                id="s-quasarr-key"
                type="password"
                autoComplete="off"
                className={inputClass}
                placeholder={initial.hasQuasarrKey ? "••••••••" : ""}
                value={quasarrApiKey}
                onChange={(e) => {
                  setQuasarrApiKey(e.target.value);
                  setQuasarrTest(undefined);
                }}
              />
            </Field>
          </div>
          <div className="flex flex-wrap items-center gap-3">
            <Button onClick={runQuasarrTest} disabled={!quasarrUrl.trim() || quasarrTest === "pending"}>
              {m.settings_quasarrTest()}
            </Button>
            {quasarrTest && quasarrTest !== "pending" && (
              <div role="status" className={cx("text-[13px]", quasarrTest.ok ? "text-ok" : "text-danger")}>
                {quasarrTest.ok
                  ? m.settings_quasarrTestOk({
                      server: quasarrTest.serverName ?? "Quasarr",
                      version: quasarrTest.apiVersion ?? "1",
                    })
                  : m.settings_quasarrTestFailed({ error: quasarrTest.error ?? "" })}
                {/* Connected, and yet every search would fail */}
                {quasarrTest.ok && quasarrTest.searchAvailable?.movies === false && (
                  <p className="m-0 text-danger">{m.settings_quasarrTestNoMovies()}</p>
                )}
                {quasarrTest.ok && quasarrTest.searchAvailable?.tv === false && (
                  <p className="m-0 text-danger">{m.settings_quasarrTestNoSeries()}</p>
                )}
              </div>
            )}
          </div>
          <Field label={m.settings_quasarrAfterImport()} htmlFor="s-quasarr-after">
            <Select
              id="s-quasarr-after"
              value={quasarrAfterImport}
              onChange={(e) => setQuasarrAfterImport(e.target.value as "keep" | "remove" | "delete")}
            >
              <option value="keep">{m.settings_quasarrAfterKeep()}</option>
              <option value="remove">{m.settings_quasarrAfterRemove()}</option>
              <option value="delete">{m.settings_quasarrAfterDelete()}</option>
            </Select>
          </Field>
          <div className="flex flex-col gap-2">
            <div className="text-sm font-medium">{m.settings_quasarrPathMap()}</div>
            <p className="m-0 text-[13px] text-muted">{m.settings_quasarrPathMapHint()}</p>
            {quasarrPathMap.map(([from, to], idx) => (
              <div key={`${idx}-${from}`} className="flex flex-wrap items-center gap-2">
                <input
                  aria-label={m.settings_quasarrPathFrom()}
                  className={cx(inputClass, "flex-grow basis-48 font-mono text-xs")}
                  placeholder="/downloads"
                  value={from}
                  onChange={(e) => setQuasarrPathMap(quasarrPathMap.map((pair, k) => (k === idx ? [e.target.value, pair[1]] : pair)))}
                />
                <span aria-hidden="true" className="text-muted">
                  →
                </span>
                <input
                  aria-label={m.settings_quasarrPathTo()}
                  className={cx(inputClass, "flex-grow basis-48 font-mono text-xs")}
                  placeholder="/data/downloads"
                  value={to}
                  onChange={(e) => setQuasarrPathMap(quasarrPathMap.map((pair, k) => (k === idx ? [pair[0], e.target.value] : pair)))}
                />
                <Button
                  size="sm"
                  aria-label={m.common_remove()}
                  onClick={() => setQuasarrPathMap(quasarrPathMap.filter((_, k) => k !== idx))}
                >
                  <XIcon />
                </Button>
              </div>
            ))}
            <div>
              <Button size="sm" onClick={() => setQuasarrPathMap([...quasarrPathMap, ["", ""]])}>
                {m.settings_quasarrAddMap()}
              </Button>
            </div>
          </div>
        </Panel>

        <Panel className="flex flex-col gap-3 p-5" {...tabPanel("refresh", tab)}>
          <h2 className="m-0 text-base font-semibold">{m.settings_refresh()}</h2>
          {refresh.map((r, i) => (
            <div key={refreshKeys.keys[i]} className="flex flex-col gap-1.5">
              <div className="flex flex-wrap gap-2">
                <Select
                  aria-label={m.settings_server()}
                  value={r.kind}
                  onChange={(e) => editRefresh(i, { kind: e.target.value as "plex" })}
                >
                  <option value="jellyfin">Jellyfin</option>
                  <option value="emby">Emby</option>
                  <option value="plex">Plex</option>
                </Select>
                <input
                  aria-label={m.settings_url()}
                  type="url"
                  required
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  className={cx(inputClass, "flex-grow basis-56")}
                  placeholder="http://jellyfin:8096"
                  value={r.url}
                  onChange={(e) => editRefresh(i, { url: e.target.value })}
                />
                <input
                  aria-label={m.common_token()}
                  type="password"
                  autoComplete="off"
                  className={cx(inputClass, "flex-grow basis-40")}
                  placeholder={m.settings_apiToken()}
                  value={r.token}
                  onChange={(e) => editRefresh(i, { token: e.target.value })}
                />
                <Button onClick={() => testRefresh(i)} disabled={!r.url.trim() || checks[i] === "pending"}>
                  {m.settings_refreshTest()}
                </Button>
                <Button
                  aria-label={m.folders_remove({ name: r.url.trim() || `${r.kind} ${i + 1}` })}
                  title={m.folders_remove({ name: r.url.trim() || `${r.kind} ${i + 1}` })}
                  onClick={() => {
                    refreshKeys.remove(i);
                    setRefresh(refresh.filter((_, k) => k !== i));
                    setChecks({});
                  }}
                >
                  <XIcon />
                </Button>
              </div>
              {checks[i] && (
                <div
                  role="status"
                  className={cx("text-[13px]", checks[i] === "pending" ? "text-muted" : checks[i].ok ? "text-ok" : "text-danger")}
                >
                  {checks[i] === "pending"
                    ? m.settings_refreshChecking()
                    : checks[i].ok
                      ? m.settings_refreshConnected({ name: checks[i].name ?? r.kind, version: checks[i].version ?? "?" })
                      : localize(checks[i].reason)}
                </div>
              )}
            </div>
          ))}
          <div>
            <Button size="sm" onClick={() => setRefresh([...refresh, { kind: "jellyfin", url: "", token: "" }])}>
              {m.settings_addServer()}
            </Button>
          </div>
        </Panel>

        <Panel className="flex flex-col gap-3 p-5" {...tabPanel("notifications", tab)}>
          <h2 className="m-0 text-base font-semibold">{m.settings_notifications()}</h2>
          {notifications.map((n, i) => (
            <div key={notificationKeys.keys[i]} className="flex flex-col gap-2">
              <div className="flex flex-wrap gap-2">
                <Select
                  aria-label={m.settings_service()}
                  value={n.kind}
                  onChange={(e) => editNotification(i, { kind: e.target.value as "ntfy" })}
                >
                  <option value="ntfy">ntfy</option>
                  <option value="gotify">Gotify</option>
                  <option value="telegram">Telegram</option>
                  <option value="discord">Discord-Webhook</option>
                  <option value="webhook">Webhook</option>
                </Select>
                <input
                  aria-label={m.settings_url()}
                  type="url"
                  required
                  spellCheck={false}
                  autoCapitalize="off"
                  autoComplete="off"
                  className={cx(inputClass, "flex-grow basis-56")}
                  placeholder={m.settings_ntfyPlaceholder()}
                  value={n.url}
                  onChange={(e) => editNotification(i, { url: e.target.value })}
                />
                <input
                  aria-label={m.common_token()}
                  type="password"
                  autoComplete="off"
                  className={cx(inputClass, "flex-grow basis-40")}
                  placeholder={m.settings_tokenOptional()}
                  value={n.token ?? ""}
                  onChange={(e) => editNotification(i, { token: e.target.value || undefined })}
                />
                <Button onClick={() => sendTest(i)} disabled={!n.url.trim() || sent[i] === "pending"}>
                  {m.settings_notifyTest()}
                </Button>
                <Button
                  aria-label={m.folders_remove({ name: n.url.trim() || `${n.kind} ${i + 1}` })}
                  title={m.folders_remove({ name: n.url.trim() || `${n.kind} ${i + 1}` })}
                  onClick={() => {
                    notificationKeys.remove(i);
                    setNotifications(notifications.filter((_, k) => k !== i));
                    setSent({});
                  }}
                >
                  <XIcon />
                </Button>
              </div>
              {sent[i] && (
                <div
                  role="status"
                  className={cx("text-[13px]", sent[i] === "pending" ? "text-muted" : sent[i].ok ? "text-ok" : "text-danger")}
                >
                  {sent[i] === "pending" ? m.settings_notifyTesting() : sent[i].ok ? m.settings_notifyTestSent() : localize(sent[i].reason)}
                </div>
              )}
              <div className="flex flex-wrap gap-4">
                {NOTIFY_EVENTS.map(([event, label]) => (
                  <label key={event} className="flex items-center gap-2 text-[13px] text-soft">
                    <input
                      type="checkbox"
                      checked={wants(n, event)}
                      onChange={(e) =>
                        setNotifications(
                          notifications.map((x, k) => (k === i ? { ...x, events: toggleEvent(x, event, e.target.checked) } : x)),
                        )
                      }
                      className="h-4 w-4"
                    />
                    {label()}
                  </label>
                ))}
              </div>
            </div>
          ))}
          <div>
            <Button size="sm" onClick={() => setNotifications([...notifications, { kind: "ntfy", url: "" }])}>
              {m.settings_addNotification()}
            </Button>
          </div>
          <Field label={m.settings_publicUrl()} htmlFor="s-public-url" hint={m.settings_publicUrlHint()}>
            <input
              id="s-public-url"
              type="url"
              spellCheck={false}
              autoCapitalize="off"
              autoComplete="off"
              className={inputClass}
              placeholder="https://namarr.example"
              value={publicUrl}
              onChange={(e) => setPublicUrl(e.target.value)}
            />
          </Field>
        </Panel>

        <ErrorNote error={save.error} />
        <div className="flex flex-wrap items-center gap-4">
          <Button type="submit" variant="accent" size="lg" disabled={save.isPending}>
            {m.common_save()}
          </Button>
          <div role="status" className={cx("text-sm", dirty ? "text-accent" : "text-ok")}>
            {dirty ? m.unsaved_note() : save.isSuccess ? m.common_saved() : ""}
          </div>
        </div>
      </form>
      {initial.account && <AccountPanel user={initial.account} hidden={tab !== "account"} />}
      {tab === "metadata" && <RatingSources />}
      {tab === "metadata" && <SegmentSources />}
      {tab === "metadata" && <RememberedMatches />}
      {tab === "refresh" && <WatchPeople />}
      <div className="flex flex-col gap-5" {...tabPanel("api", tab)}>
        <ClaudeConnector
          onShowAddress={() =>
            navigate({ search: { tab: "notifications" } }).then(() =>
              requestAnimationFrame(() => document.getElementById("s-public-url")?.focus()),
            )
          }
        />
        <Panel className="flex flex-col gap-4 p-5">
          <ApiTokens />
        </Panel>
      </div>
      <DesktopPanel hidden={tab !== "desktop"} />
      {confirmDialog}
    </>
  );
}

/** Server installations: the account's password; API tokens stay as they are. */
function AccountPanel({ user, hidden }: { user: string; hidden: boolean }) {
  const [current, setCurrent] = useState("");
  const [next, setNext] = useState("");
  const change = useMutation({
    mutationFn: () => changePassword({ data: { current, next } }),
    onSuccess: () => {
      setCurrent("");
      setNext("");
    },
  });
  return (
    <Panel className="flex flex-col gap-4 p-5" {...tabPanel("account", hidden ? "metadata" : "account")}>
      <h2 className="m-0 text-base font-semibold">{m.settings_account()}</h2>
      <p className="m-0 text-[13px] text-muted">{m.settings_accountHint({ user })}</p>
      <form
        className="flex max-w-md flex-col gap-4"
        onSubmit={(e) => {
          e.preventDefault();
          change.mutate();
        }}
      >
        {/* For the password manager: which account the new password belongs to */}
        <input type="text" name="username" autoComplete="username" value={user} readOnly hidden />
        <Field label={m.settings_passwordCurrent()} htmlFor="s-password-current">
          <input
            id="s-password-current"
            type="password"
            autoComplete="current-password"
            className={inputClass}
            value={current}
            onChange={(e) => setCurrent(e.target.value)}
            required
          />
        </Field>
        <Field label={m.settings_passwordNew()} htmlFor="s-password-new" hint={m.login_minLength()}>
          <input
            id="s-password-new"
            type="password"
            autoComplete="new-password"
            minLength={8}
            className={inputClass}
            value={next}
            onChange={(e) => setNext(e.target.value)}
            required
          />
        </Field>
        <ErrorNote error={change.error} />
        <div className="flex flex-wrap items-center gap-4">
          <Button type="submit" variant="accent" disabled={change.isPending}>
            {m.settings_passwordChange()}
          </Button>
          {change.isSuccess && (
            <div role="status" className="text-sm text-ok">
              {m.settings_passwordChanged()}
            </div>
          )}
        </div>
      </form>
    </Panel>
  );
}

/** Desktop mode only (AppImage): start at login and quit; on a server nothing. */
function DesktopPanel({ hidden }: { hidden: boolean }) {
  const qc = useQueryClient();
  const info = useQuery({ queryKey: ["desktop"], queryFn: () => desktopInfo() });
  // The box is controlled: while the request runs it shows the value just chosen, afterwards
  // the server's answer. Without that, React puts the old value back right after the click and
  // the tick disappears until a refetch brings it back.
  const autostart = useMutation({
    mutationFn: (on: boolean) => setDesktopAutostart({ data: { on } }),
    onSuccess: (r) => qc.setQueryData(["desktop"], (d: typeof info.data) => (d?.desktop ? { ...d, autostart: r.autostart } : d)),
  });
  const quit = useMutation({ mutationFn: () => quitDesktop() });
  if (!info.data?.desktop) return null;
  return (
    <Panel className="flex flex-col gap-4 p-5" data-testid="desktop-settings" {...tabPanel("desktop", hidden ? "metadata" : "desktop")}>
      <h2 className="m-0 text-base font-semibold">{m.settings_desktop()}</h2>
      <p className="m-0 text-[13px] text-muted">{m.settings_desktopHint()}</p>
      <p className="m-0 font-mono text-xs text-muted">{m.settings_desktopData({ path: info.data.dataDir })}</p>
      <label className="flex items-center gap-2 text-sm text-soft">
        <input
          type="checkbox"
          checked={autostart.isPending ? autostart.variables : info.data.autostart}
          disabled={autostart.isPending}
          onChange={(e) => autostart.mutate(e.target.checked)}
        />
        {m.settings_desktopAutostart()}
      </label>
      <ErrorNote error={autostart.error ?? quit.error} />
      {quit.isSuccess ? (
        <div role="status" className="text-sm text-ok">
          {m.settings_desktopQuitDone()}
        </div>
      ) : (
        <div className="flex flex-wrap items-center gap-3">
          <Button onClick={() => quit.mutate()} disabled={quit.isPending}>
            {m.settings_desktopQuit()}
          </Button>
          <span className="text-[13px] text-muted">{m.settings_desktopQuitHint()}</span>
        </div>
      )}
    </Panel>
  );
}
