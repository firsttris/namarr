import type { Choice, ConvertQuality, Format, Range } from "@namarr/core/convert/options";
import { type Rough, timeRange } from "~/lib/sample";
import * as m from "~/paraglide/messages";

/** How a choice of format and quality, and a duration, are said. */

export const FORMAT_TEXT: Record<Format, [() => string, () => string]> = {
  h265: [m.sample_h265, m.sample_h265Hint],
  av1: [m.sample_av1, m.sample_av1Hint],
};
export const QUALITY_TEXT: Record<ConvertQuality, () => string> = {
  original: m.sample_original,
  balanced: m.sample_balanced,
  small: m.sample_small,
};
export const choiceName = ({ format, quality }: Choice) => `${FORMAT_TEXT[format][0]()}, ${QUALITY_TEXT[quality]()}`;

export const roughText = ({ unit, value }: Rough, locale: string) => {
  const n = new Intl.NumberFormat(locale).format(value);
  return unit === "h" ? m.sample_hours({ n }) : m.sample_minutes({ n });
};

export const timeText = (range: Range, locale: string) => {
  const [from, to] = timeRange(range);
  return from.unit === to.unit && from.value === to.value
    ? roughText(from, locale)
    : m.sample_timeRange({ from: roughText(from, locale), to: roughText(to, locale) });
};
