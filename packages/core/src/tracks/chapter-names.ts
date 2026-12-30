/** What chapters of an opening, a recap and end credits are called. */

/** What a file may call them already; rather one too many left alone than a second opening written. */
// Whole words: "Introduction", "Pending" and "Defending" are neither
export const IS_INTRO = /(?<!\p{L})(intro|opening|vorspann)(?!\p{L})|^op\s*\d*$/iu;
export const IS_CREDITS = /(?<!\p{L})(outro|closing|(end ?)?credits|ending|abspann)(?!\p{L})|^ed\s*\d*$/iu;
export const IS_RECAP = /(?<!\p{L})(recap|previously|rückblick|was bisher)(?!\p{L})/iu;
