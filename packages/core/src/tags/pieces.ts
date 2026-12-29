import { createHash } from "node:crypto";

/**
 * A new file, said as what it takes over from the old one and what is new. What is taken over is not copied in memory,
 * and the difference between the two is all that undo has to keep.
 */
export type Piece = { at: number; length: number } | Uint8Array;

export const span = (at: number, end: number): Piece => ({ at, length: end - at });

export const sha256 = (...data: Uint8Array[]) => sha256Of(data);

/** For more parts than a call takes as arguments: a long file has hundreds of thousands of pages. */
export const sha256Of = (data: Uint8Array[]) => {
  const hash = createHash("sha256");
  for (const part of data) hash.update(part);
  return hash.digest("hex");
};

export const lengthOf = (pieces: Piece[]) => pieces.reduce((sum, piece) => sum + piece.length, 0);

export const bytesOf = (source: Buffer, piece: Piece): Uint8Array =>
  piece instanceof Uint8Array ? piece : source.subarray(piece.at, piece.at + piece.length);

export const join = (source: Buffer, pieces: Piece[]): Buffer => Buffer.concat(pieces.map((piece) => bytesOf(source, piece)));

/** The bytes to write, small pieces put together so that a file is not written in thousands of calls. */
export function* chunks(source: Buffer, pieces: Piece[], size = 1 << 20): Generator<Uint8Array> {
  let held: Uint8Array[] = [];
  let length = 0;
  for (const piece of pieces) {
    held.push(bytesOf(source, piece));
    length += piece.length;
    if (length < size) continue;
    yield Buffer.concat(held);
    held = [];
    length = 0;
  }
  if (length) yield Buffer.concat(held);
}

/** How to get the old file back out of the new one: spans of the new one, and the old bytes (base64) between them. */
export type Reverse = ([number, number] | string)[];

export function reverseOf(old: Buffer, pieces: Piece[]): Reverse {
  const back: Reverse = [];
  let done = 0;
  let written = 0;
  for (const piece of pieces) {
    if (!(piece instanceof Uint8Array) && piece.at >= done && piece.length > 0) {
      if (piece.at > done) back.push(old.toString("base64", done, piece.at));
      back.push([written, piece.length]);
      done = piece.at + piece.length;
    }
    written += piece.length;
  }
  if (done < old.length) back.push(old.toString("base64", done));
  return back;
}

export const piecesOf = (back: Reverse): Piece[] =>
  back.map((part) => (typeof part === "string" ? Buffer.from(part, "base64") : { at: part[0], length: part[1] }));
