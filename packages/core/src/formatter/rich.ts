/**
 * A string that knows where each of its characters comes from: `t` holds one tag per UTF-16 unit, the position of
 * the part of the template that wrote it. Name building works on this, so what `formatPath` returns and what
 * explains it are the same run of the same code.
 */
export type Rich = { s: string; t: readonly number[] };

export const rich = (s: string, tag = -1): Rich => ({ s, t: new Array<number>(s.length).fill(tag) });

export function concat(...parts: Rich[]): Rich {
  let s = "";
  const t: number[] = [];
  for (const part of parts) {
    s += part.s;
    for (const tag of part.t) t.push(tag);
  }
  return { s, t };
}

export const slice = (r: Rich, from: number, to?: number): Rich => ({ s: r.s.slice(from, to), t: r.t.slice(from, to) });

export const trimStart = (r: Rich): Rich => {
  const n = r.s.length - r.s.trimStart().length;
  return n ? slice(r, n) : r;
};

export const trimEnd = (r: Rich): Rich => {
  const n = r.s.trimEnd().length;
  return n === r.s.length ? r : slice(r, 0, n);
};

/** `String.replace` with a global pattern. What is written instead belongs to the first character that was not a space. */
export function replace(r: Rich, pattern: RegExp, to: string): Rich {
  const out: Rich[] = [];
  let at = 0;
  for (const m of r.s.matchAll(pattern)) {
    const solid = m[0].search(/\S/);
    out.push(slice(r, at, m.index), rich(to, r.t[m.index + Math.max(solid, 0)]));
    at = m.index + m[0].length;
  }
  if (!out.length) return r;
  out.push(slice(r, at));
  return concat(...out);
}

/** `String.split` with a pattern that may capture its separator. */
export function split(r: Rich, pattern: RegExp): Rich[] {
  const global = new RegExp(pattern.source, pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`);
  const out: Rich[] = [];
  let at = 0;
  for (const m of r.s.matchAll(global)) {
    out.push(slice(r, at, m.index));
    for (let i = 1; i < m.length; i++) out.push(slice(r, m.index, m.index + m[i]!.length));
    at = m.index + m[0].length;
  }
  out.push(slice(r, at));
  return out;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });

/** NFC: macOS writes "ü" as u and a dot sign, which may stem from two places; the pair counts for its first. */
export function nfc(r: Rich): Rich {
  const s = r.s.normalize("NFC");
  if (s === r.s) return r;
  const parts = [...graphemes.segment(r.s)].map(({ segment, index }) => rich(segment.normalize("NFC"), r.t[index]));
  const out = concat(...parts);
  return out.s === s ? out : rich(s, r.t[0]);
}
