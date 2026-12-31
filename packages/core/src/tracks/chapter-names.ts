/** What chapters of an opening, a recap and end credits are called. */

/** What a file may call them already; rather one too many left alone than a second opening written. */
// Whole words: "Introduction", "Pending" and "Defending" are neither
export const IS_INTRO = /(?<!\p{L})(intro|opening|vorspann)(?!\p{L})|^op\s*\d*$/iu;
export const IS_CREDITS = /(?<!\p{L})(outro|closing|(end ?)?credits|ending|abspann)(?!\p{L})|^ed\s*\d*$/iu;

/**
 * For reading times the whole name has to say it, at most with a number around it: "Closing Time" and "Post-Credits
 * Scene" are scenes, and skipping or ending there would be wrong.
 */
const whole = (names: string) => new RegExp(`^\\s*(?:\\d+\\s*[.:-]\\s*)?(?:${names})(?:\\s*\\d+)?\\s*$`, "iu");
const NAMED = {
  recap: whole("recap|previously(?: on .*)?|rückblick|was bisher(?: geschah)?"),
  intro: whole("intro|opening(?: credits| theme)?|op|vorspann|title sequence|main titles?"),
  credits: whole("(?:end |closing )?credits|end titles|ending|ed|outro|closing|abspann"),
  "post-credits": whole("(?:post|after|mid)[- ]?credits(?: scene)?|nach dem abspann"),
};

export const namedSegment = (name: string): keyof typeof NAMED | undefined =>
  (["recap", "intro", "credits", "post-credits"] as const).find((kind) => NAMED[kind].test(name));
