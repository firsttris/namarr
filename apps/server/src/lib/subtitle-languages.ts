/** As OpenSubtitles writes them. */
export const SUBTITLE_LANGUAGES = [
  ..."ar cs da de el en es fi fr hu it ja ko nl no pl".split(" "),
  ..."pt-br pt-pt ro ru sv tr uk zh-cn zh-tw".split(" "),
];

/** Portuguese and Chinese exist only with a country. */
const COUNTRY: Record<string, string> = { pt: "pt-pt", zh: "zh-cn" };

/** The language of the titles as OpenSubtitles writes it. */
export function subtitleLanguageOf(titleLanguage: string): string {
  const full = titleLanguage.toLowerCase();
  const short = full.slice(0, 2);
  return SUBTITLE_LANGUAGES.includes(full) ? full : (COUNTRY[short] ?? short);
}
