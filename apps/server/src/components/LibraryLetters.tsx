/** Jumping to a letter: a strip above the list on phones, a column at its right otherwise. */
import { cx } from "~/components/ui";
import { ALPHABET } from "~/lib/library-list";

type Props = { letters: Set<string>; onPick: (letter: string) => void };

export const letterId = (letter: string) => `lib-letter-${letter}`;

/** To the first title of a letter. Not gliding: blocks on the way get their real height only then (LibraryChunks). */
export function showLetter(letter: string) {
  const go = () => document.getElementById(letterId(letter))?.scrollIntoView({ block: "start" });
  go();
  // Again once what came into view is drawn
  requestAnimationFrame(() => requestAnimationFrame(go));
}

export function LetterStrip({ letters, onPick }: Props) {
  return (
    <nav
      aria-label="A–Z"
      className="flex items-center gap-0.5 overflow-x-auto rounded-lg border border-line-2 bg-panel px-2 py-1 sm:hidden"
    >
      {ALPHABET.map((letter) => {
        const has = letters.has(letter);
        return (
          <button
            key={letter}
            type="button"
            disabled={!has}
            onClick={() => onPick(letter)}
            className={cx(
              "flex h-6 w-6 flex-shrink-0 items-center justify-center rounded font-mono text-[11px] font-medium transition",
              has ? "cursor-pointer text-strong hover:bg-hover hover:text-accent" : "cursor-default text-faint opacity-35",
            )}
          >
            {letter}
          </button>
        );
      })}
    </nav>
  );
}

export function LetterColumn({ letters, onPick }: Props) {
  return (
    <nav
      aria-label="A–Z"
      className="sticky top-4 hidden flex-shrink-0 flex-col items-center gap-0.5 rounded-full border border-line-2 bg-panel/90 px-1 py-2 backdrop-blur-xs sm:flex"
    >
      {ALPHABET.map((letter) => {
        const has = letters.has(letter);
        return (
          <button
            key={letter}
            type="button"
            disabled={!has}
            onClick={() => onPick(letter)}
            className={cx(
              "flex h-5 w-5 items-center justify-center rounded-full font-mono text-[10px] font-semibold transition",
              has ? "cursor-pointer text-strong hover:scale-110 hover:bg-hover hover:text-accent" : "cursor-default text-faint opacity-30",
            )}
          >
            {letter}
          </button>
        );
      })}
    </nav>
  );
}
