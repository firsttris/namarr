/**
 * The tags namarr reads and writes, by what they mean. Each format has its own names for them: those of MusicBrainz
 * Picard, https://picard-docs.musicbrainz.org/en/appendices/tag_mapping.html. Everything else in a file is kept.
 */
export type TagValues = {
  artist?: string[];
  albumArtist?: string[];
  album?: string;
  title?: string;
  track?: number;
  trackTotal?: number;
  disc?: number;
  discTotal?: number;
  /** `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. */
  date?: string;
  /** MusicBrainz: the recording ("MusicBrainz Track Id" in Picard's names). */
  recordingId?: string;
  /** MusicBrainz: the track on the release. */
  releaseTrackId?: string;
  releaseId?: string;
  releaseGroupId?: string;
  artistIds?: string[];
  albumArtistIds?: string[];
};

export type Field = keyof TagValues;

export const FIELDS = [
  "artist",
  "albumArtist",
  "album",
  "title",
  "track",
  "trackTotal",
  "disc",
  "discTotal",
  "date",
  "recordingId",
  "releaseTrackId",
  "releaseId",
  "releaseGroupId",
  "artistIds",
  "albumArtistIds",
] as const satisfies readonly Field[];

/** A field that is left out stays as it is; `null` removes it. */
export type TagChange = { [K in Field]?: TagValues[K] | null };

export type TagDiff = { field: Field; from: TagValues[Field] | null; to: TagValues[Field] | null };

export type TagFormat = "flac" | "mp3" | "mp4" | "ogg" | "opus";

/**
 * - `unsupported`: no format namarr writes, or a layout it does not handle safely
 * - `unreadable`: damaged or cut off
 * - `not-a-file`: a folder, a symbolic link
 * - `value`: a value no tag can hold
 * - `changed`: the file is not the one the undo data belongs to, or changed while it was written
 * - `verify`: the new file was not as it should be and was thrown away
 */
export type TagErrorCode = "unsupported" | "unreadable" | "not-a-file" | "value" | "changed" | "verify";

/** The message is English, for the log; what the user reads is chosen by `code`. */
export class TagError extends Error {
  /** The file holds no music of a format namarr knows: more than a layout it does not handle. */
  notMusic?: boolean;

  constructor(
    readonly code: TagErrorCode,
    message: string,
  ) {
    super(message);
    this.name = "TagError";
  }
}
