import { randomBytes } from "node:crypto";
import { FileOpError } from "../fileops/index.ts";
import { msg } from "../i18n.ts";
import { child, children, ID, type Matroska, type Node, number } from "./matroska.ts";

/**
 * The chapters of a Matroska file (RFC 9559): what is there, what an opening and the end credits add to it, and the
 * element again with those in it. Nothing that is there is changed or left out.
 */

const EDITION = 0x45b9;
const EDITION_UID = 0x45bc;
const EDITION_DEFAULT = 0x45db;
const EDITION_ORDERED = 0x45dd;
const ATOM = 0xb6;
const UID = 0x73c4;
const START = 0x91;
const END = 0x92;
const DISPLAY = 0x80;
const STRING = 0x85;
const LANGUAGE = 0x437c;
/** 1: opening credits, 2: end credits (`ChapterSkipType`, Matroska 4). */
const SKIP_TYPE = 0x4588;

/**
 * The names players look for. Jellyfin's chapter segments plugin reads `intro|opening|^OP$` and
 * `outro|closing|credits|ending|^ED$`, mpv's chapterskip `^Opening` and `^Ending`. The other names match none of these,
 * nor the plugin's commercials (`ad`, `break`).
 */
export const NAMES = { intro: "Opening", credits: "Ending", cold: "Cold Open", episode: "Episode", after: "Epilogue" } as const;

/** What a file may call them already; rather one too many left alone than a second opening written. */
// Whole words: "Introduction", "Pending" and "Defending" are neither
const IS_INTRO = /(?<!\p{L})(intro|opening|vorspann)(?!\p{L})|^op\s*\d*$/iu;
const IS_CREDITS = /(?<!\p{L})(outro|closing|(end ?)?credits|ending|abspann)(?!\p{L})|^ed\s*\d*$/iu;

export type Chapter = { start: number; names: string[]; skipType?: number; top: boolean };
export type Chapters = { atoms: Chapter[] };

/** Seconds; `end`: where it stops, unset for one that lasts to the next. */
export type NewChapter = { start: number; end?: number; name: string; skipType?: 1 | 2 };

export type Stretch = { start: number; end: number };

const text = (data: Buffer) => data.toString("utf8").split("\0")[0]!;

/** The chapters element of the file, only one; refuses what a chapter cannot safely be added to. */
export function chaptersOf(m: Matroska): Node | undefined {
  const found = [...m.meta.values()].filter((node) => node.id === ID.chapters);
  if (found.length > 1) throw new FileOpError(msg("intro_refused_chapters"));
  const [node] = found;
  if (!node) return;
  const editions = children(node, EDITION);
  if (editions.length > 1) throw new FileOpError(msg("intro_refused_chapters"));
  // Played in an order of their own: a chapter more would change what is played
  if (editions.some((e) => number(child(e, EDITION_ORDERED)?.data))) throw new FileOpError(msg("intro_refused_chapters"));
  return node;
}

export function readChapters(node: Node | undefined): Chapters {
  const atoms: Chapter[] = [];
  const walk = (parent: Node, top: boolean) => {
    for (const atom of children(parent, ATOM)) {
      const skip = child(atom, SKIP_TYPE);
      atoms.push({
        start: number(child(atom, START)?.data) / 1e9,
        names: children(atom, DISPLAY).flatMap((d) => (child(d, STRING) ? [text(child(d, STRING)!.data)] : [])),
        ...(skip ? { skipType: number(skip.data) } : {}),
        top,
      });
      walk(atom, false);
    }
  };
  for (const edition of node ? children(node, EDITION) : []) walk(edition, true);
  return { atoms };
}

export const hasIntro = ({ atoms }: Chapters) => atoms.some((a) => a.skipType === 1 || a.names.some((n) => IS_INTRO.test(n)));
export const hasCredits = ({ atoms }: Chapters) =>
  atoms.some((a) => a.skipType === 2 || (a.skipType !== 1 && a.names.some((n) => IS_CREDITS.test(n) && !IS_INTRO.test(n))));

/** A boundary this close to a chapter of the file is that chapter. */
const NEAR = 1;
/** Between two starts: a player that meets two chapters at one time sees only one of them. */
const APART = 0.001;

export type Plan = {
  add: NewChapter[];
  /** The file has one already, and it stays as it is. */
  keptIntro: boolean;
  keptCredits: boolean;
};

