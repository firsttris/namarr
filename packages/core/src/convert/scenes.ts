export type Scene = { start: number; length: number };

const COUNT = 5;
const LENGTH = 5;
/** Left out at the start (logos, opening) and at the end (credits). */
const FROM = 0.08;
const TO = 0.88;

const ms = (seconds: number) => Math.round(seconds * 1000) / 1000;

/** A few pieces from different parts, the same every time for the same running time. */
export function pickScenes(duration: number): Scene[] {
  if (duration <= LENGTH) return [{ start: 0, length: ms(duration) }];
  const span = duration * (TO - FROM);
  const count = Math.max(1, Math.min(COUNT, Math.floor(span / (LENGTH * 2))));
  return Array.from({ length: count }, (_, i) => {
    const middle = duration * FROM + ((i + 0.5) * span) / count;
    return { start: ms(Math.min(duration - LENGTH, Math.max(0, middle - LENGTH / 2))), length: LENGTH };
  });
}
