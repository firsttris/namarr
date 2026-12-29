import * as fs from "node:fs";
import * as path from "node:path";
import { writeTags } from "../../../packages/core/src/tags/index.ts";
import { fake7z, RAR_MAGIC } from "../../../packages/core/test/unpack-helpers.ts";

/** Fresh config and fake media files before every run (run by the webServer command). */
export default async function setup() {
  const root = path.resolve("e2e/.tmp");
  fs.rmSync(root, { recursive: true, force: true });
  const tv = path.join(root, "data/downloads/tv");
  const files = [
    "Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv",
    "Severance.S02E01.German.DL.1080p.WEB.h264-GRP.de.srt",
    "Severance.S02E02.German.DL.1080p.WEB.h264-GRP.mkv",
    "Severance.S02E03.German.DL.1080p.WEB.h264-GRP.mkv",
    "severance.204-205.720p.mkv",
    "Severance/Staffel 2/06.mkv",
    "Severance.S02E01.sample.mkv",
    "video_2024_final_v2.mp4",
  ];
  for (const f of files) {
    fs.mkdirSync(path.dirname(path.join(tv, f)), { recursive: true });
    fs.writeFileSync(path.join(tv, f), `fake ${f}`);
  }
  fs.mkdirSync(path.join(root, "data/media/tv"), { recursive: true });
  // An existing library in a format of its own, for detecting formats.
  for (const f of ["Dark - S01E01 - Geheimnisse.mkv", "Dark - S01E02 - Lügen.mkv"]) {
    fs.mkdirSync(path.join(root, "data/media/tv/Dark/Staffel 01"), { recursive: true });
    fs.writeFileSync(path.join(root, "data/media/tv/Dark/Staffel 01", f), "dark");
  }
  fs.mkdirSync(path.join(root, "data/media/movies"), { recursive: true });
  const photos = path.join(root, "data/photos");
  fs.mkdirSync(photos, { recursive: true });
  for (const f of ["IMG_0003.JPG", "IMG_0001.JPG", "IMG_0002.JPG"]) fs.writeFileSync(path.join(photos, f), f);
  // An album folder with the MusicBrainz ID of the demo catalog. Real FLAC files, so that their tags can be written;
  // the ID in the folder name decides, so ffprobe is not needed.
  const album = path.join(root, "data/downloads/music/The Sample Band - First Light (2019) [mbid-5f3a6d0c-1b52-4e0f-9a4e-0d6e8f4b1c01]");
  fs.mkdirSync(album, { recursive: true });
  for (const [i, title] of ["Opening", "Morning Run", "Long Way Home", "Last Light"].entries()) {
    const file = path.join(album, `0${i + 1} - ${title}.flac`);
    fs.copyFileSync(path.resolve("../../packages/core/test/fixtures/tags/rich.flac"), file);
    // Tags as a ripper left them: some to correct, some to add
    await writeTags(file, {
      title: title.toLowerCase(),
      artist: ["Sample Band"],
      albumArtist: null,
      album: "First Light",
      track: i + 1,
      trackTotal: null,
      disc: null,
      discTotal: null,
      date: null,
      recordingId: null,
      releaseId: null,
    });
    for (const name of fs.readdirSync(album)) if (name.includes(".namarr-bak-")) fs.rmSync(path.join(album, name));
  }
  fs.writeFileSync(path.join(album, "cover.jpg"), "fake cover");
  const hook = path.join(root, "data/hook/Dark.S01.German.DL.1080p.WEB-GRP");
  fs.mkdirSync(hook, { recursive: true });
  fs.writeFileSync(path.join(hook, "Dark.S01E01.German.DL.1080p.WEB.h264-GRP.mkv"), "dark");
  // Two packed releases, and what stands in for 7-Zip
  for (const f of ["packed/Dark.S01E02.German.1080p.WEB.h264-GRP", "packed-watch/Dark.S01E02.German.1080p.WEB.h264-GRP"]) {
    fs.mkdirSync(path.join(root, "data", f), { recursive: true });
    fs.writeFileSync(path.join(root, "data", f, "grp-dark102.rar"), RAR_MAGIC);
  }
  fs.mkdirSync(path.join(root, "bin"), { recursive: true });
  await fake7z(path.join(root, "bin"), { list: [{ name: "Dark.S01E02.German.1080p.WEB.h264-GRP.mkv", size: 5 }] });
  fs.mkdirSync(path.join(root, "config"), { recursive: true });
}

if (import.meta.main) await setup();
