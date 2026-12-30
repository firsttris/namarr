import { useQuery } from "@tanstack/react-query";
import { Link, useRouterState } from "@tanstack/react-router";
import { type ReactNode, useEffect, useRef, useSyncExternalStore } from "react";
import { logout } from "~/functions/auth.functions";
import { getShellInfo } from "~/functions/library.functions";
import { useLive } from "~/lib/events";
import { LANGS, pickMsg, useLang } from "~/lib/i18n";
import { type LibraryTab, librarySearch, shownTab } from "~/lib/library-address";
import { msgGroup } from "~/lib/msg-groups";
import type { Search } from "~/lib/search";
import { APP_VERSION, releaseUrl } from "~/lib/version";
import * as m from "~/paraglide/messages";
import { DashboardIcon, EyeIcon, GearIcon, HistoryIcon, InboxIcon, LibraryIcon, ListIcon, Logo, MoreIcon, PenIcon } from "./icons";
import { ThemeSwitch } from "./ThemeSwitch";
import { buttonClass, cx, segmentClass, segmentGroupClass } from "./ui";

const NAV = [
  { to: "/", key: "dashboard", icon: DashboardIcon, exact: true },
  { to: "/rename", key: "workbench", icon: PenIcon },
  { to: "/inbox", key: "inbox", icon: InboxIcon, badge: true },
  { to: "/history", key: "history", icon: HistoryIcon },
  { to: "/library", key: "library", icon: LibraryIcon },
  { to: "/formats", key: "formats", icon: ListIcon },
  { to: "/watch", key: "watch", icon: EyeIcon },
  { to: "/settings", key: "settings", icon: GearIcon },
] as const;

/** The other pages of the library, below it in the menu while one is there. */
const LIBRARY_PAGES: { tab: Exclude<LibraryTab, "overview">; label: () => string }[] = [
  { tab: "upcoming", label: m.library_tabUpcoming },
  { tab: "upgrade", label: m.library_tabUpgrade },
  { tab: "storage", label: m.library_tabStorage },
  { tab: "cleanup", label: m.library_tabCleanup },
  { tab: "trash", label: m.library_tabTrash },
];

/** Whether one is in the library, and on which of its pages; a title or an album is on none. */
function useLibraryPlace() {
  const inside = useRouterState({ select: (s) => s.location.pathname === "/library" || s.location.pathname.startsWith("/library/") });
  const tab = useRouterState({
    select: (s) => (s.location.pathname === "/library" ? shownTab(librarySearch(s.location.search as Search)) : undefined),
  });
  return { inside, tab };
}

/** The entry "Mediathek" and, while one is there, the pages below it. */
function LibraryNav({ icon, className, onClick, row }: { icon: ReactNode; className: string; onClick?: () => void; row?: boolean }) {
  const { inside, tab } = useLibraryPlace();
  // On one of the pages below, the entry stays marked, but only that page is the current one
  const below = tab !== undefined && tab !== "overview";
  const label = (
    <>
      {icon}
      <span className="flex-grow">{m.nav_library()}</span>
    </>
  );
  return (
    <>
      {below ? (
        <Link
          from="/library"
          to="/library"
          search={(prev) => ({ ...prev, folder: undefined, tab: "overview" as const })}
          onClick={onClick}
          className={cx(className, "bg-active !text-strong")}
        >
          {label}
        </Link>
      ) : (
        <Link to="/library" onClick={onClick} className={className} activeProps={{ className: "bg-active !text-strong" }}>
          {label}
        </Link>
      )}
      {inside && (
        <div
          className={cx(
            "ml-5 flex flex-col border-l border-line-2 pl-2",
            // Below lg the menu is a row above the page: the pages get a row of their own
            row &&
              "order-last ml-0 basis-full flex-row flex-wrap border-l-0 pl-0 lg:order-none lg:ml-5 lg:basis-auto lg:flex-col lg:border-l lg:pl-2",
          )}
        >
          {LIBRARY_PAGES.map((p) => (
            <Link
              key={p.tab}
              from="/library"
              to="/library"
              search={(prev) => ({ ...prev, folder: undefined, tab: p.tab })}
              onClick={onClick}
              aria-current={tab === p.tab ? "page" : undefined}
              className={cx(
                "flex min-h-8 items-center rounded-lg px-2.5 text-[13px] font-medium no-underline hover:bg-hover hover:text-strong pointer-coarse:min-h-11",
                tab === p.tab ? "bg-active text-strong" : "text-muted",
              )}
            >
              {p.label()}
            </Link>
          ))}
        </div>
      )}
    </>
  );
}

