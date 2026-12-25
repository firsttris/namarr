/** Letters that do not fall apart into a base letter and an accent. */
const FOLD: Record<string, string> = { ß: "ss", ø: "o", æ: "ae", œ: "oe", ł: "l", đ: "d", ð: "d", þ: "th", ı: "i" };

/**
 * Lower case, no diacritics, `&` as `and`, punctuation as spaces. Every script keeps its letters; a
 * title of signs alone ("÷", "!!!") stays as it is, so no two titles become equal by losing everything.
 */
export function normalizeTitle(input: string): string {
  const plain = input
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .normalize("NFC")
    .toLowerCase()
    .replace(/[ßøæœłđðþı]/g, (c) => FOLD[c]!)
    .replace(/&/g, " and ")
    .replace(/['’`]/g, "")
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ")
    .trim()
    .replace(/^(the|a|an|der|die|das) /, "");
  return plain || input.trim().toLowerCase();
}

const UMLAUTS: Record<string, string> = { ä: "ae", ö: "oe", ü: "ue", Ä: "Ae", Ö: "Oe", Ü: "Ue" };

/** The normalized title, and once more with "ü" written "ue", as German file names have it. */
export function titleForms(title: string): string[] {
  const composed = title.normalize("NFC");
  const plain = normalizeTitle(composed);
  return /[äöüÄÖÜ]/.test(composed) ? [plain, normalizeTitle(composed.replace(/[äöüÄÖÜ]/g, (c) => UMLAUTS[c]!))] : [plain];
}

export function jaro(a: string, b: string): number {
  if (a === b) return 1;
  if (!a.length || !b.length) return 0;
  const window = Math.max(0, Math.floor(Math.max(a.length, b.length) / 2) - 1);
  const aMatched = new Array<boolean>(a.length).fill(false);
  const bMatched = new Array<boolean>(b.length).fill(false);
  let matches = 0;
  for (let i = 0; i < a.length; i++) {
    const lo = Math.max(0, i - window);
    const hi = Math.min(b.length - 1, i + window);
    for (let j = lo; j <= hi; j++) {
      if (bMatched[j] || a[i] !== b[j]) continue;
      aMatched[i] = bMatched[j] = true;
      matches++;
      break;
    }
  }
  if (!matches) return 0;
  let transpositions = 0;
  let k = 0;
  for (let i = 0; i < a.length; i++) {
    if (!aMatched[i]) continue;
    while (!bMatched[k]) k++;
    if (a[i] !== b[k]) transpositions++;
    k++;
  }
  return (matches / a.length + matches / b.length + (matches - transpositions / 2) / matches) / 3;
}

export function jaroWinkler(a: string, b: string, prefixScale = 0.1): number {
  const j = jaro(a, b);
  let prefix = 0;
  while (prefix < Math.min(4, a.length, b.length) && a[prefix] === b[prefix]) prefix++;
  return j + prefix * prefixScale * (1 - j);
}

/** Jaro-Winkler on normalized titles; umlauts count as equal in both spellings. */
export function titleSimilarity(a: string, b: string): number {
  const forms = titleForms(b);
  return Math.max(...titleForms(a).flatMap((x) => forms.map((y) => jaroWinkler(x, y))));
}
