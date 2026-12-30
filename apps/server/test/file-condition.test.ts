import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { FileCondition } from "../src/components/FileCondition.tsx";

/** The four fields of a file: picture, audio, subtitles, size. */
const fields = (media: object | null, filtered: object = {}, rest: object = {}) => {
  const file = { size: 1_825_000_000, quality: null, sidecars: [], media, ...rest } as never;
  return renderToStaticMarkup(createElement(FileCondition, { file, language: "de", filtered }))
    .split("<dt")
    .slice(1);
};
const condition = (health: "audio" | "subtitles") =>
  fields({ size: 1, mtime: 1, audio: [{ codec: "aac", language: "de" }], subtitles: [] }, { health, language: "fr" });

it("wer nach fehlenden Untertiteln filtert, bekommt nicht den vorhandenen Ton als fehlend gemeldet", () => {
  const [, audio, subtitles] = condition("subtitles");
  expect(subtitles).toContain("text-accent");
  expect(audio).not.toContain("text-accent");
});

it("wer nach fehlendem Ton filtert, sieht ihn markiert und die Untertitel nicht", () => {
  const [, audio, subtitles] = condition("audio");
  expect(audio).toContain("text-accent");
  expect(subtitles).not.toContain("text-accent");
});

it("zeigt Bild, Ton, Untertitel und Größe mit dem Wichtigsten groß und dem Rest darunter", () => {
  const [picture, audio, subtitles, size] = fields({
    resolution: "1080p",
    videoCodec: "h264",
    width: 1920,
    height: 1080,
    size: 1_825_000_000,
    duration: 7000,
    audio: [{ codec: "ac3", channels: 6, language: "de" }],
    subtitles: [{ language: "de" }, { language: "en" }],
  });
  expect(picture).toContain(">1080p<");
  expect(picture).toContain("1920×1080");
  expect(audio).toContain(">German<");
  expect(audio).toContain("Dolby Digital 5.1");
  expect(subtitles).toContain(">German<");
  expect(subtitles).toContain("English");
  expect(size).toContain(">1.7 GB<");
  expect(size).toContain("Mbit/s");
});

it("hat auch für eine noch nicht gelesene Datei die vier Felder", () => {
  const [picture, audio, subtitles, size] = fields(null, {}, { quality: "720p" });
  expect(picture).toContain(">720p<");
  expect(audio).toContain(">–<");
  expect(subtitles).toContain(">–<");
  expect(size).toContain(">1.7 GB<");
});
