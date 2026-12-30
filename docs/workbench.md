---
description: >-
  Rename by hand in namarr: preview, actions, conflicts, undo, the template language, naming formats, rules and music.
---

# Rename

**Rename** (`/rename`) is where you rename by hand: tick files and folders on the server, look at the new
names, fix what is wrong, run it, and undo it if you change your mind.

![Rename](screenshot-workbench.png)

## Choosing the files

Tick folders and files in one of the [folders in the settings](installation.md#folders-and-libraries); ticks
from several folders make one run. A click on **›** opens a folder, the search narrows the list, and **Unpack
archives** also lists the videos in RAR, ZIP and 7z archives: they are unpacked when the job runs, and the
archives stay ([Packed downloads](automation.md#packed-downloads)). **See the new names** starts; nothing on the
disk changes yet, and *Cancel* brings you back to your ticks.

## Two ways

The switch above the list is preselected by what you ticked, and a click changes it:

| Way | For | Fields |
|---|---|---|
| **Films, series, music** | videos and music: titles and episodes are looked up at a [metadata source](metadata.md) and the name is built by a [format](#formats) | Files, Format, Lookup |
| **Rules** | photos and everything else: only the file name changes, no source is asked | Files, Rule |

A run of the first way takes either videos or music. Files that are not part of it (photos beside films, say)
stay where they are, and the list says so. Changing the way, the ticks or the lookup (**Match again**) reads the
files anew; if you changed files by hand (match, target, approval, ticks), namarr asks first, because these changes
are not taken along. A job that a watch folder made with *Rules afterwards* keeps applying its rule; for renaming
by hand there is no such mixed way.

The fields fold out one at a time:

- **Files**: the tick list again
- **Format**: series, movies and albums each have their own, with the [template field](#template-language),
  the [built-in and own formats](#formats) and *Save as format*
- **Lookup**: films and series or music, the series source, the episode order, the language of the titles
- **Rule**: see [Rules](#rules)

## The list

Original name and new name side by side, the changed parts highlighted, grouped by title with the target folder
once per title. A click on a file shows where the parts of its new name come from, what comes along (subtitles,
NFOs), and lets you choose **another episode** or **another target folder** for it. **Other match** at a group
searches for another title for all its files; *Search manually* at a file without a match, and *Other match, this
file only* in an opened file, do so for that file alone. *Remember for this file name* keeps the choice, so the same release
name always lands on the same entry (**Settings → Metadata** lists and removes these).

What needs an answer is asked above the list: **Which film is this?** with the matcher's guesses, *Search yourself*
and *Do not rename*; **doubtful seasons** (below) with the reason and *The names are fine* or *Two episodes each*.
A match below the threshold waits in its row with **Approve**. A file whose target exists already says so in its
row, with what will happen to it.

From 20 files on, chips above the list narrow it to *Ready*, *Waiting* or *Already there* (by rules *Changed* or
*Unchanged*), next to a filter by name. This only changes what you see: the button still runs every file that is
ready, and says so.

Keyboard: ↑ ↓ select a file, space ticks it or not, Enter opens the search for another title of its group.

## Running

The bar at the bottom holds the action, the target, what happens to a file that is there already, and the button,
which names the action and the exact number. It runs at once: the names, the number, the target and what stays
behind are on screen. **It asks first only when a file would be replaced** (*Overwrite* or *Keep better* with an
existing file). The names it runs are the ones on screen: while a change is being computed the button waits, and
when another tab changed the job meanwhile, nothing runs and you are told to look again.

The target is *Library* by default for films, series and music: movies go to the default movie library, series to the
default series library. It can be switched to *in place* or to one folder for every file. A matched file without a
library for its kind stays in its folder, and the page says so. Rules rename in place unless you choose a folder.

While it runs, each row shows a sign (done, running, waiting) and the bar the bytes, the speed, the time left and
*Cancel*. Afterwards a card says how many files were handled, with **Undo**, the history and *Rename more*. A file
that failed (a full disk, say) is named in a red card with the reason and **Try again**; it runs under the names
on screen and asks like the first run when it would replace something.

*Everything is in its place* stands there only when nothing at all was left behind. Otherwise the card counts what
was: **failed**, **incomplete** (a subtitle or NFO stayed behind), **skipped** (left out, a sample, or the target is
taken), **without a match**, **not approved**, **not run yet**, and **other files not looked up** (such as photos
beside films). Each count is a button that shows exactly those files with their reason; **Show all** takes it back.

## Doubtful seasons

The title can be sure and the numbers still wrong: two episodes in one file, or a download numbered differently from the
source. Then the files wait as *please check*, also when each of them would be sure on its own. Nothing of them runs
automatically: not from a watch folder or the download hook, not by approving everything above a confidence, not through
the API or MCP.

A file waits when it holds several episodes by its **running time**, or would be named a **part** (`cd1`, `- part2`)
but is about as long as a whole episode (without running times: files on one number whose names carry different titles
or numbers). The running times need ffprobe and a source that names them (TMDB, TheTVDB, TVmaze). The first of these
rules that fits the season decides:

1. **All double:** in the middle the files run at least 1.75 times the time the source names, and none less than 1.5
   times.
2. **The episodes are used up exactly:** the source's season lists n times as many episodes as there are files, and
   every file runs at least 0.65 × n of the time named (1.3 times for two).
3. **The source names a time for each episode:** a file from 1.75 times its own on. A double-length pilot the source
   names that long stays quiet.
4. **One time for all, an average:** the lengths fall into two groups with a clear gap between them, the upper about
   twice the lower, each group about one length. The upper files wait. A season that simply varies (documentaries,
   streaming) has no such gap.

The **whole season** of the job waits, with one reason at its group, when two files and at least a quarter of them are
doubtful in that way, carry the title of another episode, or have numbers the source's season does not list. A long
first and last episode never hold a season: only those two files ask.

Look at the names, then **Approve**: the approval holds for what was on screen; when the season changes (a file taken
out, another one in), namarr asks again. When every file holds the same number of episodes, the source's season has
exactly that many and the files' numbers count without gaps or repeats, **Number in order** proposes it: the first file
becomes E01-E02, the second E03-E04, and so on. It is only a proposal in the preview, to approve like any other.

A file that arrives alone is judged by itself: it waits when it carries the title of another episode, or runs 1.75
times its episode or more; with a source that says 30 minutes, or 25 for a file under about 44, a single double file is
not told apart, and a season with such times and one file missing waits only when it is complete (the library's hint
then finds it the same way). Without ffprobe, `CD1`, `CD2`, `CD3` of one episode that arrive one by one cannot be
judged.

Nothing is said when a running time is missing, for specials, for files marked as extended or another cut. AniDB names
no running times here, so only numbers and titles are judged there; a series in the library shows the hint as soon as
its running times are there. The running times of a large season are read for a few files and those that stand out by
size; only when one of them runs long, for all. A single double file in a large season that is no larger than the others
can be missed. Files still packed in an archive are not read. A file that could not be read is tried again after a few
minutes or with *Match again*. When the drive does not answer, reading stops after three files and the season waits.

## Actions

| Action | What happens |
|---|---|
| Test (preview only) | nothing; conflicts are marked |
| Move | moves the file (across file systems: copy, check size, delete) |
| Copy | copies and checks the size |
| Rename | renames in place |

The page offers *Move* for films, series and music and *Rename* for rules; a job stays a test run until you press
the button. Hardlinks and symlinks are gone; operations of earlier versions that used them can still be undone.

While a job moves or copies, the rename page and the dashboard show the bytes: how much of the job is
done, the speed and the time left; the rename page also names the file being written. A move within one file system is
a rename and finishes at once; between two disks it is a copy and takes as long as the disks need.
**Cancel** stops the job right away, also in the middle of a large file: that file stays where it
was and its partial copy is removed, files already finished stay finished. A copy is written under a
hidden name (`.namarr-….part`) and gets its real name only when it is complete, so a media server never
sees half a file; what a crash leaves behind is removed at the next start. A new preview does not wait
for a running copy.

Every operation lands in the **history** and can be undone, but only while the target file is unchanged since.
Folders that namarr created are removed again when they are empty.

## History

The history has two views:

- **Actions**: every file namarr moved, copied or changed. Undo one, or all that a filter matches.
- **Jobs**: every job with what became of it: running, to check, done, failed, undone, cancelled, or a preview that was
  never run. A click opens the job; *All jobs* there leads back.

Both have the same filters, which can be combined: the state, a period, the kind and a search (a path or a name, or
`#12` for job 12). The period is *Today*, the last 7 or 30 days, or days of the calendar: the first day you pick means
everything since then, a second one until then, the same day twice only that day; for the first day you can set an hour.
The filters are part of the address.

With a filter set, **Undo all** takes back exactly the actions it matches that are not undone yet, also those further
down the list. namarr asks first, and the list is fixed at that moment. It uses the same checks as a single undo, newest
first, and says how many it refused and why. What belongs to the same file goes along, as with a single undo: a
subtitle namarr downloaded for a video, or times changed in it since; the question says how many. Anything else that
would be taken along, such as the other half of two swapped names, is refused: widen the filter.

## What comes along, what is skipped

Subtitles, NFOs and artwork named like the video move with it, whatever the case of their letters. So do subtitles
in a `Subs`, `Subtitles` or `Untertitel` folder next to it: `Subs/2_German.srt` becomes `….de.srt`. If the folder
holds several videos, the subtitle has to name its video. Subtitles that are missing can be
[fetched from OpenSubtitles](automation.md#missing-subtitles). Albums also take their pictures and rip files:
[Files next to the tracks](#files-next-to-the-tracks).

A [theme song](library.md#theme-songs) moves with its film or series, once all videos of its folder have moved. The
preview lists it. It stays where it is when the folder also holds another video, when a film would go to a folder
with other videos, or when there is a theme song at the target already.

Samples, trailers and other extras (`…-trailer`, `Making of`, a `Featurettes` folder) are skipped, so none takes
the place of the movie. A name that only might be an extra ("The Big Short", `06 - Das Blind-Interview`) is treated
like any other file.

When only the folder names the title and the file name says something else, the match waits for your approval.

## Conflicts

When the target already exists:

| Policy | Behaviour |
|---|---|
| Skip | leaves both files alone (default) |
| Overwrite | moves the existing file to the trash, restored on undo |
| Suffix | `Name (1).mkv`, `Name (2).mkv`, … |
| Keep better | replaces the existing file only when the new one is better |

When several files of a job would get the same name, none of them runs on its own: approve or rename the one you
mean, the others keep waiting.

Files of one job may take over each other's names (`E01` → `E02` → `E03`): namarr renames them in the right order.
Names that go round in a circle are refused, and so is a name whose file stays where it is (not chosen for the run, or
copied): *overwrite* never replaces a file of the same job. Rename those in two steps. Only the preview from
[*Check the content*](library.md#check-the-content) swaps them on its own.

**Keep better** compares one criterion after another, and the first one where the two files differ
decides:

1. resolution
2. source: Remux > BluRay > WEB-DL > WEBRip > HDTV > DVD
3. HDR: DV / HDR10+ > HDR10 / HLG > SDR
4. video codec: AV1 > H.265 > H.264
5. audio: codec, then channels
6. PROPER / REPACK
7. only then file size

So a 4K HEVC beats a bigger 1080p H.264. The facts come from the file name and, when installed, from
ffprobe (resolution, codec, HDR, best audio track). For the existing file namarr uses the release name
it had before namarr renamed it, otherwise it would know nothing about its source. A criterion only
one side knows does not count. The reason is shown on the item ("Existing file is better (Source: WEB
vs BluRay)"); a replaced file is kept in the trash and restored on undo, and its subtitles are replaced
with it.

## Template language

```
{n} ({y})/Season {s00}/{n} ({y}) - {s00e00}{?t} - {t}{/}
{t|lower}   {n|replace:':':' -'}   {vf|default:'SD'}   {n|ascii}   {e|pad:3}
{?edition} [{edition}]{/}   {!t}Episode {e}{/}   \{edition-{edition}\}  (Plex)
```

**Tokens**: `n` name, `y` year, `s`/`e`, `s00`, `e00`, `s00e00` (double episodes: `S02E04-E05`),
`sxe`, `t` episode title, `absolute` (`abs`: two digits, `07`), `d` date, `vf` resolution, `vc` video codec, `ac`/`af` audio,
`hdr`, `source`, `group`, `lang`, `edition`, `part`, `id`, `provider`, `orig`, `ext`, `imdb`, `tmdb`,
`tvdb` (IDs in those databases, from the folder name or the source: `[imdbid-{imdb}]`), `rating`
(average rating with one decimal, `7.5`), `collection` (the series of films a movie belongs to, `Matrix Filmreihe`), `genre`
(the first one), `genres` (all, `Action, Science Fiction`), `director` (movies, the first one), `certification` (age rating
in the country of the title language) and `network` (series: station or streaming service).

`collection` to `network` and the IDs come from the details of a title, which cost one more request per title
(TheTVDB: up to four). namarr
asks only when the template names them. When the source does not answer, the file gets no name instead of one with a hole: it
waits with the reason, the other files go on, and the next preview asks again (for watch folders namarr does that by
itself). It always asks the source the match came from. When that one is not set up any more, the file says so: *Match
again* takes the current source. [Which source has what](metadata.md#collections-genres-and-more).

In `(…)` and `[…]`, a value a file does not have takes its separator with it (`[{vf}, {hdr}]` gives `[720p]`, without
either value the brackets go, and the separator in front of them too: `{n} - [{vf}]` gives the name alone). Other
separators outside brackets stay, so put those into a condition (`{?t} - {t}{/}`). A token namarr does not know writes
nothing; the field points it out.

The template field colours each token by what it is about. Typing `{`, `{?` or `{!` offers the tokens, searched by
their code or their plain name, with the value of the file; choosing a condition also writes its `{/}`. A mistake is
marked where it is and said in words.

**The films of a series in one folder**: *Films of a series in one folder* in the template editor puts
`{?collection}{collection}/{/}` in front of a movie format. A movie without a series stays where it was:

```
{?collection}{collection}/{/}{n} ({y})/{n} ({y})

Matrix Filmreihe/The Matrix (1999)/The Matrix (1999).mkv
Das Boot (1981)/Das Boot (1981).mkv
```

**Filters**: `lower upper title trim replace default pad truncate ascii space first`.

**Conditions**: `{?t}…{/}` only when `t` is set, `{!t}…{/}` only when it is not.

Every path segment is cleaned for the target system: characters Windows forbids, `:` → ` - `,
reserved names, 255 bytes per segment, NFC.

## Formats

A format is a named template for movies, for series or for albums. **Formats** (`/formats`) has a tab for each, and one
for the [rules](#rules). Each tab opens with its default:

- **Built-in** formats for Plex, Jellyfin, Emby and Kodi. They cannot be changed; *Copy and adapt* makes an
  own format from one.
- **Own** formats: add, edit, copy and delete them.
- One **default** per kind (movies, series, music; Jellyfin unless you choose another). New jobs, watch folders and the
  download client hook use it unless they pick another format.

The format, the old file name and the new one are coloured by the same tokens, and **Why is it called that?** lists
every token and condition with its value and where that comes from: the file name (with the words that were read), a
folder name, the metadata source, the file itself or a fallback in the format. It says when a value was changed for the
file name. Hover, focus or tap a place to mark its token everywhere.

The files shown are yours: three of your library that differ, one with many values, one with few and, for series, a
double episode if there is one. Built-in examples stand in while there is no file yet. *Choose a file of your own*
reads any file of your folders like the workbench does. The **building blocks** beside it insert at the cursor
(Ctrl+Z takes it back).

**Detect from library**: pick one file of a library you already have, say
`/tvshows/Dark/Staffel 01/Dark - S01E01 - Geheimnisse.mkv`. namarr matches it like any other file,
puts the tokens back where the values are (`{n}/Staffel {s00}/{n} - {s00e00}{?t} - {t}{/}`) and
merges what the files show (a rating only some have becomes a condition, `EAC3` a
`replace` filter for the audio codec; a folder per series of films becomes `{?collection}{collection}/{/}`) and checks the result against up to a dozen more files of the same library, spread over its series or
movies. It says which built-in formats fit, or offers the detected one as a new format, and lists
every file it does not fit with the name namarr would write instead. A file that differs only in its rating counts as fitting: ratings change over time, and a file
named before its title had one has none. Episode titles are compared in
the language of the settings and in English. Without a metadata source only what the names say
counts (no episode titles).

On the rename page, *Format* switches the format of each kind of file in the run. Editing the template there
changes only this job; *Save as format* keeps it for later. A format a
watch folder still uses cannot be deleted.

Profiles of earlier versions were taken over at the first start: their own templates became formats
named after the profile, and the watch folders that used a profile got its formats, series source,
action and targets. Rule stacks of profiles were not taken over (the log names those profiles): set
them up again in the workbench and keep them as YAML.

## Rules

A rule renames without any database, like ReNamer: it is a name and one or more **steps** that run top to bottom.

On the rename page you only **choose** one: the list has your own rules first (marked *own*), then the built-in
ones (*Tidy up*, *Photos by capture date*, *Music into folders by tags*, *Number in order*, *Web-safe*), each with
what your first file would become. One click takes a rule, a second one lets it go.

**Open ›** and **+ Own rule** lead to the page of the rule, with your chosen files as a live preview, old name →
new name. A new rule starts with *What should happen?* (*Replace text*), *Search* and *Write instead*; *With a search
pattern (regex)* offers building blocks to click and explains each part of the pattern in words. A pattern that is
not complete is explained, one that would search forever (such as `(a+)+`) is refused, and one that takes too long
while you type is stopped with a note. A watch folder whose rule is refused leaves the files where they are and
says which rule, which step and why. *More* has the rarer
options: case, what the step changes (name, extension, full path). *+ Another step* adds one; steps can be switched
off, reordered (drag, buttons, Alt+↑↓) and removed with *Undo*.

**Use only this time** applies the rule without saving it, **Save and use** keeps it under its name. A built-in
rule you change is saved as your own; the built-in one stays. A name that is taken asks first.

**Formats → Rules** lists every rule with a search, *Import* and *+ Own rule*. An opened own rule can be renamed
(its name field), exported and deleted; a rule a [watch folder](automation.md#watch-folders) uses (*Rules
afterwards*) cannot be deleted.

### The steps

Unless noted, a step works on the name, the extension or the full path.

| Step | What it does | Example |
|---|---|---|
| Replace | text or regex with `$1` groups, all or the first match, optionally case-sensitive | `IMG_(\d{8})` → `$1` |
| Insert | text at the start, the end or a position | `Holiday - ` + name |
| Delete | characters from a position, also counted from the end | drop the first 4 characters |
| Case | title, sentence, lower, UPPER | `the office` → `The Office` |
| Normalise separators | spaces, dots, underscores and dashes to one separator | `a.b_c` → `a b c` |
| Numbering | start, step, digits, separator, list or natural name order | `01 - IMG_0001.jpg` |
| Date from file | modification or creation date, any format | `2024-07-14 IMG.jpg` |
| Extension | new extension, lower or upper case | `.JPG` → `.jpg` |
| Transliterate | umlauts and accents to ASCII | `Größe` → `Groesse` |
| Cut the rest | everything from a pattern on | cut from ` - ` |
| Pad numbers | every number to at least N digits | `Folge 5` → `Folge 05` |
| Clean up | bracketed parts `[ ] ( ) { }`, dots and underscores to spaces, tidy spaces | `Song [Official Video].mp3` → `Song.mp3` |
| Strip characters | digits, symbols or a set of your own | `Track #1!` → `Track 1` |
| Rearrange | split at a delimiter and rebuild with `$1`, `$2` … (`$0` = everything) | `Title - Artist` → `Artist - Title` |
| Name list | one new name per line, assigned in list or natural name order; files past the list stay | paste 20 episode titles |
| From the file | values read from inside the file, see below | `2024-07-14 18-03-22.jpg` |

### From the file: photos, videos, music

The template can use:

| Token | Source |
|---|---|
| `{date:YYYY-MM-DD HH-mm-ss}` | capture date: EXIF of photos (JPEG and TIFF-based raw files such as DNG, CR2, NEF, ARW), the creation time of videos (ffprobe) |
| `{artist}` `{albumartist}` `{title}` `{album}` `{genre}` | audio tags (ffprobe: MP3, FLAC, M4A, Ogg, Opus, …) |
| `{track}` `{disc}` | numbers, `{track}` with 2 digits (`{track:3}` for 3) |
| `{year}` | the year of the release date tag |
| `{any_tag}` | any other tag by its name |

The result can replace the name or go before or after it. **Slashes in the template make folders**
below the file's folder, so `{artist}/{album}/{track} {title}` sorts a pile of MP3s into artist and
album folders. A slash inside a tag (`AC/DC`) does not, and every folder name is cleaned like a file
name. A file that lacks a value the template uses keeps its name, so a scan without EXIF never
becomes a half-empty name.

The values are read only when such a step is active, and once per file version, so editing the rules
stays fast. HEIC photos are not read yet.

## Music

Albums run in media mode like movies and series, with preview, inbox, auto threshold, watch folders
and undo. How they are matched is described under [Metadata sources](metadata.md#music).

1. Under *Settings → Folders* add your music library with the type **Music** (the first one of the
   type is the default target).
2. Under **Rename** tick the folder with the albums: audio files are looked up as music. A folder of
   tracks is one unit; the list shows every track with its new name.
3. Unsure albums wait in the [inbox](automation.md#inbox); you can pick the release by hand (type
   *Album* in the search) and the choice can be remembered. Choosing a release for one track
   applies it to all tracks of the folder.
4. A **watch folder** is set to *Music* in its settings: it has its own music target and format and
   treats every album folder as one job.

Unless you ask for it, files are only renamed or moved, never changed. Two boxes above the choices at the bottom
do more, both off until you tick them.

### Writing tags

*Write tags* puts the matched release into each track: title, artist, album, album artist, track and disc number
with their totals (the disc only when there are several), date and the MusicBrainz IDs, under the names
[Picard](https://picard-docs.musicbrainz.org/en/appendices/tag_mapping.html) uses. A value the release does not have
stays as the file had it, and so does everything else: genre, comments, loudness, lyrics, pictures, chapters and the
audio itself. An opened track shows old and new of each tag before anything happens.

- **After the move:** the track is moved or copied first, then its tags are written at the target. When that fails,
  the file stays moved and says why. A file that already is where it belongs gets its tags too.
- **Never in place:** the new file is written next to the old one, read back and compared, and only then takes its
  place. The old one goes to the [trash](library.md#trash). Other names of the file, such as the hard link a
  torrent client still seeds, keep the old content.
- **Formats:** MP3 (ID3v2.3 and 2.4, which keep their version), FLAC, M4A, Ogg Vorbis and Opus. Refused and left
  as they are: other formats, ID3v2.2, fragmented MP4, files with two ID3v2 tags or a damaged structure, symbolic
  links and files over 512 MB. ID3v2.3 holds several artists as one, joined with `/`.
- **Undo** takes the tags back first, then the move, and gives the very same bytes. It works also after the trash was
  emptied, but never over a file that was changed since.

When every file is where it belongs already, the button says what the run does: *Write tags into 4 songs*, *Fetch
cover* or both, not *Move 4 files*. The [library](library.md#music) opens albums here to fix them.

### Covers

*Fetch a cover where there is none* asks the [Cover Art Archive](https://coverartarchive.org) for the front picture
of the release and saves it as `cover.jpg` (or `cover.png`) in the album folder. Only for a whole album, and only
when neither folder holds a picture called `cover`, `folder` or `front`; nothing is ever overwritten, and nothing is
asked before the run. A release without a cover, or a service that does not answer, is noted at the track. Undo
removes the picture while it is as it was saved.

### Files next to the tracks

A whole album takes its files with it, with the same action (move, copy), conflict rule and undo as the tracks.
They have rows of their own at the end of the album in the list.

- **Lyrics** (`.lrc`, `.nfo` and the like named like a track) go with their track and are renamed like it.
- **Pictures** (`cover.jpg`, `folder.jpg`, booklets), **rip and text files** (`.cue`, `.log`, `.m3u`, `.m3u8`,
  `.nfo`, `.txt`, `.pdf`) keep their names and go to the album's target folder. So do those in subfolders called
  `Scans`, `Artwork`, `Art`, `Covers`, `Booklet` or `Images`, which keep their names too.
- **Several discs** (`CD1`, `CD2`): files in the album folder above them belong to the album, those in a disc
  folder go where the tracks of that disc go. If all discs go into one folder, two `cover.jpg` of the album meet
  there. They never replace each other: the first one goes, the other stays in its folder and the track says that
  the name is taken. Only *Suffix* takes both. A `cover.jpg` that was at the target before follows the
  [conflict rule](#conflicts).
- `.cue` and playlists name the tracks. Their content is never changed, so once the tracks have other names they
  point nowhere; the list says so.

The album's files move last, once all of its tracks are through. When in doubt they **stay where they are**: if a
track is left out, unmatched, waiting, skipped or failed, or only some are ticked for the run; if the folder holds
tracks of another album or that are not part of the run, a single track of a longer release, a video, an archive or
an unfinished download; if the folder is a link, a library or a watch folder; or if the format would put them into
a library folder itself or where other tracks of the run go too. Linked files and folders are never taken. Undoing
the first track of the album brings them back too; undoing the whole job brings back everything.

### Placeholders

`{artist}` `{albumartist}` `{album}` `{year}` `{track}` `{disc}` `{discs}` `{title}` `{mbid}` carry the data
of the matched release (otherwise of the tags and names). `{track}` has two digits; `{disc}` and
`{discs}` are only set for albums with more than one disc, so `{?disc}…{/}` is the condition for it.

### Built-in formats

| Format | Single disc | Disc 2 of several |
|---|---|---|
| Jellyfin, Emby | `Artist/Album (Year)/01 - Title.flac` | `Artist/Album (Year)/Disc 2/01 - Title.flac` |
| Plex | `Artist/Album (Year)/01 - Title.flac` | `Artist/Album (Year)/201 - Title.flac` |
| Navidrome | `Artist/Album (Year)/01 - Title.flac` | `Artist/Album (Year)/2-01 - Title.flac` |
| Kodi | `Artist/Album (Year)/01 - Title.flac` | `Artist/Album (Year)/2-01 - Title.flac` |

The folder uses the album artist (*Various Artists* for compilations). Jellyfin and Emby read disc
folders; Plex wants one folder per album and orders by the number in the file name; Navidrome reads
only the tags and takes the disc number from them, so it only needs unique names. If your server
does it differently, copy a format and change it.

### Sharing rules

*Export* in an opened rule saves it as `namarr-rules.yaml`; *Import* on **Formats → Rules** loads such a file (or
JSON) as a new rule named after the file. That is how rules move between installations or people.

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