const noSubscribe = () => () => {};

/** The address namarr is open at in this browser (as in haul), not the one the server listens on (0.0.0.0). */
function useBrowserHost() {
  return useSyncExternalStore(
    noSubscribe,
    () => window.location.host,
    () => "…",
  );
}

export function AppShell({ children }: { children: ReactNode }) {
  const { connected } = useLive();
  const shell = useQuery({ queryKey: ["shell"], queryFn: () => getShellInfo(), refetchInterval: 60_000 });
  const inbox = shell.data?.inboxOpen ?? 0;
  // A job's page belongs to the history, though its address does not start with it
  const onJob = useRouterState({ select: (s) => s.location.pathname.startsWith("/jobs/") });
  const host = useBrowserHost();

  return (
    // Like haul: a sidebar from lg on; below it the same parts as a bar above the page. On
    // a phone the bar sits at the bottom, with what is needed less often behind "More" (MobileBar).
    <div className="flex min-h-dvh flex-col bg-bg text-ink lg:flex-row">
      <a
        href="#main"
        className="sr-only z-50 rounded-lg bg-accent-fill px-4 py-2 font-semibold text-accent-ink no-underline focus:not-sr-only focus:fixed focus:top-2 focus:left-2"
      >
        {m.nav_skip()}
      </a>
      <aside className="flex flex-wrap phone:hidden items-center gap-3 border-b border-line-2 bg-nav px-4 py-3 lg:sticky lg:top-0 lg:h-dvh lg:w-[232px] lg:flex-shrink-0 lg:flex-col lg:flex-nowrap lg:items-stretch lg:gap-7 lg:overflow-y-auto lg:border-r lg:border-b-0 lg:px-4 lg:py-6">
        <Link to="/" className="flex items-center gap-2.5 px-2 text-ink no-underline hover:text-ink">
          <div className="flex h-[30px] w-[30px] items-center justify-center rounded-lg bg-accent-fill">
            <Logo />
          </div>
          <div className="text-[19px] font-bold tracking-[-0.02em]">namarr</div>
        </Link>

        <div className="ml-auto flex items-center gap-2 lg:hidden">
          <LanguageSwitch />
          <ThemeSwitch />
        </div>

        <nav aria-label={m.nav_main()} className="flex basis-full flex-wrap gap-0.5 lg:basis-auto lg:flex-col lg:flex-nowrap">
          {NAV.map((item) =>
            item.key === "library" ? (
              <LibraryNav
                key={item.to}
                row
                icon={<item.icon />}
                className="flex h-10 items-center gap-3 rounded-lg px-3 text-sm font-medium text-muted no-underline hover:bg-hover hover:text-strong pointer-coarse:h-11"
              />
            ) : (
              <Link
                key={item.to}
                to={item.to}
                activeOptions={{ exact: "exact" in item }}
                className={cx(
                  "flex h-10 items-center gap-3 rounded-lg px-3 text-sm font-medium text-muted no-underline hover:bg-hover hover:text-strong pointer-coarse:h-11",
                  onJob && item.to === "/history" && "bg-active !text-strong",
                )}
                aria-current={onJob && item.to === "/history" ? "page" : undefined}
                activeProps={{ className: "bg-active !text-strong", "aria-current": "page" }}
              >
                <item.icon />
                <span className="flex-grow">{pickMsg(msgGroup.nav, item.key)}</span>
                {"badge" in item && inbox > 0 && (
                  <span className="font-mono text-xs text-accent">
                    {inbox}
                    <span className="sr-only"> {m.nav_inboxOpen({ n: inbox })}</span>
                  </span>
                )}
              </Link>
            ),
          )}
        </nav>

        <div className="flex basis-full flex-col gap-3 lg:mt-auto lg:basis-auto">
          <div className="hidden flex-wrap gap-2 lg:flex">
            <LanguageSwitch />
            <ThemeSwitch />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 lg:flex-col lg:items-stretch lg:gap-1.5 lg:rounded-[10px] lg:border lg:border-line-2 lg:bg-card lg:p-4">
            <div className="flex items-center gap-2 text-[13px] font-medium">
              <span className={cx("h-2 w-2 rounded-full", connected ? "bg-ok" : "bg-danger")} />
              <span role="status">{connected ? m.nav_connected() : m.nav_disconnected()}</span>
            </div>
            <div className="hidden font-mono text-xs text-dim lg:block">{host}</div>
            {shell.data?.demo && <div className="text-xs text-accent-soft">{m.nav_demo()}</div>}
            <a
              href={releaseUrl()}
              target="_blank"
              rel="noreferrer"
              className="inline-flex min-h-6 items-center self-start font-mono text-xs text-dim no-underline hover:text-ink"
              title={m.nav_releaseNotes()}
            >
              {m.nav_version({ version: APP_VERSION })}
            </a>
            {shell.data?.canLogout && <LogoutButton />}
          </div>
        </div>
      </aside>
      <MobileBar inbox={inbox} demo={shell.data?.demo} canLogout={shell.data?.canLogout} />
      <main
        id="main"
        tabIndex={-1}
        className="flex min-w-0 flex-grow flex-col gap-5 px-4 py-5 outline-none sm:gap-6 sm:px-6 lg:px-10 lg:py-7 phone:pb-[calc(88px+env(safe-area-inset-bottom))]"
      >
        {children}
      </main>
    </div>
  );
}

