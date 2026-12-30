/** TMDB serves each picture in several widths; other sources have one. */
export type PictureSize = "w185" | "w300" | "w342" | "w780";

export const pictureSize = (url: string | null | undefined, size: PictureSize): string | undefined =>
  url ? url.replace(/^(https:\/\/image\.tmdb\.org\/t\/p\/)(?:w\d+|original)\//, `$1${size}/`) : undefined;
