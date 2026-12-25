import * as path from "node:path";

/**
 * A file inside an archive has the path `/downloads/Release/x.rar!//Subs/a.srt`, so that jobs, history and inbox
 * treat it like any other file. Only what asks `packedIn` knows that it is none on the disk. The double slash tells it
 * from a real folder called "x.rar!": no path of a file has one. So it must not go through `path.join` or `resolve`.
 */
const PACKED = /^(.+?\.(?:rar|zip|7z|7z\.001|zip\.001))!\/\/(.+)$/is;

export const packedPath = (archive: string, inner: string): string => `${archive}!//${inner}`;

export function packedIn(file: string): { archive: string; inner: string } | undefined {
  const m = PACKED.exec(file);
  return m ? { archive: m[1]!, inner: m[2]! } : undefined;
}

/** The file on the disk: the archive for a packed one. */
export const onDisk = (file: string): string => packedIn(file)?.archive ?? file;

/** The folder a file lies in: that of the archive for a packed one. */
export const folderOf = (file: string): string => path.dirname(onDisk(file));

/** The volumes of one archive that are there; `first` is the one 7-Zip is given. */
export type ArchiveSet = {
  first: string;
  volumes: string[];
  /** The name of a volume that is certainly missing. The end of a set shows only when it is listed. */
  missing?: string;
};

type Part = { key: string; index: number; name: (index: number) => string };

/** Which archive a file belongs to, and as which volume; undefined: none. */
function partOf(file: string): Part | undefined {
  const { dir, base } = path.parse(file);
  const at = (name: string) => path.join(dir, name);
  // "Foo.zip" and "foo.zip" are two archives
  const key = (stem: string, kind: string) => `${at(stem)}\0${kind.toLowerCase()}`;
  let m = /^(.+)\.part(\d+)\.rar$/i.exec(base);
  if (m) {
    const [, stem, digits] = m as unknown as [string, string, string];
    return {
      key: key(stem, "part"),
      index: Number(digits) - 1,
      name: (i) => `${stem}.part${String(i + 1).padStart(digits.length, "0")}.rar`,
    };
  }
  m = /^(.+)\.(7z|zip)\.(\d{3})$/i.exec(base);
  if (m) {
    const [, stem, kind] = m as unknown as [string, string, string];
    return { key: key(stem, `${kind}.`), index: Number(m[3]) - 1, name: (i) => `${stem}.${kind}.${String(i + 1).padStart(3, "0")}` };
  }
  // x.rar, x.r00 … x.r99, x.s00 …
  m = /^(.+)\.(?:rar|([r-y])(\d\d))$/i.exec(base);
  if (m) {
    const stem = m[1]!;
    const index = m[2] ? (m[2].toLowerCase().charCodeAt(0) - 114) * 100 + Number(m[3]) + 1 : 0;
    const name = (i: number) =>
      i ? `${stem}.${String.fromCharCode(114 + Math.floor((i - 1) / 100))}${String((i - 1) % 100).padStart(2, "0")}` : `${stem}.rar`;
    return { key: key(stem, "rar"), index, name };
  }
  // x.zip, x.z01 …
  m = /^(.+)\.(?:zip|z(\d\d))$/i.exec(base);
  if (m) {
    const stem = m[1]!;
    return { key: key(stem, "zip"), index: Number(m[2] ?? 0), name: (i) => `${stem}.${i ? `z${String(i).padStart(2, "0")}` : "zip"}` };
  }
  return /.\.7z$/i.test(base) ? { key: key(base, "7z"), index: 0, name: () => base } : undefined;
}

export const isVolume = (file: string): boolean => partOf(file) !== undefined;

/** The archives among these files, each with its volumes in order. */
export function archiveSets(files: string[]): ArchiveSet[] {
  const sets = new Map<string, { part: Part; file: string }[]>();
  for (const file of files) {
    const part = partOf(file);
    if (!part) continue;
    const same = sets.get(part.key);
    if (same) same.push({ part, file });
    else sets.set(part.key, [{ part, file }]);
  }
  const out: ArchiveSet[] = [];
  for (const found of sets.values()) {
    // "x.z01" is a volume only next to "x.zip"; "a.r05" alone can be anything
    if (!found.some(({ part }) => part.index === 0) && !/\.part\d+\.rar$|\.\d{3}$/i.test(found[0]!.file)) continue;
    found.sort((a, b) => a.part.index - b.part.index);
    const gap = found.findIndex(({ part }, i) => part.index !== i);
    const { part, file } = found[0]!;
    out.push({ first: file, volumes: found.map((f) => f.file), ...(gap < 0 ? {} : { missing: part.name(gap) }) });
  }
  return out;
}