/** DE | EN toggle, like in haul: the choice is stored in a cookie for the next server render. */
export function LanguageSwitch() {
  const { lang, setLang } = useLang();
  return (
    <div role="group" aria-label={m.nav_language()} className={segmentGroupClass("sm")}>
      {LANGS.map((l) => (
        <button
          key={l.id}
          type="button"
          lang={l.id}
          aria-pressed={lang === l.id}
          title={l.label}
          onClick={() => setLang(l.id)}
          className={cx(segmentClass(lang === l.id, "sm"), "px-2.5 font-mono uppercase")}
        >
          {l.id}
        </button>
      ))}
    </div>
  );
}

function LogoutButton() {
  return (
    <button
      type="button"
      onClick={async () => {
        await logout();
        window.location.href = "/login";
      }}
      className="inline-flex min-h-6 cursor-pointer items-center self-start border-0 bg-transparent p-0 text-xs text-accent hover:text-accent-soft pointer-coarse:min-h-11 phone:text-sm"
    >
      {m.nav_logout()}
    </button>
  );
}

const BAR = NAV.slice(0, 4);
const MORE = NAV.slice(4);
const barItem =
  "relative flex min-h-14 min-w-0 flex-col items-center justify-center gap-1 sm:min-h-11 sm:flex-row sm:gap-2 border-0 bg-transparent px-0 text-[11px] leading-tight tracking-[-0.02em] sm:tracking-normal font-medium text-muted no-underline sm:text-[13px]";

