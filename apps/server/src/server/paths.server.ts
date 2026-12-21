import * as path from "node:path";
import { isInside } from "@namarr/core";
import type { WatchFolder } from "@namarr/db";

const SYSTEM_DIRS = ["/proc", "/sys", "/dev"];

/**
 * Folders namarr must not work in: the whole file system, kernel and device trees, and anything
 * holding its own database (rule mode could rename it).
 */
export function forbiddenFolder(folder: string, configDir: string): boolean {
  const dir = path.resolve(folder);
  const config = path.resolve(configDir);
  return (
    dir === "/" ||
    SYSTEM_DIRS.some((s) => dir === s || isInside(dir, s)) ||
    dir === config ||
    isInside(config, dir) ||
    isInside(dir, config)
  );
}

/** Left out when browsing the whole file system: kernel and device trees, namarr's own config. */
export function hiddenInBrowser(dir: string, configDir: string): boolean {
  const d = path.resolve(dir);
  return SYSTEM_DIRS.some((s) => isInside(d, s)) || isInside(d, path.resolve(configDir));
}

/** Watch folders whose folder or targets lie outside `roots`: they would point nowhere. */
export function pathsOutsideRoots(
  roots: string[],
  watchFolders: Pick<WatchFolder, "name" | "path" | "targets">[],
): { name: string; path: string }[] {
  const outside = (p?: string) => Boolean(p) && !roots.some((r) => isInside(path.resolve(p!), path.resolve(r)));
  return watchFolders.flatMap((w) => [w.path, ...Object.values(w.targets)].filter(outside).map((t) => ({ name: w.name, path: t! })));
}
