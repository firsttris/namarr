---
description: >-
  Install namarr with Docker Compose, Podman Quadlet or as an AppImage: sign-in, folders, environment variables, updates and backup.
---

# Installation

Run namarr as a container on your home server, or as an [AppImage](#desktop-appimage) on your Linux PC. The container
needs `/config` for its database, and your files in one mount (`/data`) or several.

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

Also as [`docker/compose.example.yml`](https://github.com/firsttris/namarr/blob/main/docker/compose.example.yml).

Open `http://<host>:8420` and create your account with user name, password and the setup code from
`docker compose logs namarr` ([Sign-in](#sign-in)). The start page then leads through three steps:

1. **Source for titles and posters:** your own TMDB API key (themoviedb.org → Settings → API; a v3 key or a v4 token)
   or one for TheTVDB, checked with **Test access**. [Other sources](metadata.md): **Settings → Metadata**.
2. **Your library:** the folders your media server reads, for series, movies or both.
3. **Watch your downloads:** the folder namarr watches. Every file waits in the inbox for your approval until you let
   sure matches be renamed on their own under **Watch folders**.

**Hide** closes the steps; they also stay away once the first job has run. Change everything later under **Settings** ([folders](#folders-and-libraries)) and
**Watch folders**.

## Podman Quadlet

```sh
mkdir -p ~/.config/containers/systemd ~/namarr/config
cp docker/quadlet/namarr.container ~/.config/containers/systemd/   # adjust /mnt/data in it
systemctl --user daemon-reload && systemctl --user start namarr
journalctl --user -u namarr    # the setup code for the first visit
loginctl enable-linger $USER   # start after boot, even without a login
```

- **Rootless:** leave `PUID` empty. Root in the container already is your user; a `PUID` would map to a foreign subuid.
- **Rootful** (`/etc/containers/systemd/`): set `PUID`/`PGID` as with Docker.
- **Updates:** `podman auto-update` (the unit sets `AutoUpdate=registry`).

## Synology, Unraid, TrueNAS

Templates and a guide for each system: [namarr on a NAS](nas.md).

## Desktop (AppImage)

namarr in its own window, without a server or Docker:

1. Download `namarr-x86_64.AppImage` (ARM: `namarr-aarch64.AppImage`) from the
   [latest release](https://github.com/firsttris/namarr/releases/latest).
2. Make it executable (file properties, or `chmod +x namarr-x86_64.AppImage`) and start it.

There is nothing to set up. The window uses an installed Chrome, Chromium, Brave, Edge or Vivaldi (also as Flatpak or
Snap) in app mode; `NAMARR_BROWSER=/path/to/chrome` picks one. Without one you get a tab in your default browser, and
without any browser a message with the address to open.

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

- **Closing the window** leaves namarr and its watch folders running; starting the AppImage again opens its window.
  To quit: **Settings → Desktop → Quit namarr**.
- **Start at login** (**Settings → Desktop**, off by default) adds `~/.config/autostart/namarr.desktop`, which starts
  namarr without a window.
- **Options:** `--port 9000` starts from another port, `--hidden` without a window, `--help` lists them.
- **Updates:** AppImageUpdate and launchers such as [Gear Lever](https://flathub.org/apps/it.mijorus.gearlever) update
  from the GitHub release (zsync, only the changed parts), or replace the file yourself. Your data stays.
- **Backup:** quit namarr, then copy `~/.local/share/namarr` (see [below](#updates-and-backup)).
- **[Environment variables](#environment-variables):** the `NAMARR_*` ones apply, e.g.
  `NAMARR_CONFIG_DIR=/mnt/data/namarr` for the data or `NAMARR_ROOTS` for the first folders. `NAMARR_HOST` does not.
- **Remove:** delete the AppImage, `~/.local/share/namarr` and `~/.config/autostart/namarr.desktop` (if it is there).

<details>
<summary>No login, yet closed to others</summary>

- namarr listens on `127.0.0.1` only. Each start makes a new token.
- The window gets it in its address (`#desktop=…`, never sent over the network) from a start page only your user can
  read, as is `~/.local/share/namarr/instance.json`.
- The API needs that token or the window's session. Requests from other web pages (another `Origin`, or another host
  name pointing at 127.0.0.1) are refused. Another browser sees a note to open namarr from the app menu.
- Scripts and [MCP clients](automation.md#ai-agents-mcp) take the token from `instance.json`; it changes with every
  start.

</details>

## Sign-in

A server installation has one account.

**First start:** `/login` asks for a user name, a password (at least 8 characters) and the **setup code**, so nobody
else can create the account first.

- namarr writes the code into its log at every start until there is an account: `docker logs namarr`, or
  [on a NAS](nas.md#the-setup-code).
- With `NAMARR_TOKEN` set, the setup asks for that token instead.
- Or set `NAMARR_USER` and `NAMARR_PASSWORD`: they create the account on the first start (later changes do nothing).

### Password and session

- **Change:** **Settings → Account → Change password**. Every other browser and connected chat program is signed out.
- **Forgotten:** stop namarr, run `sqlite3 config/namarr.sqlite "DELETE FROM users; DELETE FROM sessions;"` on the
  host and start it again: the setup appears.
- **Session:** 30 days, in an `HttpOnly`, `SameSite=Lax` cookie, `Secure` over HTTPS (also behind a proxy in
  `NAMARR_TRUSTED_PROXIES` that sends `X-Forwarded-Proto: https`). Only its hash is stored. **Sign out** ends it on the
  server too.
- **Wrong attempts:** after 10 failed sign-ins (or setup codes and tokens) within a minute, an address waits a minute.
  Behind a trusted proxy the client's address counts, from `X-Forwarded-For`.

> [!WARNING]
> In `NAMARR_TRUSTED_PROXIES`, enter only your proxy's own address, never a whole network.

**Reverse proxy login** (`NAMARR_AUTH_HEADER`): the proxy's header signs in without an account. Without
`NAMARR_TOKEN`, the setup only opens through the proxy. For [external players](library.md#in-an-external-player), let
`/play/` through without the proxy's sign-in.

### API tokens

Scripts, [download clients](automation.md#download-client-hook) and [MCP clients](automation.md#ai-agents-mcp) send
`Authorization: Bearer <token>` (or Basic auth with the token as password). Make one per program under
**Settings → API access**: it is shown once, only its hash is stored, and you can remove it alone.

| The token may | It can only |
|---|---|
| *only hand over downloads* | start a job (`POST /api/jobs`) and ask about it (`GET /api/jobs/<id>`): for a download client |
| *Title lookups only (Quasarr / Arr)* | answer the Radarr and Sonarr style lookups (`/api/v3/…`), also with `X-Api-Key`: for [Quasarr](automation.md#quasarr) |
| *only the library: read, play, remember progress, fetch subtitles* | use the [library API](#library-api) |
| *do everything* | do all you can in the UI, except manage tokens; MCP needs it |

Tokens outlive a change of the password. `NAMARR_TOKEN` works next to them, as one token from the environment.

### Library API

For programs on e.g. a TV or handheld: they read your library, play files and theme songs, report watch progress and
fetch missing subtitles, but change no video. The token may *only the library: …* or
*do everything* (`NAMARR_TOKEN` too).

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

`401` without such a token, `400` for a bad id or body, `404` for what is not there.

**Titles**

- **In the list:** `id`, `kind` (`movie` or `series`), `title`, `year`, `poster` and `backdrop` (picture addresses at
  the metadata source, or `null`), `genres`, `runtime` in minutes (series: a usual episode, or `null`), `addedAt`
  (ISO 8601), `fileCount`, `imdbId` (or `null`), `rating`, `quality` and, for a series, `episodes` (those with a file)
  and `seasonCount` (seasons with one, without specials).
- **Only in the list** (one title has `ratings`, each file's `quality` and `seasons` instead):
  - `rating` (0-10): IMDb's with [IMDb ratings](library.md#imdb-ratings) turned on, else TMDB's, or `null`.
  - `quality`: the highest resolution of the files (`2160p`, `1080p`, `720p`, `480p`, …), read from the video, else
    from its name, or `null`. A film's trailers and extras do not count.
- **The list's `ETag`:** send it back as `If-None-Match` and get `304` without a body.

**Only for one title**

- `trailer`: `https://www.youtube.com/watch?v=…` or `null`, in the language of the settings, else English, else any
  other ([source](metadata.md#descriptions-and-trailers)).
- `ratings`: `imdb: { value, votes }` (0-10), `rottenTomatoes` (percent), `metacritic` (0-100) and
  `tmdb: { value, votes }` (0-10), each `null` where there is none.
  - `imdb`, `rottenTomatoes` and `metacritic` need [IMDb ratings](library.md#imdb-ratings) and critics' ratings turned on.
  - They are what is stored; only a title new to OMDb is asked for, for 2.5 seconds at most.
  - TheTVDB titles have `tmdb` if their TMDB ID is known and TMDB's API key is set.
- `theme`: whether there is a theme song. `…/theme` sends the file (`audio/mpeg`, `audio/mp4`, `audio/ogg`,
  `audio/flac`, `audio/aac` or `audio/wav`), also to `HEAD`, with range requests (`206`, `416`) and an `ETag`
  (`If-None-Match` gets `304`). It needs the token in the request: load it yourself, an `<audio>` element cannot.

**Series, seasons, files**

- `seasons: [{ season, poster, episodes: [{ season, episode, title, airDate, runtime, overview, still, files }] }]`,
  only episodes with a file. A file with several episodes appears at each, with the same `id`. Season 0 holds specials.
- **A file:** `id`, `name`, `size` in bytes, `quality`, `edition`, `part`, `duration` in seconds,
  `video: { codec, width, height, hdr }`, `audio: [{ language, codec, channels, title }]` and
  `subtitles: [{ language, codec, external }]` (`und`: unknown language). `duration` and `video` are `null` for a file
  not read yet (that needs `ffprobe`). External subtitles have no `codec`; forced ones are left out.
- **A file's `segments`** (intro, recap and end credits): `{ intro, recap, credits, afterCredits }`. The first three are `null` or
  `{ start, end, source, sure }`, in seconds; `source` is `chapters`, `sound` or `introdb`; `sure: false` means they may
  not fit this file. `afterCredits`: something follows the credits. See
  [times for players](library.md#times-for-players), also for IntroDB's attribution.
- **A season's `poster`** is its own picture at TMDB, or `null`:
  <details>
  <summary>When a season has one</summary>

  It comes with the episode list, only in aired order. A series from another source, such as TheTVDB, needs the TMDB ID
  and TMDB's API key, and TMDB must have a season of the same number with about as many episodes (two more or fewer, or
  a tenth; for specials it is enough that both have them). A poster once there stays until the series' TMDB ID or
  episode order changes.

  </details>

Pictures, genres, descriptions, trailers and TMDB ratings are filled in the background, in the language of the settings,
so they can be missing at first; after an update from an earlier version that takes a few minutes for some thousand
titles. AniDB has none.

**Playing**

- `url` is relative to namarr's address and works like an [external player](library.md#in-an-external-player) link:
  no sign-in, range requests.
- It lasts 12 hours from its last use, 24 at most, and until namarr restarts; a token's links end when you remove it.
  Ask right before playing.
- `subtitles` are the files next to the video (`.srt`, `.ass`, `.ssa`, `.sub`, `.sup`, `.vtt`, not VobSub pairs), e.g.
  for `mpv --sub-file=<url>`.

#### Watch progress

One state for the whole installation, in namarr's own database. Nothing is taken from or written to a media server, and
*Clean up* goes on asking the media servers, not this.

- **Send:** `{ "position": 1234.5, "duration": 5400, "at": "2026-05-01T20:15:00Z" }` in seconds, or
  `{ "watched": true }` (or `false`). `at` (when it was watched) is optional: without it, or with a time in the future, it counts as now. A state
  watched **later** than the one sent stays, so an offline device can deliver late.
- **Watched:** from 93 % of the duration on; `position` is then `null`. A lower position, sent later, makes it unwatched
  again. The end of part 1 of a film in several files does not mark the film.
- **An item:** `titleId`, `season` and `episode` (`null` for a film), `fileId`, `position`, `duration` (`null` if marked
  by hand and unknown to namarr), `watched`, `at`.
- **It belongs to the film or episode, not the file:** a better file or a new scan keeps it, and a file with several
  episodes counts for all. Compare `fileId` and `duration` (the file the `position` was measured in) with what you are
  about to play. It is deleted when the last file of the film or series leaves the library.
- The list has an `ETag` like the titles. Ignored titles are left out.
- `422 {"error": "not-tracked"}`: a trailer or extra, or a series file without an episode number.

#### Fetching a subtitle

Needs the account and key under *Settings → Subtitles* (*Fetch missing subtitles* may be off) and follows the rules of
[missing subtitles](automation.md#missing-subtitles): one made for exactly this file, else one of the title's ID, never
by name.

- It is written next to the video, never over an existing file, and listed in the history, where you can undo it.
- Times are adjusted if that setting is on and it takes no longer than 30 seconds.
- A subtitle already there in that language is linked. `url` is `null` when there is no file to hand out: VobSub, or
  inside the video (then `"embedded": true`).
- Languages as OpenSubtitles writes them: `de`, `en`, `pt-br`, `zh-cn`, …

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

### Coming from 0.2.x (token login)

Up to 0.2 you signed in with `NAMARR_TOKEN`. On the first visit after the update, choose a user name and password and
enter that token once. Keep it set: hooks, scripts and MCP clients use it unchanged. Every browser signs in once more.

> [!WARNING]
> `NAMARR_TOKEN=change-me`, from the earlier compose example, is refused: everyone knows it. Hooks and scripts that send
> it get `401`; give them a token from **Settings → API access**.

## Images and tags

`ghcr.io/firsttris/namarr` and `tristanteu/namarr`, for `linux/amd64` and `linux/arm64`:

| Tag | Content |
|---|---|
| `latest`, `x.y`, `x.y.z` | [releases](development.md#releases); `x.y` follows the patch releases of one minor version |
| `edge` | a build of `main`, made by hand |

The image includes `ffprobe` and `ffmpeg`: resolution and codecs are read even if a file name says nothing, the video
preview plays audio browsers cannot, and you can [make a video smaller](library.md#make-a-video-smaller).

## Updates and backup

Pull the new image and restart; the database migrates itself.

```bash
docker compose pull && docker compose up -d        # Docker Compose
docker pull tristanteu/namarr:latest               # docker run: pull, then remove and
                                                   # start the container with the same options
```

Podman Quadlet: `podman auto-update`. To stay on one minor version, pin a tag such as `0.9` instead of `latest`.

### What to back up

- **`/config`** holds everything namarr keeps: settings, API keys, watch folders, rules and the history that undo
  works from.
- **Your media:** a file replaced by *Overwrite* or *Keep better* stays next to its target as `*.namarr-bak-*` until you
  undo, so it belongs to your media backup. Space and how long they stay: [Trash](library.md#trash).

```bash
docker compose stop && tar czf namarr-config-$(date +%F).tar.gz config && docker compose start
```

namarr also copies the database to `/config/backups` once a day and before an update that changes it (the last 7 daily
and 3 update copies). Copy those at any time.

> [!WARNING]
> The copies hold your API keys. Copy `namarr.sqlite` itself only with the container stopped: it runs in WAL mode, and a
> copy taken while it writes can miss the last changes.

**Restore:** stop the container, put the copy in place of `namarr.sqlite` and delete `namarr.sqlite-wal` and
`namarr.sqlite-shm` next to it.

## Folders and libraries

namarr reads and writes only in the folders you list under **Settings → Folders**. You pick from them on the rename
page and for watch folders. **Browse…** in the settings and the first steps shows the whole container, so you find your
mounts; on the rename page and for watch folders it stays inside the listed folders.

| Type | Meaning |
|---|---|
| Folder | browse and change files there: downloads, photos, scans |
| Library: movies | also a target for movies in media mode |
| Library: series | also a target for series in media mode |
| Library: music | also a target for albums in media mode, see [Music](workbench.md#music); its albums are listed in the [library](library.md#music) |

- Matched files go to the **default** library of their kind (movies, series, music). Mark one per kind; the first is
  the default automatically.
- Watch folders can choose another library (say, an anime folder with its own series library).
- The rename page can put a whole job into one folder or rename in place.
- Rule mode uses no libraries: it renames in place unless you choose a folder.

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

Within one mount, *move* is an instant rename; across mounts namarr copies, checks the size, then deletes the source.

Settings from earlier versions are taken over: allowed root paths become folders, the default target becomes the default
library for movies and series.

## Environment variables

| Variable | Default | Meaning |
|---|---|---|
| `NAMARR_TOKEN` | – | One [API token](#api-tokens) for everything; the [setup](#sign-in) asks for it instead of the code. `change-me` is ignored. Use a long random one (`openssl rand -hex 32`); under 24 characters namarr warns. |
| `NAMARR_USER` / `NAMARR_PASSWORD` | – | The account, created on the first start instead of the setup page (password at least 8 characters). Ignored once an account exists. |
| `NAMARR_AUTH_HEADER` | – | A header set by a trusted reverse proxy, e.g. `Remote-User`. Counts only from `NAMARR_TRUSTED_PROXIES`, else it is dropped: anyone reaching the port could set it. |
| `NAMARR_TRUSTED_PROXIES` | `127.0.0.1,::1` | Where `NAMARR_AUTH_HEADER`, `X-Forwarded-For` and `X-Forwarded-Proto` may come from. See [trusted proxies](#trusted-proxies). |
| `NAMARR_ROOTS` | – | Folders to set up on the very first start, comma-separated, e.g. `/downloads,/movies`; only existing ones. Later: [Settings → Folders](#folders-and-libraries). |
| `NAMARR_CONFIG_DIR` | `/config` (Docker), `~/.local/share/namarr` (AppImage), `./config` | SQLite database (WAL). |
| `NAMARR_HOST` / `NAMARR_PORT` | `127.0.0.1` / `8420` | Outside Docker only reachable locally by default. |
| `PUID` / `PGID` | `1000` | The server starts as root, hands `/config` over, then runs as this user. |
| `UMASK` | – | Docker: octal permissions to leave out of new files and folders, e.g. `002` lets the group change and delete them. A move within one mount keeps a file's permissions. |
| `NAMARR_PATH_MAP` | – | Other containers' paths to namarr's, e.g. `/downloads:/data/downloads` (several comma-separated), for the [download client hook](automation.md#download-client-hook). |
| `NAMARR_MCP` | `on` | [MCP endpoint](automation.md#ai-agents-mcp): `on`, `readonly` (no tools that change files or start a download) or `off`. Unknown values mean `off`. |
| `NAMARR_DEMO` | – | `1`: offline demo catalog instead of TMDB, to try the UI. |
| `NAMARR_LOG_LEVEL` | `info` | pino log level. |
| `NAMARR_FFPROBE` | `ffprobe` | The ffprobe to run; the AppImage sets its own. |
| `NAMARR_FFMPEG` | `ffmpeg` | For the [video preview](library.md#video-preview), [openings](library.md#find-intro) and [converting](library.md#make-a-video-smaller); the AppImage sets its own. |
| `NAMARR_7ZIP` | `7zz`, then `7z` | The [7-Zip](#7-zip) to run for packed downloads. |
| `NAMARR_YTDLP` | `yt-dlp` | The yt-dlp that [fetches theme songs](library.md#fetching-missing-ones). |
| `NAMARR_FPCALC` | `fpcalc` | The fpcalc (Chromaprint) that fingerprints music for [AcoustID](metadata.md#acoustid). |
| `NAMARR_QJS` | `qjs` | The QuickJS yt-dlp runs YouTube's JavaScript with; Deno on the `PATH` serves as well. |
| `NAMARR_BROWSER` | – | AppImage only: the browser for the window, e.g. `/usr/bin/chromium`. |

### Trusted proxies

- IPs or ranges, IPv4 or IPv6, e.g. `10.88.0.5`, `10.88.0.0/16` or `fd00::/8`.
- Enter only your proxy's address, not your LAN: a client inside a trusted range counts as a proxy and could set its
  own `X-Forwarded-For` or proxy header.
- A proxy in another container has that container's address; one on the host reaches a container through the network's
  gateway, e.g. `10.88.0.1` (Podman) or `172.17.0.1` (Docker).
- From a proxy in a range, namarr reads only the entry that proxy wrote. Proxies entered by their own address are
  followed further, e.g. a tunnel in front of Caddy (enter both).

## 7-Zip

[Packed downloads](automation.md#packed-downloads) need 7-Zip (`7zz` or `7z`). The Docker image has it. For the
AppImage or your own build, install it from your distribution: on Debian and Ubuntu `7zip`, plus `7zip-rar` for RAR
(Debian: `non-free`, Ubuntu: `multiverse`). Without it the switch *Unpack archives* says what is missing; everything
else works. A new installation is noticed within a minute.

## Health and live events

- `GET /api/health`: for Docker, Quadlet or a load balancer; `{"status": "ok", "version": "x.y.z", "uptime": …}`. The
  UI shows the version at the bottom of the navigation, linked to its release notes.
- `GET /api/events`: Server-Sent Events: `job.progress`, `job.bytes`, `item.updated`, `inbox.added`, `watch.detected`,
  `library.updated`, `tracks.progress`, `convert.progress`, `subsync.progress`, `quasarr.updated`, `checksums.progress`.
- `POST /api/jobs` and `GET /api/jobs/<id>`: the [download client hook](automation.md#download-client-hook).
- `POST /api/mcp`: the [MCP server for AI agents](automation.md#ai-agents-mcp).