/** Phones, upright or on their side (`phone:` in styles.css): the four pages used most at the bottom, within reach of the thumb; the rest in a sheet. */
function MobileBar({ inbox, demo, canLogout }: { inbox: number; demo?: boolean; canLogout?: boolean }) {
  const { connected } = useLive();
  const sheet = useRef<HTMLDialogElement>(null);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const onJob = pathname.startsWith("/jobs/");
  const inMore = MORE.some((item) => pathname.startsWith(item.to));
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new page closes the sheet
  useEffect(() => sheet.current?.close(), [pathname]);
  return (
    <div className="hidden phone:block">
      <nav
        aria-label={m.nav_main()}
        className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line-2 bg-nav px-1 pb-[env(safe-area-inset-bottom)]"
      >
        {BAR.map((item) => (
          <Link
            key={item.to}
            to={item.to}
            activeOptions={{ exact: "exact" in item }}
            className={cx(barItem, onJob && item.to === "/history" && "!text-accent")}
            aria-current={onJob && item.to === "/history" ? "page" : undefined}
            activeProps={{ className: "!text-accent", "aria-current": "page" }}
          >
            <item.icon size={20} />
            <span className="max-w-full truncate">{pickMsg(msgGroup.nav, item.key)}</span>
            {"badge" in item && inbox > 0 && (
              <span className="absolute top-1 left-[calc(50%+8px)] rounded-full bg-accent-fill px-1.5 font-mono text-[10px] leading-4 text-accent-ink">
                {inbox > 999 ? "999+" : inbox}
                <span className="sr-only"> {m.nav_inboxOpen({ n: inbox })}</span>
              </span>
            )}
          </Link>
        ))}
        <button
          type="button"
          aria-haspopup="dialog"
          aria-current={inMore ? "true" : undefined}
          onClick={() => sheet.current?.showModal()}
          className={cx(barItem, "cursor-pointer", inMore && "!text-accent")}
        >
          <MoreIcon size={20} />
          <span>{m.nav_more()}</span>
          {!connected && <span className="absolute top-2 left-[calc(50%+10px)] h-2 w-2 rounded-full bg-danger" />}
        </button>
      </nav>
      <span role="status" className="sr-only">
        {!connected && m.nav_disconnected()}
      </span>
      {/* biome-ignore lint/a11y/useKeyWithClickEvents: Escape closes a dialog, and there is a button */}
      <dialog
        ref={sheet}
        aria-label={m.nav_more()}
        // A tap beside the sheet closes it
        onClick={(e) => e.target === sheet.current && sheet.current.close()}
        className="fixed inset-x-0 top-auto bottom-0 m-0 max-h-dvh w-full max-w-none overflow-y-auto rounded-t-2xl border-t border-btn-line bg-panel p-0 text-ink"
      >
        <div className="flex flex-col gap-4 px-4 pt-4 pb-[calc(16px+env(safe-area-inset-bottom))]">
          <div className="flex flex-col sm:grid sm:grid-cols-2">
            {MORE.map((item) =>
              item.key === "library" ? (
                <div key={item.to} className="flex flex-col">
                  <LibraryNav
                    icon={<item.icon size={20} />}
                    className="flex min-h-12 items-center gap-3 rounded-lg px-3 text-[15px] font-medium text-ink no-underline"
                    onClick={() => sheet.current?.close()}
                  />
                </div>
              ) : (
                <Link
                  key={item.to}
                  to={item.to}
                  onClick={() => sheet.current?.close()}
                  className="flex min-h-12 items-center gap-3 rounded-lg px-3 text-[15px] font-medium text-ink no-underline"
                  activeProps={{ className: "bg-active", "aria-current": "page" }}
                >
                  <item.icon size={20} />
                  {pickMsg(msgGroup.nav, item.key)}
                </Link>
              ),
            )}
          </div>
          <div className="flex flex-wrap items-center gap-2 border-t border-line pt-4">
            <LanguageSwitch />
            <ThemeSwitch />
          </div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-[13px]">
            <span className="flex items-center gap-2">
              <span className={cx("h-2 w-2 rounded-full", connected ? "bg-ok" : "bg-danger")} />
              {connected ? m.nav_connected() : m.nav_disconnected()}
            </span>
            {demo && <span className="text-accent-soft">{m.nav_demo()}</span>}
            <a href={releaseUrl()} target="_blank" rel="noreferrer" className="font-mono text-xs text-dim no-underline">
              {m.nav_version({ version: APP_VERSION })}
            </a>
          </div>
          <div className="flex items-center justify-between">
            {canLogout ? <LogoutButton /> : <span />}
            <button type="button" onClick={() => sheet.current?.close()} className={buttonClass()}>
              {m.common_close()}
            </button>
          </div>
        </div>
      </dialog>
    </div>
  );
}
