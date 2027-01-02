---
description: >-
  The namarr library page: what is missing or wrong, videos that could be better, storage, clean up, trash and video conversion.
---

# Library

**Library** shows your films, series, film series and albums, what is wrong with them, and what you can do about it.
Looking moves nothing. Its other pages (**Upcoming**, **Could be better**, **Storage**, **Clean up**, **Trash**) are in
the menu below **Library** while you are there; on a phone, under **More**.

## Refresh the library

The **refresh** button next to the heading (two arrows in a circle) opens the library's state. **Refresh all** reads
every library folder (type *Movies*, *Series* or *Music* under **Settings → Folders**) and recognizes each video, like
the preview under [Rename](workbench.md). Music folders are read as described under [Music](#music). It moves nothing, you can
**Cancel**, and the page stays usable.

The panel shows:

- **As of**: how old the list is (with several folders, the oldest one; also in the button's tooltip).
- Per folder: path, time, what its last check found, **Refresh** for this folder alone, and a link to the files not
  recognized for sure on the rename page.
- **Refresh on its own**, off until you choose it (also under **Settings → Folders**).

Afterwards a line says how many files are new, gone or unsure, and what went wrong: a folder that could not be read or
is suddenly empty, a source that did not answer or lacked details a name needs. Only without any of that it says
*Everything is up to date*.

A refresh finds:

- **Wrong name:** files your format would name differently. **Fix all in “Rename”** opens them there, with preview and
  undo.
- **Incomplete:** series with missing episodes, by the source's episode list. Specials and unaired episodes don't count.
- **Duplicates:** the same film or episode in several files (parts like CD1/CD2 and other editions don't count). namarr
  deletes none on its own.

Files without a sure match are not listed there.

## Search, filter and sort

One row above the list holds the kinds, search, **Filter**, sorting and view.

- **Kinds:** **All** (films and series), **Films**, **Series**, **Film series**.
- **Search** finds a title by name; under **Film series** also by any film in it, owned or missing.
- **Filter:** **Show** (**Everything**, **Incomplete**, **Duplicates**, **Wrong name**, **Ignored**; for film series
  **Everything**, **Incomplete**, **Complete**, **Ignored**), genre, year (a second year makes a period), and for films
  and series also condition and format. A film series matches a year if any of its films does, and has the genres of
  those you own.
- **Sorting:** A–Z, newest year, recently added, best rated, problems first; film series: A–Z, almost complete, newest
  film. On a narrow screen it is inside **Filter**.

Active filters appear below the row, each removable; **Reset** removes all. Film series start with **Incomplete**: remove
it to see all. Filters are part of the address; the view is remembered in your browser.

<details>
<summary>How genres and sorting work</summary>

- Genres come from each title's source and fill in the background; until then the genre filter misses a title. AniDB
  has none.
- **Recently added** is when namarr took a title in; for what was there before this version or a folder's first check,
  the date of its oldest file.
- **Best rated** needs the [IMDb ratings](#imdb-ratings); titles without one come last.
- **A–Z** skips a leading article: *Der, Die, Das, The* for German titles, *The, A, An* for English, *The* otherwise. An
  English *Die …* stays under D only if namarr knows the next word (*Die Hard, Die Hart, Die Another Day, Die My Love,
  Die Trying, Die Young*).

</details>

## The three views

- **Posters:** title, year (series: episodes you have; albums: artist and format) and IMDb rating, with marks for what
  is missing, damaged, duplicate or ignored. A dot beside the title means wrong file names. Hover or keyboard focus
  opens a large card with the details (Escape closes it).
- **Cards:** wide picture, poster, rating, plot and hints.
- **List:** a table, sortable by **Year** and **IMDb**, with a preview beside it from 1280 px width.

Cards show TMDB's rating where IMDb's is missing. The views ask no source.

## The page of a film or series

The top shows artwork, facts and description; seldom needed actions are under **More**.

- **Ratings:** [IMDb](#imdb-ratings), [Rotten Tomatoes and Metacritic](#rotten-tomatoes-and-metacritic), TMDB (needs a
  TMDB key for TheTVDB titles) and TVmaze or AniDB. They link to the title there; Rotten Tomatoes and Metacritic open a
  search. Where IMDb or critics' ratings are off, or the OMDb key is missing, a link leads to the setting.
- **A film:** each file with picture, audio, subtitles, size and play buttons (the best one is marked), then the other
  released films of its series (with [Quasarr](automation.md#quasarr), **Search** for a missing one), other folder content and the history.
- **A series:** one season at a time, each episode with quality, languages, size and what is wrong. A click on its
  picture plays it, the arrow unfolds the file. **More** on a season checks content or subtitles, finds the intro,
  removes tracks or ignores the season.

## Read one title again

Added, renamed or deleted files outside namarr? **Refresh** under **More** on the title's page reads just that title's
folders and reports the result ("3 new files, 1 missing"). It moves nothing, and the library folder keeps its old
refresh time.

- A new file that reads like the files next to it joins their title, even if you assigned those by hand. In a folder
  shared by several titles, only files that clearly belong to this one are taken.
- A file still where it was keeps its entry, and so does a renamed one as a rule, also with a title you assigned by
  hand. A file that now belongs to another title goes there.
- A file leaves the library only if it is gone and its folder is still readable. If the drive is away, the folder is
  unreadable or empty, or the source does not answer about a new file, the files stay.
- After moving files to another library folder, use **Refresh** on the library page: it reads the whole folder.

**Reload episode list** (series) asks the source for the episodes again. AniDB's answer may be up to a week old, as it
bans frequent requests.

## Condition of the files

After each refresh and rename, namarr reads new and changed videos in the background with `ffprobe` (comes with the
container). **Filter → Condition** then finds titles where at least one file:

- has **no audio** or **no subtitles** in a language (preset: your title language). Subtitle files next to the video
  count, forced ones don't. A track without a language never counts as missing.
- has an **audio track without a language**, which players can't choose on their own,
- is **below 1080p**,
- is **damaged or too short**:
    - *not readable:* no video found,
    - *cut off:* ends before its container says, as after a stopped download or copy (MKV, WebM, MP4, MOV, AVI),
    - *too short:* a film under 70 % of TMDB's running time, an episode under 70 % of the others in its season (from
      four files). Only a hint: sample, wrong match or a very different cut.

A season also warns when files run about twice as long as their episode, or are filed as parts though each is as long as
an episode ([doubtful seasons](workbench.md#doubtful-seasons)); **Check the content** shows what they hold. Such files
don't count for the season's usual length, aren't called the best version and don't make another file a spare copy.
Episode running times come with the episode list (for existing series, at their next refresh).

On the title's page, *Needs a look* collects problem, missing and duplicate episodes from all seasons. With
[Quasarr](automation.md#quasarr) you can search another version there; it is stored next to the old file,
which stays until you remove it. To replace a file, use [Could be better](#could-be-better).

### What is in a file

The title page shows per file (unfold the episode for series):

- **Video:** width and height, HDR kind (Dolby Vision, HDR10, HLG), bit depth, frame rate, bit rate (marked *total* if
  only the whole file's is known).
- **Audio:** per track language, format, channels, bit rate, and whether it is commentary, audio description or for the
  hearing impaired. Atmos and DTS:X show only with a recent ffmpeg.
- **Subtitles:** in the file and next to it; forced ones marked.

Until namarr has read all of it in the background, **View tracks** reads the file on the spot.

## Music

With at least one album in a *Music* folder, the library also has **Music** (*All* stays films and series). Albums
appear after the first **Refresh**; a folder of both types is read as both.

- **Reading:** tags only (FLAC, MP3, M4A, Ogg), only new or changed files, nothing is written. Disc folders (`CD 1`)
  belong to the album above; a folder with several album tags holds several albums; loose files without an album tag
  directly in the music folder are none. An unreadable or suddenly empty folder (unplugged drive) drops nothing.
- **Matching:** against MusicBrainz, by the release ID in tags or folder name (`[mbid-…]`), else by tags and names as on
  the rename page, but without [AcoustID](metadata.md#acoustid). It runs in the background at one request per second;
  offline, albums are listed by their tags and looked up at a later refresh.
- **Missing songs** show only for a sure match (by ID, or confident with track lengths from ffprobe). Otherwise the tile
  says *9 songs*, not *9/12*.

**The list** searches album, artist and song, filters by year, format, *Condition* (*Without cover*, *Incomplete tags*,
*Damaged*) and *Everything, Incomplete, Duplicates, Wrong name, Ignored*, and sorts A–Z, artist, newest year, recently
added or problems first. Albums in two folders count as duplicates. What the notes mean:

- **No cover:** no `cover`, `folder` or `front` picture in the folder and none inside a file. Pictures inside M4A or Ogg
  count, but only FLAC and MP3 ones are shown.
- **Tags missing:** album, artist, title or track number is empty (different spelling doesn't count). WAV and AAC aren't
  judged.
- **Damaged:** the start of a file can't be read. Damage further in goes unnoticed.

With *Without cover*, *Incomplete tags* or *Wrong name* chosen, a button opens those albums on the rename page as a music
job with the box ticked. **Nothing is written from the library**: preview and undo are on the rename page.

**Album page:** every song with length, file and state, plus **Fix names, tags and cover** (opens the rename page),
**Wrong album** (choose another release; it stays chosen) and **Ignore**. Albums are not part of *Could be better*,
*Storage*, *Clean up* or ratings.

## Could be better

One table of what falls short of your wish: a minimum resolution (1080p unless changed) with audio in a language (at
first your title language). Switch between **Films** and **Series**; series are listed by season, and **Show episodes**
unfolds them.

Each row says why, worst first:

- **Broken or too short:** damaged, cut off, too short, or found damaged by the [file check](#silent-damage).
- **Filmed in a cinema:** the file name (now or before renaming) says CAM, TS, TELESYNC or the like. Words of the
  titles and the ending `.ts` don't count.
- **No audio** in your language.
- **Below** your resolution.
- **Heavily compressed:** video bit rate under a quarter of what is usual (below about 2.4 Mbit/s for 1080p H.264, 1.5
  for H.265, 1.3 for AV1). Unknown codec, bit rate or resolution: not judged.
  For other resolutions and codecs: a quarter of the [storage figure](#storage), ×1.6 for H.264, ×1.1 for VP9, ×0.85
  for AV1.

A film or episode is listed only if all your files of it have the problem; ignored titles and seasons aren't listed.
Worst quality comes first (resolution, source, bit rate, size); click a column to sort, filter by reason or title.
**Leave it** hides a film or season for good; take it back with the line that appears, or later via **left as they are**
→ **Back into the list**.

### Find and replace a better version

This needs [Quasarr](automation.md#quasarr) (the list works without). **Find better** searches, only when
you click, a film, an episode or a season pack. A title without an IMDb ID can't be searched.

- Each release gets a verdict: better, better but very large (20 GB and more and four times your file), not better,
  unclear, or careful (filmed in a cinema, or another title, season or episode). 3D, MD/LD sound or screener is never
  called better.
- **Comparison** shows resolution, audio, source, codec and size against yours. It goes by the name only.
- Nothing is downloaded until you click **Download**.

A download requested here **never gets filed by itself**, not even via the download client's hook or a watch folder. When
it has arrived, namarr reads both files and shows **Now** and **New**:

| Verdict | Meaning |
| --- | --- |
| Really better | More resolution, HDR or channels, the missing language, or a whole file for a damaged one, with nothing lost or open. Only these are ticked for you. |
| Not clear / cannot be judged | Better in one way and worse in another, a much longer running time, the searched language missing in both, or something unknown. Everything lost or open is named. |
| Not better | Nothing gained, or the new file is damaged or far too short. The old file stays, the new one is not deleted. |

**Replace** acts without asking only if exactly one file is replaced and every fact is proven equal or better; anything
unknown asks first and says why. It is checked again against the files at that moment. A season pack has a tick per
episode.

<details>
<summary>What is compared</summary>

Picture (resolution, bit rate, HDR, colour depth, frame rate, shape, interlacing), running time (within a minute, or the
PAL speed-up), every sound and subtitle track, chapters, fonts, the cut, 3D, parts, title, episode and source. So *not
clear* can also mean weaker sound, a track without a language, an unreadable old file, or a better source or codec that
only the name claims. A commentary or audio description never counts as a language (it is no dub); 3D, MD/LD sound or a screener is a loss.

</details>

**Replace** is a normal rename: the new file takes the old one's folder and name (with its own ending, so a label like
`[720p]` stays and is pointed out), the old one goes to the [trash](#trash), and **History** can undo it.

- Your consent covers these two files only. If either changes, you undo, or pick another match or target on the rename
  page, nothing is replaced.
- **Keep the old ones** ends the comparison; **Stop showing** puts away a loading or failed download. The files stay in
  the download folder (named on the page) and are never filed by themselves, also if removed from
  [inbox → Downloads](automation.md#inbox).
- Afterwards a note offers **Undo** and **Delete for good** (asks first, final, deletes only the replaced old files; one
  whose new file is gone stays). It lasts for this browser tab; **History** and the trash remain.
- Once everything of a wish is replaced, it holds nothing back.
- Watch folders and the hook leave alone what is loading or waiting; a failed download reported later joins the
  comparison. Anything else at the same place or name waits for your approval in the [inbox](automation.md#inbox), with a log line.
- A film or season deleted under [Clean up](#clean-up) is not listed or loaded; a download already running says so.

**Not replaced** (do these under [Rename](workbench.md)): files still packed in an archive, symbolic links, a double episode by a
single one or vice versa, and titles with several files or parts where it's unclear which is meant. A season pack
replaces episode by episode and may add new ones. Your own subtitle files stay; those namarr downloaded for the old file
go to the trash with it.

## Check the content

A wrong name looks fine. **Check the content** (under **More** on a film, series or season) ignores the name and asks what
else speaks for each file:

| Trace | What it is worth |
|---|---|
| namarr's history | Earlier names of this file. Enough alone if namarr replaced a clear name, unless you chose it. |
| [OpenSubtitles](metadata.md#nfo-inner-title-and-fingerprint) | A checksum others filed under a title. Alone, a suggestion you tick yourself. |
| Title inside the file | Often the original release name. Alone only a hint. |
| Running time | Proves nothing; only blocks "fits" and suggestions of another length. |

A file **fits**, is **probably something else**, or it **cannot be told**. It never "fits" when nothing spoke of it; a
title inside the file that only repeats the present name doesn't count, and two traces derived from each other count as
one. The check changes nothing:

- Files that only work together form one group with one tick box ("E02 and E03 are swapped"); **Why?** shows the traces.
  Groups are pre-ticked only with two independent kinds of trace per file or a clear history. A blocked group names the
  file in the way.
- If at least two files with evidence are off by the same number of episodes, files between and after get a suggestion
  marked **derived**. Other orders (DVD, absolute) are not tried.
- Ticked groups go to the rename page preview. Swaps run in one go: a circle is done completely or not at all (cancel waits for its end), with
  a file briefly named `namarr-swap-…`. Until the circle is in order, running the job again leaves its files alone. If interrupted, namarr restores it (under a free name if the old one is taken, and says
  where). Undo takes back the whole circle. After a crash or lost drive, history, job and library are repaired; a file at neither
  place is reported and looked for later, nothing is guessed, and a file that changed since the check is not renamed. A film found among a series' files goes to the film
  folder.
- It runs only on request, one at a time; the result lasts until the next check or restart.

OpenSubtitles is asked only with *Look up videos at OpenSubtitles* on (**Settings → Subtitles**): at most 100 files per
check, one a second, only the checksum is sent. If it isn't set up, refuses or hits its limit, the page says so.

## Silent damage

Disks can corrupt files silently (bit rot): size and date stay, the film stutters. **Settings → File check** (off by
default) keeps a SHA-256 checksum of every library video and re-reads part of the library at night.

- **Window and round:** 01:00–06:00 and 90 days by default, in the server's time zone (shown there; UTC in Docker unless
  `TZ` is set). The work is spread evenly; settings say if the window is too short (known after the first night, or with
  a speed limit). Missed nights aren't made up.
- **Gentle:** one file at a time, at most at your speed limit; it pauses while namarr renames, copies, unpacks or removes
  tracks, the preview converts a video or a sample runs, and while a video plays in namarr (it doesn't notice other programs). Large files continue the next night. After three read
  errors in a row a folder is skipped for the night.
- **The first checksum proves nothing** about before; it is the baseline.

| Later reading | Meaning | What namarr does |
| --- | --- | --- |
| Same content | Fine | Notes the date |
| Different content, same size and date, twice | **Probably damaged** | Reports it |
| Different once, old again | **Unstable reading:** cable, memory or drive | Reports it, not as damage |
| Other size or date | Changed by someone | New baseline, no alarm |
| Read error, also after a pause | **Not readable:** disk defect | Reports it |
| Drive or folder missing, or file changing | Unknown | Reads it later |

Nothing is repaired, moved or deleted. Damaged files appear under **damaged or too short**, never count as the duplicate to
keep, and trigger one notification per night to your [notification targets](automation.md#after-a-job) (retried the next
night if it fails). Then:

- look for another version (with Quasarr),
- restore it from your backup and press **Check again** (or wait), or
- confirm **It is all right** to accept the current content.

**Check for damage** (title page → **More**) reads its files now, even with the nightly check off.

<details>
<summary>Details of the checksum</summary>

The checksum follows a file through renaming, moving, undo and namarr's trash; removing tracks makes a new one. A copy,
a file moved to another drive and a file renamed outside namarr start over. Music and subtitles aren't checked. It is computed
in 256 MiB segments, so it differs from `sha256sum`. A network share may answer from the other machine's cache instead
of its disk.

</details>

## Video preview

**Play** on a title's page shows a video in the browser. Video is never re-encoded, so a format your browser doesn't know
(e.g. HEVC in Firefox) won't play.

If the first audio track isn't AAC, MP3, Opus, FLAC or Vorbis (e.g. AC3, E-AC3, DTS, TrueHD), `ffmpeg` converts it to
stereo AAC live (Safari and others that play AC3/E-AC3 in MP4 get the file as is).

- Jumps restart the conversion at a keyframe near the chosen time; the displayed time is the real one.
- At most three conversions at once; closing the preview ends one, pausing doesn't.
- It needs `ffmpeg` and `ffprobe` (in the container and AppImage; `NAMARR_FFMPEG`, `NAMARR_FFPROBE`, see
  [Installation](installation.md)). Without them files play as they are.
- If it fails, **Play the original** (possibly without sound). Only tried in Chromium; Safari and iOS may refuse it.

## Make a video smaller

**Make smaller** on a video file (title page; from *Worth it most* on the storage page, open the title) converts it, only
when you start it.

| Choice | Options (first preselected) |
|---|---|
| Format | **H.265** plays almost everywhere · **AV1** is smaller, needs newer devices |
| Quality | **Balanced** · **Like the original** (hardly a difference, saves less) · **Small** (visibly smoother) |

Quality is constant (CRF; `libx265` preset medium, `libsvtav1` preset 6), so calm pictures shrink more than grainy ones.
10-bit, HDR10, HLG, resolution and frame rate stay; 4:2:2 and 4:4:4 become 4:2:0 (the page says so).

### What the dialog says at once

The current size, the **approximate** new size, savings and duration.

- **Size** is a guess from running time and usual bit rate plus sound, never more than now. Grainy films can come out
  several times as large as guessed.
- **Time** uses speeds measured on your machine; before any exist, namarr first encodes a short test picture. 10-bit and
  grainy films take longer.

### Look at the picture first

Optional: namarr converts a few short scenes (only reading your file); the measured figures replace the guess.

- Up to five scenes of five seconds, between 8 % and 88 % of the film.
- Compare before and after with a slider or switch, zoom up to 4×. HDR is converted for ordinary screens (may look
  washed out, the page says so). **Download this scene** gives an MKV with the original sound for your TV.
- **Size** and **Time** are rough ranges. *Worth it* means at least 30 % smaller, *rather not* 10–30 %. If scenes differ
  too much, it says it can't estimate.

One sample runs at a time and continues if you close the window (at most two hours). Files are kept in `samples` in the
config folder (at most 2 GB, three videos) until **Delete sample**, cancel, error, six hours unused, or a namarr restart.
The last 200 MB of disk are never used.

### While it runs, and after

One file at a time at low priority, the rest queue. The title page shows progress with **Pause** (it holds the whole queue) and **Cancel**; you can
leave. After a restart the queue continues, the interrupted file from the start. When done, you see both sizes with
**Play the new file**, **Undo**, **Delete the original** and **Hide**.

- The original goes to the [trash](#trash) (undo in History). **Space is freed only once it is deleted there**, and not at
  all if another name holds the file (hard link, seeding download).
- **If the result isn't at least 10 % smaller, the original stays.**
- All sound tracks, subtitles, chapters, attachments, covers, languages, flags and HDR10/HLG data are kept (Blu-ray/DVD
  PCM becomes lossless FLAC, MP4 subtitles SRT). Camera data tracks (timecode, telemetry) are not.
- namarr verifies all that, running time, picture and packet counts, and decodes the whole new file before it replaces the
  old one. It is written next to it under a hidden name no scanner takes for a video.
- Non-MKV files (MP4, TS, AVI …) become MKV. The rest of the name stays, even `x264`.

**Not converted** (the reason is shown): Dolby Vision and HDR10+ (data would be lost), interlaced video, damaged or
incomplete files, unknown running time or resolution, symbolic links, several video tracks, closed captions in the picture
with AV1 (H.265 keeps them), rotated pictures, ordered chapters, MKV tracks with a language too precise for ffmpeg
(`pt-BR` next to `por`), and odd width or height with H.265. Files that changed or vanished are skipped; files on a
missing drive wait. Free space is checked before and during, keeping 200 MB.

Needs `ffmpeg`, `ffprobe`, `libx265` and `libsvtav1` (included in image and AppImage; without the encoder AV1 is greyed
out).

## In an external player

**External player** (title page and preview) opens a video in VLC, mpv or another player over HTTP, unchanged: no share to
set up.

| Where | What opens it |
|---|---|
| Android | **Choose a player**, or **Open in VLC** ([VLC](https://www.videolan.org/vlc/); else the Play Store). |
| iPhone, iPad | **Open in VLC** (install VLC for iOS first). |
| Computer | **Download playlist** (`.m3u`); open it with VLC or mpv. |
| Desktop app (AppImage) | **Open on this computer** uses your system's video program (`xdg-open`). |

**Copy link** works everywhere (e.g. *Open network stream*). Programs can list the library and get links through the
[library API](installation.md#library-api), which also records progress and fetches missing subtitles.

> [!WARNING]
> **The link needs no sign-in:** anyone who has it can watch this one file. Over plain `http`, link and film travel
> unencrypted.

The link lasts 12 hours from last use, 24 at most. It ends earlier if you sign out of the browser that made it (or remove
the API token), change the password, restart namarr, or the file is renamed, replaced or removed. Signing out or a new
password also stops running playback. On network drives that renumber files a link can die early; get a new one.

- The file must be in one of your folders (**Settings → Folders**), also behind a symbolic link.
- The address is your browser's; with `localhost`, the public address from the settings.
- **Subtitle files** next to the video aren't passed on (the [library API](installation.md#library-api) has them);
  embedded ones work.
- Tried with VLC 3.0 and mpv 0.37 on Linux; the phone buttons weren't tried on a device.

**Behind a sign-in proxy** (e.g. Authelia), let `/play/` through; namarr checks the secret in the path itself. Proxies and
web servers may log that path.

```yaml
access_control:
  rules:
    - domain: namarr.example.com
      resources: ['^/play/']
      policy: bypass
```

## Check subtitles

Subtitles early, late or drifting? **Check subtitles** (title page: under **More** for a film or season, or on an episode's
file) compares when people speak with when lines appear. It reads SRT, WebVTT and ASS/SSA files named after the video and
next to it (not embedded or picture subtitles like PGS, VobSub), at most 200 per check. It needs ffmpeg (in Docker image
and AppImage). Looking changes nothing.

It compares with an embedded text subtitle if there is a suitable one, else with when somebody speaks in the sound.

| Answer | Meaning |
| --- | --- |
| Fits | Within 0.6 s of the sound, 0.4 s of an embedded subtitle |
| Runs … early or late | One shift for all; pre-ticked |
| Drifts | Made for another frame rate (23.976, 24, 25 fps); pre-ticked |
| The shift changes at about … | Scenes cut or added; not ticked |
| Belongs to another version | Only against an embedded subtitle; not ticked |
| Cannot be told | Under 50 lines (e.g. forced), little speech, music, or no clear answer |

Before changing, compare lines, nudge them by hand (0.1 or 1 s) and play the video. **Adjust** rewrites only the times;
the old file goes to the [trash](#trash), with undo in History. Undoing the video's rename or download also restores the
old times. If you already emptied that from the trash, a renamed file keeps the new times and a downloaded one stays
(with swapped video names, nothing is undone). Files changed since the check are left alone.

For downloads, turn on *Check and adjust the times of downloaded subtitles* (**Settings → Subtitles**, off by default);
only clear "early", "late" or "drifts" results are applied.

> [!NOTE]
> **A scene cut or added in the last minutes can go unnoticed** (about 1 in 8 at 95 % of the film, over 1 in 3 at 98 %):
> check the last lines. Shifts over five minutes aren't searched. Tested on 16 real films (none with modern surround,
> little singing) and synthetic ones (`bun scripts/subsync-fuzz.ts`).

The idea follows [ffsubsync](https://github.com/smacke/ffsubsync) (MIT) and [alass](https://github.com/kaegi/alass)
(GPL-3.0); no code of theirs is used.

## Film series

**Film series** (a kind on the library page) shows the series you own at least one film of, including missing ones. It
needs a TMDB key, even if your films come from another source. Announced films don't count; *Ignore* hides a series.
Missing films are grey and, with [Quasarr](automation.md#quasarr), have **Search**.

## Upcoming

**Upcoming** lists the next 100 unaired episodes, or shows a month **calendar**. Specials, undated and ignored episodes are
left out.

In the calendar, past days are marked as in the library or missing, and several episodes of a series on one day are one
entry (`S02E01–08`). Films appear only if they belong to a [film series](#film-series) with a TMDB release date (often the
cinema release).

## Storage

**Storage** shows what takes space and where to win some back. It changes nothing.

- **Where the space is:** ring charts and a list, largest first, down to seasons. Click to drill in (the path or the back
  button leads up). Each entry says *saves about …*, *fine as it is*, or *better left as it is* (with the reason).
- All of this follows the level chosen: the whole library or one series.
- **What you can save:** converting to H.265 or AV1 (switch at the top), unneeded audio tracks, and smaller duplicate
  copies; no byte counted twice. Convert with [Make smaller](#make-a-video-smaller).
- **By format** and **by resolution**: a format leads to its titles, ignored ones included.
- **Worth it most:** by estimated saving, films and seasons separately, followed by what is left out and why.

<details>
<summary>How the saving is estimated</summary>

The file's bit rate is compared with what H.265 usually needs (2160p 17, 1080p 6, 720p 3, 576p 1.8, 480p 1.5 Mbit/s;
AV1 about 85 % of that), sound kept as is. A file is listed from 30 % and 500 MB saved. Not listed: AV1, Dolby Vision,
HDR10+ (by name only), DivX, XviD, VVC, damaged or short files, film extras, unknown or implausible running time or
resolution, spare duplicate copies (damaged and short ones are spare first, then the smaller), and files not read yet.
Real sizes depend on the picture: grain needs more.

</details>

## Theme songs

namarr finds the theme songs media servers keep next to a title and serves them to players
([library API](installation.md#library-api)):

- `theme.mp3` (or `.m4a`, `.ogg`, `.oga`, `.opus`, `.flac`, `.aac`, `.wav`),
- else the first file by name in a `theme-music` folder
  ([Jellyfin](https://jellyfin.org/docs/general/server/media/movies/)).

It must be in the film's own folder (not the library folder, no other videos besides extras) or in the series folder (no
other series in it). Links leaving the library are ignored. A theme song
[moves with its title](workbench.md#what-comes-along-what-is-skipped).

### Fetching missing ones

Off until you turn on *Fetch missing theme songs* (**Settings → Metadata**). The video is found by TMDB ID in
[ThemerrDB](metadata.md#theme-songs), never by name; yt-dlp takes its sound and namarr saves it as `theme.mp3` next to the
film or in the series folder.

> [!WARNING]
> **The videos belong to their owners, and YouTube's terms do not simply allow downloading: turn it on only if you may.**

- Only for titles with a TMDB ID, their own folder and no theme song; none is ever replaced.
- One a minute, at most 40 a day, new titles included automatically.
- If YouTube refuses (too many requests, bot check), it pauses 12 hours; after three failures in a row, 6 hours.
- Retried after 60 days if ThemerrDB had nothing, 90 if the video was gone, 7 after a failure.
- Videos over 15 minutes or 30 MB are skipped.
- Each is in the [history](workbench.md#history) and can be undone; undone or deleted ones aren't fetched again.

The settings show how many titles have one, lack one or failed, and what is missing:

- **Docker:** yt-dlp and QuickJS are included. For a newer yt-dlp before the next image, mount it and set
  `NAMARR_YTDLP`.
- **AppImage and own builds:** install [yt-dlp](https://github.com/yt-dlp/yt-dlp/wiki/Installation) (2025.11.12 or newer;
  with pip `yt-dlp[default]`) and QuickJS (`qjs`) or Deno. Keep yt-dlp current.

## Clean up

**Clean up** lists your films or series in one table to find what can go or shrink. It ticks nothing on its own, and
nothing is deleted without a preview. The sections below describe **Films**; [Series](#series-and-seasons) differ as noted.

### The table

Each film shows poster, title, genre, running time, part number in its film series (*Part 2 of 3*, needs TMDB), IMDb and
Metacritic rating (else the critics' rating of your media server), quality, format and size. Amber hints:

| Hint | When |
|---|---|
| Weak for *genre* | IMDb rating in the worst tenth of your films of that genre (from 20 rated ones) and below 6.5. |
| Duplicate: *n* versions | Same film and edition in several files (CD parts are one version). |
| Only *language* | No audio or subtitle (forced aside) in a language you understand, all tracks labelled. |
| Incomplete | A part of a split film is missing. It ranks behind whole versions and isn't one that stays: removing the last whole copy is warned about. |
| Damaged | Cut off, unreadable to the [file check](#silent-damage), or far too short. Ranks behind whole versions. |

Framed below, reasons not to tick blindly: **Favourite**, **Watched recently** (started or watched in the last 6 months),
**Added lately** (6 months), **Watch state unknown**, **Watched, date unknown**, and **A better version is on its way**
([Could be better](#could-be-better)). **Select all** leaves out all but the last and says why; you can still tick them, and the delete preview names them
again.

Ratings are red below 5.0 (Metacritic 40), green from 7.0 (61). An IMDb rating with under 1,000 votes is grey, sorts last
and never counts as weak. Understood languages are those in **Settings → Audio tracks → Languages to keep**, plus any
chosen in the former *Sort out* page.

### Sorting and filters

Click column headers to sort (again reverses, third time off). **Several columns count equally at once**; films without a
value go last. **Film** sorts by name alone. Default: low on IMDb and large.

Filter by genre, release year (a second year makes a period) and note: weak for the genre, duplicates, foreign language,
old format (not H.265 or AV1; an unknown one is not old), and, with a media server, never watched and not watched for long (a year). *Never watched*
counts only if the server could have told for two years; unknown or contradictory data never counts.

### Ticking

The bottom bar shows the count and size ticked. Ticks survive changing filters (toggling **Duplicates** clears them) and
the bar says how many aren't listed; it acts on all of them. **Select all** affects only listed ones. Filters and sorting
are in the address; **Back to the library** or the back button from a film restores list and ticks, other ways lose ticks.

- **Keep** removes them from the list; filter **Kept** shows them, *Stop keeping* reverts. What you kept under the
  former *Sort out* page is still kept.
- **Shrink** opens [Make a video smaller](#make-a-video-smaller) for all ticked files; a line above the table counts
  conversions done and failed (with reasons) in the whole queue until you hide it. Already queued files aren't sent again.
- **Remove** opens the preview below, at most 100 films at a time; the rest stays ticked.

A line above the table says when the media server doesn't answer (**Ask again**), when whose state counts isn't
confirmed or someone is missing or new, and how many films it couldn't match surely.

With the **Duplicates** filter each version has its own box, best first, and the bar warns if no version would stay.
Without it, ticking a duplicate film means all versions.

### Removing

- The preview lists every file: video, subtitles, extras. A film's [theme song](#theme-songs), art and extras go only if
  the folder is that film's alone; a series' theme stays. Removing one version removes only its own files.
- Just before deleting, the media server is asked again. Skipped and named: films watched, favourited, kept or changed
  since the preview, files queued or unsettled in conversion, and versions whose other version is gone, empty or really
  the same file. The preview warns if what stays is damaged, and deletion is refused if the trash emptying time changed.
- Files **move to the [trash](#trash)** as `*.namarr-bak-*`; **Undo** (here or in History) brings them back.
  **Space is freed only when deleted there** (by you or after the *Keep* time), and not at all with a second name (hard
  link, seeding).
- Deleted films aren't reported as missing (library check, calendar, film series), until undone or added again.

### Series and seasons

One row per series with its seasons under the arrow: genre, season count, last watched, IMDb rating, usual quality, size.
Sort by one column (default: largest first).

- **Filters:** genre, release year, note (*never watched*, *not watched for long*, *old format*, *kept*); only matching
  seasons show (*2 seasons of 4*). A season counts as unwatched only if every episode is, also ones only the server has.
- **Cannot be ticked or deleted** (the row says why): favourites (series, season or episode), anything started or
  unfinished, the newest season of an ongoing series (if unknown it stays; Plex doesn't say when a series ended), and a
  season sharing a file with another.
- Ticking a series ticks the seasons that don't stay. **Select all** also skips recently watched or added and unknown or
  undated ones.
- **Keep**, **Shrink** and **Remove** work on seasons; what you kept under the former *Sort out* page is still kept.
  **Remove** takes at most 100, lists episodes and files, and is confirmed again. Deleted seasons aren't reported as
  missing.
- Without a media server, list, sizes and quality work, but nothing about watching. Files without a season number aren't
  listed.

### What was watched

This comes from the Jellyfin, Emby or Plex server under **Settings → Media server refresh**; namarr only reads. Without
one there is nothing about watching or favourites.

- There you choose **whose state counts**: *All have watched it* (default) or *one person is enough* (one watched it
  completely). **Nothing is removed until you confirm this once** (everyone preselected), and again if a chosen person or
  server goes missing (also after an address change). New people don't count until ticked. After removing the server from
  settings, nothing is removed until you choose to go on without it.
- If the server is unreachable, nothing is removed. A film it doesn't surely know is not *never watched*; the preview
  says if it could be a favourite.
- Files are matched by path (`NAMARR_PATH_MAP`), else by TMDB, IMDb or TVDB ID.
- **Plex** has no favourites, needs the owner's token and can't see what others only started or marked. If its history
  names items it no longer has, *never watched* means nothing.

Tested only against stand-ins (Jellyfin 10.11, Plex; Emby unchecked), not a real server.

### IMDb ratings

Off until turned on (**Settings → Metadata**). namarr downloads `title.ratings.tsv.gz` from
[IMDb's datasets](https://developer.imdb.com/non-commercial-datasets/) (`datasets.imdbws.com`, no key) at most daily, keeps
only your titles, and deletes them when turned off. The data is for **personal and non-commercial use** and not part of
namarr. *Information courtesy of IMDb (https://www.imdb.com). Used with permission.* Also used by
[Could be better](#could-be-better). Tested only with generated files.

Genres come from each film's source (TMDB or TheTVDB), fetched in the background when you open the page, again after half
a year or a title language change.

### Rotten Tomatoes and Metacritic

Optional: turn on critics' ratings and enter your [OMDb](https://www.omdbapi.com) key (**Settings → Metadata**). Title
pages show both, *Clean up* Metacritic. Only the IMDb ID and key are sent over https; the key is never shown or logged
again. [OMDb's terms](https://www.omdbapi.com) apply.

- At most 900 requests a day (the free key allows 1,000, it is said), films before series, weakest first; opening a title
  asks for it too. The settings show progress.
- Kept 90 days (a year for titles older than ten years); unusable answers retried after a day. What is left over is
  loaded on the following days, also without the page open.
- Where OMDb has nothing for a film, the media server's critics' rating shows, with its name.
- namarr stops and says so if the key is refused or the limit reached.

## Trash

What you delete or replace stays next to its old place as `*.namarr-bak-*` (ignored by media servers), so undo works.
**Trash** is a view of these files; **they take space until deleted there.**

There is one entry per action (per season for episodes), with what happened, when and size; unfold for the files.

- **Bring back** is the normal undo; if something newer is in the way, it says why.
- **Delete for good** and **Empty the trash** ask first and are final.
- **Empty on its own** deletes after 30, 90, 180 days or 1 year; off by default. Set-aside duplicates and removed subtitles
  are never auto-deleted.
- namarr never deletes an old file that may be the last copy (new one missing, damaged or reassigned; no intact
  replacement for a duplicate: a damaged or far too long one does not count) and shows where it is. Exception: you deleted the replacement under *Clean up*, then the
  old one goes too, after the same time.

<details>
<summary>Special cases</summary>

- A replaced file may be deleted if the new one is namarr's *Symlink* to a real, undamaged file outside the trash. Files
  behind a linked folder inside the library are listed, never deleted.
- Versions from before [writing tags](workbench.md#writing-tags) are the same music and follow the same rules; the history
  keeps the old tags for undo.
- namarr records no identity of replaced files: it checks size where known and that it wasn't written after replacement,
  and keeps it if unsure.

</details>

## Remove tracks that are not needed

**Remove tracks** (title page; film, file or season) takes audio and subtitle tracks out of MKV files. It needs `ffprobe`
(in image and AppImage).

- The dialog groups files with the same tracks and names those it can't change. **Ticked tracks are removed**, only when
  you press **Remove**.
- Nothing is re-encoded: the file is copied without those tracks, then verified block by block and with `ffprobe` (slow for
  big files on network drives). Damage inside a picture or sound frame is copied as it is. Titles, chapters, attachments and other metadata stay.
- Refused: damaged or cut-off files, encrypted tracks, tracks or chapters needing a removed one (3D, joined tracks), and
  unknown elements that could refer to a track.
- The old file goes to the [trash](#trash) (undo in History); until deleted, both need room, and a second name (seeding)
  frees nothing.

> [!WARNING]
> Owner, permissions and times are kept; **extended attributes and ACLs are not**.

**Settings → Audio tracks → Languages to keep** pre-ticks other-language audio tracks (never commentary, audio
description, unlabelled or original-language ones, and only while a normal wanted track remains; subtitles never). Without
it there is no suggestion and **Storage** shows no estimate for *Audio tracks not needed*.

## Find intro

**Find intro** (**More** on a season) finds the opening, and shared end credits, and writes them as chapters. Only when you
press it; needs `ffmpeg` and `ffprobe` (in image and AppImage). [Find missing intros](#find-missing-intros) does the same
search for the whole library, without writing.

It compares the episodes' sound (first audio track): the start (a third, 3–10 min) and end (a quarter, 2–8 min), at most
half the episode. A shared stretch of 15–150 s is the opening, 15 s to 7½ min the credits. It needs at least two MKV
episodes.

**Listen before you write.** Each result can be played at start and end and corrected by hand; the list is kept until the
next search or restart. The times as heard are kept for
[players](#times-for-players), also without writing them; your corrections reach players only once written.

- Only what many episodes agree on, at least 20 s, is *sure* and ticked. Not sure: it may continue beyond the listened
  part, there is a second candidate, over 45 s follow the credits, or only two episodes.
- Recurring score, long studio logos, "previously on" or shared clips can be mistaken; a logo just before the opening
  counts as part of it.
- Even *sure* can be wrong: with different speech over the opening's end in every episode, the end can be 9–16 s early; a
  shared sponsor message after differing credits is taken for credits.
- Not matched: different speeds (PAL vs. film) or other theme mixes.

**Writing** (MKV only): the file is copied with chapters added and verified like
[removing tracks](#remove-tracks-that-are-not-needed), with trash, undo and free space check. **Every ticked file is
written anew**, and the old files take space until deleted (a second name never frees it). The new date means
[Clean up](#clean-up) doesn't see them as unwatched for a while.

- Existing intro or credits chapters stay and nothing is added for them. A new chapter at an existing time starts 1 ms
  later. Files with several chapter lists or ordered chapters are refused.
- Names: `Opening`, `Ending`, and `Episode` where the episode goes on (`Cold Open`, `Epilogue` around them in files
  without chapters).

| Player | With these chapters |
|---|---|
| Jellyfin 10.10+ | Skip button only with the [Chapter Segments Provider](https://github.com/jellyfin/jellyfin-plugin-chapter-segments) plugin. |
| mpv | [chapterskip](https://github.com/po5/chapterskip) script, set to `skip=opening;ending` (skips nothing by default). |
| Kodi, VLC and others | Jump to next chapter. As far as known, Kodi only auto-skips with EDL files. |
| Plex, Emby | Detect intros themselves; as far as known, no skip button from chapter names. |

The Plex and Emby statements rest on community reports.

### Find missing intros

**Settings → Metadata → Intro and end credits → Find missing intros** searches every season that has at least two MKV
episodes and an episode without an intro time (chapter, earlier search or IntroDB), one after the other. It only keeps the
times for [players](#times-for-players): **no video file is changed and no chapter is written**.

- It runs on the server, also with the page closed, and can be cancelled. Meanwhile **Find intro** says that a season is
  being searched.
- After a cancel or restart, pressing again goes on with what is left: files heard once are not searched again, also when
  nothing was found. A new or replaced file brings its season back.
- A season with a broken file or a missing drive is counted and tried again on the next press; the others go on.

## Times for players

The [library API](installation.md#library-api) says with each file of a film or episode when its intro, recap and end
credits run, so a player can offer *Skip intro* and *Next episode*. No file is written. Each of the three comes from the
first of these that has it:

1. **Chapters in the file** whose whole name is one of these, at most numbered (`Intro`, `Opening`, `OP`, `Recap`, `Previously`, `Credits`, `Ending`, `ED`, `Outro`,
   `Closing`, German `Vorspann`, `Rückblick`, `Was bisher`, `Abspann`). Needs `ffprobe`.
2. **What [Find intro](#find-intro) heard** (intro and credits), as long as the file's size and modification time stay the
   same. A rename keeps them.
3. **IntroDB**, when turned on.

A chapter named `Post-Credits`, `After Credits` or `Mid-Credits Scene` (German `Nach dem Abspann`) says that something
follows the credits.

Left out: intros and recaps under 5 s, over 5 min or starting in the second half; credits starting in the first half or
after the end; files with several episodes.

### IntroDB

Off until you turn it on under **Settings → Metadata**. namarr then downloads [IntroDB's](https://introdb.app) open data
(`data.introdb.app`, no key) and keeps only the titles of your library; nothing about your library is sent. It looks at
most once a day, and when a title is new. Turning it off deletes the times.

Contains data from IntroDB (introdb.app), available under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/).

- *Sure* only where IntroDB's credits end 8 s before to 20 s after your file does: then it is the same cut.
- Not used for titles without an IMDb ID, series out of aired order or with one entry per season (AniDB), films in
  several parts and film extras.

## Look up a title you do not have

Programs using the [library API](installation.md#library-api) can ask about any film or series by IMDb ID (`tt` plus 7–10
digits), with the same token.

```bash
curl -H "Authorization: Bearer $TOKEN" http://nas:8420/api/library/lookup/movie/tt0133093
```

`GET /api/library/lookup/<movie|series>/<IMDb ID>` returns `titleId`, `kind`, `title`, `year`, `overview`, `genres`,
`runtime`, `poster`, `backdrop`, `trailer`, `ratings` and `theme`, as for library titles (`null` or `[]` if none).

- In the library, `titleId` is set and stored data is returned; else `titleId` is `null` and `theme` `false`.
- Data comes from TMDB (key needed) in the settings' language; `ratings.tmdb` is TMDB's. `rottenTomatoes` and
  `metacritic` need critics' ratings and the OMDb key, and count against the daily limit. `imdb` comes from
  [IMDb ratings](#imdb-ratings) (library titles only), else OMDb.
- Answers are cached 24 hours (last 500 titles), 5 minutes if a source didn't answer. `ETag` works as for the title list.

| Status | `error` | Meaning |
|---|---|---|
| 400 | `bad-request` | not `movie` or `series`, or not an IMDb ID |
| 404 | `not-found` | TMDB knows nothing of that kind with this ID |
| 502 | `access-refused` | TMDB rejects the key |
| 502 | `unavailable` | TMDB unreachable or failing |
| 503 | `not-set-up` | no TMDB API key |
