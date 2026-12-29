/**
 * Cleans the brackets of a rendered name of what missing values leave behind: "[720p, ]" is "[720p]",
 * "Frieren ()" is "Frieren". Only text of the template goes; what a value says is never touched.
 */

/** Marks of a rendering, from the private use area: no file name has these characters. */
export const MISSING = "\uE000";
const OPEN = "\uE001";
const CLOSE = "\uE002";

export const markValue = (value: string) => OPEN + value.replace(/[\uE000-\uE002]/g, "") + CLOSE;

/** `value`: opaque. `gone`: a bracket that held nothing but missing values. */
type Atom = { kind: "text" | "value" | "missing" | "gone"; text: string };

/** Separators of a list: each one stands between two entries, whatever these are. */
const LIST_SEPARATOR = /(\s*[,;|·•]\s*|\s+[-–+]\s+)/;
/** What glues two values together, as in "{source}-{group}". After a word it belongs to a label: "tvdbid-{tvdb}". */
const GLUE = "[\\s\\-–_.+]";
const ONLY_GLUE = new RegExp(`^${GLUE}*$`);
const GLUE_AT = { [-1]: new RegExp(`${GLUE}*$`), [1]: new RegExp(`^${GLUE}*`) };

const isMissing = (a: Atom) => a.kind === "missing" || a.kind === "gone";

function append(atoms: Atom[], atom: Atom) {
  const last = atoms.at(-1);
  if (atom.kind === "text" && last?.kind === "text") last.text += atom.text;
  else atoms.push({ ...atom });
}

/** The entries of a list and the separator in front of each. */
function entries(atoms: Atom[]): { separator: string; atoms: Atom[] }[] {
  const out = [{ separator: "", atoms: [] as Atom[] }];
  for (const atom of atoms) {
    if (atom.kind !== "text") out.at(-1)!.atoms.push(atom);
    else
      atom.text.split(LIST_SEPARATOR).forEach((part, i) => {
        if (i % 2) out.push({ separator: part, atoms: [] });
        else if (part) out.at(-1)!.atoms.push({ kind: "text", text: part });
      });
  }
  return out;
}

/** What may go with the missing value on one side: its length, or that the value has a label there. */
function neighbour(atoms: Atom[], at: number, side: -1 | 1): { glue: number; label: boolean } {
  const next = atoms[at + side];
  if (next?.kind !== "text") return { glue: 0, label: false };
  const glue = GLUE_AT[side].exec(next.text)![0];
  const word = glue.length < next.text.length;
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
    if (left.glue) next[i - 1]!.text = next[i - 1]!.text.slice(0, -left.glue);
    else next[i + 1]!.text = next[i + 1]!.text.slice(right.glue);
    next.splice(i, 1);
    // What the two sides of the value left stands together now.
    atoms = [];
    for (const atom of next) if (atom.kind !== "text" || atom.text) append(atoms, atom);
    i = -1;
  }
  return atoms;
}

const plain = (atoms: Atom[]) => atoms.map((a) => (isMissing(a) ? "" : a.text)).join("");

function bracket(open: string, atoms: Atom[], close: string): Atom {
  // Nothing missing: what stands there is what the user or a value wrote.
  if (!atoms.some(isMissing)) {
    const kind = atoms.some((a) => a.kind === "value") ? "value" : "text";
    return { kind, text: open + plain(atoms) + close };
  }
  const kept = entries(atoms).filter(
    (e) => !(e.atoms.some(isMissing) && e.atoms.every((a) => isMissing(a) || (a.kind === "text" && ONLY_GLUE.test(a.text)))),
  );
  const content = kept.map((e, i) => (i ? e.separator : "") + plain(unglue(e.atoms))).join("");
  return content.trim() ? { kind: "value", text: open + content + close } : { kind: "gone", text: "" };
}

/** What may separate a bracket from what stands in front of it. */
const SEPARATOR = String.raw`[-–+_.,;|·•]+`;
/** In front of a bracket that is gone: after a space, or a comma or semicolon after a word. */
const TRAILING = new RegExp(String.raw`(\s+${SEPARATOR}|\s*[,;])\s*$`);
const ONLY_SEPARATOR = new RegExp(String.raw`^\s*${SEPARATOR}\s*$`);
const LEADING = new RegExp(String.raw`^\s*${SEPARATOR}`);

/** What stands behind a bracket that is gone, in the same folder. */
function behind(atoms: Atom[], from: number): "nothing" | "separator" | "text" {
  for (const atom of atoms.slice(from)) {
    if (isMissing(atom) || !atom.text.trim()) continue;
    const text = atom.text.trimStart();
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
    atom.text = atom.text.trimEnd();
    if (atom.kind !== "text") return;
    // Nothing but a separator, right behind a value
    const alone = ONLY_SEPARATOR.test(atom.text);
    const cut = alone ? "" : atom.text.replace(TRAILING, "");
    if (atom.text && cut === atom.text) return;
    atom.text = cut;
    // Further in front only where nothing else follows: "Name - {t} - [ ]" without a title
    if (cut.trim() || !all) return;
  }
}

/** The rendered name without the marks and without what missing values left in brackets. */
export function dropMissing(rendered: string): string {
  const stack: { open: string; atoms: Atom[] }[] = [{ open: "", atoms: [] }];
  const top = () => stack.at(-1)!;
  // A bracket without its end is text like any other.
  const unwind = () => {
    while (stack.length > 1) {
      const { open, atoms } = stack.pop()!;
      append(top().atoms, { kind: "text", text: open });
      for (const atom of atoms) append(top().atoms, atom);
    }
  };
  for (let i = 0; i < rendered.length; i++) {
    const c = rendered[i]!;
    if (c === OPEN) {
      const end = rendered.indexOf(CLOSE, i);
      append(top().atoms, { kind: "value", text: rendered.slice(i + 1, end) });
      i = end;
    } else if (c === MISSING) append(top().atoms, { kind: "missing", text: "" });
    else if (c === "(" || c === "[") stack.push({ open: c, atoms: [] });
    else if ((c === ")" && top().open === "(") || (c === "]" && top().open === "[")) {
      const { open, atoms } = stack.pop()!;
      append(top().atoms, bracket(open, atoms, c));
    } else {
      // No bracket reaches into the next folder.
      if (c === "/") unwind();
      append(top().atoms, { kind: "text", text: c });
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
    if (last) last.text = last.text.trimEnd();
    const next = behind(atoms, i + 1);
    if (next !== "text") dropSeparator(out, next === "nothing");
  }
  return plain(out);
}
