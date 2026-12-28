/** What the user can choose when a video is converted. No imports: the pages use these too. */

export const FORMATS = ["h265", "av1"] as const;
export const QUALITIES = ["original", "balanced", "small"] as const;

export type Format = (typeof FORMATS)[number];
export type ConvertQuality = (typeof QUALITIES)[number];
export type Choice = { format: Format; quality: ConvertQuality };

export const choiceKey = ({ format, quality }: Choice) => `${format}-${quality}`;

/** Where the estimate says converting stands: clearly smaller, only a little, or not at all; `unsure`: the scenes differ too much. */
export type SampleVerdict = "worth" | "little" | "no" | "unsure";

/** From and to; never one exact number for something only tried on a few scenes. */
export type Range = { low: number; high: number };
