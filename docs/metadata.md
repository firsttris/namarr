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
**workbench** can switch it per job. The download client hook uses the source of the watch folder
it names.

## Releases in another language

The language set for titles decides how files are named. A release in another language
(`Der.Teufel.traegt.Prada.2006.German.1080p…`) is recognised by its title in that language as well, and
still gets the name in yours: `The Devil Wears Prada (2006)`.

## Titles with the same name

Several entries with the same title are a question for you, unless one of them is clearly the known
one: TMDB counts the votes of a title, and an entry with at least 100 votes and 20 times those of
every namesake is taken ("Silo" with 3000 votes, not the one with none). Two known titles ("The Office")
stay a question, and so does a known show with a brand-new remake when the file name has no year. A known
film one year off the name goes before an unknown one of that year, but waits for your approval.
An entry with fewer than 5 votes always waits too.
Sources without votes ask whenever titles are the same.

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
that looks like a release (year, episode, resolution …). The match says *Title from the folder name*. If
several files would become the same movie or episode this way (extras, an episode in two halves), they
wait for review.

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
up to two more requests, only when no result is called like the file.

## Split episodes

An episode in several files gets one `part` per file, which the built-in formats append (`- pt1`,
`- pt2` for Plex). A letter behind the number is always a part (`S08E20a`). `Teil 2`, `Part 2` or a
bare number before the language (`S01E02.Title.2.GERMAN`) counts only when a job holds several files of
the same episode with different numbers: on its own it is usually just the title of the episode.

## Episode order

The workbench offers **aired**, **DVD** and **absolute** order. TMDB maps DVD and absolute order
through its episode groups, TheTVDB through its season types. TVmaze and AniDB have only one order.

## Music

Albums come from **MusicBrainz**. It needs no key, allows one request per second (namarr keeps to
that, retries when the service is busy and caches the answers) and identifies itself with a
User-Agent of its own (namarr's version and the repository URL). A music job asks only MusicBrainz:
no TMDB or TheTVDB key is needed.

A **folder of tracks is one unit**, like a season pack: it is matched as a whole, so all tracks end
up on the same release. Disc folders (`CD 1`, `Disc 2`) belong to the album folder above them. A
track without an album folder is a release with one track.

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

- **Compilations** (*Various Artists*): the folder uses the album artist of the release, every
  track keeps its own `{artist}`.
- **Multi-disc albums**: the disc number decides the position; the formats put discs into folders or
  into the file name, as the media server expects (see [Formats](workbench.md#music)).
- **Hidden tracks** and bonus tracks: an extra file that fits no track of the release (or is merged
  into the last one in the other edition) stays with the album, with lower confidence and a note.
- **No tags**: names and lengths are enough. Without ffprobe there are no lengths: names alone never
  reach the automatic threshold (confidence at most 85 %), so the album waits for approval.
- **No tags and no usable names** (`Track 01.mp3`): the file lands in the inbox.

An ID in the folder name skips the search and counts at full confidence, as for video:
`The Wall (1979) [mbid-9d14c055-…]`. It is the release ID (the UUID from the MusicBrainz URL).
