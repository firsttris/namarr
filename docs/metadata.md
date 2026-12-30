---
description: >-
  Where namarr gets names from: TMDB, TheTVDB, TVmaze, AniDB and MusicBrainz, how a match is found, and episode order.
---

# Metadata sources

Names come from a database, never from guesses. Here you find what each source needs, and why a file got its name or waits
for you.

| Source | For | Access | Notes |
|---|---|---|---|
| **TMDB** | movies and series | your own API key (themoviedb.org → Settings → API; v3 key or v4 token) | good localized titles; DVD and absolute order through episode groups |
| **TheTVDB** | movies and series | API key (thetvdb.com → dashboard → API keys), with a user-supported key also your subscriber PIN | counts episodes like Sonarr and Jellyfin; aired, DVD and absolute order |
| **TVmaze** | series only | none | free; titles mostly in English or the original language |
| **MusicBrainz** | albums and tracks | none | free; see [Music](#music) |
| **AniDB** | anime | a registered client (anidb.net → settings → register a client, HTTP API) | absolute numbers and specials; every season is an entry of its own |

## Choosing a source

Under *Settings* choose where **series** and **movies** come from (movies: TMDB or TheTVDB). A source without its key is
marked there. A **watch folder** can have its own series source (e.g. AniDB for anime), which the download client hook
uses too when it names the folder. The **rename page** can switch it per job.

## Releases in another language

The language set for titles decides the names. A release in another language
(`Der.Teufel.traegt.Prada.2006.German.1080p…`) is still recognised: `The Devil Wears Prada (2006)`.

## Titles with the same name

namarr asks you, unless one title is clearly the known one. On TMDB that means at least 100 votes and 20 times those of
every namesake; the match then says *Several entries with this title – the by far best-known one was taken*. A year in
the file name counts for more than votes. If that year is wrong, pick the other title in the preview.

<details>
<summary>When it still waits, in detail</summary>

- Two are known (100 votes each, "The Office").
- The namesake is newer than the known show, started in the last three years, and the name has no year (with fewer than
  5 votes only if it is from this year or last).
- A film has no year in its name, or has fewer than 5 votes. A new show without votes runs if it has the episode.
- Only the unknown one has the year in the name: the known one goes first but waits. If both are of that year, the known
  one needs 1,000 votes and 100 times the other's to run ("Mulan.1998").
- The known show does not have the episode.
- The source has no votes (all but TMDB) and titles are the same.

Otherwise exactly this title from exactly this year runs, however unknown (a film needs at least 5 votes). TMDB returns only that year's titles, so for
`Silo.2024.S01E01` namarr takes the unknown show of 2024, not the known one of 2023.

</details>

## IDs in folder names

IDs as written by Sonarr, Radarr and Jellyfin are taken directly, without a search, at full confidence:

```
Star Trek - Deep Space Nine (1993) [tvdbid-72073]/Season 01/…
Dune (2021) {tmdb-438631}/…
The Sopranos {imdb-tt0141842}/…
Frieren [anidb-17617]/…
```

Recognised: `[tvdbid-…]`, `{tvdb-…}`, `[tmdbid-…]`, `{tmdb-…}`, `[imdbid-tt…]`, `{imdb-tt…}`, `[anidb-…]`, in the file
name or any folder above (the nearest wins). Foreign IDs are translated: TMDB finds series by TVDB and IMDb IDs, TheTVDB
by IMDb and TMDB IDs, TVmaze by TVDB and IMDb IDs.

## Titles from the release folder

Scene releases often shorten the file name while the folder has the full one:

```
The.Man.in.the.High.Castle.S03E01.German.1080p.WEB.x264-TVS/tvs-tmithc-1080p-301.mkv
```

When the file name finds nothing, namarr searches by the folder name, if it is a release name (not *Downloads* or
*Staffel 1*). The match says *Title from the folder name*. It runs on its own only if the file name confirms the folder,
else it waits.

<details>
<summary>What counts as confirmation</summary>

- A release name has a year, season or episode together with resolution, source or codec. Without a year
  (`Jack.Reacher.German.1080p.BluRay.x264-RSG`) it is only a suggestion, and only for a short or scrambled file name.
- Confirmed: the season behind the release group's name, or the same season or episode in a file with no title of its own
  or a short form of the folder's.
- Short forms are initials, the start or whole words of the title behind the group, which may be shortened too
  (`rsg-totoro.mkv` for *Mein Nachbar Totoro*, `r-hannibal.s02e01.mkv` from RIPLEY).
- A film also when the file has exactly its title in another language (`gma-itendswithus.mkv` in
  *Nur noch ein einziges Mal*).
- `Another.Show.S01E01` in the folder of `Show.S01E01` waits.
- If several files would become the same movie or episode, they wait. Only one named exactly like the folder (in full or
  by initials) runs: `grp-tdwp.mkv` in *The Devil Wears Prada*, not `grp-tdwp.bonusfilm.mkv` next to it.

</details>

## NFO, inner title and fingerprint

A video that would wait is checked against further clues:

1. **The NFO file** next to it, if it links to exactly one IMDb title. With several movies in a folder, only an NFO named
   like the video counts; one named like another video or title never does, nor does an
   [info file namarr wrote](#info-files-for-jellyfin).
2. **The title inside the file** (many MKV files have one; needs ffprobe, which is in the Docker image), unless it only
   repeats the file name.
3. **OpenSubtitles**, if you turn on *Look up videos at OpenSubtitles* under *Settings → Subtitles*. Only a checksum
   (from size, beginning and end) is sent. The API key is enough. At most 100 files per job, one a second.

**Only two that agree run on their own** (the name and one of these, or two of these). One alone, or one that contradicts
the name, is a suggestion that waits, whatever your threshold. The match names the clue, e.g. *Title from the NFO file*.
If several files in a folder could be the movie, nothing is asked.

To check files that are already named, maybe wrongly, use [*Check the content*](library.md#check-the-content).

## AniDB

AniDB has no search, so namarr searches its daily title list locally (downloaded at most every three days).

- `S02E05`: namarr prefers the entry whose title names the second season and marks it for review. Absolute numbers
  (`[Group] Show - 05`) map directly.
- AniDB bans clients that ask too often, so namarr asks at most every 2.5 seconds and caches answers for a week. It
  pauses three hours when AniDB answers "banned", half an hour after a refused title list, a minute after a failed one.

## Languages

The **title language** is set under *Settings*, independent of the UI language.

- If TMDB or TheTVDB only have a placeholder like "Episode 5", the episode title comes from the original language, then
  English, else it is left out.
- For German, a search without hits is repeated with "ae", "oe", "ue" read as "ä", "ö", "ü".
- A file may use another language's title: `Money.Heist.S01E01` finds "Haus des Geldes". If such an extra lookup fails, a
  title that only nearly matches waits.

## Split episodes

One episode in several files gets a `part` per file; built-in formats append `- pt1`, `- pt2` (for Plex). Own formats
need `{?part} - part{part}{/}`, or the halves get the same name and wait as duplicates.

- Always a part: a letter after the number (`S08E20a`, `1x05b`) and `CD1` as one word.
- `Teil 2`, `Part 2`, `CD 2` or a bare number before the language (`S01E02.Title.2.GERMAN`): only if the job has several
  files of that episode with different numbers. A number only one of two names has (`Apollo.2.German`) belongs to the
  title.
- Files that each hold a whole episode are not parts and wait ([doubtful seasons](workbench.md#doubtful-seasons)).

> [!WARNING]
> If the halves arrive in separate jobs, with *Overwrite* or *Keep better* the second waits with *Another part of this
> episode is at the target*. Give it another name there to keep both; approving it unchanged replaces the first, which
> goes to the trash. An approval from before the first part arrived does not count. Without your approval, the other part's subtitle
> is not replaced either.

## Collections, genres and more

What `{collection}`, `{genre}`, `{genres}`, `{director}`, `{certification}` and `{network}` give in a
[format](workbench.md#template-language):

| | TMDB | TheTVDB | TVmaze, AniDB |
|---|---|---|---|
| collection | movies, in the title language | movies: the official list, in the title language if translated there | – |
| genre, genres | in the title language | in English | – |
| director | movies | movies | – |
| certification | movies and series | movies and series | – |
| network | series | series | – |

A dash means empty, as for a movie without a collection. Collection names keep the source's "Filmreihe" or "Collection".
The age rating is that of the title language's country (`de-DE`: Germany), else empty.

## Descriptions and trailers

The title page and the [library API](installation.md) show them for films and series. TheTVDB's description is in the
title language, else English or the original.

Trailers come from TMDB and TheTVDB, only as YouTube links: the title language first, then English, then others; official ones before others, trailers before teasers. Where
TheTVDB has none and the TMDB ID is known, TMDB is asked (needs its API key).

## Theme songs

[ThemerrDB](https://github.com/Themerr/ThemerrDB) (BSD-3-Clause), kept by volunteers, names a YouTube video per TMDB ID.
namarr asks it (`themerr.lizardbyte.dev`) only when [fetching theme songs](library.md#fetching-missing-ones) is on. Fix
missing or wrong entries [there](https://github.com/Themerr/ThemerrDB#-contributing).

## Episode order

The rename page offers **aired**, **DVD** and **absolute** order (TMDB: episode groups; TheTVDB: season types). TVmaze
and AniDB have only one.

## Info files for Jellyfin

**You only need this if your media server shows other titles than namarr.** Jellyfin takes episode titles from TMDB; if
you use another source that numbers differently, an info file (`.nfo`) next to each episode sets them right.
namarr writes none on its own.

Click **More → *Write info files for Jellyfin*** on a series page (not offered when only Plex is set up). A preview shows
which video gets one, its content, and which are skipped and why. Nothing is written before you confirm.

- **Your own files stay:** an info file namarr did not write, or one changed since, is never overwritten or deleted.
- **Doubtful numbers** get none: a file that [waits because of a doubt](workbench.md#doubtful-seasons), runs about double,
  or is filed as a part though as long as an episode. The series page names earlier info files that no longer fit.
- **Renaming** moves and undoes info files with their videos. The series page then says how many no longer fit or are
  missing; *Show* previews just those.
- **Undo** each file in the history; rewritten ones keep the old content in the [trash](library.md#trash). To undo a
  renaming, first undo info files written after it (changed files are not moved back). For a swap this is impossible once
  they are deleted from the trash.

<details>
<summary>What is in an info file</summary>

An `<episodedetails>` per episode: title, season, episode, air date, plot and the source's episode ID, in the title
language. Season and episode are those of the file name (`Show - 014`: as the source counts). No `lockdata`, so the
server still adds pictures and what is left out. No `tvshow.nfo` is needed.

</details>

| Server | What it does with them |
|---|---|
| Jellyfin | Reads `<video>.nfo`, which wins over TMDB ([docs](https://jellyfin.org/docs/general/server/metadata/nfo/)); see below. |
| Kodi | Reads them when it adds a video; else use *Refresh* on the episode. Newer versions may read only the first episode of a file with two. |
| Emby | Same names. Reportedly takes season and episode from the file name, and only the first episode of a file with two. |
| Plex | Only with its NFO agent (Plex Media Server 1.43.1 or later). |

### If Jellyfin still shows the old title

1. Run *Scan for new and updated files* (German *Nach neuen und aktualisierten Dateien scannen*); namarr's
   [refresh](automation.md#after-a-job) starts the same scan. The file must be newer than what Jellyfin last saved
   (recent versions: by more than a minute).
2. *Search for missing metadata* does not replace a title.
3. *Replace all metadata* helps only if Jellyfin does **not** save NFO files for this library.

> [!WARNING]
> If the library saves NFO files, *Replace all metadata* ignores them and overwrites them, hand-written ones too. There,
> give the file a newer modification time and run the ordinary scan. namarr leaves info files Jellyfin rewrote alone.

- Jellyfin 10.11 takes the episode number from the file but the season from the folder; newer versions take both.
- Pictures, and plots the source lacks, still come from TMDB by number and may be another episode's.
- A deleted info file changes nothing until the episode's metadata is fetched anew.

These statements come from
[Jellyfin's source code](https://github.com/jellyfin/jellyfin/tree/master/MediaBrowser.XbmcMetadata); those about Emby
and Plex from community reports.

## Music

Albums come from **MusicBrainz**: no key, and no TMDB or TheTVDB key either. namarr sends it at most one request per
second, with its version and repository URL as User-Agent.

Covers come from the **Cover Art Archive** (`coverartarchive.org`, pictures from `archive.org`), only when you ask (see
[Covers](workbench.md#covers)). It needs no key and gets the release ID and User-Agent only.

A **folder of tracks is one unit**, matched as a whole onto one release; disc folders (`CD 1`, `Disc 2`) belong to it. A
track without an album folder is a release of its own. namarr compares:

- the **tags** (album, artist, album artist, track and disc numbers),
- the **names** of folder and files (`Artist - Album (Year)/01 - Title.flac`),
- the **number of tracks** and discs,
- the **track lengths** (needs ffprobe), the strongest signal without tags: they may differ by 1.5 s plus 0.1 %,
- the **sound**, if you set up [AcoustID](#acoustid).

An ID in the folder name skips the search, as for video: `The Wall (1979) [mbid-9d14c055-…]` (the release ID from the
MusicBrainz URL).

### When an album waits for you

- **Two editions fit equally well** (original, remaster, deluxe, country). Only the five best candidates are compared, so
  among many editions with identical tracks the right one can be missed.
- **No tags:** names and lengths are enough. Without ffprobe, names alone reach at most 85 %, so the album waits.
- **No tags and no usable names** (`Track 01.mp3`): inbox, unless [AcoustID](#acoustid) knows it.
- **A single file:** an exact title counts more than length, and an artist repeated before the title tag
  (`Lil Wayne - A Milli`) is ignored; a match found only that way or by file name waits.
- **A folder of single tracks** (no album tags or track numbers, no fitting release, up to 30 files): each file is looked
  up by title and waits. A release you pick for one is not remembered.

<details>
<summary>Compilations, multiple discs, hidden tracks</summary>

- **Compilations** (*Various Artists*): the folder uses the album artist, every track keeps its own `{artist}`.
- **Multi-disc albums:** the disc number decides the position; see [Formats](workbench.md#music).
- **Hidden and bonus tracks** that fit no track stay with the album, with lower confidence and a note.

</details>

### AcoustID

[AcoustID](https://acoustid.org) recognises recordings by their sound, e.g. `Track 05.mp3` without tags. It is off until
you enter two keys under *Settings → Metadata* (*Test access* checks them):

- the **application key**, from [registering an application](https://acoustid.org/new-application) (any name),
- your **user key**, from [your API key page](https://acoustid.org/api-key)
  ([required for lookups](https://acoustid.org/webservice#api_keys)).

> [!IMPORTANT]
> The service is **free for non-commercial use only**; otherwise see [acoustid.biz](https://acoustid.biz).

**What is sent** to `api.acoustid.org`: a fingerprint of the first two minutes, the length, your two keys and namarr's
User-Agent; never the file, its name or tags. The recordings it names are looked up at MusicBrainz.

The fingerprint is made on your server by `fpcalc` ([Chromaprint](https://acoustid.org/chromaprint)). The Docker image
has it; otherwise install it (Debian, Ubuntu: `libchromaprint-tools`). Without it nothing is asked, and the settings say
so.

**When it is asked:** only for files that would otherwise wait.

- A **single file** whose match would not run by itself.
- A **whole album** only when nothing was found, by its first three files; the release must hold most of them.
- At most 100 files per job. None inside an archive.

It never lowers a match. A match found only by sound **waits for you** (*Recognised only by its sound*), whatever your
threshold. If AcoustID rejects a key, keeps asking for a pause or cannot be reached, the job goes on without it and the
affected files say why.
