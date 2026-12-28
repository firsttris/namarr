import { describe, expect, it } from "vitest";
import { freed, groupPreviews, keptAudio, type Preview, type ScanPreview } from "../src/lib/remove-tracks.ts";

const scan = (fileId: number, more: Partial<ScanPreview> = {}): ScanPreview => ({
  fileId,
  file: `E${fileId}.mkv`,
  tracks: [
    { index: 1, type: "audio", codec: "ac3", channels: 6, language: "de", bitRate: 640_000 },
    { index: 2, type: "audio", codec: "ac3", channels: 6, language: "fr", bitRate: 640_000 },
    { index: 3, type: "subtitle", codec: "subrip", language: "fr" },
  ],
  seen: "a".repeat(64),
  size: 1_000_000_000,
  duration: 3600,
  hardlinked: false,
  suggested: [2],
  ...more,
});

describe("Spuren entfernen: die Vorschau für eine Staffel", () => {
  it("fasst Dateien mit denselben Spuren zusammen und führt abgelehnte getrennt", () => {
    const other = scan(3, { tracks: [{ index: 1, type: "audio", codec: "eac3", language: "de" }], suggested: [] });
    const previews: Preview[] = [scan(1, { size: 5, duration: 3000 }), scan(2), other, { fileId: 4, file: "E4.mp4", refused: "nein" }];
    const { groups, refused } = groupPreviews(previews);
    expect(groups.map((g) => g.files.map((f) => f.fileId))).toEqual([[1, 2], [3]]);
    expect(refused.map((r) => r.fileId)).toEqual([4]);
  });

  it("trennt, was sich in den Flaggen oder im Vorschlag unterscheidet", () => {
    const commentary = scan(2);
    commentary.tracks[1] = { ...commentary.tracks[1]!, commentary: true };
    expect(groupPreviews([scan(1), commentary]).groups).toHaveLength(2);
    expect(groupPreviews([scan(1), scan(2, { suggested: [] })]).groups).toHaveLength(2);
  });

  it("schätzt die Ersparnis aus Bitrate mal Laufzeit und sagt, wo sie fehlt", () => {
    expect(freed(scan(1), [2])).toEqual({ bytes: 288_000_000, unknown: false });
    // Subtitles take next to nothing
    expect(freed(scan(1), [2, 3])).toEqual({ bytes: 288_000_000, unknown: false });
    const silent = scan(1);
    silent.tracks[1] = { ...silent.tracks[1]!, bitRate: undefined };
    expect(freed(silent, [2])).toEqual({ bytes: 0, unknown: true });
  });

  it("die letzte Tonspur bleibt", () => {
    expect(keptAudio(scan(1).tracks, [2])).toBe(1);
    expect(keptAudio(scan(1).tracks, [1, 2])).toBe(0);
  });
});
