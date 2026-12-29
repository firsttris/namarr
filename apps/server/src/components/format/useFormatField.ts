import { firstError, type Problem, scanTemplate } from "@namarr/core/formatter";
import type { FormatKind } from "@namarr/db/types";
import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import { beingTyped, suggestions } from "~/lib/format-tokens";

/** What is typed behind a `{` that is not escaped: `{`, `{?` or `{!` and a part of a code or name. */
const OPEN_TOKEN = /(?<!\\)\{([?!]?)([\p{L}\p{N} ]{0,24})$/u;

type Suggest = { prefix: string; query: string; at: number };

/**
 * The state of the template field: its suggestions, the mistakes worth pointing out, and the last template that could
 * be read, so what it names does not vanish while somebody is typing.
 */
export function useFormatField(kind: FormatKind, value: string, onChange: (template: string) => void) {
  const area = useRef<HTMLTextAreaElement>(null);
  const [suggest, setSuggest] = useState<Suggest | null>(null);
  const [active, setActive] = useState(0);
  /** Null while the field has no focus. */
  const [caret, setCaret] = useState<number | null>(null);
  /**
   * Whether anybody has put the cursor somewhere: by pointer, by a key that moves it or by typing. Focus alone, as
   * the Tab key gives it, leaves it at the start, where nobody chose it to be.
   */
  const placed = useRef(false);

  const { segments, problems } = useMemo(() => scanTemplate(value), [value]);
  const broken = firstError(problems);
  const valid = useRef<string | undefined>(undefined);
  if (!broken) valid.current = value;

  const options = suggest ? suggestions(kind, suggest.query) : [];
  // Nobody is typing in a field that is left, whatever the last event said
  const focused = typeof document !== "undefined" && document.activeElement === area.current;
  const typing = (p: Problem) => focused && (options.length > 0 || beingTyped(p, value, caret));
  const shown = problems.filter((p) => !typing(p));
  const error = broken && !typing(broken) ? broken : undefined;

  /**
   * Writes like typing does, so Ctrl+Z takes it back. The cursor is placed at once: put off to the next frame, it
   * would jump back over whatever was typed until then.
   *
   * A button pressed somewhere else leaves the page where it is. On a touch screen it brings no keyboard up and
   * the field is left again; the cursor stays for the next one.
   */
  const write = (text: string, from: number, to: number, cursor: number) => {
    const el = area.current;
    if (!el) return;
    const away = document.activeElement !== el;
    const touch = away && window.matchMedia("(pointer: coarse)").matches;
    const { scrollX, scrollY } = window;
    if (touch) el.inputMode = "none";
    el.focus({ preventScroll: true });
    placed.current = true;
    el.setSelectionRange(from, to);
    // The one way a browser keeps a change in its undo history
    if (!document.execCommand("insertText", false, text)) {
      el.setRangeText(text, from, to);
      onChange(el.value);
    }
    el.setSelectionRange(cursor, cursor);
    setCaret(cursor);
    if (!away) return;
    // Writing may have brought the cursor into view
    window.scrollTo(scrollX, scrollY);
    if (touch) {
      el.blur();
      el.inputMode = "";
    }
  };

  /** A token at the cursor, as from a button; at the end while nobody has put the cursor anywhere. */
  const insert = (token: string) => {
    const el = area.current;
    const from = (placed.current ? el?.selectionStart : undefined) ?? value.length;
    const to = (placed.current ? el?.selectionEnd : undefined) ?? from;
    const text = `{${token}}`;
    setSuggest(null);
    write(text, from, to, from + text.length);
  };
  const insertAtStart = (text: string) => write(text, 0, 0, text.length);

  const take = (token: string) => {
    if (!suggest) return;
    const from = suggest.at;
    const to = area.current?.selectionEnd ?? from;
    const end = value[to] === "}" ? to + 1 : to;
    const head = `{${suggest.prefix}${token}}`;
    setSuggest(null);
    // A condition gets its end, with the cursor in between
    write(suggest.prefix ? `${head}{/}` : head, from, end, from + head.length);
  };

  const input = (text: string, at: number) => {
    placed.current = true;
    onChange(text.replace(/[\r\n]+/g, ""));
    setCaret(at);
    const found = OPEN_TOKEN.exec(text.slice(0, at));
    setSuggest(found ? { prefix: found[1]!, query: found[2]!, at: at - found[0].length } : null);
    setActive(0);
  };

  const keyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (/^(Arrow|Home|End|Page)/.test(e.key) || ((e.ctrlKey || e.metaKey) && e.key === "a")) placed.current = true;
    if (suggest && options.length) {
      if (e.key === "ArrowDown") setActive((a) => (a + 1) % options.length);
      else if (e.key === "ArrowUp") setActive((a) => (a - 1 + options.length) % options.length);
      else if (e.key === "Enter" || (e.key === "Tab" && !e.shiftKey)) take(options[active]!);
      else if (e.key === "Escape") setSuggest(null);
      else return;
      e.preventDefault();
    } else if (e.key === "Enter") e.preventDefault();
  };

  return {
    kind,
    area,
    value,
    segments,
    shown,
    error,
    lastValid: valid.current,
    suggest,
    options,
    active,
    caret,
    insert,
    insertAtStart,
    take,
    input,
    keyDown,
    point: () => {
      placed.current = true;
    },
    // An event can arrive after the field was left
    select: () => {
      const here = document.activeElement === area.current;
      setCaret(here ? (area.current?.selectionStart ?? null) : null);
    },
    // At once: a click on a suggestion does not take the focus (preventDefault), and put off, this would close
    // the suggestions of whoever is back by then
    blur: () => {
      setCaret(null);
      setSuggest(null);
    },
  };
}

export type FormatFieldState = ReturnType<typeof useFormatField>;
