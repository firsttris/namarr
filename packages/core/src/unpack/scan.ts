import * as path from "node:path";
import { parse } from "../parser/index.ts";
import { attachSidecars, isMainFile, type ScannedFile, scan } from "../scanner/index.ts";
import type { Parsed } from "../types.ts";
import { type ArchiveSet, archiveSets, packedPath, setOf, signatureOf, type Unpacker } from "./index.ts";

export type PackedVideo = ScannedFile & {
  archive: string;
  /** The only video of its archive: then the name of the archive speaks for it. */
  alone: boolean;
};

export type PackedScan = {
  files: PackedVideo[];
  /** What lies unpacked next to its archive already. */
  present: PackedVideo[];
  problems: { archive: string; error: string }[];
  /** Archives without a file of the wanted kind. */
  empty: string[];
  /** Every archive that was looked into, and how it looked then (`signatureOf`). */
  signatures: Record<string, string>;
};

/** The archives below `root` (a folder, or one volume), as they lie there now. */
export async function findArchives(root: string, recursive = true): Promise<{ sets: ArchiveSet[]; files: ScannedFile[]; single: boolean }> {
  const { files } = await scan(root, { mode: "all", recursive });
  const single = files.length === 1 && files[0]!.path === path.resolve(root);
  if (!single) return { sets: archiveSets(files.map((f) => f.path)), files, single };
  const set = await setOf(files[0]!.path);
  return { sets: set ? [set] : [], files: set ? (await scan(path.dirname(set.first), { mode: "all" })).files : [], single };
}

/** Lists the archives below `root` and returns the videos (or music) in them, with subtitles and NFO as companions. */
export async function scanPacked(
  root: string,
  unpacker: Pick<Unpacker, "list">,
  options: { media?: "video" | "music"; recursive?: boolean; only?: (set: ArchiveSet) => boolean; signal?: AbortSignal } = {},
): Promise<PackedScan> {
  const { sets, files: around } = await findArchives(root, options.recursive);
  const out: PackedScan = { files: [], present: [], problems: [], empty: [], signatures: {} };
  const byPath = new Map(around.map((f) => [f.path, f]));
  const loose = around.filter((f) => isMainFile(f.path, options.media));
  for (const set of sets) {
    if (options.signal?.aborted) break;
    if (options.only && !options.only(set)) continue;
    try {
      // Before the listing: what changes from here on is another archive
      out.signatures[set.first] = await signatureOf(set).catch(() => "");
      const entries = await unpacker.list(set);
      const { mtime = new Date(0), birthtime = new Date(0) } = byPath.get(set.first) ?? {};
      const main = entries.filter((e) => isMainFile(e.path, options.media));
      // As if the archive were a folder, so that names and `Subs/` are found as usual
      const virtual = (inner: string) => `${set.first}!/${inner}`;
      const real = (p: string) => packedPath(set.first, p.slice(virtual("").length));
      const videos = main.map(
        (e): PackedVideo => ({
          path: virtual(e.path),
          relative: e.path,
          size: e.size,
          mtime,
          birthtime,
          inode: 0,
          companions: [],
          archive: set.first,
          alone: main.length === 1,
        }),
      );
      await attachSidecars(
        videos,
        entries.map((e) => virtual(e.path)),
        options.media,
      );
      for (const v of videos) {
        v.path = real(v.path);
        v.companions = v.companions.map((c) => ({ ...c, path: real(c.path) }));
      }
      if (!videos.length) out.empty.push(set.first);
      for (const v of videos) (loose.some((f) => isUnpacked(f, v)) ? out.present : out.files).push(v);
    } catch (e) {
      // By name: the server carries core twice, and `instanceof` fails between them
      if ((e as Error).name !== "UnpackError") throw e;
      out.problems.push({ archive: set.first, error: (e as Error).message });
    }
  }
  return out;
}

/** Below the folder of the archive: the same size, or the same name next to it (perhaps still being unpacked). */
export function isUnpacked(file: { path: string; size: number }, packed: PackedVideo): boolean {
  const dir = path.dirname(packed.archive);
  if (!file.path.startsWith(dir + path.sep)) return false;
  const own = path.dirname(file.path) === dir || path.basename(path.dirname(file.path)) === stemOf(packed.archive);
  return (file.size === packed.size && file.size > 0) || (own && same(path.basename(file.path), path.basename(packed.path)));
}

const same = (a: string, b: string) => a.normalize("NFC").toLowerCase() === b.normalize("NFC").toLowerCase();

/** `x.part01.rar`, `x.7z.001` → `x` */
export const stemOf = (archive: string): string => path.basename(archive).replace(/(?:\.part\d+)?\.(?:rar|zip|7z)(?:\.\d{3})?$/i, "");

/**
 * Where a packed file would lie if the archive were a folder: what a music file's album is read from.
 * For videos see `parsePacked`.
 */
export const asFolder = (v: PackedVideo): string => path.join(path.dirname(v.archive), stemOf(v.archive), v.relative);

/**
 * Reads the name of a packed video with the folders around the archive (`folders`: from the release folder down).
 * Only when that says nothing, the name of the archive stands in: "dark.s01e03-grp.rar" with "x9d8f7g.mkv" in it.
 */
export function parsePacked(folders: string, v: PackedVideo): Parsed {
  const own = parse(path.join(folders, v.relative));
  if (own.kind.value !== "unknown" || own.sample || own.extra || !v.alone) return own;
  const byArchive = parse(path.join(folders, stemOf(v.archive) + path.extname(v.relative)));
  return byArchive.kind.value === "unknown" ? own : byArchive;
}
