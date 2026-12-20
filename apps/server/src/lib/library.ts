import { defaultFolder, type LibraryFolder } from "@namarr/db/types";
import * as m from "~/paraglide/messages";

type Targets = { movie?: string; series?: string; music?: string };

/**
 * Where "library" puts files: the job's folders, else the default library folders of the settings.
 * Kinds without a folder are left out.
 */
export function libraryTargets(targets: Targets | undefined, settings: { folders: LibraryFolder[] } | undefined): Targets {
  const fallback: Targets = settings
    ? { movie: defaultFolder(settings, "movies"), series: defaultFolder(settings, "series"), music: defaultFolder(settings, "music") }
    : {};
  const all = { ...fallback, ...targets };
  return Object.fromEntries(Object.entries(all).filter(([, path]) => Boolean(path))) as Targets;
}

/** "Mediathek: Filme → /movies · Serien → /tvshows"; without any folder the plain name. */
export function libraryLabel(t: Targets): string {
  const parts = [
    t.movie && m.workbench_libraryMovies({ path: t.movie }),
    t.series && m.workbench_librarySeries({ path: t.series }),
    t.music && m.workbench_libraryMusic({ path: t.music }),
  ].filter(Boolean);
  return parts.length ? m.workbench_libraryTo({ targets: parts.join(" · ") }) : m.workbench_library();
}
