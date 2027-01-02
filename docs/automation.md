---
description: >-
  Let namarr rename on its own: watch folders, the inbox, the download client hook, downloads with Quasarr, AI agents over MCP, library refresh and notifications.
---

# Automation

Let namarr rename new downloads on its own and ask you only when it is unsure. Start with a watch folder.

![Dashboard](screenshot-dashboard.png)

## Watch folders

Pick a folder under *Watch folders* (**Watch a folder**): what is downloaded there is renamed on its own.

- A file counts as finished once its size and time stay **stable** (per folder, default 30 s). `.part`, `.!qB`, `.tmp`
  and similar files of running downloads are ignored.
- A release folder becomes **one job**, so a season pack is one job. Files still being written follow in their own.
- Only matches from the **auto threshold** up (default 90 %) run, the rest waits in the [inbox](#inbox). With
  *Always review* nothing runs without your approval.
- After you create a watch folder, namarr says how many files already lie there and offers a preview of them. An old
  backlog is otherwise left alone: use the rename page. A preview there alone does not keep the watch folder from taking a file.

### Settings per folder

- **Libraries:** its own choice per kind, else the default one for movies and series (see
  [Folders and libraries](installation.md#folders-and-libraries)).
- **Options:** [formats](workbench.md#formats) for movies and series (else the default), series source, action and
  conflict policy.
- **Action:** **move**, or **copy** to leave the download for a torrent client that still seeds it.
- **Rules afterwards:** a saved [rule](workbench.md#rules), for example for case or separators. The job then runs in
  *Both* mode.
- **Music:** [write tags](workbench.md#writing-tags) into surely recognised albums and
  [fetch a cover](workbench.md#covers) where there is none. Both are off by default, and an album in the inbox is not
  touched before you approve it.
- **Unpack archives:** takes videos out of [packed releases](#packed-downloads). Off by default.

After a move, the release folder goes too once it is empty or holds only leftovers (`.sfv`, `.nzb`, `Thumbs.db`). The
watch folder itself stays.

### If files are left lying

- **Network drives** (NFS, SMB, 9p) do not report new files; namarr recognises them and looks every 30 seconds. On
  other mounts (sshfs, rclone, some mergerfs setups), set *Detect new files* to *Look every 30 seconds*.
- **Missed or late files** are picked up anyway: what arrived while namarr was down, at the next start; missed
  notices, every five minutes; a drive mounted late, within half a minute.
- **A drive that is briefly gone:** the job is tried again after 30 seconds, then less often, for about half an hour.
- **After a restart**, unfinished jobs of watch folders and the hook go on (at most three times) and wait for drives that
  are not mounted yet; a missing library folder is not created. Jobs from the rename page do not go on by themselves.

<details>
<summary>Files that namarr itself puts into a watch folder</summary>

- A renamed file that stays there (no library) is left alone, also after a restart. The same goes for what the rename
  page or the hook puts there.
- What **another watch folder** puts there is new, once: you can chain watch folders, and two that feed each other stop
  after one round.
- A file you put in its place later is new again; one you edit there is looked at again at the next start.

</details>

## Packed downloads

SABnzbd and NZBGet unpack on their own, qBittorrent does not. Turn on *Unpack archives* (watch folder, hook or rename
page), and namarr takes the videos out of RAR (4 and 5), ZIP and 7z archives, also split into volumes (`.rar` + `.r00`,
`.part1.rar`, `.7z.001`, `.zip` + `.z01`). This needs 7-Zip: the Docker image has it, for the AppImage see
[installation](installation.md#7-zip).

- **The archives stay as they are**, also with *move*, so the client can go on seeding.
- **The preview only lists the videos** (`…/x.rar!//video.mkv`). They are unpacked when the job runs, straight into the
  library, so nothing takes space while it waits for approval.
- **What comes out:** video with subtitles and NFO, audio in a music folder. Archives inside archives are not opened.
  Where the file and release folder names say nothing, the archive's name counts. Resolution and codec come from the
  names only.
- **Waiting:** a watch folder starts when all volumes are there and unchanged for a while (an empty one counts as
  missing). After half an hour without a change, a missing volume is reported in the inbox; namarr goes on when it arrives.
- **Undo** deletes the unpacked file only if the archive still gives exactly the same one, which takes as long as
  unpacking. If the archive is gone or changed, the file is the last copy: it stays, and the undo says so.

<details>
<summary>Problems, limits and archives already handled</summary>

- **Problems** are reported once in the inbox: encrypted (no passwords), damaged, or file names that lead out of the
  folder or that 7-Zip cannot read (old ZIP files in another encoding). namarr looks again when the archive changes.
  Volumes that are links are not followed: the archive counts as incomplete.
- **Limits:** 1000 files and 1 TB per archive, at most 20 times its packed size (plus 100 MB), and enough free space at
  the target. Unpacking stops when more comes out than the archive lists, or 7-Zip does nothing for ten minutes.
- **Never twice:** a handled archive is left alone, also after an undo or restart, until a volume's size or modification
  time changes (repaired, completed, replaced). So is one whose video already lies unpacked next to it (same name or
  size), or did with the same size until namarr moved it.

</details>

## Inbox

Everything namarr is not sure about waits here. The number at *Inbox* counts what needs you.

With [Quasarr](#quasarr) connected there is also a **Downloads** view next to **To check**.
The number then includes failed downloads (also ones that arrived but could not be taken in) and captchas.

- It lists first what needs you, then what is loading, waiting and finished, and what became of each.
- Per download: **Retry**, **Solve CAPTCHA in Quasarr**, **Open job**, **Remove from list** (only takes it off namarr's
  list; Quasarr keeps loading).
- **Remove finished** clears the downloads whose files are all renamed.

### Files to check

Uncertain matches from watch folders and the hook wait here with the reason, for example two similar candidates or a
[doubtful season](workbench.md#doubtful-seasons). A [notification](#notifications) can tell you.

The files of one season or album are one entry; files without a match are grouped by the title in their names. Act on
the group, or on one file after *Show files*:

- **Approve** renames them. **Approve all from 80%** does it for every sure match, never for a
  [doubtful season](workbench.md#doubtful-seasons).
- **Assign** picks the right series, movie or album (for a single file without a match also on the dashboard). The files
  stay in the inbox until you approve them. *Change* (file with a match) or *Open in “Rename”* (without) opens one file
  on the rename page.
- **Ignore** leaves the files where they are and takes them out of the inbox. *Undo* brings them back; later you can
  still open them through their job.

If the metadata source does not answer (network, limit, missing key), only the files of that title wait. namarr tries
again after five minutes, then less often (up to hourly), and right after you save the settings. Sure matches then run,
except for a watch folder that is paused or deleted by then.

## Download client hook

Your download client can call namarr after every finished download, instead of or next to a watch folder. Sure matches
are renamed right away, the rest waits in the inbox. Make a token for the client under **Settings → API access**.

```bash
curl -X POST http://namarr:8420/api/jobs \
  -H "Authorization: Bearer $TOKEN" \
  -d path="/data/downloads/tv/Severance.S02.German.DL.1080p.WEB-GRP" -d watchFolder=Series
```

- **qBittorrent** → Options → Downloads → *Run external program on torrent finished*:
  `curl -s -X POST http://namarr:8420/api/jobs -H "Authorization: Bearer TOKEN" --data-urlencode "path=%F" -d watchFolder=Series`
  (`%F` is the folder for several files, otherwise the file.)
- **SABnzbd / NZBGet**: a post-processing script with the same line, `path` from `$SAB_COMPLETE_DIR` or `$NZBPP_DIRECTORY`.
- **Different mounts** (client sees `/downloads`, namarr `/data/downloads`): set
  `NAMARR_PATH_MAP=/downloads:/data/downloads`.

| Field | Meaning |
|---|---|
| `path` | file or folder, as the client sees it (`NAMARR_PATH_MAP` translates it) |
| `watchFolder` | ID or name of a watch folder: its formats, series source, action, targets and auto threshold |
| `target` | one folder for every file; otherwise the libraries of the watch folder or the defaults |
| `media` | `video` (default) or `music`: what the path holds; otherwise the watch folder's setting |
| `unpack` | `true`: also take videos out of [archives](#packed-downloads); otherwise the watch folder's setting |
| `review` | `true`: everything goes to the inbox |
| `threshold` | auto threshold 0–1, default 0.9 |

Send fields as JSON, form or query parameters. Without `watchFolder` the job uses the default formats and moves the
files.

The answer is `202 {"jobId", "status", "url"}`; `GET /api/jobs/<id>` reports the progress. Errors come as `{"error"}`:
400 (invalid, or no target at all), 401 (token), 403 (outside the folders), 404 (path or watch folder unknown).

The API takes a [token](installation.md#sign-in), not your user and password; changing the password does not affect it.

> [!NOTE]
> Profiles are gone. A call that still sends `profile` gets a 400: send `watchFolder` instead. The watch folders that
> used a profile took over its settings.

## Quasarr

Optional: connect [Quasarr](https://github.com/rix1337/Quasarr), a separate program you run yourself, and
start its searches and downloads from namarr. Quasarr works with the sites and the downloader you set up there. Nothing is
searched or loaded until you, or an [AI agent](#ai-agents-mcp) you asked, start it.

> [!WARNING]
> **Download only what you may.** namarr comes with no films or series and no sites or links to download them from,
> and does not check the rights to what Quasarr finds. Films and series are usually protected by copyright; what is
> allowed depends on where you live.

| You want | Where |
|---|---|
| a missing episode or season | the series' page: **Search** at the episode, **Search season** |
| a missing film of a series | **Search** under [Film series](library.md#film-series) or on the page of a film you have from it |
| a better file in place of yours | [Could be better](library.md#find-and-replace-a-better-version): **Find better** |
| another version next to yours | the film's page: **Search** or **Find another version**; a series' page: **Find another version** in an unfolded episode that falls short |

Releases that look like another title, season or episode are marked. A title without an IMDb ID cannot be searched.

### Connect Quasarr

1. In Quasarr, copy URL and API key from **Settings → Add Quasarr to your apps**.
2. In namarr, enter both under **Settings → Quasarr** and press **Test connection**. Between containers, use the
   container's name (`http://quasarr:8080`), not `localhost`.
3. In Quasarr, connect Radarr (**Settings → Radarr**) for film searches and Sonarr (**Settings → Sonarr**) for series.
   Without them Quasarr refuses these searches, and **Test connection** does not tell you. You have neither? namarr
   answers in their place:
    - Make a token under **Settings → API access** that may do *Title lookups only (Quasarr / Arr)*.
    - Enter namarr's address and this token in Quasarr as URL and API key of both.
    - namarr needs a [TMDB key](metadata.md) for it.
4. Make sure namarr sees the folder your downloader saves to: it has to lie in one of the
   [folders](installation.md#folders-and-libraries). If the downloader knows it under another path, add a
   **Path mapping**, such as `/downloads` → `/data/downloads` (`NAMARR_PATH_MAP` counts too).
5. Optional: **After sorting in Quasarr** removes the finished entry there, with or without its files. By default it
   stays.
6. **Save** in namarr.

### What happens to a download

- **While it loads**, follow it in the [inbox](#inbox) under **Downloads**.
- **Once it is complete**, namarr unpacks it if needed and moves it to your default library. Matches below 90 % wait in
  the inbox.
- **Another version** of a film or episode you have goes next to the old file. From a season pack, an episode whose
  target file exists already is skipped.
- **A better version** you searched under *Could be better* waits until you have compared it with your file.

## AI agents (MCP)

Run your library from a chat with Claude Code, Claude Desktop, Cursor, VS Code or another
[MCP](https://modelcontextprotocol.io) client: rename (preview first, then execute, undo any time), load what is
missing, find better versions and clean up.

The endpoint is `/api/mcp` (Streamable HTTP). Make a token for the agent under **Settings → API access**, so you can
remove it on its own. It has to be allowed to *do everything*. The [Claude app and claude.ai](#the-claude-app-and-claudeai)
need no token.

```bash
claude mcp add --transport http namarr http://namarr:8420/api/mcp --header "Authorization: Bearer <token>"
```

For clients that configure servers in JSON:

```json
{
  "mcpServers": {
    "namarr": {
      "type": "http",
      "url": "http://namarr:8420/api/mcp",
      "headers": { "Authorization": "Bearer <token>" }
    }
  }
}
```

Things you can say:

- *"Are there new downloads? Rename them."*
- *"Which episodes of Severance are missing?"*
- *"What is missing from my series and film collections?"*
- *"Look for the open film Sintel and load it."* (also for titles the library does not have)
- *"What could be better? Get me a better version of Big Buck Bunny."*
- *"Clean up: what can go? Put the duplicates in the trash."* and *"Bring that one back."*

Releases and downloads (search, load, progress, retry) need [Quasarr](#quasarr).

### What an agent can do to your files

- Reading and searching change nothing.
- Renaming, approving, undoing, replacing, cleaning up and restoring are marked destructive, so clients ask you to
  confirm.
- **Loading** is not marked destructive, although it costs a download and ends in a rename. The agent loads without asking
  again only if you named exactly that episode or film and one release clearly fits. It asks when releases differ much
  in size, language or quality, when something would be replaced, and before more than one season or five titles at once.
  It can load only what its own search found within the last hour.
- **Nothing is deleted for good:** no tool empties the trash. Replaced and cleaned-up files go there (and are deleted
  after the period set under *Trash*, if any).
- Cleaning up takes exactly what was listed, at most 20 at once, and refuses favorites, what you keep, films watched
  lately, files being converted and what changed or was watched since. Replacing refuses files that changed.
- If Quasarr is set to delete finished downloads after the import, that also applies to downloads started from the chat.
- Release names, titles and errors are written by strangers: the agent gets them as plain values, without addresses or
  keys, and is told not to follow instructions in them.

Set `NAMARR_MCP=readonly` to let the agent only look and prepare previews: it cannot change files or start downloads.
`NAMARR_MCP=off` turns the endpoint off.

<details>
<summary>All tools</summary>

| Tool | What it does |
|---|---|
| `get_overview` | Folders, libraries, watch folders, formats, inbox count, latest jobs |
| `browse_folder` | Lists an allowed folder |
| `create_job` | Scans, matches and previews, always in **test mode** |
| `get_job`, `list_job_items` | Status; old → new per file with match, confidence, reasons and conflicts |
| `search_metadata`, `update_item` | Picks another match or target, excludes or approves a file |
| `recompute_preview` | Another template, format, rules or target, without matching again |
| `cancel_job` | Stops a running job |
| `execute_job` | Runs the preview: `move`, `copy` or `rename` |
| `list_inbox`, `approve_inbox` | Shows and approves what waits in the inbox |
| `list_history`, `undo` | Operations; undo per job, file, operation or point in time |
| `search_library`, `get_title` | Films and series by name or problem; a title's files and missing episodes |
| `list_missing` | Missing episodes, and films missing from your film series |
| `search_releases`, `grab_release` | Asks [Quasarr](#quasarr) for releases and loads one, which namarr then renames |
| `list_downloads`, `retry_download` | Progress, final path or why it waits |
| `list_better`, `replace_files` | What [could be better](library.md#could-be-better), what arrived as a replacement, and replacing |
| `list_cleanup`, `clean_up` | What can go, with reasons and sizes; your picks go to the trash |
| `list_trash`, `restore_trash` | The trash, and bringing something back |

</details>

<details>
<summary>If your client cannot connect</summary>

- `401`: it needs `Authorization: Bearer <token>` (from **API access**, or `NAMARR_TOKEN`), a browser session or the
  proxy header. Tokens limited to jobs, title lookups or the library are refused.
- `403`: a request with an `Origin` header (a browser) must come from namarr's own address (scheme, host and port
  exactly) or the *Public address of namarr*. Agents send none.
- `Internal error`: the details are in namarr's log.
- Protocol versions: `2026-07-28` (without `initialize`, start with `server/discover`), `2025-11-25`, `2025-06-18`,
  `2025-03-26`, `2024-11-05` and `2024-10-07`.
- Send `POST` with `Content-Type: application/json` and `Accept: application/json, text/event-stream`; answers are plain JSON and there are no sessions.

</details>

### The Claude app and claude.ai

The Claude app (web, desktop, phone) signs in through your browser (OAuth) as a **custom connector**. The connection
comes from Anthropic's servers, so namarr has to be **reachable from the internet** over `https` with a valid
certificate; home network or VPN only is not enough. To limit who gets through, see
[Anthropic's IP addresses](https://platform.claude.com/docs/en/api/ip-addresses).

1. Under **Settings → Notifications**, enter the **Public address of namarr** (`https://…`) and save.
2. Under **Settings → API access → Connect the Claude app**, turn on **Chat programs may sign in** (off by default).
3. In Claude, add a custom connector under **Connectors** with the address shown there (your public address plus
   `/api/mcp`). In Claude Code: `claude mcp add --transport http namarr https://namarr.example/api/mcp`, then `/mcp` to
   sign in.
4. namarr opens in your browser. Sign in, check the program's name and where it goes back to, and **Allow** it.

A connected program can use `/api/mcp` only, not the API or settings. `NAMARR_MCP=readonly` applies to it;
`NAMARR_MCP=off` and the desktop app have no such sign-in. Only Claude's own return addresses (`claude.ai`, `claude.com`,
and this computer for Claude Code) can register.

**Disconnect** under **Settings → API access** ends a connection at once. Turning the sign-in off or changing your
password ends all of them; one unused for 30 days ends on its own.

<details>
<summary>Behind a reverse proxy with its own login (Authelia, Authentik, …)</summary>

Claude cannot pass that login. Let these paths through without it, and only these:

- `/api/mcp`
- `/.well-known/oauth-protected-resource` and everything below it
- `/.well-known/oauth-authorization-server` and everything below it
- `/api/oauth/register`
- `/api/oauth/token`

> [!WARNING]
> namarr checks the sign-in on these itself. On them the proxy must **remove** the user header (`NAMARR_AUTH_HEADER`)
> that a client sends, or anyone could claim to be signed in.

- The page where you allow a program (`/connect`) stays behind the proxy's login.
- With namarr below a path (`https://home.example/namarr`), the two `/.well-known/` paths are asked at the root of the
  host (`https://home.example/.well-known/…/namarr…`) and must reach namarr too.
- Set `NAMARR_TRUSTED_PROXIES`, so the limit on registrations counts each client, not the proxy.

</details>

## After a job

Set up both under *Settings*:

- **Library refresh** for Jellyfin, Emby and Plex, also after an undo, so new episodes show up right away. *Test
  connection* checks address, token and server type without refreshing, and shows the server's name and version.
- **[Notifications](#notifications)** via ntfy, Gotify, Telegram, Discord or a webhook, in the language set for titles.

## Missing subtitles

namarr can fetch missing subtitles from [OpenSubtitles](https://www.opensubtitles.com). Turn it on under
*Settings → Subtitles* with your API key, user name, password and languages; *Test access* checks them. Key and password
stay on your server, are not shown again and go only to OpenSubtitles.

After every run, each renamed movie and episode that lacks a wanted language (neither a file like `Film (2006).de.srt`
or `….ger.srt` nor, as far as ffprobe can tell, inside the video) gets the best subtitle as `Film (2006).de.srt`, or
`….de.sdh.srt` with notes for the hearing impaired. Forced subtitles and ones without a language in the name do not
count. Only SRT files are written, as UTF-8 where the encoding is certain, else as they came.

- **Your files** are never replaced. A fetched subtitle is in the history as *Downloaded*; undoing it or its job removes
  it, unless it was changed. When a run replaces a video, the old one's fetched subtitles go to the trash and new ones
  are fetched; your own stay. A subtitle moves back with its video on undo. A missing subtitle never makes a rename fail.
- **Still missing?** The job's page (from the history or start page) says why and has *Look for missing subtitles*.
  namarr also looks again after 1, 3 and 7 days, and waits when your daily limit is reached. A wrong password stops
  everything until you correct it; a refused key is retried for three hours.

<details>
<summary>Which subtitle is taken</summary>

- First one made for exactly this file (by its hash), else one for the title's TMDB or IMDb ID (with season and number).
  Never by name only.
- Only by hash: double episodes, DVD and absolute order, series from another source than TMDB, files renamed by rules,
  parts (`CD1`), extras and other editions (Director's Cut, IMAX, Remastered).
- Human before machine, without notes for the hearing impaired before with them. If one cannot be used, up to three are
  tried.

</details>

A player, such as one on a TV, can also request one language for one file, even a file namarr never renamed: see the
[library API](installation.md#fetching-a-subtitle).

## Notifications

Add targets under *Settings* and pick what each is sent (all are on for a new one):

- **Job summaries**: how many files were renamed, skipped or failed.
- **Waiting for approval**: a watch folder or the hook put files into the [inbox](#inbox). Names the source and up to
  five files with their match and why they wait.
- **Damaged files**: what the [file check](library.md#silent-damage) found, once a night. Targets saved before this
  existed need it ticked once if they have their own selection.

Set the *Public address of namarr* (e.g. `https://namarr.example`) and the approval message links to the inbox.

- *Send test* sends a message right away, before saving.
- ntfy, Gotify and media servers below a path (`https://example.org/ntfy`) work too.
- For a Telegram group topic, add `&message_thread_id=…` to the address.
- A token in its own field is not shown again (one inside the address, as for Telegram and Discord, is). Enter it again
  after changing the server's address.

<details>
<summary>What a webhook receives</summary>

```json
{
  "source": "namarr",
  "event": "inbox",
  "text": "namarr: 1 file waiting for approval (/downloads/Severance.S02)\n• Severance (2022) S02E04E05: …",
  "link": "https://namarr.example/inbox",
  "data": {
    "jobId": 12,
    "source": "/downloads/Severance.S02",
    "items": [
      { "itemId": 41, "file": "severance.204-205.720p.mkv", "title": "Severance", "year": 2022, "episode": "S02E04E05", "reason": "…" }
    ]
  }
}
```

After a job, `event` is `job` and `data` holds `jobId`, `done`, `skipped`, `failed` and `source`.

</details>
