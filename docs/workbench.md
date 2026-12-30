---
description: >-
  Rename by hand in namarr: preview, actions, conflicts, undo, the template language, naming formats, rules and music.
---

# Rename

Tick files and folders on your server, check the new names, fix what is wrong and run it. You can undo it if you change
your mind. This is **Rename** (`/rename`).

![Rename](screenshot-workbench.png)

## Choosing the files

1. Tick folders and files in your [folders](installation.md#folders-and-libraries). Ticks from several folders make one
   run. **›** opens a folder, the search narrows the list.
2. Optional: **Unpack archives** also lists the videos in RAR, ZIP and 7z archives. They are unpacked when the job runs,
   and the archives stay ([Packed downloads](automation.md#packed-downloads)).
3. Press **See the new names**. Nothing on the disk changes yet, and *Cancel* brings you back to your ticks.

## Two ways

The switch above the list is preselected by what you ticked; click to change it.

| Way | For | Fields |
|---|---|---|
| **Films, series, music** | videos and music: looked up at a [metadata source](metadata.md), named by a [format](#formats) | Files, Format, Lookup |
| **Rules** | photos and everything else: only the file name changes, no source is asked | Files, [Rule](#rules) |

*Format* holds the [template field](#template-language), the [formats](#formats) and *Save as format*, separately for
series, movies and albums. *Lookup* holds videos or music, the series source, episode order and title language; apply
with **Match again**.

A run takes either videos or music. Other files (photos beside films, say) stay, and the list says so.

> [!NOTE]
> Changing the way or the ticks, or **Match again**, reads the files anew. Changes you made by hand (match, target,
> approval, ticks) are lost; namarr asks first.

A job that a watch folder made with *Rules afterwards* keeps applying its rule.

## The list

Old and new name side by side, grouped by title. Click a file to see where its new name comes from and what comes
along (subtitles, NFOs).

| You want | Click |
|---|---|
| another title for all files of a group | **Other match** at the group |
| another title for one file | *Search manually* (no match yet) or *Other match, this file only* (opened file) |
| another episode or folder for one file | **Other episode** or **Other target folder** in the opened file |
| the same release name to get the same entry next time | *Remember for this file name* (listed and removed under **Settings → Metadata**) |

**Questions are above the list:**

- **Which film is this?** (or series, album): pick a guess, *Search yourself* or *Do not rename*.
- [**Doubtful seasons**](#doubtful-seasons): the reason, with *The names are fine* or *Two episodes each*.

In the rows, a match below the threshold waits for **Approve**, and a file whose target exists says what will happen.

From 20 files on you can filter by name or with chips: *Ready*, *Waiting*, *Already there*, *Skipped* (by rules
*Changed*, *Unchanged*, *Skipped*). This only changes what you see: the button still runs every file that is ready.

Keyboard: ↑ ↓ select a file, space ticks it or not, Enter searches another title for that file.

## Running

In the bar at the bottom, choose the [action](#actions), the target and what happens to a
[file that is there already](#conflicts). The button names the action and the number of files, and **runs at once. It
asks first only when a file would be replaced** (*Overwrite* or *Keep better*). If another tab changed the job
meanwhile, nothing runs and you are told to look again.

**Target:**

- *Library* (default for films, series and music): movies go to the default movie library, series to the default series
  library, music to the default music library. A file without a library for its kind stays in its folder, and the page
  says so.
- *In place*, or one folder for every file. Rules rename in place unless you choose a folder.

**While it runs** you see the progress of each file, speed, time left and *Cancel*.

**Afterwards** a card offers **Undo**, the history and *Rename more*. A failed file (full disk, say) is named with the
reason and **Try again**, which asks again if it would replace something.

*Everything is in its place* appears only if nothing was left behind. Otherwise click a count to see those files and
why (**Show all** takes it back):

- **failed**
- **incomplete**: a subtitle or NFO stayed behind
- **skipped**: left out, a sample, or the target is taken
- **without a match**, **not approved**, **not run yet**
- **other files not looked up**, such as photos beside films

## Doubtful seasons

The title can be right and the numbers wrong: two episodes in one file, or a download numbered unlike the source. Such
files wait with *please check*. **None runs automatically**: not from a watch folder or the download
hook, not by approving everything above a confidence, not through the API or MCP.

**What to do:** check the names, then **Approve** or *The names are fine*. If the season changes (a file added or
removed), namarr asks again.

If each file holds the same number of episodes, the source's season has exactly that many and the files' numbers have no
gaps or repeats, **Two episodes each** (or *3 episodes each*, …) proposes new numbers: the first file E01-E02, the
second E03-E04, … You still approve them.

<details>
<summary>When does a file or season wait?</summary>

A file waits when it holds several episodes by its **running time**, or would be named a **part** (`cd1`, `- part2`) but
is about as long as a whole episode. Without running times: files on one number whose names carry different titles or
numbers. Running times need ffprobe and a source that names them (TMDB, TheTVDB, TVmaze). The first rule that fits the
season decides:

1. **All double:** in the middle the files run at least 1.75 times the source's time, none less than 1.5 times.
2. **Episodes used up exactly:** the source lists n times as many episodes as there are files, and every file runs at
   least 0.65 × n of that time (1.3 times for two).
3. **The source names a time per episode:** a file waits from 1.75 times its own. A double-length pilot that the source
   lists as long does not.
4. **One average time:** the lengths form two groups with a clear gap, the upper about twice the lower, each about one
   length. The upper files wait. A season that just varies (documentaries, streaming) has no such gap.

The **whole season** waits when two files and at least a quarter of them are doubtful like that, carry the title of
another episode, or have numbers the source's season does not list. A long first and last episode never hold a season:
only those two files ask.

A **single file** waits when it carries the title of another episode, or runs 1.75 times its episode or more.

**What can be missed:**

- With a source that says 30 minutes (or 25 for a file under about 44), a single double file is not told apart. A season
  with such times and one file missing waits only when complete (the library's hint then finds it).
- Without ffprobe, `CD1`, `CD2`, `CD3` of one episode that arrive one by one.
- In a large season, one double file no larger than the others.

**Not checked:** specials. For files without a running time, files marked as extended or another cut and files still
packed in an archive only the length is not judged; their titles and numbers can still make them wait. AniDB names no running times, so only numbers and titles count there; a series in the library shows the hint
once it has running times.

A file that could not be read is tried again after a few minutes or with *Match again*. If the drive does not answer,
reading stops after three files and the season waits.

</details>

## Actions

| Action | What happens |
|---|---|
| Test (preview only) | nothing; conflicts are marked |
| Move | moves the file (to another file system: copy, check size, delete) |
| Copy | copies and checks the size |
| Rename in place | renames in place |

The page starts with *Move* for films, series and music and *Rename in place* for rules. Hardlinks and symlinks are
gone; what earlier versions did with them can still be undone.

Moving within one file system is instant; between two disks it is a copy and takes as long as the disks need (the
dashboard shows the progress too).

- **Cancel** stops right away, even inside a large file: that file stays where it was and its partial copy is
  removed; finished files stay finished.
- A new preview does not wait for a running copy. While names are being computed, the run button waits.
- A copy gets its real name only when it is complete (until then it is a hidden `.namarr-….part`), so a media server
  never sees half a file. Leftovers of a crash are removed at the next start.

Every operation lands in the [history](#history) and can be undone, **but only while the target file is unchanged**.
Folders that namarr created are removed again when empty.

## History

Two views:

- **Actions**: every file namarr moved, copied or changed. Undo one, or all that a filter matches.
- **Jobs**: each job with its outcome (running, to check, done, failed, undone, cancelled, or a preview never run).
  Click to open it; *All jobs* leads back.

Both filter by state, period, kind and search (path, name or `#12` for job 12), and the filters are part of the address.
The period is *Today*, the last 7 or 30 days, or calendar days: the first day picked means everything since then
(optionally from an hour), a second one until then, the same day twice only that day.

**Undo all** (with a filter set) takes back every matching action not undone yet, also further down the list. namarr
asks first (the list is fixed then, and the question says how many subtitle actions go along), checks each like a single undo and says what it refused and why. A downloaded subtitle or changed subtitle
times go back with their video. Anything else that would be taken along, such as the other half of two swapped names,
is refused: widen the filter.

## What comes along, what is skipped

**Moves with the video:**

- Subtitles, NFOs and artwork named like it (upper or lower case).
- Subtitles in a `Subs`, `Subtitles` or `Untertitel` folder beside it: `Subs/2_German.srt` becomes `….de.srt`. With
  several videos in the folder, the subtitle has to name its video. Missing ones can be
  [fetched from OpenSubtitles](automation.md#missing-subtitles).
- A [theme song](library.md#theme-songs), once all videos of its folder have moved; the preview lists it. It stays if
  the folder also holds another video, a film would go to a folder with other videos, or the target has one already.

Albums also take [files next to the tracks](#files-next-to-the-tracks).

**Skipped:** samples, trailers and other extras (`…-trailer`, `Making of`, a `Featurettes` folder). A name that only
might be one ("The Big Short", `06 - Das Blind-Interview`) is treated like any file.

When only the folder names the title and the file name says something else, the match waits for your approval.

## Conflicts

When the target already exists:

| Policy | Behaviour |
|---|---|
| Skip | leaves both files alone (default) |
| Overwrite | moves the existing file to the trash, restored on undo |
| Add suffix | `Name (1).mkv`, `Name (2).mkv`, … |
| Keep better | replaces the existing file only when the new one is better |

**Within one job:**

- Files that would get the same name do not run: approve or rename the one you mean, the others keep waiting.
- Files may take over each other's names (`E01` → `E02` → `E03`); namarr renames them in the right order.
- Names going in a circle are refused, and so is the name of a file that stays where it is (not chosen, or copied):
  *Overwrite* never replaces a file of the same job. Rename in two steps. Only
  [*Check the content*](library.md#check-the-content) swaps names on its own.

### Keep better

The first criterion where the files differ decides:

1. resolution
2. source: Remux > BluRay > WEB-DL > WEBRip > HDTV > DVD
3. HDR: DV / HDR10+ > HDR10 / HLG > SDR
4. video codec: AV1 > H.265 > H.264
5. audio: codec, then channels
6. PROPER / REPACK
7. file size

So a 4K HEVC beats a bigger 1080p H.264. The facts come from the file name and, if installed, ffprobe (resolution,
codec, HDR, best audio track); for the existing file namarr uses its release name from before the renaming. A criterion
only one side knows does not count. The reason is shown ("Existing file is better (Source: WEB vs BluRay)"). A replaced
file goes to the trash with its subtitles and comes back on undo.

## Template language

```
{n} ({y})/Season {s00}/{n} ({y}) - {s00e00}{?t} - {t}{/}
{t|lower}   {n|replace:':':' -'}   {vf|default:'SD'}   {n|ascii}   {e|pad:3}
{?edition} [{edition}]{/}   {!t}Episode {e}{/}   \{edition-{edition}\}  (Plex)
```

In the template field, `{`, `{?` or `{!` offers the tokens (search by code or name, with the file's value). Mistakes are
marked and explained.

- **Conditions:** `{?t}…{/}` only when `t` is set, `{!t}…{/}` only when it is not.
- **Filters:** `lower upper title trim replace default pad truncate ascii space first`.
- **Missing values:** inside `(…)` and `[…]` a missing value takes its separator with it: `[{vf}, {hdr}]` gives
  `[720p]`; without either, brackets and the separator before them go (`{n} - [{vf}]` gives the name alone). Elsewhere,
  put separators into a condition: `{?t} - {t}{/}`.
- An unknown token writes nothing; the field points it out.
- **Cleaning:** every path segment is made safe for the target system: characters Windows forbids, `:` → ` - `, reserved
  names, 255 bytes per segment, NFC.

### Tokens

| Token | Value |
|---|---|
| `n` `y` `t` | name, year, episode title |
| `s` `e` `s00` `e00` `s00e00` `sxe` | season and episode (double episodes: `S02E04-E05`) |
| `absolute` `abs` | absolute number (`abs`: two digits, `07`) |
| `d` | date |
| `vf` `vc` `ac` `af` | resolution, video codec, audio |
| `hdr` `source` `group` `lang` `edition` `part` | from the release name |
| `id` `provider` `orig` `ext` | ID and source of the match, original name, extension |
| `imdb` `tmdb` `tvdb` | IDs from the folder name or the source: `[imdbid-{imdb}]` |
| `rating` | average rating, one decimal (`7.5`) |
| `collection` | series of films a movie belongs to (`Matrix Filmreihe`) |
| `genre` `genres` | first genre, all (`Action, Science Fiction`) |
| `director` | first director (movies) |
| `certification` | age rating in the country of the title language |
| `network` | station or streaming service (series) |

`collection` to `network` and the IDs need the title's details: one more request per title (TheTVDB: up to four), only
if the template names them. [Which source has what](metadata.md#collections-genres-and-more).

**If the source does not answer**, the file waits with the reason instead of getting a name with a hole. The others go
on, and the next preview asks again (watch folders do so by themselves). namarr always asks the source of the match; if
that one is no longer set up, *Match again* takes the current source.

### Films of a series in one folder

The button of that name in the template editor puts `{?collection}{collection}/{/}` before a movie format. A movie
without a series stays where it was:

```
{?collection}{collection}/{/}{n} ({y})/{n} ({y})

Matrix Filmreihe/The Matrix (1999)/The Matrix (1999).mkv
Das Boot (1981)/Das Boot (1981).mkv
```

## Formats

A format is a named template for movies, series or albums. **Formats** (`/formats`) has a tab for each, and one for
[rules](#rules).

- **Built-in** formats for Plex, Jellyfin, Emby and Kodi (albums also Navidrome). *Copy and adapt* makes an editable
  copy.
- **Own** formats: add, edit, copy and delete. One that a watch folder uses cannot be deleted.
- **Default** per kind (Jellyfin unless you choose another): used by new jobs, watch folders and the download client hook
  unless they pick another.

On the rename page, *Format* switches the format of each kind of file in the run. Editing the template there changes
only this job; *Save as format* keeps it.

**Trying a format out:**

- The preview uses your library files (built-in examples while there are none), or *Choose a file of your own*. The
  **building blocks** insert at the cursor.
- **Why is it called that?** lists where each value comes from.

### Detect from library

Pick one file of a library you already have, say `/tvshows/Dark/Staffel 01/Dark - S01E01 - Geheimnisse.mkv`. namarr
works out the format (`{n}/Staffel {s00}/{n} - {s00e00}{?t} - {t}{/}`), checks it against up to a dozen more files and
names the built-in formats that fit, or offers a new one. Files it does not fit are listed; a different rating alone still fits, and episode
titles are compared in your language and in English. Without a metadata source,
episode titles are not recognized.

<details>
<summary>Upgrading from profiles</summary>

At the first start, the templates of profiles became formats named after them, and watch folders got the profile's
formats, series source, action and targets. Rule stacks of profiles were not taken over (the log names those profiles):
set them up again as [rules](#rules) and *Export* them to keep a copy.

</details>

## Rules

A rule renames without any database, like ReNamer: a name and one or more **steps** that run top to bottom.

**Use one:** on the rename page, click a rule (click again to drop it). Yours come first, marked *own*, then the
built-in ones: *Tidy up*, *Photos by capture date*, *Music into folders by tags*, *Number in order*, *Web-safe*. Each
shows what your first file would become.

**Make one:**

1. **+ Own rule** or **Open ›** opens the rule's page, with your files as a live preview.
2. Choose *What should happen?*, for example *Replace text* with *Search* and *Write instead*. *With a search pattern
   (regex)* offers building blocks and explains the pattern in words.
3. *More* has case and what the step changes (name, extension, full path). *+ Another step* adds steps; switch them off,
   reorder them (drag, buttons, Alt+↑↓) or remove them.
4. **Use only this time**, or **Save and use** to keep it. A changed built-in rule is saved as your own; a name that is
   taken asks first.

namarr refuses a pattern that would search forever (such as `(a+)+`) and stops a slow one. A watch folder with a
refused rule leaves the files where they are and says which rule, step and why.

**Formats → Rules** lists all rules, with search, *Import* and *+ Own rule*. An opened own rule can be renamed, exported
and deleted, but not deleted while a [watch folder](automation.md#watch-folders) uses it (*Rules afterwards*).

### The steps

Unless noted, a step works on the name, the extension or the full path.

| Step | What it does | Example |
|---|---|---|
| Replace text | text or regex with `$1` groups, all or the first match, optionally case-sensitive | `IMG_(\d{8})` → `$1` |
| Insert | text at the start, the end or a position | `Holiday - ` + name |
| Delete | characters from a position, also counted from the end | drop the first 4 characters |
| Case | title, sentence, lower, UPPER | `the office` → `The Office` |
| Normalize separators | spaces, dots, underscores and dashes to one separator | `a.b_c` → `a b c` |
| Numbering | start, step, digits, separator, list or natural name order | `01 - IMG_0001.jpg` |
| Date from file | modification or creation date, any format | `2024-07-14 IMG.jpg` |
| Extension | new extension, lower or upper case | `.JPG` → `.jpg` |
| Transliterate umlauts | umlauts and accents to ASCII | `Größe` → `Groesse` |
| Cut the rest | everything from a pattern on | cut from ` - ` |
| Pad numbers | every number to at least N digits | `Folge 5` → `Folge 05` |
| Clean up | bracketed parts `[ ] ( ) { }`, dots and underscores to spaces, tidy spaces | `Song [Official Video].mp3` → `Song.mp3` |
| Strip characters | digits, symbols or a set of your own | `Track #1!` → `Track 1` |
| Rearrange | split at a delimiter and rebuild with `$1`, `$2` … (`$0` = everything) | `Title - Artist` → `Artist - Title` |
| Name list | one new name per line, in list or natural name order; files past the list stay | paste 20 episode titles |
| From the file (photo, music) | values read from inside the file, see below | `2024-07-14 18-03-22.jpg` |

### From the file: photos, videos, music

| Token | Source |
|---|---|
| `{date:YYYY-MM-DD HH-mm-ss}` | capture date: EXIF of photos (JPEG and TIFF-based raw files such as DNG, CR2, NEF, ARW), creation time of videos (ffprobe) |
| `{artist}` `{albumartist}` `{title}` `{album}` `{genre}` | audio tags (ffprobe: MP3, FLAC, M4A, Ogg, Opus, …) |
| `{track}` `{disc}` | numbers, `{track}` with 2 digits (`{track:3}` for 3) |
| `{year}` | year of the release date tag |
| `{any_tag}` | any other tag by its name |

The result replaces the name or goes before or after it. **Slashes in the template make folders** below the file's
folder: `{artist}/{album}/{track} {title}` sorts a pile of MP3s into artist and album folders. A slash inside a tag
(`AC/DC`) does not.

A file that lacks a value the template uses keeps its name. HEIC photos are not read yet.

## Music

Albums work like movies and series: preview, inbox, auto threshold, watch folders and undo.

1. Under *Settings → Folders* add your music library with the type **Library: music** (the first one is the default
   target).
2. Under **Rename** tick the folder with the albums. A folder of tracks is one unit, and every track gets its new name.
3. Unsure albums wait in the [inbox](automation.md#inbox). You can pick the release by hand (type *Album* in the search)
   and have it remembered; choosing it for one track applies it to the whole folder.
4. For automation, set **What is watched** of a watch folder to *Music*. It has its own music target and format, and
   each album folder is one job.

[How albums are matched](metadata.md#music). Files without usable tags or names can also be recognised by their sound
with [AcoustID](metadata.md#acoustid) (off until you enter its two keys).

Files are only renamed or moved, never changed, unless you tick *Write tags* or *Fetch a cover where there is none* at
the bottom.

### Writing tags

*Write tags* puts the matched release into each track: title, artist, album, album artist, track and disc number with
totals (disc only with several), date and MusicBrainz IDs, named as
[Picard](https://picard-docs.musicbrainz.org/en/appendices/tag_mapping.html) does. Everything else stays (genre,
comments, loudness, lyrics, pictures, chapters, audio), as does any value the release lacks. Open a track to see old and
new tags first.

- **After the move:** tags are written at the target. If that fails, the file stays moved and says why. A file already in
  place gets tags too.
- **Never in place:** a new file is written, read back and compared, then takes the old one's place. The old one goes to
  the [trash](library.md#trash).
- Other names of the file, such as the hard link a torrent client still seeds, keep the old content.
- **Formats:** MP3 (ID3v2.3 and 2.4, version kept), FLAC, M4A, Ogg Vorbis and Opus. Left as they are: other formats,
  ID3v2.2, fragmented MP4, files with two ID3v2 tags or a damaged structure, symbolic links and files over 512 MB.
  ID3v2.3 holds several artists as one, joined with `/`.
- **Undo** takes back the tags, then the move, giving the very same bytes, even after the trash was emptied. It never
  overwrites a file changed since.

If all files are in place already, the button says *Write tags into 4 songs*, *Fetch cover* or both. The
[library](library.md#music) opens albums here to fix them.

### Covers

*Fetch a cover where there is none* saves the front picture from the [Cover Art Archive](https://coverartarchive.org) as
`cover.jpg` (or `cover.png`) in the album folder.

- Only for a whole album, and only if neither folder has a picture called `cover`, `folder` or `front`. Nothing is
  overwritten and nothing is asked.
- No cover, or no answer from the service, is noted at the track.
- Undo removes the picture while it is unchanged.

### Files next to the tracks

A whole album takes these along, with the same action, conflict rule and undo. They have their own rows at the end of
the album.

- **Lyrics** (`.lrc`, `.nfo` and the like named like a track) are renamed like their track.
- **Pictures** (`cover.jpg`, `folder.jpg`, booklets) and **rip and text files** (`.cue`, `.log`, `.m3u`, `.m3u8`,
  `.nfo`, `.txt`, `.pdf`) keep their names and go to the album's target folder, also those in subfolders called `Scans`,
  `Artwork`, `Art`, `Covers`, `Booklet` or `Images`, which keep their names too.
- **Several discs** (`CD1`, `CD2`): files above the disc folders belong to the album, those inside follow their disc. If
  all discs go into one folder and two `cover.jpg` meet, the first goes and the other stays in its folder (the track
  says the name is taken); only *Add suffix* takes both. A `cover.jpg` already at the target follows the
  [conflict rule](#conflicts).

> [!NOTE]
> `.cue` files and playlists name the tracks, and namarr never changes their content. After renaming tracks they point
> nowhere; the list says so.

They move last, after all tracks are through. **When in doubt they stay**:

- a track is left out, unmatched, waiting, skipped or failed, or only some are ticked;
- the folder holds tracks of another album or outside the run, a single track of a longer release, a video, an archive
  or an unfinished download;
- the folder is a link, a library or a watch folder;
- the format would put them into a library folder itself, or where other tracks of the run go too.

Linked files and folders are never taken. Undoing the album's first track brings them back, as does undoing the job.

### Placeholders

`{artist}` `{albumartist}` `{album}` `{year}` `{track}` `{disc}` `{discs}` `{title}` `{mbid}` come from the matched
release (otherwise from tags and names). `{track}` has two digits. `{disc}` and `{discs}` are set only for albums with
more than one disc, so use `{?disc}…{/}`.

### Built-in formats

| Format | Single disc | Disc 2 of several |
|---|---|---|
| Jellyfin, Emby | `Artist/Album (Year)/01 - Title.flac` | `Artist/Album (Year)/Disc 2/01 - Title.flac` |
| Plex | `Artist/Album (Year)/01 - Title.flac` | `Artist/Album (Year)/201 - Title.flac` |
| Navidrome | `Artist/Album (Year)/01 - Title.flac` | `Artist/Album (Year)/2-01 - Title.flac` |
| Kodi | `Artist/Album (Year)/01 - Title.flac` | `Artist/Album (Year)/2-01 - Title.flac` |

The folder uses the album artist (*Various Artists* for compilations). Jellyfin and Emby read disc folders, Plex wants
one folder per album and orders by the number in the name, Navidrome reads only tags and just needs unique names. If
your server differs, copy a format and change it.

### Sharing rules

*Export* in an opened rule saves `namarr-rules.yaml`; *Import* on **Formats → Rules** loads it (or JSON) as a new rule
named after the file.

```yaml
namarr: rules/1
rules:
  - type: cleanup
    brackets: true
  - type: pad
    digits: 2
  - type: metadata
    template: "{date:YYYY-MM-DD HH-mm-ss}"
```