export function planChapters(existing: Chapters, wanted: { intro?: Stretch; credits?: Stretch }, duration: number): Plan {
  const keptIntro = hasIntro(existing);
  const keptCredits = hasCredits(existing);
  const intro = keptIntro ? undefined : wanted.intro;
  const credits = keptCredits ? undefined : wanted.credits;
  const add: NewChapter[] = [];
  const starts = existing.atoms.filter((a) => a.top).map((a) => a.start);
  const near = (at: number) => starts.find((s) => Math.abs(s - at) <= NEAR);
  const taken = existing.atoms.map((a) => a.start);
  // Right after the chapter that is there, never on it
  const free = (at: number): number => (taken.some((t) => Math.abs(t - at) < APART / 2) ? free(Math.round((at + APART) * 1e6) / 1e6) : at);
  const stretch = (at: Stretch, name: string, skipType: 1 | 2) => {
    const start = free(near(at.start) ?? at.start);
    add.push({ start, end: Math.max(at.end, start), name, skipType });
  };
  if (intro) {
    stretch(intro, NAMES.intro, 1);
    const next = credits && credits.start - intro.end <= NEAR;
    if (!next && near(intro.end) === undefined && intro.end < duration - NEAR) add.push({ start: intro.end, name: NAMES.episode });
  }
  if (credits) {
    stretch(credits, NAMES.credits, 2);
    if (near(credits.end) === undefined && credits.end < duration - 5) add.push({ start: credits.end, name: NAMES.after });
  }
  // Without any chapter there is none for what comes before
  const first = add[0];
  if (first && !existing.atoms.length && first.start > NEAR)
    add.unshift({ start: 0, name: first.skipType === 1 ? NAMES.cold : NAMES.episode });
  else if (first && !existing.atoms.length) first.start = 0;
  return { add, keptIntro, keptCredits };
}

const idBytes = (id: number) => Buffer.from(id.toString(16).padStart(Math.ceil(id.toString(16).length / 2) * 2, "0"), "hex");
const element = (id: number, data: Buffer): Node => ({ id, raw: idBytes(id), width: 1, data });
const holding = (id: number, kids: Node[]): Node => ({ id, raw: idBytes(id), width: 1, data: Buffer.alloc(0), kids });
function uint(value: number): Buffer {
  const hex = Math.round(value).toString(16);
  return Buffer.from(hex.padStart(hex.length + (hex.length % 2), "0"), "hex");
}
/** Never zero, and no other than before in all likelihood: 8 random bytes. */
const newUid = () => {
  const uid = randomBytes(8);
  uid[0]! |= 1;
  return uid;
};

export type Written = NewChapter & { uid: Buffer };

/** The chapters element with these added, in the order of their start; `node` stays as it is. */
export function withChapters(node: Node | undefined, add: NewChapter[]): { node: Node; written: Written[] } {
  const written = add.map((chapter) => ({ ...chapter, uid: newUid() }));
  const atoms = written.map((c) =>
    holding(ATOM, [
      element(UID, c.uid),
      element(START, uint(c.start * 1e9)),
      ...(c.end === undefined ? [] : [element(END, uint(c.end * 1e9))]),
      ...(c.skipType ? [element(SKIP_TYPE, uint(c.skipType))] : []),
      holding(DISPLAY, [element(STRING, Buffer.from(c.name, "utf8")), element(LANGUAGE, Buffer.from("eng"))]),
    ]),
  );
  const startOf = (atom: Node) => number(child(atom, START)?.data);
  const merged = (edition: Node): Node => {
    const kids = [...edition.kids!];
    for (const atom of atoms) {
      const at = kids.findIndex((k) => k.id === ATOM && startOf(k) > startOf(atom));
      kids.splice(at < 0 ? kids.length : at, 0, atom);
    }
    return { ...edition, kids };
  };
  const edition = () => holding(EDITION, [element(EDITION_UID, newUid()), element(EDITION_DEFAULT, uint(1))]);
  if (!node) return { node: holding(ID.chapters, [merged(edition())]), written };
  const has = node.kids!.some((k) => k.id === EDITION);
  const kids = has ? node.kids!.map((k) => (k.id === EDITION ? merged(k) : k)) : [...node.kids!, merged(edition())];
  return { node: { ...node, kids }, written };
}
