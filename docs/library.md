# Library

The page **Library** shows what is already there and what is wrong with it. Looking at it moves nothing.

## Check a folder

**Check** goes through one library folder (type *Movies* or *Series* under **Settings → Folders**) and
recognizes every video in it, like the preview in the workbench. Then it shows:

- **Different names:** files that your format would name differently. **View in the workbench** opens the
  same files there, with the preview, the actions and undo.
- **Series with missing episodes:** compared with the episode list of the source. Specials and episodes that
  have not aired do not count.
- **Duplicates:** the same movie or episode in several files, with resolution and size. The parts of a movie
  (CD1, CD2) and different editions are no duplicates. namarr deletes none of them.

Files without a sure match are left out of all three and counted below. The result stays until the next
check. If the source did not answer for a series, the page names it instead of guessing.

## Condition of the files

After a check and after every rename, namarr looks into the videos in the background, with the `ffprobe` that comes with
the container. It reads each file once and again only when it changed. In the **Overview**, the list next to the other
filters then shows the titles where at least one file

- has **no audio** or **no subtitles** in a language. It starts with the language of your titles; pick another one next
  to it. Subtitle files next to the video count, forced subtitles do not. A track that names no language does not count as
  missing: it may be the one.
- has an **audio track without a language**, which players cannot choose on their own,
- is **below 1080p**,
- is **damaged or too short**:
    - *not readable:* ffprobe finds no video in it,
    - *cut off:* the file ends before its container says it does, as after a stopped download or copy (MKV, WebM, MP4, MOV,
      AVI),
    - *too short:* a movie runs less than 70 % of what TMDB says, an episode less than 70 % of the others of its season
      (from four files on). That is a hint: a sample, a wrong match or a very different cut.

The page of a title marks the episodes with a problem. *Needs a look* gathers them from all seasons, together with the
missing and the duplicate ones; unfold an episode to see its files, languages and what is wrong. With [Quasarr](https://github.com/rix1337/Quasarr)
connected, you can look for another version there. It is put next to the old file, which stays until you remove it.

## Video preview

**Play** on the page of a title shows a video file in the browser, as it is. Browsers cannot play some audio codecs,
above all AC3, E-AC3, DTS and TrueHD. If the first audio track of a file has a codec other than AAC, MP3, Opus, FLAC or
Vorbis, namarr converts that track with `ffmpeg` to stereo AAC while you watch. The picture is copied unchanged; video is
never re-encoded, so a picture format your browser does not know (e.g. HEVC in Firefox) still does not play. A browser
that plays AC3 or E-AC3 in MP4 itself, such as Safari, gets the file as it is.

The converted preview has its own controls. A jump starts a new conversion at a keyframe, the nearest one before the
chosen time (after it when jumping forward a short way), and the time shown is where it really starts. At most three
conversions run at once. A conversion ends when you close the preview; a paused one still counts.

This needs `ffmpeg` and `ffprobe`; both come with the container and the AppImage (`NAMARR_FFMPEG` and `NAMARR_FFPROBE`,
see [Installation](installation.md)). Without them the file is played as it is.

## Film series

**Film series** lists the series of films you have at least one film of, with the ones that are missing. They come from
TMDB, so this needs a TMDB key, also when your movies come from another source. Announced films do not count. *Ignore* hides
a series you do not want to complete.

## Storage

**Storage** shows how much space the library takes, by resolution and by title, and how much of it is spent on the smaller
copies of duplicates.

## Backups of replaced files

When *Overwrite* or *keep better* replaces a file, the old one stays next to it as `*.namarr-bak-*`, so undo
can bring it back. The page shows how many there are and how much space they take.

- Delete a single one or all of them. After that, undo only moves the new file back.
- **Keep** deletes them on its own after 30, 90, 180 or 365 days. By default they stay until you delete them.
- When the new file is no longer there, or was given another title since, the backup may be the last copy. namarr never deletes it, but shows
  where it is.
