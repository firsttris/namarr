# Library

The page **Library** shows what is already there and what is wrong with it. Looking at it moves nothing.

The library page shows films, series, film series and albums. Its other pages (**Upcoming**, **Could be better**,
**Storage**, **Clean up**, **Trash**) are in the menu below **Library** while you are there; on a phone they are in the
menu **More**.

## Refresh the library

The **refresh** button next to the heading (two arrows in a circle) opens the state of the library: **Refresh all** reads
every library folder again (type *Movies*, *Series* or *Music* under **Settings → Folders**) and recognizes each video in
it, like the preview in the workbench. It moves nothing. Music folders are read as described under [Music](#music). While
it runs, the button shows how far it is, the panel also the folder, **Cancel** stops it, and the page stays usable;
several folders are read one after the other.

**As of** says from when the list is, also in the tooltip of the button. With several folders that is the oldest of them,
so that it never promises too much. Below, per folder: its path and time, what its last check found (also one that ran on
its own), **Refresh** for this folder alone, and the files that were not recognized for sure, which the link shows on the
rename page. There you also choose **Refresh on its own** (off until you do; the same setting as under **Settings →
Folders**) and get to the folder settings.

Afterwards a line says how many files are new and how many are gone, how many were not recognized for sure, and whether
a folder could not be read, is empty although it had files, a source did not answer for a series or did not give the
details a name needs. *Everything is up to date* is only said when nothing of that is the case. The same stays in the panel until
the next check of the folder.

What a refresh finds is on the library page:

- **Wrong name:** files that your format would name differently. **Fix all in “Rename”** opens the files of a folder
  there, with the preview, the actions and undo.
- **Incomplete:** series with missing episodes, compared with the episode list of the source. Specials and episodes that
  have not aired do not count. The page of a title says which ones.
- **Duplicates:** the same movie or episode in several files. The parts of a movie (CD1, CD2) and different editions are
  no duplicates. namarr deletes none of them on its own.

Files without a sure match are not listed there.

## Search, filter and sort

One row above the list holds the kinds, the search, **Filter**, the sorting and the view.

- **Search** finds a title by its name; with **Film series** chosen also a series by any film in it, owned or missing.
- **All** (films and series), **Films**, **Series**, **Film series**. The chosen one shows how many there are; for film
  series that is all you have not ignored.
- **Filter** opens a panel: **Show** (**Everything**, **Incomplete**, **Duplicates**, **Wrong name**, **Ignored**; for
  film series **Everything**, **Incomplete**, **Complete**, **Ignored**), genre, year, condition of the files and format.
  Condition and format are not there for film series. A year takes one click; a second year makes it a period. Film
  series match if any of their films is from then, and have the genres of the films you own. Every choice applies at
  once; the number next to each choice of **Show** counts within the other filters.
- Sorting is apart from the filters: A–Z, newest year, recently added, best rated, problems first; for film series A–Z,
  almost complete, newest film. On a narrow screen it is in the panel.
- What is filtered for stands below the row, each removable, and the button shows how many. **Reset** in the panel
  removes them all and leaves kind, sorting and view alone. Film series start with **Incomplete**: remove it to see all.
  All of it is in the address, so it is still there after a look at a title. The view (posters, cards, list) is kept in
  the browser.

Genres come from the source of each title and are filled in the background, one title after the other; until a title
was asked for, the genre filter does not find it. AniDB names none. **Recently added** goes by when namarr
took a title in. For what was there before (before this version, or at the first check of a folder) the date of the
oldest file stands for it.
**Best rated** needs the [IMDb ratings](#imdb-ratings); films and series without one come last.

**A–Z** leaves out a leading article: *Der, Die, Das* and *The* when titles are German, *The, A, An* when they are
English, *The* in other languages. Its limits: no other languages' articles, and an English *Die …* is only kept under D
if namarr knows the word after it (*Die Hard, Die Hart, Die Another Day, Die My Love, Die Trying, Die Young*).

## The three views

**Posters**, **Cards** and **List** show the same titles. Behind the top of the page lie the colours of the title under
the mouse or keyboard focus, else of the first one.

- **Posters:** under each the title, the year (series: the episodes there; albums: artist and format) and the IMDb
  rating. On the picture stand what is missing and, where it applies, what is damaged, there twice or ignored; a series
  has a bar for its episodes at the bottom edge. A dot beside the title: files named wrongly. Resting the mouse on a
  poster, or keyboard focus, opens a large card with picture, rating, genres, resolution, episodes and plot (albums:
  the first songs); Escape closes it. Touch screens open the title directly.
- **Cards:** the wide picture behind poster, rating, plot and hints; albums list their first three songs.
- **List:** a table with a preview of the row under the mouse or focus beside it (from 1280 px width). **Year** and
  **IMDb** sort by a click.

The rating on posters and in the list is IMDb's; cards name TMDB's where IMDb's is not there. Everything shown is what
namarr has stored: looking through the views asks no source.

## The page of a film or series

At the top the backdrop, the poster, year, age rating, running time or number of seasons, genres, directors or station
and the description (**more** unfolds a long one). Seldom needed actions are under **More**.

**Ratings** stand under the facts, each under the name of whoever gave it: [IMDb](#imdb-ratings),
[Rotten Tomatoes and Metacritic](#rotten-tomatoes-and-metacritic), TMDB (for titles from TheTVDB too, with a TMDB key) and
the rating of another source (TVmaze or AniDB). IMDb, TMDB and the source lead to the title's page there. namarr does not hold the addresses of
Rotten Tomatoes and Metacritic, so those two open their search for the title. A source without a value is left out; an
IMDb or TMDB ID without a rating keeps a plain link in the line of facts. Where IMDb or the critics' ratings are off, or
the OMDb key is missing, a link beside them leads to that place in the settings.

A **film** shows its file as picture, audio, subtitles and size, with what can be done with it at the head of the section;
of several files each has its own block and play buttons, and the best one is marked. Below come the other films of its
series that are out (with Quasarr, **Search** for a missing one), what else is in the folder and the history.

A **series** shows one season at a time, each episode with its picture (a click plays it), quality, languages and size,
and on the right only what is wrong. The arrow unfolds the file. **More** at the head of a season checks its content or
subtitles, finds its intro, removes tracks and ignores it.

## Read one title again

After you added, renamed or deleted files of one series or film outside namarr, **Refresh** under **More** on its page
looks only at the folders of that title and tells what came of it, for example "3 new files, 1 missing". It moves
nothing.

- New files are recognized like in a refresh of the folder. A file that belongs to another title goes there. In a
  folder that several titles share, such as the library folder itself, only files that read like this title or look
  like one of its renamed files are taken.
- A new file that reads like the title's files next to it goes to that title, also if you assigned it by hand.
- A file that is still where it was keeps its entry, also after you assigned the title by hand. A renamed file keeps
  its entry too if its size and what its name says stayed the same, or if nothing can be made of the new name and it
  is the only missing file of that size.
- A file leaves the library only if it is gone while its folder can still be read. If the drive is away, the folder
  cannot be read or is left empty, or the source does not answer about a new file, the files stay. **Refresh** on the library page reads
  the whole folder.
- A file moved into another library folder where the title had no file is only reported as missing; **Refresh** on the library page finds
  it there.
- It does not count as a refresh of the library folder: that one's time stays as it was.

**Reload episode list**, for a series, asks the source for the episodes again and says what changed. AniDB is the
exception: it bans who asks too often, so its answer may be up to a week old.

## Condition of the files

After a refresh and after every rename, namarr looks into the videos in the background, with the `ffprobe` that comes with
the container. It reads each file once and again only when it changed. Under **Filter → Condition** you then find the
titles where at least one file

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

A season of a series also says when files are about twice as long as their episode, or filed as parts though each is as
long as an episode ([doubtful seasons](workbench.md#doubtful-seasons)); **Check the content** next to it shows what
they hold. Such a file does not count
for how long the others should run, is not called the best version of its episode and does not make another file a
spare copy. The running times of the episodes come with the episode list, for a series already in the library from its
next refresh.

The page of a title marks the episodes with a problem. *Needs a look* gathers them from all seasons, together with the
missing and the duplicate ones; unfold an episode to see its files, languages and what is wrong. With [Quasarr](https://github.com/rix1337/Quasarr)
connected, you can look for another version there. It is put next to the old file, which stays until you remove it.
To replace a file instead, use [Could be better](#could-be-better).

### What is in a file

The page of a title shows for each file what `ffprobe` found, for a series once the episode is unfolded:

- **Video:** the exact width and height, the kind of HDR (Dolby Vision, HDR10, HLG), bit depth, frame rate and bit
  rate. Where the file names no bit rate for the video, that of the whole file is shown and marked *total*.
- **Audio:** one entry per track with language, format (Dolby Digital, TrueHD, DTS-HD MA …), channels (2.0, 5.1,
  7.1) and, if the file names it, the bit rate. A track the file marks as commentary, audio description or for the
  hearing impaired says so, and its title is shown where it says more than the rest. Atmos and DTS:X only show as the
  format where ffprobe reports them, which needs a recent ffmpeg. With many tracks, the rest unfolds on request.
- **Subtitles:** the languages in the file and next to it; forced ones are marked.

What the file does not say is left out. Files that were never read come first. Those read before namarr kept these
details are read once more in the background. If ffprobe gives no answer, they stay as they were and are tried again
the next time. Until a file has all of it, **View tracks** reads it on the spot.

## Music

With at least one album in a folder of type *Music*, the library has a fifth choice next to *All, Films, Series,
Film series*: **Music**. *All* stays films and series; with no film or series at all the page starts with *Music*.
Albums appear after the first **Refresh**; a folder that is both a film or series folder and a music folder is read for
both.

**Reading.** namarr reads the tags only (FLAC and MP3 from the start of the file, M4A and Ogg from their headers), and
only of files that are new or changed (size or time). It writes nothing. It does not hold up the refresh of films. Files
in disc folders (`CD 1`) belong to the album above, a folder with several album tags holds several albums, and loose files
without an album tag directly in the music folder are none. A folder that cannot be read, or is suddenly empty (an
unplugged drive), drops nothing. After a run or an undo only the folders of the touched files are read again.

**Matching.** Albums are matched against MusicBrainz by the release ID in the tags or the folder name (`[mbid-…]`), else
like on the rename page. This runs in the background, one request per second, and is cached; without a network the
albums are listed with what their tags say and looked up at a later refresh. Only a **sure** match says which songs are
missing: a match by ID, or a confident one with the track lengths (ffprobe). Otherwise the tile says *9 songs*, not
*9/12*.

**The list** searches album, artist and song, filters by year, format and *Condition* (*Without cover*,
*Incomplete tags*, *Damaged*), and by *Everything, Incomplete, Duplicates, Wrong name, Ignored*. Sorting: A–Z, artist,
newest year, recently added, problems first. Each tile has one note: songs missing, songs there twice (also the same
album in two folders), wrong name, no cover, tags missing.

- **No cover:** no `cover`, `folder` or `front` picture in the album folder and no picture inside a music file.
- **Tags missing:** album, artist, title or track number is empty. A spelling that differs from MusicBrainz is not
  missing. Formats whose tags namarr does not read (WAV, AAC) are not judged.
- **Damaged:** the start of the file cannot be read as what it is. Damage further into the audio is not noticed.
- A cover is shown as it is, in full size. Pictures embedded in M4A or Ogg files count as a cover, but only those of
  FLAC and MP3 files are shown.

With *Without cover*, *Incomplete tags* or *Wrong name* chosen, a button opens the shown albums on the rename page as a
music job with the matching box ticked. **Nothing is written from the library**: preview and undo are on the rename page.

**Album page:** cover, artist, how many songs, format and size, the folders, and every song with its length, file and
state (*Fine*, *2 files*, *Wrong name*, *Tags missing*, *Missing*). **Fix names, tags and cover** opens the rename page
when there is something to fix, **Wrong album** picks another release (it stays chosen), **Ignore** takes the album out
of the counts. Albums take no part in *Could be better*, *Storage*, *Clean up* and ratings.

## Could be better

One table of what is below what you want, from the same readings as above. **Films** and **Series** switch between the
two, and the sentence next to it is your wish: at least a resolution (1080p unless you change it) with audio in a
language (that of your titles at first). Series are listed by season, "Season 3, 8 episodes" or "Season 4, 2 of 8
episodes"; **Show episodes** unfolds them, each with its own search.

A row says what is wrong with it, the worst first:

- **Broken or too short:** damaged, cut off or too short, also what the [file check](#silent-damage) found damaged or
  unreadable.
- **Filmed in a cinema:** the file name says CAM, TS or TELESYNC (and the like), now or before namarr renamed it. The
  words of the title and the episode title do not count, nor the ending `.ts`.
- **No audio** in your language.
- **Below** your resolution.
- **Heavily compressed:** the picture has less than a quarter of the video bit rate usual for its resolution and codec.
  Usual is what the storage page estimates a "balanced" H.265 with (2160p 17, 1080p 6, 720p 3, 576p 1.8, 480p 1.5
  Mbit/s), times 1.6 for H.264, 1.1 for VP9 and 0.85 for AV1. At 1080p that is below 2.4 Mbit/s for H.264, 1.5 for
  H.265 and 1.3 for AV1. The limit is set low on purpose, so that efficient files and calm pictures are not listed by
  the dozen. Where the bit rate, the resolution or the codec is not known (also the older codecs), nothing is said.

A film or episode is listed only when every file you have of it has the problem. Titles and seasons you ignore in the
library are not listed. The list works without Quasarr.

The table is sorted by quality, worst first: resolution, then source, then picture bit rate, then size. A click on a
column head sorts by it, a second click turns it round; the line above the table says the order in words. Filtering is
apart from that: by reason and by title. **Size** is that of the affected files. **IMDb** shows a rating only where the
[IMDb ratings](#imdb-ratings) are turned on.

**Leave it** hides a film or a season for good; the line that appears takes that back, and later the link **left as
they are** lists them, also those that have nothing wrong any more, with **Back into the list**. A title that left the
library altogether is not listed there, and is left as it is again if it comes back.

With [Quasarr](https://github.com/rix1337/Quasarr) connected, **Find better** searches one film or episode, or the
season pack of a season, only when you click. A title without an IMDb ID cannot be searched. Each release starts with a
verdict: better (and what), better but very large (20 GB and more, and four times what is there), not better, unclear,
or careful (filmed in a cinema, or another title, season or episode). A name that says 3D, MD or LD sound or screener
is never called better, only uncertain. The best comes first, and only the best one that
is really better has the filled button. **Comparison** puts each next to what you have: resolution, audio, source,
codec and size, each better, worse, the same or unknown. That is what the name says, nothing is checked yet. Nothing is
downloaded until you click **Download**.

A download asked for here never runs by itself, also not when the download client's hook or a watch folder reports it
(also through a symbolic link), or when the title has left the library meanwhile. It stays on the page until you decide:
while it loads (above the table and in its row), when it failed or Quasarr no longer knows it, and once it is here. Then
namarr reads both files with `ffprobe` and shows them side by side, **Now** and **New**:

- **Really better:** more resolution, HDR or channels, the missing language, or a whole file for a damaged one, and
  nothing lost or open. Only these are ticked for you.
- **Not clear / cannot be judged:** better in one way and worse in another; a much lower video bit rate, fewer channels
  or a weaker audio format, a lesser source; a much longer running time; shorter than the other episodes but as long as
  the old one; the language you look for is missing in both;
  the old file cannot be read; a track that names no language; or only the name claims a better source or codec.
- A commentary or audio description is no dub: it does not stand for a language, and losing one is named. A name that
  says 3D, MD or LD sound (or line or mic dubbed) or a screener is a loss too. A new file without a running time, an
  unnamed track on the old side, a sound format or channel count that cannot be compared, a release that names another
  cut and one CD of a film in two leave it open.
- **Not better:** nothing gained, or the new file is damaged or far too short. The old file stays, the new one is not
  deleted.

The bit rate compared is that of the picture. Where a file only names its total, the known rates of the sound come off
it; where they are not known either, the bit rate is not compared.

Everything that would be lost or stays open is named. **Replace** acts without a second question only where exactly one
file is replaced and every fact is known on both sides and proven equal or better. Anything unknown asks first and says
why. The server decides this again from the files at the moment of replacing. What is compared:

- **Picture:** resolution, bit rate for its codec, HDR with HDR10+ and the Dolby Vision profile, colour depth, frames
  per second, shape, and no half pictures (interlaced) where there were none.
- **Running time:** within a minute, or exactly the PAL speed-up at the frame rates both files name; for a damaged old
  file against what the metadata says.
- **Sound:** every track with a counterpart of the same language and role (commentary and audio description also where
  only the track's title says it), with its channels, format, Atmos or DTS:X, sample rate and, for lossy sound, about
  as much data.
- **Subtitles:** one for one, told apart as full, forced, for the hard of hearing and commentary; captions in the
  picture; chapters; and attached fonts where the old file has ASS or SSA subtitles.
- **The rest:** the cut (also one namarr knows from the name a file had before), 3D, all parts, title and episode, the
  source the old one is known to come from, no warning in the name, nothing the name says that the file does not hold,
  and no word behind the title that namarr does not know (it is named; the release group does not count).

Where a file names no bit rate for its picture, or one that does not fit its size and running time, namarr works with
what is certain: the picture takes at most the whole file and at least what is left after the most its sound and
subtitles can take; the least of the new one has to beat the most of the old one. Attached files are taken off where their size is named; with a cover picture or another stream of unknown size, or an old file that is cut off, nothing is certain and it asks. A season pack
keeps a tick per episode. **Replace** then runs a
normal rename: the new file takes the old one's folder and name (with its own ending), the old one stays as a
file in the [trash](#trash), and **History** can undo it. The old name stays as it is, so a label like
`[720p]` in it is pointed out. Your consent holds for exactly these two files: if either changed, if you undo it, or
choose another match or target on the rename page, it is gone and nothing is replaced. **Keep the old ones** ends the
comparison; **Stop showing** puts away a download that is still loading or failed. Either way the files stay in the
download folder, which the page names, and nothing of them ever runs by itself; that stays so when you remove such a
download from the **Downloads** view of the [inbox](automation.md#inbox).

After replacing, a note says that the old file is in the [trash](#trash)
and offers **Undo**, the same as in the history, and **Delete for good**. The latter asks first, is final and deletes
only the old files of this replacement; one whose new file is gone stays, as it may be the last copy. The note stays
for this tab of the browser; the backups and **History** offer both later.

A film or season you have deleted under [Clean up](#clean-up) is not listed and nothing new is loaded for it. A download
that was already on its way says that you deleted the old one.

Watch folders and the hook see these files too. They leave alone what is still loading or waits to be compared. A
download that failed and is reported afterwards joins the comparison. Anything else at the same place or with the same
name (the release loaded a second time, another film in its folder, a download you put away) is listed in the workbench
and waits for your approval, with a line in the log. Once everything of a wish is replaced, it holds nothing back.

Not replaced: files still packed in an archive, symbolic links, a double episode and a single one by each other (said
as such), and a
title with several files or parts where it cannot be told which one is meant. These stay a job in the workbench. A
season pack replaces episode by episode and can bring episodes you did not have. Subtitle files you put next to a video
stay, also when the new one brings its own; those namarr downloaded for the old file go into the trash with it.

## Check the content

A file with the wrong name is never questioned: its name is clear, only wrong. **Check the content** (under **More**) on the page of a film or
series, or on one season, leaves the name aside and asks what else speaks of each file:

| Trace | What it is worth |
|---|---|
| namarr's history | The names this very file had before. Enough on its own when namarr turned a clear name into another one, unless you chose it yourself. |
| [OpenSubtitles](metadata.md#nfo-inner-title-and-fingerprint) | A checksum others have filed under a film or episode. On its own a suggestion that you tick yourself. |
| Title inside the file | Often the original release name. One that only repeats the present name does not count. On its own only a hint. |
| Running time | Proves nothing; it only keeps namarr from saying "fits" or from suggesting something of another length. |

A file **fits**, is **probably something else**, or it **cannot be told**. It never says "fits" when nothing spoke of the
file, or only the name this one was made from, and two traces of which one was made from the other count as one. When
OpenSubtitles is not set up, refuses or has reached its limit, the page says so; that is no verdict on a file.

What only works together is one group with one tick box and one sentence ("E02 and E03 are swapped"), and one line per
file; **Why?** shows the traces and the file name. A group is ticked in advance only when every file of it has two
independent kinds of trace or a clear history. A group that cannot be renamed says which file is in the way.

A season is judged as a whole. When at least two files with evidence of their own are off by the same number of
episodes, the files without evidence between and after them get a suggestion marked **derived**. It goes into another
season only when a file with evidence is there or goes there. Before the first such file, between two different shifts
and past the last episode it stays "cannot be told". Nothing is suggested onto an episode whose file stays, and no two
files get the same one. A file named as two episodes is never suggested as one of them while its running time is not
known. A film found among the files of a series goes to the film folder of the settings. Other orders (DVD, absolute)
of a title are not tried out.

The check changes nothing. The ticked groups go to the preview on the rename page, where you run it like any rename:
swapped and shifted names are done in one go, one file of a circle waiting under a `namarr-swap-…` name for a
moment. A circle is done completely or not at all: cancelling waits for its end, and when a file cannot be moved the
others go back. After a restart, or once a drive that went away is there again, namarr puts a waiting file back; if its
old name is taken by then, it gets a free one with the same ending, and the message says where a file lies. Until a
circle is in order, running the job again leaves its files alone. Undo takes back all of a circle or nothing.

Every rename of a check is noted before it happens and closed afterwards. After a crash, or once a drive is back, namarr
looks where the file is and puts history, job and library in order, in a circle as in a shift. Where the file is at
neither place, nothing is guessed: the job says so and looks again later. A file that is another one by now than the one
checked is not renamed.

It runs only when you ask, in the background, one check at a time, and its result stays until the next check or a
restart. OpenSubtitles is asked only when you turn on *Look up videos at OpenSubtitles* under *Settings →
Subtitles*, at most for 100 files per check, one a second; only the checksum of each file is sent.

## Silent damage

A disk can change a file without anybody writing to it (bit rot). The size and the date stay, and nothing notices until
the film stutters. namarr can watch for that: it remembers a SHA-256 checksum of every video in the library, reads a part
of the library again at night and compares. **Settings → File check** turns it on; it is off by default.

- **Time window and round:** 01:00 to 06:00 and 90 days by default. The window is in the time zone of the server, which
  the settings show (in Docker it is UTC unless `TZ` is set). namarr spreads the reading evenly over the round and says
  how much that is per night. It does not know the speed of your disks before the first night; then, or with a speed
  limit, it says when the window is too short and a round takes longer. A missed night is not made up.
- **Order:** the file that was tried longest ago comes first. One that was begun goes before all others until it is
  finished, even when a night would not begin a new one; if it changes meanwhile, what was read is thrown away and it
  waits for its turn. A library folder that is not there is left out, and its files do not count as read. After three
  read errors in a row, a folder is left alone for that night.
- **Kind to the disks:** one file at a time from start to end, at most as fast as you allow. It waits while namarr
  renames, copies, unpacks or removes tracks, while the preview converts a video or a sample runs, and while one plays in namarr. It does not
  notice other programs playing from the same disk. A large file may take more than one window: it goes on where it
  stopped, also after a restart.
- **The first checksum proves nothing** about what happened before it. It is what later readings are compared with.

What a later reading can say:

| Found | Meaning | What namarr does |
| --- | --- | --- |
| Same content | Confirmed | Notes the date |
| Other content, same size and date, twice | **Probably damaged**: it changed although nobody changed it | Reports it |
| Other content once, the old one again on the second reading | **Unstable reading:** cable, memory or drive | Reports it, not as damage |
| Other size or date | Somebody changed it | Takes the new content as baseline, no alarm |
| The disk answers with a read error, again after a pause | **Not readable:** a defect of the disk | Reports it |
| Drive or folder missing, or the file changes while it is read | Unknown | Nothing, it is read again later |

Nothing is ever repaired, moved or deleted. Damaged files show under **damaged or too short** on the library page and on the
page of the title; a damaged copy of a duplicate is never the one that is kept. One notification per night goes to your
[notification targets](automation.md#after-a-job); what could not be sent is sent the next night. For a damaged file you
can:

- look for another version (with Quasarr),
- copy it back from your own backup, then press **Check again** (or wait for the night): matching the old checksum, it is
  fine again,
- or confirm **It is all right**, which takes the current content as baseline.

**Check for damage** under **More** on the page of a title reads its files right away, also with the nightly check turned off.

The checksum goes with a file through renaming, moving, undo and the trash of namarr. After removing tracks there is a
new one. A copy, and a file moved to another drive, count as not read until the check has read them there. A file
renamed outside namarr starts over. The checksum of a file that is gone from the library and the disk is dropped after
three months; not while its drive looks to be away. Music and subtitle files are not checked. The value is computed in
segments of 256 MiB, so it is not the one `sha256sum` prints. Reading again is only worth something if it comes from the
disk, so namarr drops the file from the page cache first (Linux with glibc: Docker image and AppImage); a network share
may still answer from the cache of the other machine.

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

If the converted preview does not play, **Play the original** shows the file as it is, possibly without sound. The
converted preview was only tried in Chromium; Safari and iOS may refuse it, because it cannot be read in parts.

## Make a video smaller

**Make smaller** on a file of a film or episode (page of its title; from *Worth it most* on the storage page, open the
title) converts it. Nothing is ever converted that you did not start.

| Choice | Options (the first is preselected) |
|---|---|
| Format | **H.265** plays almost everywhere · **AV1** is smaller still and needs newer devices |
| Quality | **Balanced** · **Like the original** (usually hardly a difference, saves less) · **Small** (visibly smoother) |

Quality is a constant quality (CRF) of `libx265` (preset medium) or `libsvtav1` (preset 6), not a fixed size: a calm
picture gets smaller by itself than a grainy one. 10-bit video stays 10 bit, HDR10 and HLG stay HDR; resolution and
frame rate are kept; colour resolution of 4:2:2 or 4:4:4 becomes 4:2:0, and the page says so.

### What the dialog says at once

The size now, **about** what it becomes, what that saves and how long it takes, for the chosen format and quality; each
quality shows its own size.

- **Size:** running time × the usual video bit rate for the resolution, plus the sound tracks; the same figure as on the
  storage page. It is a guess from the outside: a grainy film can come out several times as large, a calm or small
  picture much smaller. It is never more than the file has now.
- **Time:** frames and resolution of the file over the speed of this machine. namarr keeps what it really measured, from
  samples and finished conversions, per format, quality and resolution. Before there is anything, it encodes two seconds
  of a generated picture per format, once, with low priority and only while nothing plays and nothing is converted. Until
  then the dialog says that it is still measuring. 10-bit and grainy films take longer than that first figure says.

### Look at the picture first

Optional. namarr converts a few short scenes and only reads your file; what it measures replaces the guess for that
choice, and the dialog says which of the two it shows. You can try several combinations one after the other.

- **Scenes:** up to five of five seconds, spread between 8 % and 88 % of the running time (not the opening or the end
  credits), the same every time for the same file. A short video has fewer.
- **Compare:** the same frame before and after, with a slider (or drag on the picture) or a switch, and zoom up to 4×
  (arrow keys or drag to move). Still pictures, because browsers do not play every format. HDR pictures are converted for ordinary screens,
  both in the same way; where ffmpeg cannot do that they look washed out, and the page says so.
- **On the TV:** **Download this scene** gives the converted scene as MKV with the sound of the original.
- **Size:** the picture of the scenes against the same scenes of your file, applied to the whole picture; sound,
  subtitles and other tracks are added as they are. It is a range, from five short pieces: treat it as a rough figure.
  Where the scenes differ too much, the page says that it cannot be
  estimated. *Worth it* means at least 30 % smaller; *rather not* 10 to 30 %; below that it is not worth it.
- **Time:** how long the scenes took, for the whole running time, on this machine with low priority. A range too.

One sample runs at a time. You can cancel it, or close the window: it goes on (at most two hours) and its result waits.
Everything is written to `samples` in the config folder (at most 2 GB, three videos), in folders of its own (other files
there are left alone), and removed on **Delete sample**, on cancel or error, six hours after you last looked at it, and
when namarr stops or starts. namarr checks the free space before a sample starts and never writes into the last 200 MB.
Trying a combination again keeps the result before until the new one is there.

### While it runs, and after

One file at a time, with low priority; files you start meanwhile wait their turn. The file on the page of the title shows
its progress and about how long is left, with **Pause** (ffmpeg stops where it is, and the queue with it) and
**Cancel**. You can close the page. After a restart the queue goes on; the file that was being converted starts again
from the beginning.

When it is done the file shows the size before and after, with **Play the new file**, **Undo**, **Delete the original**
and **Hide**.

The new file is written next to the old one, under a hidden name that no scan and no media server takes for a video.
All sound tracks, subtitles, chapters, attachments and covers, their languages and default and forced marks, HDR10 and
HLG data, resolution and frame rate are kept; sound that MKV cannot hold as it is (Blu-ray and DVD PCM) becomes FLAC
without loss, and MP4 subtitles become SRT. Data tracks, such as the timecode or the telemetry of a camera, are not kept. Before it takes the place of the old file, namarr checks that all of this is
there, that the running time and the number of pictures and packets are the same, and that the new file can be read to
its end, every picture decoded once (sound and subtitles are copied and counted). **If it did not get at least 10 % smaller, the original stays** and the page of the title says so; namarr stops as soon as
the new file is too large.

The original is in the [trash](#trash), and the history can undo the
conversion. **The space is only free once it is deleted there.** A file that another name still holds (a hard link, a
download that is still seeding) frees nothing, and the dialog says so.

A file that is not MKV (MP4, TS, AVI …) becomes MKV with the same name otherwise; undo brings the old one back. The
rest of the name stays as it is, even if it names the old codec (`x264`).

**Not converted, with the reason:** Dolby Vision and HDR10+ (their picture data would be lost), interlaced video (DVD,
TV recordings, also where only the storage is interlaced), damaged or incomplete files, files without a running time or
resolution, symbolic links, several video tracks, closed captions inside the picture when AV1 is chosen (H.265 keeps them), a picture marked as rotated, chapters in an order of their own, and
MKV tracks with a more precise language than ffmpeg can write (`pt-BR` next to `por`). A file that changed, moved or
disappeared since you started it is left out and the queue goes on. One whose drive is not there waits for it. namarr checks the
free space before each file and while it runs, and never writes into the last 200 MB.

H.265 cannot take a picture of an odd width or height. It needs `ffmpeg` and `ffprobe`, with `libx265` and `libsvtav1`
(the image and the AppImage bring them; AV1 is greyed out if the encoder is missing).

## In an external player

**External player** (on the page of a title, and in the preview) hands a video to VLC, mpv or another player. The player
gets the unchanged file over HTTP from namarr: no share to set up, nothing is converted.

| Where | What opens it |
|---|---|
| Android | **Choose a player** offers the installed video players; **Open in VLC** starts [VLC](https://www.videolan.org/vlc/) directly. When nothing takes it, the browser goes to VLC in the Play Store. |
| iPhone, iPad | **Open in VLC** (VLC for iOS has to be installed). |
| Computer | **Download playlist** gives a small `.m3u` file; open it with VLC or mpv. |
| Desktop app (AppImage) | **Open on this computer** starts the program your system has for videos (`xdg-open`). |

**Copy link** works everywhere, for example for *Open network stream* in a player. A program of your own can list
the library and ask for such links through the [library API](installation.md#library-api), which also notes how far
it got and fetches a missing subtitle.

**The link** needs no sign-in, because a player cannot sign in: whoever has it can watch this one file, and nothing
else. It works for 12 hours from its last use, 24 hours at most. It ends earlier when you sign out of the browser that
made it (or remove the token that asked through the API), change the password, restart namarr, or when the file is renamed, replaced or removed; signing out and a new
password also break off what a player is just receiving. On a network drive that numbers its files anew after a
reconnect, a link can end early; get a new one then. While a player reads, the nightly
[file check](#silent-damage) waits. The file has to lie in
one of your folders (**Settings → Folders**), also where it is a symbolic link. The address is the one your browser uses;
only when that is `localhost`, the public address of the settings is taken instead. Over plain `http` the link and the
film travel unencrypted, as the rest of namarr does.

**Behind a proxy that asks for a sign-in** (Authelia and the like), let the path `/play/` through without it, for
example in Authelia:

```yaml
access_control:
  rules:
    - domain: namarr.example.com
      resources: ['^/play/']
      policy: bypass
```

namarr itself checks the secret in the path. Such a proxy, like any web server in between, may write the path to its
log.

**Subtitle files** next to the video are not handed over here (the [library API](installation.md#library-api) has
them): VLC on the computer refuses them from a playlist, mpv does not
read VLC's options there, and VLC for Android takes only a file on the device. Subtitles inside the video are there as
usual.

Tried with VLC 3.0 and mpv 0.37 on Linux. The buttons for Android, iPhone and iPad follow the players' source code and
were not tried on a device.

## Check subtitles

Subtitle files next to a video often run a few seconds early or late, or drift apart because they were made for another
frame rate. **Check subtitles** on the page of a title (for a film or a season under **More**, or on one episode's file) compares when somebody
speaks with when the lines are shown. It reads SRT, WebVTT and ASS/SSA files that lie next to the video and are named
after it; subtitles inside a video and picture subtitles (PGS, VobSub) are left alone. It needs ffmpeg, which the Docker
image and the AppImage bring along. Looking changes nothing.

**What it compares with.** A text subtitle inside the video is the best reference, in any language, if it fits one clear
shift. Otherwise namarr listens to the sound: the centre channel of surround sound (all channels if the centre is
silent), else the main audio track, never a commentary. It takes how loud the band of the human voice is, and looks for
the shift and frame rate at which lines and speech agree best. It does not recognise words. Signs and drawings in ASS
files, and lines far behind the end of the video, have no say in this; they are moved with the rest.

**What it says** for each file:

| Answer | Meaning |
| --- | --- |
| Fits | Within 0.6 s of the sound, 0.4 s of a subtitle inside the video |
| Runs … early or late | One shift for the whole file; ticked in advance |
| Drifts | Made for another frame rate (23.976, 24, 25 fps); ticked in advance |
| The shift changes at about … | Scenes cut or added: one shift would not do. Nothing is ticked |
| Belongs to another version | Only said against a subtitle inside the video. Nothing is ticked |
| Cannot be told | Too few lines (fewer than 50, e.g. forced subtitles), too little speech, music, or no clear answer |

namarr stands behind "early", "late" and "drifts" only if the best shift clearly beats all others and the parts of the
film, taken one by one, agree. Shifts of more than five minutes are not looked for.

**Before you change anything** compare a few lines with old and new time, move them by hand in steps of 0.1 and 1 s, and
play the video with the new times. **Adjust** rewrites only the times; text, encoding, line ends and styles stay byte for
byte. The old file is in the [trash](#trash), the change is in the history and can be undone, and
undoing the rename or download of the file takes the new times back first. If you have emptied it from the trash in the
meantime, a renamed file goes back with its video and keeps the adjusted times, and a downloaded one is not deleted but
stays. Video files that swapped names are the exception: there nothing is undone. A file that changed since the check is left
alone.

Subtitles that namarr downloads can be checked too: *Check and adjust the times of downloaded subtitles* under *Settings
→ Subtitles*, off unless you turn it on. They are only changed when the answer above is "early", "late" or "drifts".

**Limits.** Listening is less certain than reading. **A scene cut or added in the last minutes of a film can go
unnoticed**: about 1 in 8 when it happens at 95 % of the film, more than 1 in 3 at 98 %. The shift shown is then right for the
film but not for the end, so look at the last lines. The check was tried with 16 real films, none with a modern surround
mix and little with sung material, and with made-up ones (`bun scripts/subsync-fuzz.ts`).

The idea follows [ffsubsync](https://github.com/smacke/ffsubsync) (MIT) and
[alass](https://github.com/kaegi/alass) (GPL-3.0); no code of theirs is used.

## Film series

**Film series**, a kind on the library page, lists the series of films you have at least one film of, with the ones that are
missing. They come from
TMDB, so this needs a TMDB key, also when your movies come from another source. Announced films do not count. *Ignore* hides
a series you do not want to complete.

As posters and cards each series is a box with its films in order, a bar with one part per film and the picture of one
you have. A missing film is grey and, with Quasarr, has **Search** on it.

## Upcoming

**Upcoming** shows the episodes that have not aired yet, as a list or as a calendar. Ignored titles, seasons and episodes
are left out, and so are specials and episodes without a date. The list holds the next 100.

The **calendar** shows a month. Several episodes of a series on one day are one entry (`S02E01–08`); open a day to see
their names. Past days stay, each marked as in the library or missing, so you can see whether last week's episode arrived.
Films appear only when they belong to a [film series](#film-series) whose release dates TMDB has named; that date is often
the cinema release. On a narrow screen the month shows a small poster per day, and the chosen day is listed below it. The
view and the month are part of the address.

## Storage

**Storage** shows what takes the space and where some can be won back. It changes no file.

- **Where the space is:** rings for films and series, their titles and the seasons of the series, next to a list of the
  same level, largest first. Every entry shows its size and what converting it would save: *saves about …*, *fine as it
  is*, or *better left as it is* with the reason (Dolby Vision, HDR10+). A slice or an entry leads into it, the middle
  and the path above lead back, and so does the browser's back button. A film or a season opens its title page. What is
  too small to see is one slice with its number. Where that would be many and a large part of the ring, as with
  thousands of films, they are divided by size instead (*10 GB and more*, *3–5 GB* …), and so are very many small series;
  the seasons of a series never are. A click on such a slice leads to them in the list; from the overview it takes two
  clicks, the first one opens the films or series. The list has all of it, and does everything the chart does, by
  keyboard too.
- Everything below follows the level chosen above, the whole library or one series:
  - **What you can save:** converting large files to H.265 or AV1 (an estimate, for a balanced picture), audio tracks that are not needed (with the
    files), and the smaller copies of duplicates. No byte is counted twice. The switch **Convert to H.265 | AV1** at the top
    changes every estimate on the page. You convert on the page of a title with
    [Make smaller](#make-a-video-smaller).
  - **By format** and **by resolution:** a format leads to the titles that have files in it, ignored ones included. The
    overview can filter by format too, and a series then lists its episodes in that format.
  - **Worth it most:** sorted by the estimated saving, with resolution, format, bit rate and the size now and
    afterwards. For the whole library, films and seasons have a list each, so that whole seasons do not push the films
    out. Under it stands what is not in the list and why: Dolby Vision and HDR10+ with the titles, files not looked into
    yet, damaged ones and so on.

The estimate compares the bit rate of a file (size by running time) with what H.265 usually needs for its resolution:
about 17 Mbit/s for 2160p, 6 for 1080p, 3 for 720p, 1.8 for 576p and 1.5 for 480p, plus the sound tracks, which would
stay as they are. For AV1 the picture is taken to need about 85 % of that. A file is listed when at least 30 % and 500 MB would be saved. Not listed: AV1, Dolby Vision, HDR10+
(told by the name only), DivX, XviD and VVC, damaged or too short files, extras of movies, files without a running time
or resolution (or with one that cannot be right), and the spare copies of duplicates. A copy is spare only if the files
that stay hold all of it: damaged or too short ones go first, then the smaller ones. Files that were not looked into yet are missing from the estimate. Real sizes depend
on the picture: grain needs more space, calm cartoons less.

## Theme songs

namarr finds the theme songs media servers keep next to a title and hands them to a player
([library API](installation.md#library-api)):

- `theme.mp3` (Plex, Jellyfin, Emby, Kodi), also `theme.` `m4a`, `ogg`, `oga`, `opus`, `flac`, `aac` or `wav`,
- else the files in a `theme-music` folder ([Jellyfin](https://jellyfin.org/docs/general/server/media/movies/)), the
  first by name,

in the folder of the film, or of the series above its season folders. A film's only counts when the folder is that
film's alone: not the library folder, and with no other video in it (trailers and other extras aside). That of a series
not when the folder holds another series too. A link that leads out of the library folders is ignored. The theme song
[moves with its title](workbench.md#what-comes-along-what-is-skipped).

### Fetching missing ones

Off until you turn on *Fetch missing theme songs* (**Settings → Metadata**). Which video is a title's theme song is
looked up by its TMDB ID in [ThemerrDB](metadata.md#theme-songs), never guessed by name. yt-dlp fetches the sound of
that YouTube video and namarr writes it as `theme.mp3` (MP3, a few MB) next to the film, or into the series folder.
**The videos belong to their owners, and YouTube's terms do not simply allow downloading: turn it on only if you may.**

- Only titles with a TMDB ID and a folder of their own that has no theme song. None is ever replaced.
- One after the other, a minute apart, at most 40 a day; new titles come in by themselves.
- When YouTube refuses (too many requests, "confirm you're not a bot"), nothing is asked for 12 hours; after three
  failures in a row for 6 hours.
- A title ThemerrDB has nothing for is asked about again after 60 days, one whose video is gone after 90, one that
  failed after 7.
- Videos longer than 15 minutes or larger than 30 MB are left out.
- Each one is in the [history](workbench.md#history) and can be undone; it is not fetched again. Deleting the
  file does not bring it back either.

The settings show how many titles have a theme song, how many do not and how many failed, and say what is missing:

- **Docker**: the image brings yt-dlp and QuickJS. A new yt-dlp comes with a new namarr image; to use a newer one
  before that, mount it and point `NAMARR_YTDLP` at it.
- **AppImage and your own build**: install [yt-dlp](https://github.com/yt-dlp/yt-dlp/wiki/Installation) (2025.11.12 or
  newer) and a JavaScript runtime it knows, QuickJS (`qjs`) or Deno. Keep yt-dlp current: YouTube changes often.
  With yt-dlp from pip, install `yt-dlp[default]`, which brings the scripts for YouTube.

## Clean up

**Clean up** (tab of the library) lists your films or your series in one table, so that you find what can go or be made
smaller without looking at all of them. It never ticks anything, and nothing is deleted except through the preview below.
**Films** and **Series** above the table switch between the two; what follows is about films, [Series](#series-and-seasons)
differ as said there.

### The table

Each film shows its poster, title, genre, running time and, where it belongs to a series of films, which part it is
(*Part 2 of 3*, counted among the films of the series that are out; needs TMDB details), its IMDb rating, its Metacritic
rating, the quality and video format of its best file, and its size, with a bar against your largest film. In amber under
the title:

| Hint | When it holds |
|---|---|
| Weak for *genre* | Its IMDb rating is among the worst tenth of your films of that genre (from 20 rated films of the genre), and below 6.5. |
| Duplicate: *n* versions | The same film in several files of the same edition. The parts of a film (CD1, CD2) are one version, also when they differ in quality or format. |
| Only *language* | No audio track and no subtitle (forced ones aside) in a language you understand, and every track names its language. |
| Incomplete | A split film of which a part is missing. It stands behind the whole versions and does not count as one that stays: removing the last whole copy is warned about. |
| Damaged | Cut off, unreadable by the [file check](#silent-damage), or far shorter than the film runs. A damaged version stands behind the whole ones. |

Framed below it, what speaks against ticking a film blindly: **Favourite**, **Watched recently** (started or watched in
the last 6 months), **Added lately** (in the last 6 months), **Watch state unknown** (the media server does not say for
sure), **Watched, date unknown**, and **A better version is on its way** ([Could be better](#could-be-better)).
**Select all** leaves all but the last out and says how many and why; you can still tick them one by one, and the delete
preview says what is among them.

Ratings are red below 5.0 (Metacritic below 40) and green from 7.0 (from 61). **–** means no rating. An IMDb rating with
fewer than 1,000 votes says nothing: it is shown in plain grey with the number of votes as its explanation, the film goes
to the end when sorting by IMDb, and it is never *weak for the genre*. Where there is no Metacritic rating, the column
shows the critics' rating your media server has stored, with its name. The languages you understand are those under
**Settings → Audio tracks → Languages to keep** and those once chosen under *Sort out*.

### Sorting and filters

Click a column header to sort by it, again to turn it around, a third time to switch it off. **Several columns count at
the same time**, equally: each gives every listed film its place, and the places are combined, so the films far ahead in
all of them come first. A film without a value in one of these columns goes to the end; equal ones are ordered by size.
**Film** sorts by name and switches the others off. The page starts with *low on IMDb* and *large*.

On the right you filter by genre, by release year and by note: weak for the genre, duplicates, foreign language, old
format (anything but H.265 and AV1; an unknown format is not old) and, with a media server whose answer is known, never
watched and not watched for long (a year). In the year panel, a second year makes a period. *Never watched* counts only
where the server could have told for two years: the files are that old, and so is the oldest sign that anybody watched
something there. What the server does not know, or says in a way that contradicts itself, is never *never watched*.

### Ticking

The bar at the bottom says how many films are ticked and their size. Ticks stay when you change genre, year or note
(switching **Duplicates** on or off clears them); the bar counts all of them, says how many are not listed right now, and
acts on all of them. **Select all** ticks or unticks only what is listed.

Filters and sorting are part of the address. From a film's page, **Back to the library** or the browser's back button
brings you to the list as you left it, ticks and position included. Leave another way and the ticks are gone.

- **Keep** takes them out of the list. The filter **Kept** shows them again, where *Stop keeping* takes it back. What you
  kept under *Sort out* is still kept.
- **Shrink** opens the same window as [Make a video smaller](#make-a-video-smaller) for the ticked files, with the same
  estimate.
  Above the table a line then says how many conversions are done and, with their reasons, which did not work. It counts
  everything in the queue, wherever it was sent from, and stays until you hide it (remembered in this browser).
- **Remove** opens the preview below.

**Remove** takes at most 100 films at a time; with more ticked the bar says so. What is left stays ticked for the next
time. **Shrink** takes everything ticked, however much it is; the dialog puts it into the queue in portions, and files
already waiting to be made smaller are not sent again.

One line above the table says when the media server does not answer (with **Ask again**), whose state counts is not
confirmed, a chosen person or the server is missing, or somebody new on the server does not count yet: then favourites
may be unknown. It also says how many films the server could not match surely.

With the filter **Duplicates**, each film has its versions under it, the best first, each with its own checkbox. The bar
says when no version of a film would stay. Without the filter, a tick on a duplicate film means all its versions.

### Removing

- A preview lists every file: video, subtitles and extras. A film's [theme song](#theme-songs) goes with its folder;
  the one of a series stays in the series' folder, like its art. It says that the space is only free once the files are
  deleted from the trash, and when the trash empties itself; so does the message afterwards. Art and extras of a folder go only when the folder is that
  film's alone. Of a single version only its own files go. At most 100 films at once.
- Right before, the media server is asked again. A film that was watched, made a favourite, kept or changed since the
  preview, a file waiting to be made smaller or whose conversion is not settled, and a version whose other version is
  gone, empty or in truth the same file (a second mount of its folder) meanwhile are skipped and named. The preview warns
  when what stays is damaged.
- When the trash empties itself is said before you confirm; if it was changed meanwhile, the deletion is refused.
- The files are not deleted at once: they **move to the [trash](#trash)** as `*.namarr-bak-*` (see below), a name media servers
  do not read as a video. **Undo** here or in **History** brings them back, until they are deleted from the trash, by you or after
  the time set under *Keep*. **The space is free only then.** A file with a second name (hard link, a download still
  seeding) frees nothing even then.
- What was deleted here is not reported as missing: not in the library check, the calendar or the film series. Undo takes
  it back, and so does a file of that film entering the library again.

### Series and seasons

One row per series, its seasons under it (the arrow opens them): genre and number of seasons, when somebody last watched
it, its IMDb rating where one is held (**–** otherwise), the quality of most of its episodes, and its size. Seasons show
their number of episodes. Click a column header to sort; one column at a time, the largest first at the start.

- **Filters:** genre (of the series that have one), release year and note: *never watched*, *not watched for long*, *old
  format* (an episode of the season is neither H.265 nor AV1) and *kept*. With a note only the matching seasons are
  shown, opened, as *2 seasons of 4*. A season is never watched, or not watched for long, only when every episode is,
  also one only the media server has, and the file dates count as for films.
- **What stays** cannot be ticked, is named in the row and is refused when deleting: a favourite (the series, the season
  or one of its episodes), anything started or not watched to the end, the newest season of a series that is still going
  on (by the media server, or an episode that has yet to air; Plex does not say when a series has ended; where nobody can tell, it stays), and a season
  that shares a file with another one.
- Ticking a series ticks its seasons that do not stay. **Select all** takes only what is listed, and leaves out what was
  watched lately, added lately, or whose state is unknown or undated.
- **Keep** keeps seasons; those kept under *Sort out* are still kept. **Shrink** sends all episodes of the ticked seasons.
  **Remove** takes at most 100 seasons at a time, lists each with its episodes, when it was last watched and its size,
  then every file, and is confirmed once more. Deleted seasons are not reported as missing.
- Without a media server the list, the sizes and the quality work; nothing is said about watching.
- Files without a season number are not listed.

### What was watched

This comes from the Jellyfin, Emby or Plex server set up under **Settings → Media server refresh**; namarr only reads
there. Without one, the page shows nothing about watching and knows no favourites.

- **Whose state counts** is chosen in that place in the settings. Until you have confirmed the choice once (everybody is
  preselected), nothing is removed. *All have watched it* (default) or *one person is enough*, which means one person has
  watched the whole of it. When a chosen person or a server is missing from the answer (also after its address changed),
  nothing is removed until you confirm the choice again. People new on a server are named and do not count until you tick
  them. When you take the server out of the settings, nothing is removed until you choose to go on without it.
- When the server cannot be reached, the films are listed without anything about watching, and nothing is removed.
- A film the server does not know surely is not *never watched*. The preview says when it could be a favourite there.
- Files are matched by path (with `NAMARR_PATH_MAP`), otherwise by TMDB, IMDb or TVDB ID.
- **Plex** has no favourites. The token has to be the owner's; what others only started or marked by hand is not visible
  to it. When its history names films or episodes it no longer has, *never watched* says nothing for Plex.

The requests follow the sources of Jellyfin 10.11 and of python-plexapi; those to Emby use the part of the API Jellyfin
took over from it and were not checked against Emby's documentation. All are tested against stand-ins only, not against a
real server.

### IMDb ratings

Off until you turn them on under **Settings → Metadata**. namarr then downloads `title.ratings.tsv.gz` from
[IMDb's datasets](https://developer.imdb.com/non-commercial-datasets/) (`datasets.imdbws.com`, no key) on your server,
at most once a day and only if it changed, and keeps only the titles of your library. The data is for **personal and
non-commercial use** and is not part of namarr. *Information courtesy of IMDb (https://www.imdb.com). Used with
permission.* [Could be better](#could-be-better) shows them too, for films and series. Turning them off deletes the ratings held; turning them on again downloads them anew. The download was
written against the documented format and tested with generated files, not yet with the real one.

Genres come from the source each film was matched with (TMDB or TheTVDB), fetched one film at a time in the background
when you open the page, again after half a year and after you change the language of the titles.

### Rotten Tomatoes and Metacritic

Optional, off until you turn the critics' ratings on under **Settings → Metadata**, with your own
[OMDb](https://www.omdbapi.com) key entered there. The pages of films and series show both, *Clean up* shows Metacritic.
namarr asks over https by IMDb ID; only the ID and your key are sent, and the key is never shown again or logged. It asks
about your films first and then your series, in each the weakest first, at most 900 a day (the free key is said to allow
1,000; namarr keeps a margin). Opening the page of a title that has no answer yet asks for that one, if the day's limit
allows. What was loaded is kept for 90 days, for titles older than ten years for a year. The settings say how many are
loaded; the rest follows on the next days, also without the page open. A title OMDb gives no usable answer for is left
out for a day. Where OMDb has nothing for a film, its page shows the critics' rating your media server has stored, with
the server's name, as *Clean up* does. When OMDb turns the key down or says the limit is reached, namarr stops and says so. Turning it off stops a
running request. [OMDb's terms](https://www.omdbapi.com) apply to its data.

## Trash

What you delete or replace with namarr is not gone at once. It stays next to where it was as `*.namarr-bak-*`, a name
media servers do not read, so undo can bring it back. **The files stay where they are:** the page **Trash** is a view of
them, and they still take their space until you delete them there.

There is one entry for each thing you did: a deleted film with its pictures and info file is one, episodes replaced or
deleted together are one per season. It shows what happened (deleted under *Clean up*, replaced by a new file, a
duplicate, tracks removed, made smaller, chapters written, subtitle times adjusted, tags written, an info file written anew), since when, and the
size; the files and where they lie unfold.

- **Bring back** is the ordinary undo, with all its checks. Where something newer is in the way it says why.
- **Delete for good** and **Empty the trash** ask first and name the size. Afterwards nothing brings the files back.
- **Empty on its own** deletes after 30, 90, 180 days or 1 year what was deleted or replaced. By default it stays until
  you delete it. Duplicates you set aside and subtitles you removed are never deleted on their own.
- When the new file is no longer there, is damaged or cannot be read, or was given another title since, the old one may be the last copy. namarr never
  deletes it, says so and shows where it lies; the same for a duplicate when namarr finds no other file in the library that replaces it: a damaged one does not, nor one that runs far
  too long. The one
  exception: you deleted exactly that file under *Clean up*, under the title the old one was replaced by. Then the older
  version goes with it, after the same time counted from that deletion.
- A replaced file may be deleted when the new one is the link namarr made (action *Symlink*) and it still leads to a real,
  undamaged file outside the trash.
  Files behind a linked folder inside a library folder are listed and never deleted.
- The version from before [tags were written](workbench.md#writing-tags) is the same music and goes by the same rules.
  Deleting it does not stop the undo: the history keeps the old tags.
- Of a replaced file namarr's history records no identity: it checks the size where one is known and that the file was
  not written after the replacement, and keeps the file when in doubt.

## Remove tracks that are not needed

**Remove tracks** on the page of a title takes audio and subtitle tracks out of an MKV file, for a film, one file or a
whole season. It needs `ffprobe` (in the Docker image and the AppImage; without it the action is not offered).

- The dialog lists the tracks of the files; files with the same tracks are one decision. Files that cannot be changed
  are listed with the reason. **Ticked tracks are removed**, and nothing happens before you press **Remove**.
- Nothing is converted or written anew. The file is copied byte for byte, leaving out the removed tracks with their
  blocks, index entries and tags. Titles, chapters, attachments, the identity of the file, statistics and everything
  about the tracks that stay are kept.
- The copy is then read again and compared with the old file, block by block, and `ffprobe` has to find the same
  streams and running time. Both versions are read once, so a big film on a network drive takes a while.
- Refused: files that are damaged or cut off (damage inside a picture or a sound frame is copied as it is), encrypted
  tracks, a track or chapter that needs a removed track (3D from two tracks, joined tracks), and elements namarr does
  not know where they could name a track.
- The old file is in the [trash](#trash), and **History** can undo it. The space is free only once it is
  deleted, and until then both versions need room. A file with a second name (a download that is still seeding) frees
  nothing even then.
- Owner, permissions and times are carried over, **extended attributes and ACLs are not**.

**Settings → Audio tracks → Languages to keep** ticks the suggestion: audio tracks in other languages, never
commentaries, audio descriptions, tracks without a language or a language the file marks as the original one, and only
while a normal audio track in a wanted language stays. Subtitles are tiny and never ticked. With nothing set there is
no suggestion, and **Storage** shows no estimate. There the third way, *Audio tracks not needed*, is estimated from the
bit rate and running time of each track; what it counts is not counted again under converting.

## Find intro

**Find intro** under **More** on a season of a series finds the opening, and where the episodes share them the end credits, and writes
them into the files as chapters. It needs `ffmpeg` and `ffprobe` (in the Docker image and the AppImage; without them
namarr says so). Nothing runs on its own: only when you press the button.

- **How it finds them:** namarr compares the sound of the episodes with each other. It listens to the first part of
  every episode (a third, 3 to 10 minutes) and to the last part (a quarter, 2 to 8 minutes), on the first audio track,
  each never more than half the episode: what lies in the second half is no opening. Where a shared stretch runs up to
  the end of what was listened to, it listens further once. What is the same in enough episodes, at whatever time, is
  the opening (15 to 150 seconds) or the credits (15 seconds to 7½ minutes). It needs at least two episodes as MKV
  files.
- **Sure or not sure:** only what many episodes agree on, at least 20 seconds long, is marked *sure* and ticked. It is
  not sure when it may go on beyond what was listened to, when the episodes share a second stretch that could be meant
  as well (the other one is offered beside it), or, for credits, when more than 45 seconds of the episode follow. A
  recurring piece of score, a long studio logo or a "previously on" can still be mistaken for an opening, and a clip that
  all episodes share for an opening or, near the end, for credits: listen before you write. Two episodes alone are never
  sure. A studio logo right before the opening counts as part of it.
- **Where *sure* can still be wrong:** when every episode has different speech over the end of the opening, the end can
  be 9 to 16 seconds early (the start is right, the skip lands inside the opening). A sponsor message that all episodes
  share after credits that differ is taken for the credits.
- **What it does not match:** copies that run at another speed (a PAL release next to film speed) or episodes from
  other versions with another theme or another mix of it.
- **Check it:** each result can be played at its start and end and corrected by hand. The list is kept until the next
  search or a restart. The times heard are kept for [players](#times-for-players), also without writing them.
- **Writing:** only MKV. The file is copied byte for byte with the chapters added, then read again and compared, as for
  [removing tracks](#remove-tracks-that-are-not-needed): trash, History with undo, check of the free space. **Every
  ticked file is written anew once** (a whole season is copied once), and the old files take that space in the trash until you
  delete them. A file with a second name (a download that is still seeding) does not free it even then.
- **Clean up afterwards:** a file written anew carries the date of that day. So under [Clean up](#clean-up) it is not
  *not watched for long* or *never watched* for a while, as after removing tracks.
- **Chapters the file has** are kept. If it already has an intro or credits chapter (by name), that one stays and
  nothing is added for it. A new chapter never starts at the same moment as one that is there: it is set a millisecond
  after it. Files with several chapter lists or ordered chapters are refused.
- The chapters are named `Opening` and `Ending`. So that a skip ends where it should, `Episode` marks where the episode
  goes on (`Cold Open` and `Epilogue` what is before and after, in a file that had no chapters).

What players make of them:

| Player | With these chapters |
|---|---|
| Jellyfin 10.10+ | Offers to skip only with the official [Chapter Segments Provider](https://github.com/jellyfin/jellyfin-plugin-chapter-segments) plugin, which turns chapters named `Opening`/`Ending` into media segments. Without the plugin, they are just chapters. |
| mpv | The [chapterskip](https://github.com/po5/chapterskip) script can skip `Opening` and `Ending` by itself, once set to `skip=opening;ending` (it skips nothing by default). |
| Kodi, VLC and others | You can jump to the next chapter. As far as known, Kodi skips on its own only from EDL files, not from chapter names. |
| Plex, Emby | They detect intros themselves. As far as known, chapter names give you no skip button there. |

The statements about Plex and Emby rest on community reports, not on their documentation.

## Times for players

A program that uses the [library API](installation.md#library-api) gets, with every file of a film or episode, when its
intro, recap and end credits run, and whether something follows the credits. It can offer *Skip intro* and *Next
episode* with that. No file is written for it. Each of the three comes from the first of these that has it:

1. **Chapters in the file**, by their name: `Intro`, `Opening`, `Vorspann`; `Recap`, `Previously`, `Rückblick`;
   `Credits`, `Ending`, `Outro`, `Abspann`. Read when namarr looks into a new or changed file (needs `ffprobe`).
2. **What [Find intro](#find-intro) heard** (intro and credits), until the file's content changes. A rename keeps it.
3. **IntroDB**, when turned on.

An intro or recap shorter than 5 seconds, longer than 5 minutes or starting in the second half is left out, as are
credits that start in the first half or after the end. A file with several episodes has no times.

### IntroDB

Off until you turn it on under **Settings → Metadata**. namarr then downloads
[IntroDB's](https://introdb.app) open data (`data.introdb.app`, no key) on your server and keeps only the titles of your
library; nothing about your library is sent. It looks at most once a day, and when a title is new, and loads the file
again only if it changed or a title is new. Turning it off deletes the times held.

Contains data from IntroDB (introdb.app), available under the [ODbL](https://opendatacommons.org/licenses/odbl/1-0/).

- **Sure or not sure:** a film or episode comes in different cuts. Where IntroDB's credits end no more than 8 seconds
  before and 20 seconds after your file does, it is the same cut, and all its times of that film or episode are *sure*.
  Without that proof they are given, but not as sure.
- **Left out:** series that are not in aired order (IntroDB counts as aired), films in several parts and the extras next
  to a film.

The download was written against the published format and tested with made-up files, not yet with the real one.

## Look up a title you do not have

A program that uses the [library API](installation.md#library-api) can ask what namarr knows about any film or series
by its IMDb ID, for example to show titles from elsewhere like those of the library. It takes the same token.

```bash
curl -H "Authorization: Bearer $TOKEN" http://nas:8420/api/library/lookup/movie/tt0133093
```

`GET /api/library/lookup/<movie|series>/<IMDb ID>` answers with `titleId`, `kind`, `title`, `year`, `overview`,
`genres`, `runtime`, `poster`, `backdrop`, `trailer`, `ratings` and `theme`, each as for a title of the library (`null`
or `[]` where there is none). The ID is `tt` and 7 to 10 digits.

- **In the library after all:** `titleId` is its number and everything is what is stored, `theme` too. For any other
  title `titleId` is `null`, and `theme` is always `false`.
- **Where it comes from:** TMDB, in the language of the settings; its API key is needed. `ratings.tmdb` is TMDB's.
  `rottenTomatoes` and `metacritic` come from OMDb, only with critics' ratings turned on and its key set; each lookup
  counts against the day's limit. `imdb` is what [IMDb ratings](#imdb-ratings) stored, else what OMDb says. The IMDb
  dataset only holds titles of the library, so for other titles it needs OMDb.
- **Asking again:** an answer is kept in memory for 24 hours (the last 500 titles), for 5 minutes if a source did not
  answer. TMDB's answers are also cached as usual. The `ETag` works as for the list of titles.

| Status | `error` | Meaning |
|---|---|---|
| 400 | `bad-request` | not `movie` or `series`, or not an IMDb ID |
| 404 | `not-found` | TMDB knows no film or series (as asked) with this ID |
| 502 | `access-refused` | TMDB does not accept the key |
| 502 | `unavailable` | TMDB cannot be reached or answers with an error |
| 503 | `not-set-up` | no TMDB API key |
