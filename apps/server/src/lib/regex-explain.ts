/** The parts of a search pattern, for saying in plain words what each does. Not a parser: enough to read along. */
export type PatternPart = {
  raw: string;
  kind:
    | "start"
    | "end"
    | "or"
    | "open"
    | "group"
    | "close"
    | "digit"
    | "letter"
    | "space"
    | "boundary"
    | "class"
    | "any"
    | "text"
    | "times";
  repeat?: "+" | "*" | "?";
  /** `text`: the characters themselves; `class`: what is in the brackets; `open`: the number of the group. */
  value?: string;
};

const TOKEN = /\\.|\[(?:\\.|[^\]\\])*\]|\(\?(?::|=|!|<=|<!|<[^>]*>)|\{\d+(?:,\d*)?\}\??|[\s\S]/g;
const ESCAPES: Record<string, PatternPart["kind"]> = { "\\d": "digit", "\\s": "space", "\\w": "letter", "\\b": "boundary" };

export function explainPattern(source: string): PatternPart[] {
  const parts: PatternPart[] = [];
  let group = 0;
  /** Plain characters not yet said: a run of them is one part. */
  let text = "";
  let raw = "";
  const flush = () => {
    if (text) parts.push({ raw, kind: "text", value: text });
    text = raw = "";
  };
  for (const token of source.match(TOKEN) ?? []) {
    if (token === "+" || token === "*" || token === "?") {
      // Only the last character of a run repeats
      if (text) {
        const last = text.slice(-1);
        const lastRaw = raw.slice(raw.endsWith(`\\${last}`) ? -2 : -1);
        text = text.slice(0, -1);
        raw = raw.slice(0, -lastRaw.length);
        flush();
        parts.push({ raw: lastRaw + token, kind: "text", value: last, repeat: token });
        continue;
      }
      const before = parts.at(-1);
      if (before && !before.repeat) {
        before.raw += token;
        before.repeat = token;
      }
      continue;
    }
    const escaped = token.startsWith("\\") && !ESCAPES[token];
    if (escaped || (token.length === 1 && !"^$|().[".includes(token))) {
      text += escaped ? token.slice(1) : token;
      raw += token;
      continue;
    }
    flush();
    if (ESCAPES[token]) parts.push({ raw: token, kind: ESCAPES[token] });
    else if (token === "^") parts.push({ raw: token, kind: "start" });
    else if (token === "$") parts.push({ raw: token, kind: "end" });
    else if (token === "|") parts.push({ raw: token, kind: "or" });
    else if (token === ".") parts.push({ raw: token, kind: "any" });
    else if (token === "(") parts.push({ raw: token, kind: "open", value: String(++group) });
    else if (token.startsWith("(?")) parts.push({ raw: token, kind: "group" });
    else if (token === ")") parts.push({ raw: token, kind: "close" });
    else if (token.startsWith("{")) parts.push({ raw: token, kind: "times", value: token.replace(/[{}?]/g, "") });
    else if (token.startsWith("[") && token.length > 1) parts.push({ raw: token, kind: "class", value: token.slice(1, -1) });
    else parts.push({ raw: token, kind: "text", value: token });
  }
  flush();
  return parts;
}
