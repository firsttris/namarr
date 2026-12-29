# Workbench

The workbench (`/rename`) is where you rename by hand: pick a folder on the server, check the
preview, fix what is wrong, run it, and undo it if you change your mind.

![Workbench](screenshot-workbench.png)

## The preview

1. Say **what you want to rename** (*Movies & series*, *Music* or *Any files*) and **pick a folder**
   on the server (one of the [folders in the settings](installation.md#folders-and-libraries)).
   That sets the **mode**, which can still be switched in the job:
   - *Media*: match against a [metadata source](metadata.md) and name by template
   - *Rules*: rename with a rule stack, no database involved (*Any files*)
   - *Both*: match first, then polish the result with rules
2. The **virtualized preview** shows old → new with diff highlighting, series groups, companion files
   (`↳ .de.srt`), confidence badges and skipped samples. In *Rules* mode the highlight is exact to the
   character, so a changed case, a removed bracket or a double space is visible.

**Unpack archives** below the choice also lists the videos in RAR, ZIP and 7z archives; they are unpacked when the job
runs, and the archives stay ([Packed downloads](automation.md#packed-downloads)).

From about 20 files on, a **filter** above the preview narrows it down by name and by state (ready,
to review, without a match, …). It only changes what you see: the button below still runs every file that is ready, and says so.

Keyboard: ↑ ↓ select, space includes or excludes a file, Enter opens the **match picker** to choose
another series or movie. A choice can be remembered, so the same release name always lands on the
same entry; **Settings → Metadata** lists the remembered ones with their titles and can remove them.

On the right:

- the **template editor** with token auto-completion (type `{`) and a live example for the selected
  file. Above it, pick one of the [formats](#formats); an edited template can be saved as a new one
- the **rule stack** with drag and drop and a preview per rule

At the bottom: action, conflict policy, target and the button that runs the job. The button stays in view
while you scroll. It runs exactly the names on screen: while a change of template, rules, target or a file is being
computed it waits, and when the new preview does not arrive the page says why and offers to try again. The target is
*Library* by default in media mode: movies go to the default movie library, series to the default
series library. It can be switched to *rename in place* or to one folder for every
file. A matched file without a library for its kind stays in its folder, and the preview says so.
The target of a single file can be set in the side panel, typed or picked with *Browse …*.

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
| Test (preview only) | nothing; conflicts are marked. **New jobs start here.** |
| Move | moves the file (across file systems: copy, check size, delete) |
| Copy | copies and checks the size |
| Rename | renames in place |

Hardlinks and symlinks are gone; operations of earlier versions that used them can still be undone.

While a job moves or copies, the workbench and the dashboard show the bytes: how much of the job is
done, the speed and the time left; the workbench also names the file being written. A move within one file system is
a rename and finishes at once; between two disks it is a copy and takes as long as the disks need.
**Cancel** stops the job right away, also in the middle of a large file: that file stays where it
was and its partial copy is removed, files already finished stay finished. A copy is written under a
hidden name (`.namarr-….part`) and gets its real name only when it is complete, so a media server never
sees half a file; what a crash leaves behind is removed at the next start. A new preview does not wait
for a running copy. When the job is done, a
note above the preview says how many files were handled, links to the history and can undo the job.

**Match again**, *Add files* and the way from *Rules* to *Media* start a new preview. If you changed files
by hand (match, target, approval, selection, also a match assigned in the inbox), namarr asks first, because these changes are not taken along.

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
[fetched from OpenSubtitles](automation.md#missing-subtitles).

Samples, trailers and other extras (`…-trailer`, `Making of`, a `Featurettes` folder) are skipped, so none takes
the place of the movie. A name that only might be an extra ("The Big Short", `06 - Das Blind-Interview`) is treated
like any other file.

When only the folder names the title and the file name says something else, the match waits for your approval.

## Conflicts

When the target already exists:

| Policy | Behaviour |
|---|---|
| Skip | leaves both files alone (default) |
| Overwrite | moves the existing file aside as a backup, restored on undo |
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
vs BluRay)"); a replaced file is kept as a backup and restored on undo, and its subtitles are replaced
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
for the [rule sets](#rules). Each tab opens with its default:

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

In the workbench, the select above the template switches the format of the selected file's kind.
Editing the template there changes only this job; *Save as format* keeps it for later. A format a
watch folder still uses cannot be deleted.

Profiles of earlier versions were taken over at the first start: their own templates became formats
named after the profile, and the watch folders that used a profile got its formats, series source,
action and targets. Rule stacks of profiles were not taken over (the log names those profiles): set
them up again in the workbench and keep them as YAML.

## Rules

In *Rules* mode namarr renames without any database, like ReNamer; in *Both* mode the rules polish
the names that came from the database. Rules run top to bottom, each one shows its result for the
selected file, and each can be switched off on its own. Unless noted, a rule works on the name, the
extension or the full path.

| Rule | What it does | Example |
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

The values are read only when such a rule is active, and once per file version, so editing the rules
stays fast. HEIC photos are not read yet.

## Music

Albums run in media mode like movies and series, with preview, inbox, auto threshold, watch folders
and undo. How they are matched is described under [Metadata sources](metadata.md#music).

1. Under *Settings → Folders* add your music library with the type **Music** (the first one of the
   type is the default target).
2. In the workbench choose **Music** next to the mode, pick the folder with the albums and create
   the preview. A folder of tracks is one unit; the preview shows every track with its new name.
3. Unsure albums wait in the [inbox](automation.md#inbox); you can pick the release by hand (type
   *Album* in the match picker) and the choice is remembered. Choosing a release for one track
   applies it to all tracks of the folder.
4. A **watch folder** is set to *Music* in its settings: it has its own music target and format and
   treats every album folder as one job.

Files are only renamed or moved, never changed: tags and cover art stay as they are (writing tags
and cover art are planned). Images and other files next to the tracks (`cover.jpg`) are not
moved yet and stay behind in the source folder.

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

### Rule sets

An empty rule stack offers **presets** to start from: *Tidy up*, *Photos by capture date*,
*Music into folders by tags*, *Number in order* and *Web-safe*. Each is a normal rule stack and can be
changed.

A rule stack can be saved under a name (*Save as rule set …*) and loaded again in any job from the
select above the rules; *Save* overwrites the loaded set after a change. The saved sets are listed on
the **Formats** page, where they can be renamed or deleted. A [watch folder](automation.md#watch-folders)
can apply one after matching (*Rules afterwards*); a set in use by a watch folder cannot be deleted.

### Sharing rule sets

*Export* below the rule stack saves the rules as `namarr-rules.yaml`; *Import* loads such a file (or
JSON) and replaces the current rules. That is how rule sets move between jobs, installations or
people.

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
