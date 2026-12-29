/**
 * Cleans the brackets of a rendered name of what missing values leave behind: "[720p, ]" is "[720p]",
 * "Frieren ()" is "Frieren". Only text of the template goes; what a value says is never touched.
 */
import { concat, type Rich, rich, slice, split, trimEnd } from "./rich.ts";

/** What a rendering is made of: text of the template, a value, or a value that is missing (no text). */
export type Part = { kind: "text" | "value" | "missing"; text: Rich };

/** `value`: opaque. `gone`: a bracket that held nothing but missing values. */
type Atom = { kind: Part["kind"] | "gone"; text: Rich };

/** Separators of a list: each one stands between two entries, whatever these are. */
const LIST_SEPARATOR = /(\s*[,;|·•]\s*|\s+[-–+]\s+)/;
/** What glues two values together, as in "{source}-{group}". After a word it belongs to a label: "tvdbid-{tvdb}". */
const GLUE = "[\\s\\-–_.+]";
const ONLY_GLUE = new RegExp(`^${GLUE}*$`);
const GLUE_AT = { [-1]: new RegExp(`${GLUE}*$`), [1]: new RegExp(`^${GLUE}*`) };

const isMissing = (a: Atom) => a.kind === "missing" || a.kind === "gone";

function append(atoms: Atom[], atom: Atom) {
  const last = atoms.at(-1);
  if (atom.kind === "text" && last?.kind === "text") last.text = concat(last.text, atom.text);
  else atoms.push({ ...atom });
}

/** The entries of a list and the separator in front of each. */
function entries(atoms: Atom[]): { separator: Rich; atoms: Atom[] }[] {
  const out = [{ separator: rich(""), atoms: [] as Atom[] }];
  for (const atom of atoms) {
    if (atom.kind !== "text") out.at(-1)!.atoms.push(atom);
    else
      split(atom.text, LIST_SEPARATOR).forEach((part, i) => {
        if (i % 2) out.push({ separator: part, atoms: [] });
        else if (part.s) out.at(-1)!.atoms.push({ kind: "text", text: part });
      });
  }
  return out;
}

/** What may go with the missing value on one side: its length, or that the value has a label there. */
function neighbour(atoms: Atom[], at: number, side: -1 | 1): { glue: number; label: boolean } {
  const next = atoms[at + side];
  if (next?.kind !== "text") return { glue: 0, label: false };
  const glue = GLUE_AT[side].exec(next.text.s)![0];
  const word = glue.length < next.text.s.length;
  if (!glue) return { glue: 0, label: true };
  if (!glue.trim()) return { glue: glue.length, label: false };
  if (word) return { glue: 0, label: true };
  const beyond = atoms[at + 2 * side];
  return { glue: beyond && beyond.kind !== "text" ? glue.length : 0, label: false };
}

/** Within one entry: each missing value takes one of the glues next to it. */
function unglue(entry: Atom[]): Atom[] {
  let atoms = entry;
  for (let i = 0; i < atoms.length; i++) {
    if (!isMissing(atoms[i]!)) continue;
    const left = neighbour(atoms, i, -1);
    const right = neighbour(atoms, i, 1);
    if (left.label || right.label || !(left.glue || right.glue)) continue;
    const next = atoms.map((a) => ({ ...a }));
    if (left.glue) next[i - 1]!.text = slice(next[i - 1]!.text, 0, -left.glue);
    else next[i + 1]!.text = slice(next[i + 1]!.text, right.glue);
    next.splice(i, 1);
    // What the two sides of the value left stands together now.
    atoms = [];
    for (const atom of next) if (atom.kind !== "text" || atom.text.s) append(atoms, atom);
    i = -1;
  }
  return atoms;
}

const plain = (atoms: Atom[]) => concat(...atoms.filter((a) => !isMissing(a)).map((a) => a.text));

function bracket(open: Rich, atoms: Atom[], close: Rich): Atom {
  // Nothing missing: what stands there is what the user or a value wrote.
  if (!atoms.some(isMissing)) {
    const kind = atoms.some((a) => a.kind === "value") ? "value" : "text";
    return { kind, text: concat(open, plain(atoms), close) };
  }
  const kept = entries(atoms).filter(
    (e) => !(e.atoms.some(isMissing) && e.atoms.every((a) => isMissing(a) || (a.kind === "text" && ONLY_GLUE.test(a.text.s)))),
  );
  const content = concat(...kept.flatMap((e, i) => [...(i ? [e.separator] : []), plain(unglue(e.atoms))]));
  return content.s.trim() ? { kind: "value", text: concat(open, content, close) } : { kind: "gone", text: rich("") };
}

