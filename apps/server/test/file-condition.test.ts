import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, it } from "vitest";
import { FileCondition } from "../src/components/FileCondition.tsx";

const condition = (health: "audio" | "subtitles") => {
  const file = { media: { size: 1, mtime: 1, audio: [{ codec: "aac", language: "de" }], subtitles: [] }, sidecars: [] } as never;
  // The row of the audio and the one of the subtitles
  return renderToStaticMarkup(createElement(FileCondition, { file, language: "de", filtered: { health, language: "fr" } }))
    .split("<dt")
    .slice(1);
};

it("wer nach fehlenden Untertiteln filtert, bekommt nicht den vorhandenen Ton als fehlend gemeldet", () => {
  const [audio, subtitles] = condition("subtitles");
  expect(subtitles).toContain("text-accent");
  expect(audio).not.toContain("text-accent");
});

it("wer nach fehlendem Ton filtert, sieht ihn markiert und die Untertitel nicht", () => {
  const [audio, subtitles] = condition("audio");
  expect(audio).toContain("text-accent");
  expect(subtitles).not.toContain("text-accent");
});
