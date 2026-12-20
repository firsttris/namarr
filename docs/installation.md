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
`http://<host>:8420` and, under **Settings**:

1. add your [folders](#folders-and-libraries): `/data` from the example, or your own mounts, each
   picked with *Browse …*; until then the dashboard asks for them;
2. add your own TMDB API key (themoviedb.org → Settings → API; a v3 key or a v4 token), or set up
   one of the [other metadata sources](metadata.md).

## Podman Quadlet

```sh
mkdir -p ~/.config/containers/systemd ~/namarr/config
cp docker/quadlet/namarr.container ~/.config/containers/systemd/   # adjust /mnt/data in it
systemctl --user daemon-reload && systemctl --user start namarr
loginctl enable-linger $USER   # start after boot, even without a login
```

Rootless, leave `PUID` empty: root in the container already is your own user, and a `PUID` would be
mapped to a foreign subuid. Rootful (`/etc/containers/systemd/`), set `PUID`/`PGID` as with Docker.
Updates: `podman auto-update` (the unit sets `AutoUpdate=registry`).

## Unraid

A template is in [`docker/unraid/namarr.xml`](https://github.com/firsttris/namarr/blob/main/docker/unraid/namarr.xml).

## Security

namarr has **no login**: whoever reaches its port can rename, move and delete files in the folders
set up in it, and read the API keys in the settings. Run it only in a network you trust, such as
your home network or a [Tailscale](https://tailscale.com) tailnet, and do not forward the port to the
internet. To reach it from outside, put it behind a reverse proxy that does the sign-in itself
(Authelia, Authentik, oauth2-proxy, Cloudflare Access, the proxy's Basic Auth) and set
[`NAMARR_ALLOWED_HOSTS`](#environment-variables) to the proxy's host name.

What namarr does refuse are requests that a web page of another site makes from your browser:

- a different `Origin` (a form or script on another site posting to namarr) or a cross-site request
  (`Sec-Fetch-Site`) gets `403`; opening a namarr page from a link or bookmark still works;
- a browser request to a host name that is not namarr's own gets `421` (DNS rebinding: a foreign
  domain made to point at namarr's address). namarr's own names are IP addresses, names without a dot
  (`nas`, `localhost`, a container name), names under `.local`, `.lan`, `.home`, `.home.arpa`,
  `.internal`, `.fritz.box` or `.ts.net` (Tailscale MagicDNS), and those in `NAMARR_ALLOWED_HOSTS`.

Programs such as download clients, scripts and [MCP clients](automation.md#ai-agents-mcp) send no
`Origin`; they get through under any host name and need no token.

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
| Login | none | none, see [Security](#security) |
| Folder browser | starts in your home folder | starts at `/` of the container |
| ffprobe | inside the AppImage | inside the image |

- **Closing the window** leaves namarr running, so watch folders keep working. Starting the AppImage
  again opens the window of the running namarr instead of a second one. To quit, use
  **Settings → Desktop → Quit namarr**.
- **Start at login**: **Settings → Desktop**, off by default. It adds
  `~/.config/autostart/namarr.desktop`, which starts namarr without a window.
- **Port**: `namarr-x86_64.AppImage --port 9000` starts from another port; `--hidden` starts without a
  window. `--help` prints the options without starting namarr.
- **No login, closed to other computers**: namarr listens on `127.0.0.1` only. Requests from other
  web pages (another `Origin`, a cross-site request, or another host name pointing at 127.0.0.1) are
  refused; only `127.0.0.1`, `localhost` and `[::1]` with namarr's port count as its own.
  Scripts and [MCP clients](automation.md#ai-agents-mcp) use the address without a token; the port
  is in `~/.local/share/namarr/instance.json`.
- **Updates**: AppImageUpdate and launchers such as [Gear Lever](https://flathub.org/apps/it.mijorus.gearlever)
  update it from the GitHub release (zsync, only the changed parts are downloaded); or download the
  new file and replace the old one. Your data stays in `~/.local/share/namarr`.
- **Backup**: quit namarr, then copy `~/.local/share/namarr` (see [below](#updates-and-backup)).
- The `NAMARR_*` [environment variables](#environment-variables) still apply, e.g.
  `NAMARR_CONFIG_DIR=/mnt/data/namarr` for the data or `NAMARR_ROOTS` for the first folders.
  `NAMARR_HOST` does not: the desktop mode listens on `127.0.0.1` only.

To remove it: delete the AppImage, `~/.local/share/namarr` and, if you turned on the start at login,
`~/.config/autostart/namarr.desktop`.

## Images and tags

Images are published to `ghcr.io/firsttris/namarr` and `tristanteu/namarr` for `linux/amd64` and
`linux/arm64`:

| Tag | Content |
|---|---|
| `latest`, `x.y`, `x.y.z` | releases; `x.y` follows the patch releases of one minor version |
| `edge` | the current state of `main` |

A new version is published by pushing a tag `vX.Y.Z` (see [Releases](development.md#releases));
`edge` is built by hand with the *Release* workflow on `main`. The image contains a static `ffprobe`, so
resolution and codecs are read even from files whose names say nothing about them.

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
`/config`. Back up `/config` with the container stopped: the database runs in WAL mode, and a copy
taken while it writes can miss the last changes.

```bash
docker compose stop && tar czf namarr-config-$(date +%F).tar.gz config && docker compose start
```

## Folders and libraries

Under **Settings → Folders** you list every folder namarr may use. namarr reads and writes only
inside them, and you pick files from them in the workbench and for watch folders. Every path field
has a **Browse …** button that opens a folder browser; in the settings it shows the whole container,
so you can find your mounts.

Each folder has a type:

| Type | Meaning |
|---|---|
| Folder | browse and change files there: downloads, photos, scans |
| Library: movies | also a target for movies in media mode |
| Library: series | also a target for series in media mode |
| Library: music | also a target for albums in media mode, see [Music](workbench.md#music) |

Matched files go to the **default** library of their kind: a movie to the default movie library, an
episode to the default series library, an album to the default music library. Mark one library per kind as default; the first one is it
automatically. Watch folders can choose another library per kind (an anime download folder with
its own series library, say), and the workbench can put a whole job into one folder or rename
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
| `NAMARR_ALLOWED_HOSTS` | – | Further host names a browser may open namarr by (see [Security](#security)), comma-separated: `namarr.example.com`, `.example.com` for the domain and its subdomains, `*` for any (turns the host check off). Needed behind a reverse proxy with a public name. |
| `NAMARR_ROOTS` | – | Optional: folders to set up on the very first start, comma-separated, e.g. `/downloads,/movies`; only those that exist. Afterwards the folders are managed under *Settings → Folders* (see [below](#folders-and-libraries)). |
| `NAMARR_CONFIG_DIR` | `/config` (Docker), `~/.local/share/namarr` (AppImage), `./config` | SQLite database (WAL). |
| `NAMARR_HOST` / `NAMARR_PORT` | `127.0.0.1` / `8420` | Outside Docker only reachable locally by default; `0.0.0.0` for your network (no login, see [Security](#security)). |
| `PUID` / `PGID` | `1000` | The server starts as root, hands `/config` over and then runs as this user. |
| `NAMARR_PATH_MAP` | – | Maps paths of other containers to namarr's view, e.g. `/downloads:/data/downloads` (several separated by commas). Used by the [download client hook](automation.md#download-client-hook). |
| `NAMARR_MCP` | `on` | [MCP endpoint](automation.md#ai-agents-mcp) for AI agents: `on`, `readonly` (no tools that change files) or `off`. An unknown value turns it off. |
| `NAMARR_DEMO` | – | `1`: offline demo catalog instead of TMDB, to try the UI and for the E2E tests. |
| `NAMARR_LOG_LEVEL` | `info` | pino log level. |
| `NAMARR_FFPROBE` | `ffprobe` | The ffprobe to run; the AppImage sets its own. |
| `NAMARR_BROWSER` | – | AppImage only: the browser for the window, e.g. `/usr/bin/chromium`. |

## Health and live events

- `GET /api/health`: health check for Docker, Quadlet or a load balancer; answers `{"status": "ok", "version": "x.y.z", "uptime": …}`. The UI shows the version at the bottom of the navigation, linked to its release notes.
- `GET /api/events`: Server-Sent Events: `job.progress`, `item.updated`, `inbox.added`,
  `watch.detected`.
- `POST /api/jobs` and `GET /api/jobs/<id>`: the [download client hook](automation.md#download-client-hook).
- `POST /api/mcp`: the [MCP server for AI agents](automation.md#ai-agents-mcp).
