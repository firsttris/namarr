---
description: >-
  Let namarr rename on its own: watch folders, the inbox, the download client hook, AI agents over MCP, library refresh and notifications.
---

# Automation

![Dashboard](screenshot-dashboard.png)

## Watch folders

A watch folder renames new downloads on its own:

- It waits until size and mtime of a file have been **stable** for a while (per folder, default
  30 s) and ignores `.part`, `.!qB`, `.tmp` and similar files of running downloads.
- It bundles a release folder into **one job**, so a season pack is one job, not ten. The job takes only the files that
  are complete; one that is still being written follows in a job of its own.
- Only matches above the **auto threshold** (default 90 %) run. Everything else waits in the
  [inbox](#inbox). *Always review* runs nothing without your approval.
- Matched files go to the **libraries**: the watch folder's own choice per kind, else the default
  library for movies and series (see [Folders and libraries](installation.md#folders-and-libraries)).
- Each watch folder has its own **options**: the [format](workbench.md#formats) for movies and for
  series (else the default format), the series source, the action and the conflict policy.
- A watch folder can apply a saved [rule](workbench.md#rules) to the matched names
  (*Rules afterwards*), for example to change the case or the separators. The job then runs in
  *Both* mode.
- A **music** folder can also [write tags](workbench.md#writing-tags) into surely recognised albums and
  [fetch a cover](workbench.md#covers) where there is none. Both are off by default. An album that waits in the inbox
  is not touched until you approve it, and what namarr wrote is not taken for a new download.
- The action is **move** unless the folder says **copy**. Copy leaves the download where it is, for
  a torrent client that still seeds it.
- **Unpack archives** also takes the videos out of packed releases, see [Packed downloads](#packed-downloads). Off
  by default.
- After a move, the release folder goes too once it is empty (or holds only leftovers such as
  `.sfv`, `.nzb` or `Thumbs.db`); the watch folder itself always stays.
- **What namarr puts there itself** is not a new download: without a library the renamed file stays in the watch folder,
  and it is left alone from then on, also after a restart. The same goes for what a job from the rename page or the hook
  puts there. What **another watch folder** puts there is new, once: you can chain watch folders, and two that feed
  each other stop after one round. A file you put in its place later is new again; one you edit there is looked at
  again at the next start.
- **Network drives** (NFS, SMB, 9p) do not report files another computer writes. namarr recognises them and
  looks for new files every 30 seconds instead. If new files are left lying on another kind of mount (sshfs,
  rclone, some mergerfs setups), set *Detect new files* to *Look every 30 seconds*. A drive that is mounted
  only after namarr has started is noticed within half a minute.
- **At startup** it catches up on what arrived while namarr was down: video files that no job knows
  yet and that appeared after the watch folder was created. An old backlog is left alone; that is
  what the rename page is for. After you create a watch folder, namarr says how many files already lie there and
  offers a preview of them, with the format and the rule of that folder. A preview on the rename page alone does not count: the watch folder still takes the file.
- **Interrupted jobs** of watch folders and the hook go on after a restart, at most three times. If the
  drive or the library's is not mounted yet, namarr waits for it; a missing library folder is not created by
  such a job. Jobs from the rename page do not go on by themselves.
- **A message that got lost:** every five minutes namarr looks for files the system did not report.
- **A drive that is gone for a moment:** when a watch folder's job cannot read its files, namarr tries again after
  30 seconds, then at growing intervals for about half an hour.

## Packed downloads

SABnzbd and NZBGet unpack on their own, qBittorrent does not. With *Unpack archives* (a watch folder, the hook or the
the rename page) namarr takes the videos out of RAR (4 and 5), ZIP and 7z archives, also split into volumes (`.rar` + `.r00`,
`.part1.rar`, `.7z.001`, `.zip` + `.z01`). It needs 7-Zip, which is in the Docker image; see
[installation](installation.md#7-zip) for the AppImage.

- **The archives stay as they are**, so the client can go on seeding. That is also true when the action is *move*.
- **The preview only lists them.** A video appears with its path in the archive (`…/x.rar!//video.mkv`), with match,
  confidence, inbox and history like any other. It is unpacked when the job runs, straight into its folder in the
  library, under a hidden name until it is complete. So nothing is copied twice, and nothing takes up space while a
  file waits for approval.
- **What comes out:** video with its subtitles and NFO, audio in a music folder. Archives inside the archive are not opened.
- **Names:** the file in the archive and the release folder count, as always. When they say nothing, the name of the
  archive does.
- **Waiting:** a watch folder starts when no volume has changed for a while and none is missing; an
  empty volume counts as missing. One that is still missing after half an hour without a change is reported in the inbox; when it arrives, namarr goes on.
- **Never twice:** an archive that was handled is left alone, also after an undo or a restart, until one of its volumes
  gets another size or modification time: repaired, completed or replaced, it is new. So is a release whose video
  lies unpacked next to the archive (same name, or same size), or lay there with the same size until namarr moved it.
- **Undo** deletes the unpacked file only when the archive still gives the very same one: namarr unpacks it once more and
  compares every byte, which takes as long as unpacking did. If the archive is gone, incomplete, damaged or another
  one by then, the file is the last copy: it stays, and the undo says so.
- **Problems** go to the inbox with the reason, once: encrypted (namarr knows no passwords), damaged, file names that
  lead out of the folder or that 7-Zip cannot read (old ZIP files with names in another encoding). namarr looks again when
  the archive changes. Volumes that are links are not followed: the archive counts as incomplete.
- **Limits:** 1000 files and 1 TB per archive, no more than 20 times its packed size (plus 100 MB), and enough free space
  at the target. Unpacking stops when more comes out than the archive lists, and when 7-Zip shows no sign of life for ten minutes.

Resolution and codec come from the names: ffprobe cannot look into an archive.

## Inbox

With [Quasarr](https://github.com/rix1337/Quasarr) connected, the inbox has two views: **To check** (below) and
**Downloads**. The number at *Inbox* counts what needs you: files to check, failed downloads (also those that arrived but namarr
could not take in) and captchas.

*Downloads* lists what Quasarr loads for namarr: first what needs you (captcha, failed), then what is loading, waiting
and finished, with what became of each. **Retry**, **Solve CAPTCHA in Quasarr**, **Open job** and **Remove from list**
work on one download. *Remove from list* only takes it off namarr's list: Quasarr keeps loading. **Remove finished**
takes off every download whose files are all renamed; those still being renamed, waiting to be checked or failed stay.

### Files to check

Uncertain matches from watch folders and the hook wait here with the reason (two candidates with a
similar score, a double episode, a season guessed from an absolute number, a [doubtful season](workbench.md#doubtful-seasons) …). A
[notification](#notifications) can tell you when something new arrives.

The files of one season or album are one entry, also when they came in one by one; files without a match
are grouped by the title in their names. For the whole group, or for a single file after *Show files*:

- **Approve** renames them. *Approve all above 80 %* does it for every sure match in the inbox, never for a [doubtful season](workbench.md#doubtful-seasons).
- **Assign** picks the right series, movie or album, for a single file without a match also on the dashboard. The
  files stay in the inbox with their new names until you approve them. *Change* opens a file that has a match in the
  the rename page, *Open in “Rename”* one that has none.
- **Ignore** leaves the files where they are and takes them out of the inbox. *Undo* brings them back; later
  you can still open them through their job.

When the metadata source does not answer (network, limit, missing key), only the files of that title wait
here. namarr looks them up again on its own, after five minutes and then at growing intervals up to an
hour, and right after the settings are saved. Sure matches then run as usual; of a watch folder that is
paused or deleted by then, nothing runs without your approval.

## Download client hook

Instead of a watch folder, or next to one, a download client can call namarr after every finished
download. The job runs like a watch job: sure matches are renamed right away, uncertain ones wait in
the inbox. Make a token for the client under **Settings → API access**.

```bash
curl -X POST http://namarr:8420/api/jobs \
  -H "Authorization: Bearer $TOKEN" \
  -d path="/data/downloads/tv/Severance.S02.German.DL.1080p.WEB-GRP" -d watchFolder=Series
```

| Field | Meaning |
|---|---|
| `path` | file or folder, as the client sees it (`NAMARR_PATH_MAP` translates it) |
| `watchFolder` | ID or name of a watch folder: its formats, series source, action, targets and auto threshold |
| `target` | one folder for every file; otherwise movies, series and albums go to the libraries of the watch folder or the defaults |
| `media` | `video` (default) or `music`: what the path holds; otherwise the setting of the watch folder |
| `unpack` | `true`: also take videos out of [archives](#packed-downloads); otherwise the setting of the watch folder |
| `review` | `true`: nothing runs without approval, everything goes to the inbox |
| `threshold` | auto threshold 0–1, default 0.9 |

Fields may be sent as JSON, as a form or as query parameters. Without `watchFolder` the job uses the
default formats and moves the files. The answer is
`202 {"jobId", "status", "url"}`; `GET /api/jobs/<id>` reports the progress. Errors come as
`{"error"}` with 400 (invalid, or no target at all), 401 (token), 403 (outside the folders) or 404 (path or watch folder
unknown).

The API takes a [token](installation.md#sign-in), not the user and password of the account: a download client,
script or agent needs no account, and changing the password does not touch it.

> **Note:** Profiles are gone. A call that still sends `profile` gets a 400 that says to send `watchFolder`
> instead; the watch folders that used a profile took over its settings.

- **qBittorrent** → Options → Downloads → *Run external program on torrent finished*:
  `curl -s -X POST http://namarr:8420/api/jobs -H "Authorization: Bearer TOKEN" --data-urlencode "path=%F" -d watchFolder=Series`
  (`%F` is the content path: the folder for several files, otherwise the file.)
- **SABnzbd / NZBGet**: a post-processing script with the same line, `path` from
  `$SAB_COMPLETE_DIR` or `$NZBPP_DIRECTORY`.
- When the client and namarr run in different containers with different mounts, for example
  `/downloads` against `/data/downloads`, set `NAMARR_PATH_MAP=/downloads:/data/downloads`.

## AI agents (MCP)

namarr is an [MCP](https://modelcontextprotocol.io) server, so an AI agent (Claude Code, Claude
Desktop, Cursor, VS Code, …) can run your media library from a chat: rename the way you do on the rename page
(preview first, then execute, undo whenever needed), find what is missing and load it, look for better versions
and clean up. The endpoint is `/api/mcp` (Streamable HTTP) and takes a token like the API:
make one for the agent under **Settings → API access**, so that you can remove it on its own. The
[Claude app and claude.ai](#the-claude-app-and-claudeai) sign in without one.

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
- *"Episode 4 of season 2 of Severance is missing. Find it and load it."*
- *"What is missing from my series and film collections?"*
- *"Look for the film Heat and load it in German."* (also for titles the library does not have)
- *"What could be better? Get me a better version of The Matrix."*
- *"Clean up: what can go? Put the duplicates in the trash."* and *"Bring that one back."*

| Tool | What it does |
|---|---|
| `get_overview` | Folders and libraries, watch folders, naming formats, inbox count, latest jobs |
| `browse_folder` | Lists a folder inside the allowed folders |
| `create_job` | Scans and matches files and waits for the preview. Always in **test mode**, nothing moves |
| `get_job`, `list_job_items` | Status, and old → new per file with match, episodes, confidence, reasons and conflicts |
| `search_metadata`, `update_item` | Picks another match, sets your own target, excludes or approves a file |
| `recompute_preview` | Another template, format, rules or target folder, without matching again |
| `cancel_job` | Stops a running job |
| `execute_job` | Runs the preview: `move`, `copy` or `rename` |
| `list_inbox`, `approve_inbox` | Shows and approves uncertain matches from watch folders and the hook |
| `list_history`, `undo` | Executed operations, and undo per job, file, operation or point in time |
| `search_library`, `get_title` | Films and series by name or problem; one title with its files and its missing episodes |
| `list_missing` | Missing episodes, and films missing from your film series |
| `search_releases`, `grab_release` | Asks [Quasarr](https://github.com/rix1337/Quasarr) for releases and loads one; namarr then imports and renames it by itself |
| `list_downloads`, `retry_download` | How far a download is, the final path or why it waits |
| `list_better`, `replace_files` | What [could be better](library.md), what arrived to replace a file, and the replacement |
| `list_cleanup`, `clean_up` | What can go, with reasons and sizes; what you pick goes to the trash |
| `list_trash`, `restore_trash` | The trash, and bringing something back |

`search_releases`, `grab_release`, `list_downloads` and `retry_download` need Quasarr under *Settings*; without it they
say so. Lists are paged and say how much they leave out. A title the library does not have is looked for by a
`search_metadata` result, and the download is matched against it when it arrives.

**What it can do to your files**

- Reading and searching change nothing. `grab_release` changes no file at once, but costs a download and ends in a
  rename: it is not marked destructive, and the agent loads without asking again only when you named exactly this
  episode or film and one release clearly fits. It asks when releases differ much in size, language or quality, when
  something would be replaced, and before more than one season or five titles at once. It can load only what one of
  its own searches found, within an hour.
- `execute_job`, `approve_inbox`, `undo`, `replace_files`, `clean_up` and `restore_trash` are marked destructive, so
  clients ask for confirmation.
- Nothing is deleted for good from the chat. There is no tool that empties the trash. Replaced files and what you clean
  up go to the trash (and are deleted from it after the period you set under *Trash*, if you set one). `clean_up` takes
  exactly what it listed, at most 20 at once, and refuses what changed or was watched since, what you keep, favorites,
  films watched lately and files being converted. `replace_files` compares again and refuses files that changed.
- With Quasarr set to delete finished downloads after the import, that still happens to downloads started from the chat.
- Release names, titles and errors are texts written by strangers: they are only ever values in the answers, without
  addresses or keys, and the agent is told not to follow instructions in them.

`NAMARR_MCP=readonly` leaves out every tool that changes files or starts a download (`execute_job`, `approve_inbox`,
`undo`, `grab_release`, `retry_download`, `replace_files`, `clean_up`, `restore_trash`): the agent can look and prepare
previews, but only you act. `NAMARR_MCP=off` turns the endpoint off. Only tokens for everything sign in: those limited
to jobs, title lookups or the library API are refused.

The endpoint is built on the official MCP SDK (through `@speicherstadt/mcp`) and works without sessions:

- **Protocol versions**: `2026-07-28` (without `initialize`, start with `server/discover`) and, for older
  clients, `2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05` and `2024-10-07`. An unknown version in
  `initialize` gets `2025-11-25`, and the client decides whether it can go on.
- **Requests**: `POST` with `Content-Type: application/json` and `Accept: application/json, text/event-stream`,
  as Streamable HTTP asks of every client. The answer is always JSON, never a stream.
- **Sign-in** as for the API: `Authorization: Bearer <token>` with a token from **Settings → API access** (or `NAMARR_TOKEN`), a browser session or the proxy header;
  without it the answer is `401`.
- **Browsers**: a request with an `Origin` header must come from namarr's own address (scheme, host and port
  exactly, or *Public address of namarr* from *Settings*), otherwise `403`. Agents send no `Origin`.
- **Errors** are tool results with `isError` and a plain English text the model can act on (`Job not found`,
  `Path is outside the allowed root paths: …`, invalid arguments). Anything unexpected only says
  `Internal error`; the details go to namarr's log, not to the model.

### The Claude app and claude.ai

The Claude app (web, desktop, phone) takes no token: you add namarr there as a **custom connector**, and it signs in
through your browser (OAuth). The connection runs from Anthropic's servers to namarr, not from your device, so namarr
has to be **reachable from the internet** over `https` with a valid certificate; an address that works only at home or
in a VPN does not do. To limit who gets through, see
[Anthropic's IP addresses](https://platform.claude.com/docs/en/api/ip-addresses).

1. Under **Settings → Notifications**, enter the **Public address of namarr** (`https://…`) and save.
2. Under **Settings → API access → Connect the Claude app**, turn on **Chat programs may sign in**. It is off until
   you do.
3. In Claude, add a custom connector under **Connectors** with the address shown there (your public address plus
   `/api/mcp`). Claude Code can do the same: `claude mcp add --transport http namarr
   https://namarr.example/api/mcp`, then `/mcp` to sign in.
4. namarr opens in your browser. Sign in, check the program's name and where it goes back to, and **Allow** it.

A connected program gets what an MCP token gets, and nothing else of namarr: its sign-in opens `/api/mcp` only, not the
API or the settings. `NAMARR_MCP=readonly` applies to it, `NAMARR_MCP=off` and the desktop app have no such sign-in.
Only Claude's own return addresses (`claude.ai`, `claude.com`, and this computer for Claude Code) can register.

**Disconnect** under **Settings → API access**, where each connection shows its name, since when and when it was last
used; it ends at once. Turning the sign-in off or changing your password ends all of them. A connection not used for 30 days
ends on its own.

**Behind a reverse proxy with its own login** (Authelia, Authentik, …), Claude cannot pass that login. Let these paths
through without it, and only these:

- `/api/mcp`
- `/.well-known/oauth-protected-resource` and everything below it
- `/.well-known/oauth-authorization-server` and everything below it
- `/api/oauth/register`
- `/api/oauth/token`

namarr checks the sign-in on these itself. On them the proxy must **remove** the user header
(`NAMARR_AUTH_HEADER`) that a client sends, or anyone could claim to be signed in. The page where you allow a program
(`/connect`) stays behind the proxy's login. If namarr is published below a path (`https://home.example/namarr`), the
two `/.well-known/` paths are asked at the root of the host (`https://home.example/.well-known/…/namarr…`) and must
reach namarr too. Set `NAMARR_TRUSTED_PROXIES`, so that the limit on registrations counts each client and not the
proxy.

## After a job

- **Library refresh** for Jellyfin, Emby and Plex, so new episodes show up right away. *Test
  connection* next to each server checks address, token and server type without refreshing, and
  shows the server's name and version. They are refreshed after an undo too.
- **Notifications** via ntfy, Gotify, Telegram, Discord or a webhook, in the language set for titles.

Both are set up under *Settings*.

## Missing subtitles

namarr can fetch what a video lacks from [OpenSubtitles](https://www.opensubtitles.com). It is off until you turn it
on under *Settings → Subtitles*, with your own API key, user name and password and the languages you want.
*Test access* signs in with what you entered. Key and password are stored on your server, are not shown again, and go
only to OpenSubtitles.

After every run, from the rename page, a watch folder or the hook, namarr looks at each renamed movie and episode. If a
wanted language is neither next to the video (`Film (2006).de.srt`, `….ger.srt`) nor inside it (as far as ffprobe can
tell), it fetches the best subtitle and puts it there as `Film (2006).de.srt`, or `….de.sdh.srt` when it carries notes
for the hearing impaired. A forced subtitle, or one without a language in its name, does not count as one you have.

- **Which one**: first those made for exactly this file (by its hash), else those of the matched title by its TMDB or
  IMDb ID, for an episode with season and number. Never by name only: double episodes, DVD and absolute order, series
  from another source than TMDB (they may number differently) and files renamed by rules are found by their hash
  alone, and so are parts (`CD1`), extras and other editions (Director's Cut, IMAX, Remastered), which run
  differently. Among several, one by a human comes before one by a machine, and one without notes for the hearing
  impaired before one with them. If the best one cannot be used, the next ones get their turn, up to three.
- **Your files**: an existing file is never replaced. A fetched subtitle is in the history as *Downloaded*; undo
  removes it as long as nobody changed it, and undoing the job takes it along; one you changed stays. When a run
  replaces a video, the subtitles namarr had fetched for the old one go into the trash with it and new ones are fetched;
  your own stay. When a later move is undone, the subtitle goes back with its video. A subtitle that cannot be had
  never makes the rename fail.
- **What is missing and why** is on the page of the job (from the history or the start page), with *Look for missing
  subtitles* to try again. If OpenSubtitles has none, namarr looks again after 1, 3 and 7 days. When the daily limit
  of your account is reached, the rest waits until OpenSubtitles gives more. A wrong password stops everything until
  you correct it; a key that is refused is tried again for three hours, as that can pass.

A program that plays from the library, such as a player on a TV, can ask for one language of one file at once, also
for a file namarr never renamed: see the [library API](installation.md#fetching-a-subtitle).

Only SRT files are written, as UTF-8 where the encoding is certain, else as they came.

## Notifications

Each notification target picks what it is sent:

- **Job summaries**: after a job ran, how many files were renamed, skipped or failed.
- **Waiting for approval**: when a watch folder or the download client hook puts files into the
  [inbox](#inbox). The message names the source and up to five files with their match (title, year,
  episode) and the reason they wait, so you know what to approve without opening namarr.
- **Damaged files**: what the [file check](library.md#silent-damage) found, one message per night. A target saved
  before this event existed has to be ticked once if it has its own selection.

*Send test* sends a message right away, before anything is saved. An ntfy, Gotify or media server below a path
(`https://example.org/ntfy`) works too, and for a topic of a Telegram group add `&message_thread_id=…` to the address.
A token stored in its own field is not shown again (an address that contains one, as for Telegram and Discord, is); after a change of the server's address, enter it once more.

All are on for a new target. Set the *public address of namarr* (for example
`https://namarr.example`) and the approval message links to the inbox: ntfy and Gotify open it on a
click, the other services show the link in the text.

A webhook gets JSON with the event and the details:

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