/** What may separate a bracket from what stands in front of it. */
const SEPARATOR = "[-–+_.,;|·•]+";
/** In front of a bracket that is gone: after a space, or a comma or semicolon after a word. */
const TRAILING = new RegExp(String.raw`(\s+${SEPARATOR}|\s*[,;])\s*$`);
const ONLY_SEPARATOR = new RegExp(String.raw`^\s*${SEPARATOR}\s*$`);
const LEADING = new RegExp(String.raw`^\s*${SEPARATOR}`);

/** What stands behind a bracket that is gone, in the same folder. */
function behind(atoms: Atom[], from: number): "nothing" | "separator" | "text" {
  for (const atom of atoms.slice(from)) {
    if (isMissing(atom) || !atom.text.s.trim()) continue;
    const text = atom.text.s.trimStart();
    if (text.startsWith("/")) return "nothing";
    return atom.kind === "text" && LEADING.test(text) ? "separator" : "text";
  }
  return "nothing";
}

/**
 * The separator in front of a bracket that is gone goes with it: "Name - [ ]" is "Name". Where text follows, one of
 * the two stays. Only text of the template goes, never a value.
 */
function dropSeparator(out: Atom[], all: boolean) {
  for (let i = out.length - 1; i >= 0; i--) {
    const atom = out[i]!;
    if (isMissing(atom)) continue;
    atom.text = trimEnd(atom.text);
    if (atom.kind !== "text") return;
    const text = atom.text.s;
    // Nothing but a separator, right behind a value
    const cut = ONLY_SEPARATOR.test(text) ? "" : text.replace(TRAILING, "");
    if (text && cut === text) return;
    atom.text = slice(atom.text, 0, cut.length);
    // Further in front only where nothing else follows: "Name - {t} - [ ]" without a title
    if (cut.trim() || !all) return;
  }
}

/** Whether the folder or file name being built holds more than what separates. */
const holdsMore = (out: Atom[]) => !/^[\s\-–+_.,;|·•]*$/.test(plain(out).s.split("/").at(-1)!);

/** The rendered name without what missing values left in brackets. */
export function dropMissing(parts: Part[]): Rich {
  const stack: { open: Rich; atoms: Atom[] }[] = [{ open: rich(""), atoms: [] }];
  const top = () => stack.at(-1)!;
  // A bracket without its end is text like any other.
  const unwind = () => {
    while (stack.length > 1) {
      const { open, atoms } = stack.pop()!;
      append(top().atoms, { kind: "text", text: open });
      for (const atom of atoms) append(top().atoms, atom);
    }
  };
  for (const part of parts) {
    // Brackets in a value are the value's own
    if (part.kind !== "text") {
      append(top().atoms, part);
      continue;
    }
    for (let i = 0; i < part.text.s.length; i++) {
      const c = part.text.s[i]!;
      const here = slice(part.text, i, i + 1);
      if (c === "(" || c === "[") stack.push({ open: here, atoms: [] });
      else if ((c === ")" && top().open.s === "(") || (c === "]" && top().open.s === "[")) {
        const { open, atoms } = stack.pop()!;
        append(top().atoms, bracket(open, atoms, here));
      } else {
        // No bracket reaches into the next folder.
        if (c === "/") unwind();
        append(top().atoms, { kind: "text", text: here });
      }
    }
  }
  unwind();
  const { atoms } = top();
  const out: Atom[] = [];
  for (const [i, atom] of atoms.entries()) {
    if (atom.kind !== "gone") {
      out.push({ ...atom });
      continue;
    }
    // The space before a bracket that is gone goes with it.
    const last = out.at(-1);
    if (last) last.text = trimEnd(last.text);
    const next = behind(atoms, i + 1);
    // Where nothing else follows, never the last there is: "Name/.mkv" would be a hidden file without a name
    if (next === "separator" || (next === "nothing" && holdsMore(out))) dropSeparator(out, next === "nothing");
  }
  return plain(out);
}
