<div align="center">

<h1>Every file, named right.</h1>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/banner.png">
  <img src="docs/banner-light.png" alt="namarr: Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv becomes Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.mkv" width="900">
</picture>

**The self-hosted renamer for movies, series, anime and music: a FileBot alternative for your home server.**

FileBot-style matching against TMDB, TheTVDB, TVmaze, AniDB and MusicBrainz, and ReNamer-style rules for everything
else, in one web UI in one Docker container, or as an AppImage on your Linux desktop. Every change starts as a preview,
and every change can be undone.

[![CI](https://github.com/firsttris/namarr/actions/workflows/ci.yml/badge.svg)](https://github.com/firsttris/namarr/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/firsttris/namarr?logo=github&label=release)](https://github.com/firsttris/namarr/releases/latest)
[![License: AGPL-3.0](https://img.shields.io/badge/license-AGPL--3.0-blue)](LICENSE)
[![Docs](https://img.shields.io/badge/docs-firsttris.github.io%2Fnamarr-d9862e)](https://firsttris.github.io/namarr/)
[![Docker Pulls](https://img.shields.io/docker/pulls/tristanteu/namarr?logo=docker&logoColor=white)](https://hub.docker.com/r/tristanteu/namarr)
[![Platforms](https://img.shields.io/badge/platform-amd64%20%7C%20arm64-lightgrey)](https://hub.docker.com/r/tristanteu/namarr/tags)
[![AppImage](https://img.shields.io/badge/desktop-AppImage-3d7ab8?logo=linux&logoColor=white)](https://github.com/firsttris/namarr/releases/latest)

[Why?](#why-namarr) •
[Features](#features) •
[Quick start](#quick-start) •
[FAQ](#faq) •
[Documentation](https://firsttris.github.io/namarr/) •
[Development](#development)

🖼️ **[Tour in pictures](https://firsttris.github.io/namarr/)**: renaming, the library and the inbox, without installing anything

📥 **Sibling project: [Haul](https://github.com/firsttris/haul)**, the self-hosted download manager that fetches what namarr names, in the same look

<sub>Deutsch: namarr benennt Filme, Serien, Anime und Musik auf deinem eigenen Server um, mit Abgleich gegen TMDB, TheTVDB, TVmaze, AniDB und MusicBrainz und Regeln wie in ReNamer; jede Änderung beginnt als Vorschau und lässt sich rückgängig machen, und die Mediathek zeigt, was fehlt, doppelt ist oder besser sein könnte. Die Oberfläche gibt es auf Deutsch und Englisch, die [Dokumentation](https://firsttris.github.io/namarr/) auf Englisch.</sub>

</div>

> [!TIP]
> **Preview first:** the rename page shows old → new, and nothing moves until you press the button. Watch folders and
> the download hook rename on their own only what is above the auto threshold; the rest waits in the inbox. Every
> rename lands in the history and can be undone per file, per job or everything since a day
> (see [Actions](https://firsttris.github.io/namarr/workbench.html#actions)).

## Why namarr?

**Your library deserves better names than `Show.S02E01.1080p.WEB.h264-GRP.mkv`.** 🎬

Downloads arrive with release names, old collections with whatever names someone gave them years ago. Plex,
Jellyfin, Emby and Kodi want something else. namarr looks every file up in a real metadata database, shows you the
new name before anything happens, and puts the file where your media server expects it. It runs on your own server,
next to your download client.

**For whom?** Anyone with a home server and a media library: movies, series, anime and music from downloads or old
collections, and for everything else (photos, scans) rules like in ReNamer.

- **One way from download to library**: watch folder, match, preview, rename, library refresh
- **Preview instead of "trust me"**: every name shows old → new with the match, its confidence and the reason;
  uncertain matches wait in an inbox for you
- **Undo, always**: per file, per job or everything since a day, as long as the target is unchanged
- **Your library at a glance**: what is missing, there twice or wrongly named, what could be better and what takes
  the space
- **Your names, your format**: Plex, Jellyfin, Emby and Kodi built in, or your own template, or the format
  **detected from your existing library**

## Features

Short per area; the details are on the linked page of the [documentation](https://firsttris.github.io/namarr/).

| Area | What namarr does |
|---|---|
| 🎬 [Movies, series, anime](https://firsttris.github.io/namarr/metadata.html) | Matching against TMDB, TheTVDB, TVmaze and AniDB, IDs in folder names (`{tmdb-1399}`, `[tvdbid-72073]`), aired, DVD and absolute order, ffprobe for names without resolution or codec |
| 🎵 [Music](https://firsttris.github.io/namarr/workbench.html#music) | Albums like a season pack: matching against MusicBrainz by tags, folder and file names, track count and track lengths, `[mbid-…]` in folder names, multi-disc albums, compilations, built-in formats for Jellyfin, Emby, Plex, Kodi and Navidrome; tags and covers on request, with preview and undo; otherwise files are only renamed or moved |
| 📚 [Library](https://firsttris.github.io/namarr/library.html) | Films, series, [film series](https://firsttris.github.io/namarr/library.html#film-series) and albums with what is missing, there twice or wrongly named; videos without your audio or subtitle language, damaged or cut off, on request also [silent damage](https://firsttris.github.io/namarr/library.html#silent-damage) (bit rot); [Upcoming](https://firsttris.github.io/namarr/library.html#upcoming) episodes, [Could be better](https://firsttris.github.io/namarr/library.html#could-be-better) with a comparison before replacing, [storage](https://firsttris.github.io/namarr/library.html#storage), [clean up](https://firsttris.github.io/namarr/library.html#clean-up) with optional [IMDb ratings](https://firsttris.github.io/namarr/library.html#imdb-ratings) and a [trash](https://firsttris.github.io/namarr/library.html#trash) |
| 🔍 [Preview & undo](https://firsttris.github.io/namarr/workbench.html#the-preview) | Old and new names before anything moves, keyboard control, another match per title, choices remembered per release name, undo per file, job or everything since a day |
| ⚖️ [Conflicts](https://firsttris.github.io/namarr/workbench.html#conflicts) | Skip, overwrite (old file to the trash), suffix, or *keep better* by resolution, source, HDR, codec and audio |
| 🧩 [Naming formats](https://firsttris.github.io/namarr/workbench.html#formats) | Template language with live example, built in: Plex, Jellyfin, Emby, Kodi, own formats per kind, **detect the format of your existing library** |
| ✏️ [Rules](https://firsttris.github.io/namarr/workbench.html#rules) | 16 ReNamer-style steps (replace, regex, numbering, clean up …), photos by EXIF date, tags as values, rules as YAML |
| 📥 [Watch folders](https://firsttris.github.io/namarr/automation.html#watch-folders) · [Inbox](https://firsttris.github.io/namarr/automation.html#inbox) | Wait for finished downloads, one job per season pack or album, auto threshold, uncertain matches wait for your approval |
| 🔎 [Quasarr](https://firsttris.github.io/namarr/automation.html#quasarr) | Optional connection to [Quasarr](https://github.com/rix1337/Quasarr), a separate program you run yourself, for content you may download: search missing films, episodes and seasons, or a better version with each release judged against your file; the download is renamed on its own, or [compared with the old file](https://firsttris.github.io/namarr/library.html#find-and-replace-a-better-version) before it replaces it |
| 🔗 [Download clients](https://firsttris.github.io/namarr/automation.html#download-client-hook) | Hook for qBittorrent, SABnzbd and NZBGet, path mapping between containers |
| 📦 [Packed downloads](https://firsttris.github.io/namarr/automation.html#packed-downloads) | Takes videos and subtitles out of RAR, ZIP and 7z archives, also in volumes, and leaves the archives for seeding |
| 📁 [Folders](https://firsttris.github.io/namarr/installation.html#folders-and-libraries) | One default folder each for movies, series and music, move, copy or rename in place, folder browser for every path |
| 📦 [Make smaller](https://firsttris.github.io/namarr/library.html#make-a-video-smaller) | Converts a film or episode to H.265 or AV1; says before what it gets and how long it takes, checks the new file and keeps the original until you delete it |
| ⏭️ [Intros](https://firsttris.github.io/namarr/library.html#find-intro) | Finds the opening of a season by the sound its episodes share and writes chapters into MKV, checked by ear before and undone at any time |
| ▶️ [Watch](https://firsttris.github.io/namarr/library.html#in-an-external-player) | Preview in the browser, or open the unchanged file in VLC, mpv and other players over a short-lived link |
| 🔔 [After a job](https://firsttris.github.io/namarr/automation.html#after-a-job) | Library refresh for Jellyfin, Emby and Plex, notifications via ntfy, Gotify, Telegram, Discord or webhook |
| 💬 [Subtitles](https://firsttris.github.io/namarr/automation.html#missing-subtitles) | Missing subtitles from OpenSubtitles in your languages, by file hash or title ID, with your own account; [fits their times](https://firsttris.github.io/namarr/library.html#check-subtitles) to the sound |
| 🤖 [AI agents](https://firsttris.github.io/namarr/automation.html#ai-agents-mcp) | MCP server: run the library from a chat (rename, see what is missing or could be better and load it with [Quasarr](https://firsttris.github.io/namarr/automation.html#quasarr), clean up into the trash), with preview and undo |

Also: [REST API and live events](https://firsttris.github.io/namarr/installation.html#health-and-live-events),
[health check](https://firsttris.github.io/namarr/installation.html#health-and-live-events) for Docker and Quadlet,
[sign-in](https://firsttris.github.io/namarr/installation.html#sign-in) with user and password, API tokens per program, or through a trusted reverse proxy,
UI in English and German, including every server message, and in a light and a dark theme (*Auto* follows the system).

### Metadata sources

| Source | Movies | Series | Anime | Access |
|---|:---:|:---:|:---:|---|
| **TMDB** | ✅ | ✅ | ✅ | your own API key |
| **TheTVDB** | ✅ | ✅ | ✅ | API key, plus PIN for a user-supported key |
| **TVmaze** | | ✅ | | none, free |
| **AniDB** | | | ✅ | registered client |
| **MusicBrainz** | | | | albums and tracks, none, free (1 request per second) |
| **AcoustID** | | | | optional: tracks by their sound, your own keys, free for non-commercial use |

Series and movies can come from different sources, and every watch folder can pick its own series source, for
example AniDB for an anime folder. Details: [Metadata sources](https://firsttris.github.io/namarr/metadata.html).

## Screenshots

<table>
  <tr>
    <td><a href="docs/screenshot-workbench.png?raw=true"><img src="docs/screenshot-workbench.png" alt="namarr rename page: Severance files with their old and new names side by side"></a><br><sub><b>Rename</b>: a season of Severance, old → new</sub></td>
  </tr>
  <tr>
    <td><a href="docs/screenshot-library.png?raw=true"><img src="docs/screenshot-library.png" alt="namarr library: films and series, some marked with missing episodes, a duplicate or a wrong name"></a><br><sub><b>Library</b>: what is there, and what is wrong with it</sub></td>
  </tr>
  <tr>
    <td><a href="docs/screenshot-dashboard.png?raw=true"><img src="docs/screenshot-dashboard.png" alt="namarr dashboard with the inbox, watch folders and recent jobs"></a><br><sub><b>Dashboard</b>: inbox, watch folders and the latest jobs at a glance</sub></td>
  </tr>
</table>

## namarr and the alternatives

| | What it is | How namarr compares |
|---|---|---|
| FileBot | Desktop and command-line renamer with matching against online databases | The same idea as a web UI on your server, with preview, undo history, watch folders and an inbox |
| ReNamer | Rule-based batch renamer for the Windows desktop | Rules are built in, without a database, or after the lookup in watch folders |
| Sonarr · Radarr | Download managers that rename what they import themselves | No automatic downloading or quality profiles: focused on naming, with an optional [search on a click](https://firsttris.github.io/namarr/automation.html#quasarr) for what is missing or could be better; their IDs in folder names are read directly |

## Quick start

namarr runs as one container (`tristanteu/namarr` or `ghcr.io/firsttris/namarr`, amd64 and arm64) with a SQLite
database and static builds of `ffmpeg`, `ffprobe` and `fpcalc` inside. You need a server with Docker or Podman and, for media, an API key for one of
the [metadata sources](https://firsttris.github.io/namarr/metadata.html) (TVmaze needs none).

```bash
mkdir namarr && cd namarr
curl -o compose.yml https://raw.githubusercontent.com/firsttris/namarr/main/docker/compose.example.yml
# set your media mount, then
docker compose up -d
docker compose logs namarr    # the setup code for the first visit
```

Pick the way that fits your server:

- **Docker Compose:** the lines above, details under [Docker Compose](https://firsttris.github.io/namarr/installation.html#docker-compose).
- **Desktop (AppImage):** no server at hand? See [below](#desktop-appimage).
- **docker run:** a single command, see below.
- **Podman Quadlet:** unit file and auto-update under [Podman Quadlet](https://firsttris.github.io/namarr/installation.html#podman-quadlet).
- **Synology, Unraid, TrueNAS:** a template for each, step by step under [namarr on a NAS](https://firsttris.github.io/namarr/nas.html).
- **From an agent:** give Claude Code or another coding agent this repository and SSH access to your server and say:
  "Set up namarr on my server, following the [installation guide](https://firsttris.github.io/namarr/installation.html)."

<details>
<summary><b>docker run</b></summary>

```bash
docker run -d --name namarr --restart unless-stopped \
  -p 8420:8420 \
  -e PUID=1000 -e PGID=1000 \
  -v ./config:/config \
  -v /mnt/data:/data \
  tristanteu/namarr:latest
```

</details>

<details>
<summary><b>Podman Quadlet</b></summary>

```bash
mkdir -p ~/.config/containers/systemd ~/namarr/config
curl -o ~/.config/containers/systemd/namarr.container https://raw.githubusercontent.com/firsttris/namarr/main/docker/quadlet/namarr.container
# adjust /mnt/data in namarr.container, then
systemctl --user daemon-reload && systemctl --user start namarr
```

</details>

| Volume | Content |
|---|---|
| `/config` | SQLite database |
| `/data` | your downloads and your library (or one mount each, see the installation guide) |

Then open **http://localhost:8420**, create your account (the setup asks once for the code from the log, `docker logs namarr`), and under *Settings* add your
[folders](https://firsttris.github.io/namarr/installation.html#folders-and-libraries) (`/data`, or your download,
movie and series mounts) and a TMDB API key, or set up one of the [other sources](https://firsttris.github.io/namarr/metadata.html).
Environment variables, image tags and updates are in the [installation guide](https://firsttris.github.io/namarr/installation.html).

> [!IMPORTANT]
> Everything namarr keeps, including the history that undo works from, is the SQLite database in `/config`
> (`~/.local/share/namarr` for the AppImage).
> Back it up with the container stopped, see [Updates and backup](https://firsttris.github.io/namarr/installation.html#updates-and-backup).

### Desktop (AppImage)

On your own Linux PC, a free stand-in for FileBot and ReNamer, without Docker: download
`namarr-x86_64.AppImage` (or `namarr-aarch64.AppImage`) from the
[latest release](https://github.com/firsttris/namarr/releases/latest), make it executable and start it.

```bash
chmod +x namarr-x86_64.AppImage && ./namarr-x86_64.AppImage
```

namarr opens in its own window (Chrome, Chromium, Brave or Edge in app mode, else your default browser),
listens only on this computer, needs no login and keeps its data in `~/.local/share/namarr`. Closing the
window leaves it running for your watch folders; *Settings → Desktop* quits it or starts it at login.
Ports, updates with Gear Lever or AppImageUpdate, and removal: [Desktop (AppImage)](https://firsttris.github.io/namarr/installation.html#desktop-appimage).

## FAQ

<details>
<summary><b>What does namarr cost?</b></summary>

The software is free (AGPL). TMDB, TheTVDB and AniDB need your own key or client, TVmaze needs nothing; see
[Metadata sources](https://firsttris.github.io/namarr/metadata.html).
</details>

<details>
<summary><b>Will it mess up my library?</b></summary>

On the rename page you see old → new first, conflicts included, and nothing moves until you press the button. Watch
folders and the download hook rename on their own only above the auto threshold. Every operation lands in the history
and can be undone per file, per job or everything since a day, as long as the target file is unchanged. A file replaced
by *Overwrite* or *keep better* is kept in the trash and restored on undo
([Actions](https://firsttris.github.io/namarr/workbench.html#actions),
[Conflicts](https://firsttris.github.io/namarr/workbench.html#conflicts)).
</details>

<details>
<summary><b>Does it work with Plex, Jellyfin, Emby and Kodi?</b></summary>

Yes: each has a built-in naming format, and after a job namarr can refresh the library of Jellyfin, Emby and Plex so
new episodes show up right away ([Formats](https://firsttris.github.io/namarr/workbench.html#formats),
[After a job](https://firsttris.github.io/namarr/automation.html#after-a-job)).
</details>

<details>
<summary><b>My library already has its own naming scheme. Do I have to change it?</b></summary>

No. *Detect from library* takes one of your files, works out the template behind its name, checks it against more
files of the same library and offers it as a format. New files then come out named like the old ones
([Formats](https://firsttris.github.io/namarr/workbench.html#formats)).
</details>

<details>
<summary><b>How does it work with my download client?</b></summary>

Either a watch folder, which waits until a download is finished, or a hook that qBittorrent, SABnzbd or NZBGet call
after every download. Sure matches are renamed right away, uncertain ones wait in the inbox, and a notification can
tell you so ([Automation](https://firsttris.github.io/namarr/automation.html)).
</details>

<details>
<summary><b>Does namarr download anything?</b></summary>

No films or episodes by itself: namarr comes with none, and with no sites or links to get them from. It can fetch
subtitles and, if you turn it on, [theme songs](https://firsttris.github.io/namarr/library.html#fetching-missing-ones).

You can connect [Quasarr](https://github.com/rix1337/Quasarr), a separate program you set up yourself, and pass searches
and downloads to it, only when you, or an AI agent you asked, start them. **Use it only for what you may download where you
live.** To replace a file with a better version, compare the two first
([Quasarr](https://firsttris.github.io/namarr/automation.html#quasarr),
[Could be better](https://firsttris.github.io/namarr/library.html#could-be-better)).
</details>

<details>
<summary><b>Can I use Claude or other agents with namarr?</b></summary>

Yes, over MCP, and it can run the library from a chat: rename with preview and undo, clean up into the trash, see what
is missing or could be better, and load it with Quasarr connected. Nothing is deleted for good from there, and `NAMARR_MCP=readonly` leaves
out every tool that changes files or starts a download.

```bash
claude mcp add --transport http namarr http://localhost:8420/api/mcp --header "Authorization: Bearer <token>"
```

The token comes from *Settings → API access*, one per program.

Tools and setup for other clients: [AI agents (MCP)](https://firsttris.github.io/namarr/automation.html#ai-agents-mcp).
</details>

<details>
<summary><b>Is it safe to expose?</b></summary>

- **Sign-in required:** the UI needs the account's user and password (set up on the first start with a
  code from the log, so nobody else can create the account first), the API a token per program. Failed
  sign-ins are limited per address. Behind a reverse proxy, a trusted header such as `Remote-User` can take the place of
  the login, accepted only from the addresses in `NAMARR_TRUSTED_PROXIES`.
- **Only your folders:** namarr reads and writes only inside the folders listed under *Settings → Folders*.
- **No root:** the server hands `/config` over and then runs as `PUID`/`PGID`.
- **Open code:** anyone can read it and report problems.

See [Environment variables](https://firsttris.github.io/namarr/installation.html#environment-variables).
</details>

<details>
<summary><b>namarr parsed a release name wrong. What now?</b></summary>

Please report it: a release name namarr gets wrong is the most useful issue there is. Every reported miss becomes an
entry in the parser corpus ([Parser corpus](https://firsttris.github.io/namarr/development.html#parser-corpus)).
</details>

## Documentation

Everything in detail, with search: **https://firsttris.github.io/namarr/**. To get started
[Installation](https://firsttris.github.io/namarr/installation.html) and the
[Rename](https://firsttris.github.io/namarr/workbench.html), for what you already have the
[Library](https://firsttris.github.io/namarr/library.html), for downloads that rename themselves
[Automation](https://firsttris.github.io/namarr/automation.html), for the databases behind the names
[Metadata sources](https://firsttris.github.io/namarr/metadata.html), and for the current state the
[Roadmap](https://firsttris.github.io/namarr/development.html#roadmap). The home page is a
[tour in pictures](https://firsttris.github.io/namarr/); the same pages are in [`docs/`](docs/) here on GitHub.

## Development

[![TypeScript](https://img.shields.io/badge/TypeScript-strict-3178c6?logo=typescript&logoColor=white)](https://www.typescriptlang.org)
[![Bun](https://img.shields.io/badge/Bun-000000?logo=bun&logoColor=white)](https://bun.sh)
[![TanStack](https://img.shields.io/badge/TanStack-Start%20%7C%20Query-ff4154?logo=reactquery&logoColor=white)](https://tanstack.com/start)
[![React](https://img.shields.io/badge/React-149eca?logo=react&logoColor=white)](https://react.dev)
[![Tailwind](https://img.shields.io/badge/Tailwind-38bdf8?logo=tailwindcss&logoColor=white)](https://tailwindcss.com)
[![SQLite](https://img.shields.io/badge/SQLite-Drizzle-003b57?logo=sqlite&logoColor=white)](https://orm.drizzle.team)

Requirements: [Bun](https://bun.sh/) in the version from `packageManager` in `package.json`, and Git.

```bash
git clone https://github.com/firsttris/namarr
cd namarr
bun install
NAMARR_DEMO=1 bun run dev   # http://localhost:8420 with an offline demo catalog
```

Checks, tests, the parser corpus and releases are described in [Development](https://firsttris.github.io/namarr/development.html).

| Package | Content |
|---|---|
| `packages/core` | Domain logic without a framework: parser, matcher, formatter, rules, scanner, file operations, jobs |
| `packages/providers` | TMDB, TheTVDB, TVmaze, AniDB, MusicBrainz (cache, rate limit, episode orders), demo catalog |
| `packages/db` | Drizzle schema, migrations, repositories (`bun:sqlite`) |
| `apps/server` | TanStack Start: routes, server functions, MCP server, job queue and watch folders |
| `docker` | Dockerfile, Compose example, Quadlet, templates for Synology, Unraid and TrueNAS |
| `packaging/appimage` | AppImage for the Linux desktop: build script, desktop file, AppStream metadata, smoke test |
| `docs` | The documentation; `website/` builds it for the web |

## Contributing

Bugs and ideas are welcome as issues. A release name that namarr parses wrong is the most useful one: add it to
`packages/core/test/corpus/releases.yaml` or paste it into an issue. Pull requests are welcome; please run
`bun run lint`, `bun run typecheck` and `bun run test` before opening one. What belongs in one, and which checks it gets:
[Contributing](https://firsttris.github.io/namarr/contributing.html). Rules for coding agents are in [`AGENTS.md`](AGENTS.md),
their skills in [`.agents/skills`](.agents/skills).

---

<div align="center">

⭐ **Like namarr?** A [star on GitHub](https://github.com/firsttris/namarr) helps others find it.

[Report a bug](https://github.com/firsttris/namarr/issues/new) &nbsp;·&nbsp; [Request a feature](https://github.com/firsttris/namarr/issues/new)

<sub>License: <a href="LICENSE">AGPL-3.0</a> · © Tristan Teufel and contributors<br>
Changed versions you pass on or run for others must offer their source code under the AGPL; a commercial license without these obligations is available via <a href="https://teufel-it.de">teufel-it.de</a>.<br>
namarr is not affiliated with TMDB, TheTVDB, TVmaze, AniDB, FileBot, ReNamer, Sonarr, Radarr or Quasarr.<br>
namarr contains and provides no media. You are responsible for having the rights to what you download and manage with it.<br>
This product uses the TMDB API but is not endorsed or certified by TMDB.</sub>

</div>
