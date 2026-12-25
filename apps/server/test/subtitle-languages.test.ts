import { expect, it } from "vitest";
import { subtitleLanguageOf } from "~/lib/subtitle-languages";

it.each([
  ["de-DE", "de"],
  ["pt-BR", "pt-br"],
  ["pt-PT", "pt-pt"],
  ["pt", "pt-pt"],
  ["zh-TW", "zh-tw"],
  ["zh", "zh-cn"],
  ["zh-HK", "zh-cn"],
  ["th-TH", "th"],
])("die Sprache der Titel %s heißt bei OpenSubtitles %s", (title, wanted) => {
  expect(subtitleLanguageOf(title)).toBe(wanted);
});
