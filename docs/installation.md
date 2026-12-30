# Installation

namarr is one Bun process in one container: web UI, API, job queue and watch folders. It needs
`/config` for its SQLite database and your files, in one mount (`/data`) or several. Without a home
server, the same program runs on your Linux PC as an [AppImage](#desktop-appimage).

## Docker Compose

```yaml
services:
  namarr:
    image: ghcr.io/firsttris/namarr:latest
    ports: ["8420:8420"]
    environment:
      PUID: 1000
      PGID: 1000
    volumes:
      - ./config:/config
      - /mnt/data:/data # downloads and library
    restart: unless-stopped
```

The same file is in [`docker/compose.example.yml`](https://github.com/firsttris/namarr/blob/main/docker/compose.example.yml). Then open
`http://<host>:8420` and create your account: user name, password and, once, the setup code from the log
(`docker compose logs namarr`, see [Sign-in](#sign-in)). The start page then leads through three steps:

1. **Source:** your own TMDB API key (themoviedb.org → Settings → API; a v3 key or a v4 token) or one for
   TheTVDB; **Test access** asks the source right away. [Other metadata sources](metadata.md) are under
   **Settings → Metadata**.
2. **Library:** the folders your media server reads, for series, movies or both, each picked with *Browse …*.
3. **Downloads:** the folder namarr watches. At first every file waits in the inbox for your approval; under
   **Watch folders** you can let sure matches be renamed on their own.

**Hide** closes the steps; everything can be changed later under **Settings**
([folders](#folders-and-libraries)) and **Watch folders**. They stay away once the first job ran.

## Podman Quadlet

```sh
mkdir -p ~/.config/containers/systemd ~/namarr/config
cp docker/quadlet/namarr.container ~/.config/containers/systemd/   # adjust /mnt/data in it
systemctl --user daemon-reload && systemctl --user start namarr
journalctl --user -u namarr    # the setup code for the first visit
loginctl enable-linger $USER   # start after boot, even without a login
```

Rootless, leave `PUID` empty: root in the container already is your own user, and a `PUID` would be
mapped to a foreign subuid. Rootful (`/etc/containers/systemd/`), set `PUID`/`PGID` as with Docker.
Updates: `podman auto-update` (the unit sets `AutoUpdate=registry`).

## Synology, Unraid, TrueNAS

Templates and a guide for each system: [namarr on a NAS](nas.md).

## Desktop (AppImage)

For your own Linux PC, the way you would use FileBot or ReNamer: one file, a double-click, its own
window. Free, without a home server and without Docker. The server ways above stay unchanged; the
AppImage is the same program in a desktop mode.

1. Download `namarr-x86_64.AppImage` (or `namarr-aarch64.AppImage` for ARM) from the
   [latest release](https://github.com/firsttris/namarr/releases/latest).
2. Make it executable (file properties, or `chmod +x namarr-x86_64.AppImage`) and start it.

namarr then opens in a window of its own: an installed Chrome, Chromium, Brave, Edge or Vivaldi (also
as Flatpak or Snap) in app mode, without address bar and tabs; without one, a tab in your default
browser; without any browser, a message with the address to open. `NAMARR_BROWSER=/path/to/chrome`
picks the browser. There is nothing to set up:

| | Desktop | Server |
|---|---|---|
| Data (database with settings, API keys and the undo history) | `~/.local/share/namarr` (`$XDG_DATA_HOME/namarr`) | `/config` |
| Address | `http://127.0.0.1:8420`, only on this computer; if the port is taken, the next free one | `0.0.0.0:8420` |
| Login | none: the window signs in by itself | user and password, set up on the first start ([Sign-in](#sign-in)) |
| Folder browser | starts in your home folder | starts at `/` of the container |
| ffmpeg and ffprobe | inside the AppImage | inside the image |
| yt-dlp and QuickJS, only to [fetch theme songs](library.md#fetching-missing-ones) | from your system | inside the image |
| fpcalc (Chromaprint), only to [recognise music by its sound](metadata.md#acoustid) | from your system | inside the image |
| [7-Zip](#7-zip), only to unpack archives | from your system | inside the image |

- **Closing the window** leaves namarr running, so watch folders keep working. Starting the AppImage
  again opens the window of the running namarr instead of a second one. To quit, use
  **Settings → Desktop → Quit namarr**.
- **Start at login**: **Settings → Desktop**, off by default. It adds
  `~/.config/autostart/namarr.desktop`, which starts namarr without a window.
- **Port**: `namarr-x86_64.AppImage --port 9000` starts from another port; `--hidden` starts without a
  window. `--help` prints the options without starting namarr.
- **No login, but closed to others**: namarr listens on `127.0.0.1` only. Each start makes a new token;
  the window gets it in its address (`#desktop=…`, never sent over the network) from a start page that
  only your user can read, as can `~/.local/share/namarr/instance.json`. The API still needs that
  token or the window's session; requests from other web pages (another `Origin`, or another host name
  pointing at 127.0.0.1) are refused. Another browser sees a note to open namarr from the app menu.
  Scripts and [MCP clients](automation.md#ai-agents-mcp) take the token from `instance.json`; it
  changes with every start.
- **Updates**: AppImageUpdate and launchers such as [Gear Lever](https://flathub.org/apps/it.mijorus.gearlever)
  update it from the GitHub release (zsync, only the changed parts are downloaded); or download the
  new file and replace the old one. Your data stays in `~/.local/share/namarr`.
- **Backup**: quit namarr, then copy `~/.local/share/namarr` (see [below](#updates-and-backup)).
- The `NAMARR_*` [environment variables](#environment-variables) still apply, e.g.
  `NAMARR_CONFIG_DIR=/mnt/data/namarr` for the data or `NAMARR_ROOTS` for the first folders.
  `NAMARR_HOST` does not: the desktop mode listens on `127.0.0.1` only.

To remove it: delete the AppImage, `~/.local/share/namarr` and, if you turned on the start at login,
`~/.config/autostart/namarr.desktop`.

## Sign-in

A server installation has one account, as in haul:

- **First start:** `/login` shows the setup: user name, password (at least 8 characters) and the **setup
  code**. namarr writes the code into its log at every start until there is an account
  (`docker logs namarr`; [on a NAS](nas.md#the-setup-code)), so that nobody who reaches the port before you can
  create the account. With `NAMARR_TOKEN` set, the setup asks for that token instead. Or create the account
  through the environment: `NAMARR_USER` and `NAMARR_PASSWORD` make it on the first start (later changes of the
  two do nothing).
- **Session:** a login holds 30 days in an `HttpOnly`, `SameSite=Lax` cookie, `Secure` over HTTPS
  (also behind a proxy in `NAMARR_TRUSTED_PROXIES` that sends `X-Forwarded-Proto: https`). Only a hash
  of it is stored in the database. **Sign out** in the navigation ends it on the server too.
- **Password:** **Settings → Account → Change password**; every other browser is signed out.
  Forgotten: stop namarr, remove the account with the `sqlite3` tool on the host
  (`sqlite3 config/namarr.sqlite "DELETE FROM users; DELETE FROM sessions;"`) and start it again:
  the setup appears.
- **Wrong attempts:** after 10 failed sign-ins (or setup codes and tokens) within a minute, an address has to wait
  a minute. Behind a trusted proxy, the address is the client's (the `X-Forwarded-For` entry written
  by the proxy, or by the proxy before it if that one is trusted by its own address), not the proxy's. Trust only the proxy's own address in
  `NAMARR_TRUSTED_PROXIES`, not a whole network.
- **API:** scripts, [download clients](automation.md#download-client-hook) and
  [MCP clients](automation.md#ai-agents-mcp) send `Authorization: Bearer <token>` (or Basic auth with the token as
  password). Make a token for each program under **Settings → API access**: it is shown once, only its hash is
  stored, and you can remove it without touching the others. A token that may *only hand over downloads* can start
  a job (`POST /api/jobs`) and ask how it is going (`GET /api/jobs/<id>`), nothing else: right for a download
  client. One that may *only read, play, remember progress and fetch subtitles* in the library opens the
  [library API](#library-api), nothing else.
  One that may *do everything* can do what you can do in the UI, except manage tokens; MCP needs it. All
  outlive a change of the password. `NAMARR_TOKEN` works next to them, as one token from
  the environment.
- **Reverse proxy login** (`NAMARR_AUTH_HEADER`): unchanged, the proxy's header signs in without an
  account. Without `NAMARR_TOKEN`, the setup only opens through the proxy. For
  [external players](library.md#in-an-external-player), let `/play/` through without the proxy's sign-in.

### Library API

For a program that shows the library and plays from it, for example on a TV or a handheld. It can read the library,
play files and theme songs, note how far they were watched and fetch a missing subtitle; it changes no video. It takes a token that may
*only read, play, remember progress and fetch subtitles* or *do everything* (also `NAMARR_TOKEN`).

| Request | Answer |
|---|---|
| `GET /api/library/titles` | `{ "titles": [ … ] }`: every film and series that has a file, without the ignored ones |
| `GET /api/library/titles/<id>` | one title with `overview`, `trailer`, `ratings`, `imdbId`, `tmdbId`, `theme` and its files; a series by seasons and episodes |
| `GET /api/library/titles/<id>/theme` | the [theme song](library.md#theme-songs) of the title as an audio file; `404` without one |
| `GET /api/library/lookup/<movie\|series>/<imdbId>` | [any film or series by its IMDb ID](library.md#look-up-a-title-you-do-not-have), also one the library does not have |
| `POST /api/library/files/<id>/play` | `{ "url": "/play/…", "subtitles": [ { "language": "de", "url": "/play/…" } ] }` |
| `GET /api/library/progress` | `{ "items": [ … ] }`: how far films and episodes were watched, the last watched first |
| `PUT /api/library/files/<id>/progress` | takes where the player is, or a mark as watched; answers with `{ "items": [ … ] }` for this file |
| `POST /api/library/files/<id>/subtitles` | takes `{ "language": "en" }`, fetches that subtitle if it is missing: `{ "language": "en", "url": "/play/…" }` |

```bash
curl -H "Authorization: Bearer $TOKEN" http://nas:8420/api/library/titles
curl -X POST -H "Authorization: Bearer $TOKEN" http://nas:8420/api/library/files/12/play
curl -X PUT -H "Authorization: Bearer $TOKEN" -d '{"position":1234,"duration":5400}' http://nas:8420/api/library/files/12/progress
curl -X POST -H "Authorization: Bearer $TOKEN" -d '{"language":"en"}' http://nas:8420/api/library/files/12/subtitles
```

- **A title** in the list: `id`, `kind` (`movie` or `series`), `title`, `year`, `poster` and `backdrop` (addresses
  of pictures at the metadata source, or `null`), `genres`, `runtime` in minutes (a series: what an episode usually
  runs, or `null`), `addedAt` (ISO 8601), `fileCount`, `imdbId` (or `null`), `rating`, `quality` and, for a series,
  `episodes` (how many have a file) and `seasonCount` (how many seasons have one, without the specials).
- **Only in the list:** `rating` (0-10) is the IMDb rating, with [IMDb ratings](library.md#imdb-ratings) turned on,
  else the TMDB rating, or `null`. `quality` is the highest resolution among the title's files, such as `2160p`,
  `1080p`, `720p` or `480p`: what was read from the video, else what its name says, or `null`; a film's trailers and
  other extras do not count. Of one title there are `ratings`, each file's `quality` and `seasons` instead.
- **The trailer** (`trailer`, only for one title) is `https://www.youtube.com/watch?v=…` or `null`: in the language of
  the settings, else English, else any other ([where it comes from](metadata.md#descriptions-and-trailers)).
- **Ratings** (`ratings`, only for one title): `imdb: { value, votes }` (0-10), `rottenTomatoes` (percent),
  `metacritic` (0-100) and `tmdb: { value, votes }` (0-10), each `null` where there is none. They are what is stored;
  only OMDb is asked for a title it has not answered about yet, for 2.5 seconds at most. `imdb`, `rottenTomatoes` and `metacritic` are only there with
  [IMDb ratings](library.md#imdb-ratings) and critics' ratings turned on. TheTVDB titles have a `tmdb` rating where
  their TMDB ID is known and TMDB's API key is set.
- **The theme song:** `theme` (only for one title) says whether there is one. `…/theme` answers with the file itself
  (`audio/mpeg`, `audio/mp4`, `audio/ogg`, `audio/flac`, `audio/aac` or `audio/wav`), also to `HEAD`: with HTTP range
  requests (`206`, `416`) and an `ETag`; send it back as `If-None-Match` and get `304`. It needs the token in the
  request, so a player loads it itself and does not hand the address to an `<audio>` element.
- **Unchanged list:** send the answer's `ETag` back as `If-None-Match` and get `304` without a body.
- **A series** has `seasons: [{ season, poster, episodes: [{ season, episode, title, airDate, runtime, overview, still, files }] }]`
  with only the episodes that have a file; a file with several episodes appears at each of them, with the same `id`.
  Season 0 holds the specials. A season's `poster` is the address of its own picture at TMDB, or `null`. It comes with
  the episode list, only in aired order. For a series from another source, such as TheTVDB, it needs the TMDB ID and
  TMDB's API key, and TMDB must have a season of the same number with about as many episodes (two more or fewer, or a
  tenth); for the specials it is enough that both have them. A season that got its poster keeps one until the series'
  TMDB ID or episode order changes.
- **A file:** `id`, `name`, `size` in bytes, `quality`, `edition`, `part`, `duration` in seconds,
  `video: { codec, width, height, hdr }`, `audio: [{ language, codec, channels, title }]` and
  `subtitles: [{ language, codec, external }]` (`und`: the language is not known). These come from what namarr has
  read already: `duration` and `video` are `null` for a file it has not looked into yet (that needs `ffprobe`).
  External subtitles list their languages, forced ones left out, and have no `codec`.
- **Intro and credits:** each file also has `segments: { intro, recap, credits, afterCredits }` (only for one title).
  The first three are `null` or `{ start, end, source, sure }`: seconds from the start of the file, `source` one of
  `chapters`, `sound` or `introdb`, and `sure: false` where the times may not fit this file. `afterCredits` is `true`
  where something follows the end credits. See [Times for players](library.md#times-for-players), also for the
  attribution that IntroDB's data (`source: "introdb"`) comes with.
- **Playing:** the `url` is relative to namarr's address and works like the link of an
  [external player](library.md#in-an-external-player): without sign-in, with HTTP range requests, 12 hours from
  its last use and 24 at most, until namarr restarts. Ask for one right before playing. Links made with a token end
  when you remove it. `subtitles` are the subtitle files next to the video (`.srt`, `.ass`, `.ssa`, `.sub`, `.sup`,
  `.vtt`, not VobSub pairs), for example for `mpv --sub-file=<url>`.

#### Watch progress

namarr keeps it in its own database, one state for the whole installation. Nothing is taken over from a media server
and nothing is written to one; *Clean up* goes on asking the media servers, not this.

- **Sent:** `{ "position": 1234.5, "duration": 5400, "at": "2026-05-01T20:15:00Z" }` in seconds, or
  `{ "watched": true }` (or `false`). `at`, when it was watched, is optional and means now; a time in the future
  counts as now. A state watched **later** than the one sent stays, so a device that was offline can deliver late.
- **Watched:** from 93 % of the duration on. The position is cleared (`null`); a position below that, sent later,
  makes it unwatched again. The end of part 1 of a film in several files does not mark the film as watched.
- **An item:** `titleId`, `season` and `episode` (`null` for a film), `fileId`, `position`, `duration` (`null` if
  marked by hand and namarr does not know it), `watched`, `at`.
- **It belongs to the film or episode, not the file:** a better file or a new scan keeps it. A file with several
  episodes counts for all of them. `fileId` and `duration` say which file a `position` was measured in: compare them
  with the file you are about to play. It is deleted with its title, that is, when the last file of the film or series
  leaves the library.
- The list has an `ETag` like the list of titles. Ignored titles are left out.
- `422 {"error": "not-tracked"}`: a trailer or other extra, or a file of a series without an episode number.

#### Fetching a subtitle

With the account and key under *Settings → Subtitles* (fetching by itself need not be on), by the rules of
[missing subtitles](automation.md#missing-subtitles): first one made for exactly this file, else one of the title's ID, never by name. It is written
next to the video, never over a file that is there, listed in the history and can be undone there; the setting to
adjust the times counts too, if that takes no longer than 30 seconds. If there is one in that language already, the
answer links to it. `url` is `null` when there is no file to hand out (inside the video, marked with
`"embedded": true`, or VobSub). Languages are written as OpenSubtitles does: `de`, `en`, `pt-br`, `zh-cn`, …

The request waits at most 60 seconds. Errors are `{ "error": …, "message": … }`:

| Status | `error` | Meaning |
|---|---|---|
| 400 | `invalid-language` | not one of the languages the settings offer |
| 404 | `not-found`, `file-missing` | no such file, or it is not there (any more) |
| 404 | `none-found` | OpenSubtitles has none that fits |
| 409 | `not-set-up` | API key, user name or password is missing |
| 429 | `daily-limit` | the limit of the account; `retryAt` and `Retry-After` say until when |
| 500 | `file-error` | the subtitle cannot be written next to the video |
| 502 | `access-refused` | OpenSubtitles does not accept the key or the account |
| 502 | `unavailable` | OpenSubtitles cannot be reached or gave no usable answer |
| 504 | `timeout` | still being fetched: ask again, it is not downloaded twice |

Background pictures, genres, descriptions, trailers and TMDB ratings are filled from the metadata source in the background, in the
language of the settings, also for a library from an earlier version (one title after the other, a few minutes for some
thousand titles); there are none from AniDB.

### Coming from 0.2.x (token login)

Up to 0.2 the login page asked for `NAMARR_TOKEN`. After the update, the first visit shows the setup
instead: choose a user name and password and enter the token you used to sign in with, once. Keep
`NAMARR_TOKEN` set: hooks, scripts and MCP clients go on using it unchanged. Earlier sessions end
with the update, so every browser signs in once more.

`NAMARR_TOKEN=change-me`, the value of the earlier compose example, is no longer accepted: everyone knows it.
Hooks and scripts that send it get `401`; give them a token from **Settings → API access**.

## Images and tags

Images are published to `ghcr.io/firsttris/namarr` and `tristanteu/namarr` for `linux/amd64` and
`linux/arm64`:

| Tag | Content |
|---|---|
| `latest`, `x.y`, `x.y.z` | releases; `x.y` follows the patch releases of one minor version |
| `edge` | the current state of `main` |

A new version is published by pushing a tag `vX.Y.Z` (see [Releases](development.md#releases));
`edge` is built by hand with the *Release* workflow on `main`. The image contains static builds of `ffprobe` and `ffmpeg`:
resolution and codecs are read even from files whose names say nothing about them, the video preview plays audio
browsers cannot, and you can [make a video smaller](library.md#make-a-video-smaller).

## Updates and backup

namarr migrates its database on start, so an update is a new image and a restart:

```bash
docker compose pull && docker compose up -d        # Docker Compose
docker pull tristanteu/namarr:latest               # docker run: pull, then remove and
                                                   # start the container with the same options
```

Podman Quadlet updates itself with `podman auto-update`, see above. To stay on one minor version,
pin a tag such as `0.1` instead of `latest`.

Everything namarr keeps (settings, API keys, watch folders, rules and the history that undo works
from) is the SQLite database in `/config`. A file replaced by *Overwrite* or *keep better* stays next
to its target as `*.namarr-bak-*` until you undo, so it is part of your media backup, not of
`/config`; how much space these take and how long they stay is under [Library](library.md#trash).
Once a day, and before an update that changes the database, namarr puts a complete copy into `/config/backups`
(the last 7 daily ones and the last 3 from before updates; they hold your API keys like the original). They can be
copied at any time. `namarr.sqlite` itself only with the container stopped: it runs in WAL mode, and a copy taken
while it writes can miss the last changes. To go back to a copy, stop the container, put the copy in the place of
`namarr.sqlite` and delete `namarr.sqlite-wal` and `namarr.sqlite-shm` next to it.

```bash
docker compose stop && tar czf namarr-config-$(date +%F).tar.gz config && docker compose start
```

## Folders and libraries

Under **Settings → Folders** you list every folder namarr may use. namarr reads and writes only
inside them, and you pick files from them on the rename page and for watch folders. Every path field
has a **Browse …** button that opens a folder browser; in the settings it shows the whole container,
so you can find your mounts.

Each folder has a type:

| Type | Meaning |
|---|---|
| Folder | browse and change files there: downloads, photos, scans |
| Library: movies | also a target for movies in media mode |
| Library: series | also a target for series in media mode |
| Library: music | also a target for albums in media mode, see [Music](workbench.md#music); its albums are listed in the [library](library.md#music) |

Matched files go to the **default** library of their kind: a movie to the default movie library, an
episode to the default series library, an album to the default music library. Mark one library per kind as default; the first one is it
automatically. Watch folders can choose another library per kind (an anime download folder with
its own series library, say), and the rename page can put a whole job into one folder or rename
in place. Rule mode does not use libraries: it renames in place unless you choose a folder.

Example with movies and series on separate mounts:

```ini
Volume=/mnt/downloads:/downloads
Volume=/mnt/movies:/movies
Volume=/mnt/tvshows:/tvshows
```

| Folder | Type | Default |
|---|---|---|
| `/downloads` | Folder | |
| `/movies` | Library: movies | ✓ |
| `/tvshows` | Library: series | ✓ |

Within one mount, *move* is a rename and instant; across mounts namarr copies, checks the size and
then deletes the source.

Settings from earlier versions are taken over: the allowed root paths become folders, the default
target becomes the default library for movies and series.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `NAMARR_TOKEN` | – | Optional: one API token for everything (`Authorization: Bearer …` or Basic auth with the token as password), next to the tokens per program under *Settings → API access*. While no account exists, the [setup](#sign-in) asks for it instead of the code in the log. The placeholder `change-me` is ignored. Use a long random one, e.g. from `openssl rand -hex 32`; under 24 characters namarr warns at the start. |
| `NAMARR_USER` / `NAMARR_PASSWORD` | – | Optional: the account, created on the first start instead of the setup page (password at least 8 characters). Ignored once an account exists. |
| `NAMARR_AUTH_HEADER` | – | Alternative: a header set by a trusted reverse proxy, e.g. `Remote-User`. It counts only from the addresses in `NAMARR_TRUSTED_PROXIES`; from anywhere else it is dropped, since whoever reaches the port could set it themselves. |
| `NAMARR_TRUSTED_PROXIES` | `127.0.0.1,::1` | Where `NAMARR_AUTH_HEADER`, `X-Forwarded-For` (the client address for the login limit) and `X-Forwarded-Proto` may come from: IPs or ranges, IPv4 or IPv6, e.g. `10.88.0.5`, `10.88.0.0/16` or `fd00::/8`. Enter only the address of your proxy, not your whole LAN: a client inside a trusted range counts as a proxy itself and could set its own `X-Forwarded-For` (or a proxy header). A proxy in another container has that container's address; a proxy on the host reaches a container through the network's gateway, e.g. `10.88.0.1` (Podman) or `172.17.0.1` (Docker). From a proxy in a range, namarr reads only the entry that proxy wrote; proxies entered by their own address are followed further, e.g. a tunnel in front of Caddy (enter both addresses). |
| `NAMARR_ROOTS` | – | Optional: folders to set up on the very first start, comma-separated, e.g. `/downloads,/movies`; only those that exist. Afterwards the folders are managed under *Settings → Folders* (see [below](#folders-and-libraries)). |
| `NAMARR_CONFIG_DIR` | `/config` (Docker), `~/.local/share/namarr` (AppImage), `./config` | SQLite database (WAL). |
| `NAMARR_HOST` / `NAMARR_PORT` | `127.0.0.1` / `8420` | Outside Docker only reachable locally by default. |
| `PUID` / `PGID` | `1000` | The server starts as root, hands `/config` over and then runs as this user. |
| `UMASK` | – | Octal permissions to leave out of new files and folders (Docker), e.g. `002` so that the group may change and delete them. Moving within one mount keeps the permissions a file has. |
| `NAMARR_PATH_MAP` | – | Maps paths of other containers to namarr's view, e.g. `/downloads:/data/downloads` (several separated by commas). Used by the [download client hook](automation.md#download-client-hook). |
| `NAMARR_MCP` | `on` | [MCP endpoint](automation.md#ai-agents-mcp) for AI agents: `on`, `readonly` (no tools that change files or start a download) or `off`. An unknown value turns it off. |
| `NAMARR_DEMO` | – | `1`: offline demo catalog instead of TMDB, to try the UI and for the E2E tests. |
| `NAMARR_LOG_LEVEL` | `info` | pino log level. |
| `NAMARR_FFPROBE` | `ffprobe` | The ffprobe to run; the AppImage sets its own. |
| `NAMARR_FFMPEG` | `ffmpeg` | The ffmpeg that converts audio for the [video preview](library.md#video-preview), finds [openings](library.md#find-intro) and [converts videos](library.md#make-a-video-smaller); the AppImage sets its own. |
| `NAMARR_7ZIP` | `7zz`, then `7z` | The [7-Zip](#7-zip) to run for packed downloads. |
| `NAMARR_YTDLP` | `yt-dlp` | The yt-dlp that [fetches theme songs](library.md#fetching-missing-ones). |
| `NAMARR_FPCALC` | `fpcalc` | The fpcalc (Chromaprint) that fingerprints music for [AcoustID](metadata.md#acoustid). |
| `NAMARR_QJS` | `qjs` | The QuickJS yt-dlp runs YouTube's JavaScript with; Deno on the `PATH` serves as well. |
| `NAMARR_BROWSER` | – | AppImage only: the browser for the window, e.g. `/usr/bin/chromium`. |

## 7-Zip

[Packed downloads](automation.md#packed-downloads) need 7-Zip (`7zz` or `7z`). The Docker image has it. For the
AppImage or your own build install it from your distribution; on Debian and Ubuntu that is `7zip` and, for RAR,
`7zip-rar` (Debian: `non-free`, Ubuntu: `multiverse`). Without it everything else works, and the switch *Unpack
archives* says what is missing. namarr notices a new installation within a minute.

## Health and live events

- `GET /api/health`: health check for Docker, Quadlet or a load balancer; answers `{"status": "ok", "version": "x.y.z", "uptime": …}`. The UI shows the version at the bottom of the navigation, linked to its release notes.
- `GET /api/events`: Server-Sent Events: `job.progress`, `item.updated`, `inbox.added`,
  `watch.detected`.
- `POST /api/jobs` and `GET /api/jobs/<id>`: the [download client hook](automation.md#download-client-hook).
- `POST /api/mcp`: the [MCP server for AI agents](automation.md#ai-agents-mcp).
