import type { Piece } from "./pieces.ts";
import { type Field, TagError, type TagFormat, type TagValues } from "./types.ts";

/** A file of one format as it was read. */
export type Parsed = {
  format: TagFormat;
  tags: TagValues;
  /** `values` as this file can hold and give them back; `undefined`: it holds nothing of that field. */
  stored(values: TagValues): TagValues;
  /** Throws when one of `fields` cannot be read, and so must not be replaced. */
  check?(fields: ReadonlySet<Field>): void;
  /** The new file, with `fields` as in `values`. Everything else is taken over. */
  write(values: TagValues, fields: ReadonlySet<Field>): Piece[];
  /** A digest of every part that holds none of `fields`, in order: the same before and after writing. */
  kept(fields: ReadonlySet<Field>): string[];
  /** A digest of the audio data. */
  audio(): string;
};

export const unreadable = (why: string) => new TagError("unreadable", `The file is damaged or incomplete: ${why}`);
export const unsupported = (why: string) => new TagError("unsupported", `namarr does not write this file: ${why}`);

/** "3" or "3/12", as ID3 writes a number and its total, and some write Vorbis comments. */
export const notMusic = () => Object.assign(unsupported("no MP3, FLAC, MP4, Ogg Vorbis or Opus"), { notMusic: true });

export function numberPair(text: string | undefined): [number | undefined, number | undefined] {
  const [first, second] = (text ?? "").split("/").map((part) => (/^\s*\d+\s*$/.test(part) && Number(part) > 0 ? Number(part) : undefined));
  return [first, second];
}

/** Without the fields that have no value. */
export function clean(values: TagValues): TagValues {
  return Object.fromEntries(Object.entries(values).filter(([, v]) => v !== undefined && v !== "" && !(Array.isArray(v) && v.length === 0)));
}

export const uint32 = (value: number) => {
  const out = Buffer.alloc(4);
  out.writeUInt32BE(value);
  return out;
};
