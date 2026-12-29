/** What stands in the address of the library: each tab reads its own names, none may overwrite those of another. */
import { type UpcomingSearch, upcomingSearch } from "~/lib/calendar";
import { type CleanupSearch, cleanupSearch } from "~/lib/cleanup";
import { type Filtered, filteredSearch } from "~/lib/library-health";
import { type Space, searchSpace } from "~/lib/library-space";
import { type Search, searchEnum, searchString } from "~/lib/search";
import { type UpgradeSearch, upgradeSearch } from "~/lib/upgrade";

export const LIBRARY_TABS = ["overview", "upgrade", "upcoming", "storage", "cleanup", "check"] as const;
export type LibraryTab = (typeof LIBRARY_TABS)[number];
/** `downloads` is read so that old links can follow it to the inbox. */
const searchLibraryTab = searchEnum([...LIBRARY_TABS, "downloads"]);

export type LibrarySearch = Filtered &
  UpcomingSearch &
  UpgradeSearch &
  CleanupSearch & { folder?: string; tab?: LibraryTab | "downloads"; space?: Space };

/** The tab of the series of films is part of the overview now, and "Sort out" is "Clean up". */
const OLD_TABS: Record<string, LibraryTab> = { series: "overview", gone: "cleanup" };

export const librarySearch = (s: Search): LibrarySearch => ({
  space: searchSpace(s.space),
  folder: searchString(s.folder),
  tab: OLD_TABS[String(s.tab)] ?? searchLibraryTab(s.tab),
  ...filteredSearch(s),
  ...cleanupSearch(s),
  ...upcomingSearch(s),
  ...upgradeSearch(s),
});
