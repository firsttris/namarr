import * as path from "node:path";
import { isInside, realpathOrName } from "@namarr/core";
import type { WatchFolder } from "@namarr/db";

const SYSTEM_DIRS = ["/proc", "/sys", "/dev"];

/**
 * A folder by the name given and by its real path. Checked under both: on Fedora Atomic /home is a
 * symlink to /var/home, so one folder has two names and a check by name alone misses the other.
 */
const bothNames = async (p: string): Promise<string[]> => [...new Set([path.resolve(p), await realpathOrName(p)])];

const inSystemDir = (dir: string) => SYSTEM_DIRS.some((s) => isInside(dir, s));

/**
 * Folders namarr must not work in: the whole file system, kernel and device trees, and anything
 * holding its own database (rule mode could rename it).
 */
export async function forbiddenFolder(folder: string, configDir: string): Promise<boolean> {
  const [dirs, configs] = await Promise.all([bothNames(folder), bothNames(configDir)]);
  return dirs.some((dir) => dir === "/" || inSystemDir(dir) || configs.some((c) => isInside(c, dir) || isInside(dir, c)));
}

/** Left out when browsing the whole file system: kernel and device trees, namarr's own config. */
export async function hiddenInBrowser(dir: string, configDir: string): Promise<boolean> {
  const [dirs, configs] = await Promise.all([bothNames(dir), bothNames(configDir)]);
  return dirs.some((d) => inSystemDir(d) || configs.some((c) => isInside(d, c)));
}

/** Whether `p` lies inside one of `roots`, by name or by real path (one folder, two names). */
export async function insideRoots(p: string, roots: string[]): Promise<boolean> {
  const [names, ...rootNames] = await Promise.all([p, ...roots].map(bothNames));
  return names!.some((n) => rootNames.flat().some((r) => isInside(n, r)));
}

/** Watch folders whose folder or targets lie outside `roots`: they would point nowhere. */
export async function pathsOutsideRoots(
  roots: string[],
  watchFolders: Pick<WatchFolder, "name" | "path" | "targets">[],
): Promise<{ name: string; path: string }[]> {
  const used = watchFolders.flatMap((w) =>
    [w.path, ...Object.values(w.targets)].filter((p): p is string => Boolean(p)).map((p) => ({ name: w.name, path: p })),
  );
  const inside = await Promise.all(used.map((u) => insideRoots(u.path, roots)));
  return used.filter((_, i) => !inside[i]);
}
