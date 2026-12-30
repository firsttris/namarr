/** What stands in the address of the library: each tab reads its own names, none may overwrite those of another. */
import { type UpcomingSearch, upcomingSearch } from "~/lib/calendar";
import { type CleanupSearch, cleanupSearch } from "~/lib/cleanup";
import { type Filtered, filteredSearch } from "~/lib/library-health";
import { type Space, searchSpace } from "~/lib/library-space";
import { type Search, searchEnum, searchString } from "~/lib/search";
import { type UpgradeSearch, upgradeSearch } from "~/lib/upgrade";

export const LIBRARY_TABS = ["overview", "upgrade", "upcoming", "storage", "cleanup", "trash"] as const;
export type LibraryTab = (typeof LIBRARY_TABS)[number];
/** `downloads` and `check` are read so that old links can follow them: to the inbox, and to the refresh of the overview. */
const searchLibraryTab = searchEnum([...LIBRARY_TABS, "downloads", "check"] as const);

export type LibrarySearch = Filtered &
  UpcomingSearch &
  UpgradeSearch &
  CleanupSearch & { folder?: string; tab?: LibraryTab | "downloads" | "check"; space?: Space };

/** The tab of the series of films is part of the overview now, and "Sort out" is "Clean up". */
const OLD_TABS: Record<string, LibraryTab> = { series: "overview", gone: "cleanup" };

/** The page of the library an address shows: an old link to the check or to a folder is the overview. */
export const shownTab = ({ tab, folder }: LibrarySearch): LibraryTab =>
  !tab || tab === "check" || tab === "downloads" || folder !== undefined ? "overview" : tab;

export const librarySearch = (s: Search): LibrarySearch => ({
  space: searchSpace(s.space),
  folder: searchString(s.folder),
  tab: OLD_TABS[String(s.tab)] ?? searchLibraryTab(s.tab),
  ...filteredSearch(s),
  ...cleanupSearch(s),
  ...upcomingSearch(s),
  ...upgradeSearch(s),
});
