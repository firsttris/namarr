---
description: >-
  Where namarr gets names from: TMDB, TheTVDB, TVmaze, AniDB and MusicBrainz, how a match is found, and episode order.
---

# Metadata sources

Names come from a database, never from guesses. namarr knows five of them, four for video and one for music:

| Source | For | Access | Notes |
|---|---|---|---|
| **TMDB** | movies and series | your own API key (themoviedb.org → Settings → API; v3 key or v4 token) | good localized titles; DVD and absolute order through episode groups |
| **TheTVDB** | movies and series | API key (thetvdb.com → dashboard → API keys), with a user-supported key also your subscriber PIN | counts episodes like Sonarr and Jellyfin; aired, DVD and absolute order |
| **TVmaze** | series only | none | free; titles mostly in English or the original language |
| **MusicBrainz** | albums and tracks | none | free; at most one request per second, answers are cached; see [Music](#music) |
| **AniDB** | anime | a registered client (anidb.net → settings → register a client, HTTP API) | absolute numbers and specials; every season is an entry of its own |

## Choosing a source

Under *Settings* you choose where **series** and where **movies** come from. TVmaze and AniDB have
no movies, so movies come from TMDB or TheTVDB. A source without its key is marked right there.

A **watch folder** can pick its own series source, for example AniDB for an anime folder, and the
**rename page** can switch it per job. The download client hook uses the source of the watch folder
it names.

## Releases in another language

The language set for titles decides how files are named. A release in another language
(`Der.Teufel.traegt.Prada.2006.German.1080p…`) is recognised by its title in that language as well, and
still gets the name in yours: `The Devil Wears Prada (2006)`.

## Titles with the same name

Several entries with the same title are a question for you, unless one of them is clearly the known
one: TMDB counts the votes of a title, and an entry with at least 100 votes and 20 times those of
every namesake is taken ("Silo" with 3000 votes, not the one with none). The match then says *Several entries
with this title – the by far best-known one was taken*, also when it runs on its own. It stays a question when

- two of them are known (100 votes each, "The Office"),
- the namesake is newer than the known show, started in the last three years, and the file name has no year (with fewer
  than 5 votes only if it is of this year or the last one),
- a film has no year in its name,
- the name has a year that only the unknown one has: the known one goes first, but waits for your approval. If both are
  of that year, the known one needs 1,000 votes and 100 times those of the other to run ("Mulan.1998"),
- the known show does not have the episode.

A year in the name counts for more than votes: exactly this title from exactly this year runs, however few people
know it. TMDB answers a search with a year only with the titles of that year, so for `Silo.2024.S01E01` namarr takes the
unknown show of 2024 and does not see the known one of 2023. That is how a brand-new show works; if the year in the
file name is wrong, choose the other one in the preview.

A film with fewer than 5 votes always waits. A show does not when it has the episode: every new one starts without
votes. Sources without votes (all but TMDB) ask whenever titles are the same.

## IDs in folder names

Sonarr, Radarr and Jellyfin write IDs into folder names. namarr reads them and skips the search: the
entry is taken directly, at full confidence.

```
Star Trek - Deep Space Nine (1993) [tvdbid-72073]/Season 01/…
Dune (2021) {tmdb-438631}/…
The Sopranos {imdb-tt0141842}/…
Frieren [anidb-17617]/…
```

Recognised: `[tvdbid-…]`, `{tvdb-…}`, `[tmdbid-…]`, `{tmdb-…}`, `[imdbid-tt…]`, `{imdb-tt…}`,
`[anidb-…]`, in any folder above the file or in the file name itself (the nearest one wins). Foreign
IDs are translated too: TMDB finds series by TVDB and IMDb IDs, TheTVDB by IMDb and TMDB IDs, TVmaze
by TVDB and IMDb IDs.

## Titles from the release folder

Scene releases often abbreviate the file name while the folder has the full one:

```
The.Man.in.the.High.Castle.S03E01.German.1080p.WEB.x264-TVS/tvs-tmithc-1080p-301.mkv
```

When the file name finds nothing, namarr searches once more by the name of the folder the file is in, if
that is a release (year, season or episode together with resolution, source or codec), never by *Downloads*,
*Filme* or *Staffel 1*. Without a year (`Jack.Reacher.German.1080p.BluRay.x264-RSG`) it is only ever a suggestion, and only for a file that is a short form of its title or scrambled. The match says *Title from the folder name*. It runs on its own only when the file
confirms the folder: the season behind the name of the release group, or the same season or episode in a file that
has no title of its own or a short form of the folder's. Short forms are the initials, the start or whole words of the
title (`rsg-totoro.mkv` for *Mein Nachbar Totoro*) behind the group, which can be shortened too (`r-hannibal.s02e01.mkv`
from RIPLEY). A film is confirmed too when the file has exactly its title in another language than the folder
(`gma-itendswithus.mkv` in *Nur noch ein einziges Mal*). `Another.Show.S01E01` in the folder of `Show.S01E01` waits.
If several files would become the same movie or episode this way (two unnumbered halves), they wait for review. Only the
one that is called exactly like the folder, in full or by its initials, runs: `grp-tdwp.mkv` in *The Devil Wears
Prada*, not the `grp-tdwp.bonusfilm.mkv` next to it.

## NFO, inner title and fingerprint

When the name and the folder are not enough and a video would wait for you, namarr asks what else speaks of it:

1. **The NFO file** next to it, if it links to exactly one title at IMDb. Of several movies in one folder only an NFO
   called like the video counts, and one that is called like another video or title never does. An
   [info file namarr wrote itself](#info-files-for-jellyfin) does not count: it only says what namarr thought.
2. **The title inside the file**, which many MKV files still carry when their name is scrambled (needs ffprobe, which is
   in the Docker image). A title that only repeats the file name does not count.
3. **OpenSubtitles**, if you turn on *Look up videos at OpenSubtitles* under *Settings → Subtitles*. It knows many
   files by a checksum of their size, beginning and end; only that is sent. The API key is enough, no account name or
   password. At most 100 files per job are looked up, one a second.

**Only two that agree run on their own**: the name and one of these, or two of these. One alone gives a suggestion that
waits, and so does one that contradicts the name, also with a lower threshold for running on its own. The match says which one it was, e.g. *Title from the NFO file*. If
several files in a folder could be the movie, nothing is asked, because the right title does not tell which one it is.

For files that are already named, and may be named wrongly, there is [*Check the content*](library.md#check-the-content).

## AniDB

AniDB has no search API. namarr downloads the daily title list (at most every three days) and
searches it locally. AniDB bans clients that ask too often, so requests are at least 2.5 seconds
apart and every answer is cached for a week. When AniDB answers "banned", namarr sends nothing for three hours; after
a refused download of the title list it waits half an hour, after a failed one a minute.

Every season is an entry of its own at AniDB. For `S02E05` namarr prefers the entry whose title names
the second season and marks the match for review. Fansub names with absolute numbers
(`[Group] Show - 05`) map directly onto the entry.

## Languages

The **title language** (German, English, French, …) is set under *Settings* and is independent of
the UI language. When TMDB or TheTVDB have no translation for an episode title and return a placeholder like
"Episode 5", namarr takes the title from the original language, then from English. If there is none either, the
name goes without an episode title.

A file may carry the title of another language: `Money.Heist.S01E01` finds "Haus des Geldes". With TMDB this takes
up to two more requests, only when no result is called like the file. When the release names its language, that one is
asked first, and when nothing is found "ae" is tried as "ä". If an extra request fails, the match goes on without, but a title that is only
nearly the file's then waits for your approval; the search with "ä" is repeated later like any other one.

## Split episodes

Files that each hold a whole episode are not parts, whatever their names say: they wait for you
([doubtful seasons](workbench.md#doubtful-seasons)).

An episode in several files gets one `part` per file, which the built-in formats append (`- pt1`,
`- pt2` for Plex). A letter behind the number is always a part (`S08E20a`, `1x05b`), so is `CD1` in one word. `Teil 2`,
`Part 2`, `CD 2` or a bare number before the language (`S01E02.Title.2.GERMAN`) counts only when a job holds several
files of the same episode with different numbers: on its own it is usually just the title of the episode. Own
formats need `{?part} - part{part}{/}` for it, otherwise both halves have the same name and wait as duplicates.

Do the halves arrive one after the other, each in a job of its own, the first one does not know yet that it is one.
*Overwrite* and *keep better* never put the second in its place by themselves: it waits with the reason *Another part of
this episode is at the target*. Give it a name of its own there; approving it replaces the first, which goes to the trash.
An approval from before the other part was there does not count for that. Unless you approved the replacement, a
subtitle of the other part is not replaced either; the new one stays where it is, with the same reason. A bare number that only one of two names has (`Apollo.2.German`)
is taken for the title.

## Collections, genres and more

For `{collection}`, `{genre}`, `{genres}`, `{director}`, `{certification}` and `{network}` in a
[format](workbench.md#template-language):

| | TMDB | TheTVDB | TVmaze, AniDB |
|---|---|---|---|
| collection | movies, in the title language | movies: the official list, in the title language if it is translated there | – |
| genre, genres | in the title language | in English | – |
| director | movies | movies | – |
| certification | movies and series | movies and series | – |
| network | series | series | – |

A dash means the value stays empty, as for a movie without a collection. The names stay as the source writes them, with
"Filmreihe" or "Collection" at the end. The age rating is the one of the country of the title language (`de-DE`: Germany); without one
there it stays empty.

## Descriptions and trailers

The title page and the [library API](installation.md) show a description and a trailer of films and series. TheTVDB's
description is the one in the title language, else the English or the original one.

Trailers come from TMDB and TheTVDB and are only ever YouTube links. The one in the title language is taken, else an
English one, else one in another language; an official one before others, a trailer before a teaser. TheTVDB marks
neither, so there the name of the trailer has to say it. Where TheTVDB has none and the title's TMDB ID is known,
TMDB is asked, if its API key is set.

## Theme songs

[ThemerrDB](https://github.com/Themerr/ThemerrDB) (BSD-3-Clause), a list kept by volunteers, names a YouTube video per
TMDB ID. namarr reads it from `themerr.lizardbyte.dev`, one file per title, and only when
[fetching theme songs](library.md#fetching-missing-ones) is turned on. What is missing or wrong there is
[added or corrected there](https://github.com/Themerr/ThemerrDB#-contributing).

## Episode order

The rename page offers **aired**, **DVD** and **absolute** order. TMDB maps DVD and absolute order
through its episode groups, TheTVDB through its season types. TVmaze and AniDB have only one order.

## Info files for Jellyfin

Jellyfin takes episode titles from TMDB. If you file a series by another source and the two number the episodes
differently, Jellyfin shows wrong titles for rightly named files. An info file (`.nfo`) next to each episode says what
it is called. **You only need this if your media server shows other titles than namarr.**

- **Writing:** *Write info files for Jellyfin* under **More** on the page of a series (not offered when only Plex is set up). A preview
  shows which video gets one, what is in it, which are left as they are and why. Nothing is written before you click,
  and namarr writes none on its own.
- **Doubtful numbers:** a file that [waits because of a doubt](workbench.md#doubtful-seasons), or that runs about
  double or is filed as a part though it is as long as an episode, gets none: nobody is sure of its number. One namarr wrote
  before is still named on the series page when it no longer fits.
- **What is in it:** per episode of the file an `<episodedetails>` with title, season, episode, air date, plot and the
  source's ID of that episode, in the language for titles. Season and episode are those of the file name; for
  `Show - 014`, as the source counts them. No `lockdata`, so the media server still adds pictures and whatever the file
  leaves out. No `tvshow.nfo`: it is not needed to read the episode files.
- **Your own files stay.** An info file namarr did not write, or one that was changed since, is never overwritten or
  deleted. namarr knows its own by their content, which the history keeps a checksum of.
- **Renaming:** an info file moves with its video like any other, and undo takes it back like any other. For a series
  namarr has written info files of, the page then says how many no longer fit and how many episodes have none; *Show*
  opens the preview with just those.
- **History:** every file written is an entry and can be undone there. One that was written anew keeps the old content
  in the [trash](library.md#trash). To undo a renaming, undo first what you wrote after
  it: a changed file is not moved back. A swap whose
  info files were written again needs that writing undone first, and cannot be undone once they are deleted from the trash.

What media servers do with them:

| Server | |
|---|---|
| Jellyfin | Reads `<video>.nfo`; it wins over TMDB ([docs](https://jellyfin.org/docs/general/server/metadata/nfo/)). The ordinary library scan, which namarr's [refresh](automation.md#after-a-job) starts, also takes a new or changed file for an episode that is there already, if the file is newer than what Jellyfin last saved of it (recent versions want more than a minute); that is the first thing to try, also by hand (*Scan for new and updated files*, German *Nach neuen und aktualisierten Dateien scannen*). *Search for missing metadata* does not replace a title. *Replace all metadata* helps only if Jellyfin does not save NFO files itself for this library: if it does, it ignores the files and overwrites them, hand-written ones too; there, what helps is a newer modification time of the file, then the ordinary scan. Jellyfin 10.11 takes the episode number from the file but keeps the season of the folder; newer versions take both. Pictures, and a plot the source does not have, still come from TMDB by number and may be those of another episode. If the library saves NFO files, Jellyfin rewrites them, and namarr then leaves them alone. |
| Kodi | Reads them when it adds a video; for one that is there, use *Refresh* on the episode. Newer versions may read only the first episode of a file with two. |
| Emby | Uses the same names. Reports say it takes season and episode from the file name, and only the first episode of a file with two. |
| Plex | Reads them only with its NFO agent (Plex Media Server 1.43.1 or later). |

The Jellyfin statements come from its source code
([MediaBrowser.XbmcMetadata](https://github.com/jellyfin/jellyfin/tree/master/MediaBrowser.XbmcMetadata)); those about
Emby and Plex rest on community reports.

A deleted info file changes nothing in Jellyfin until the episode's metadata is fetched anew.

## Music

Albums come from **MusicBrainz**. It needs no key, allows one request per second (namarr keeps to
that, retries when the service is busy and caches the answers) and identifies itself with a
User-Agent of its own (namarr's version and the repository URL). A music job asks only MusicBrainz:
no TMDB or TheTVDB key is needed.

Covers come from the **Cover Art Archive** (`coverartarchive.org`, which serves its pictures from `archive.org`),
only when you ask for them (see [Covers](workbench.md#covers)). It needs no key; it is told the release ID and
namarr's User-Agent, nothing else.

A **folder of tracks is one unit**, like a season pack: it is matched as a whole, so all tracks end
up on the same release. Disc folders (`CD 1`, `Disc 2`) belong to the album folder above them. A
track without an album folder is a release with one track.
For a single file an exactly matching title counts more than the length, an artist repeated in front of
the title tag (`Lil Wayne - A Milli`) is left out, and a match found only that way or by the file name
waits for you.

The sound itself is a further signal, if you set up [AcoustID](#acoustid).

namarr weighs these signals against the releases MusicBrainz offers:

- the **tags** (album, artist, album artist, track and disc numbers),
- the **names** of folder and files (`Artist - Album (Year)/01 - Title.flac`),
- the **number of tracks** and discs,
- the **track lengths** (ffprobe). They are the strongest signal when the tags are missing: a track
  matches a title if the lengths differ by no more than 1.5 s plus 0.1 %.

The same album often exists in several editions (original, remaster, deluxe, another country).
Track count and lengths decide which one the files are; when two editions fit equally well, the
match is marked as uncertain and waits for you in the inbox. Candidates are searched by album and
artist, and the five best are loaded with their track lists; of many editions with the identical
track list, the right one can be missed.

Special cases:

- **A folder of single tracks**: when no file has an album tag or a track number, and the folder matches
  no release, or only one by a single track's title that fewer than half of the files fit, each file is
  looked up on its own by its title and waits for you. A release you pick for such a file is not
  remembered. Only for up to 30 files; a bigger folder stays one unit.

- **Compilations** (*Various Artists*): the folder uses the album artist of the release, every
  track keeps its own `{artist}`.
- **Multi-disc albums**: the disc number decides the position; the formats put discs into folders or
  into the file name, as the media server expects (see [Formats](workbench.md#music)).
- **Hidden tracks** and bonus tracks: an extra file that fits no track of the release (or is merged
  into the last one in the other edition) stays with the album, with lower confidence and a note.
- **No tags**: names and lengths are enough. Without ffprobe there are no lengths: names alone never
  reach the automatic threshold (confidence at most 85 %), so the album waits for approval.
- **No tags and no usable names** (`Track 01.mp3`): the file lands in the inbox, unless [AcoustID](#acoustid) knows it.

An ID in the folder name skips the search and counts at full confidence, as for video:
`The Wall (1979) [mbid-9d14c055-…]`. It is the release ID (the UUID from the MusicBrainz URL).

### AcoustID

Tags, name and length are sometimes not enough: `Track 05.mp3` without tags, or a title that only the web site it came
from would understand. [AcoustID](https://acoustid.org) knows recordings by their sound. It is off until you enter two
keys under *Settings → Metadata*, and *Test access* tells whether AcoustID takes them:

- the **application key**, which you get by [registering an application](https://acoustid.org/new-application) (any name
  will do),
- your **user key**, shown on [your API key page](https://acoustid.org/api-key). AcoustID
  [requires it](https://acoustid.org/webservice#api_keys) for every lookup from 1 January 2027 on.

The service is **free for non-commercial use only**; for anything else see [acoustid.biz](https://acoustid.biz).

**What is sent:** to `api.acoustid.org` go a fingerprint of the first two minutes of sound, the length in seconds, your
two keys and namarr's User-Agent; never the file, its name or its tags. The recordings it names are then looked up at
MusicBrainz. The fingerprint is made on your server by `fpcalc` from
[Chromaprint](https://acoustid.org/chromaprint). It is in the Docker image; for the AppImage or your own build install it
(on Debian and Ubuntu `libchromaprint-tools`). Without it nothing is asked, and the settings say so.

**What is asked about:** only files of a run on the rename page, of a watch folder or of the download client hook that
would wait otherwise, never those that are sure already.

- A **single file** is asked about when its match would not run by itself.
- A **whole album** only when nothing was found for it, by its first three files; the release has to hold most of them.
- At most 100 files per run. Files in an archive are not asked about.

**What it changes:** the sound is weighed together with title, length and number. It never lowers a match, and a match
that only the sound led to **waits for you** (*Recognised only by its sound*), also with a lower threshold for running on
its own. When AcoustID confirms what was found, the match says so and otherwise stays as it was.

When AcoustID refuses a key, asks for a pause twice in a row or cannot be reached, the run goes on without it and the
files it would have been asked about say why.
