import * as m from "~/paraglide/messages";

/** `2 audio tracks removed`, for the history. */
export function removedText({ audio, subtitles }: { audio: number; subtitles: number }): string {
  const tracks = [audio && m.removed_audio({ n: audio }), subtitles && m.removed_subtitles({ n: subtitles })].filter(Boolean).join(", ");
  return m.removed_done({ tracks });
}
