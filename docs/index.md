---
title: The self-hosted renamer for movies, series, anime and music
description: >-
  namarr renames movies, series, anime and music on your own server: FileBot-style matching against
  TMDB, TheTVDB, TVmaze, AniDB and MusicBrainz, ReNamer-style rules for everything else. Every change
  starts as a preview and can be undone.
hide:
  - navigation
  - toc
---

<!-- The page to pass on: what namarr does, in pictures. Running it and the details are on the linked
     pages; the screenshots come from the demo backend with bun run docs:screenshots (development.md).
     The screenshots stay dark (colorScheme in playwright.screenshots.config.ts), though the app has a
     light theme too; the banner has a light version. -->

<div class="showcase-hero" markdown>

<p class="showcase-kicker">Self-hosted renamer</p>

# Every file, named right.

<p class="showcase-claim">Movies, series, anime and music looked up in a real metadata database,
renamed and moved where Plex, Jellyfin, Emby and Kodi expect them. Every change starts as a preview,
and every change can be undone.</p>

[Get started](installation.md){ .md-button .md-button--primary } [Source on GitHub](https://github.com/firsttris/namarr){ .md-button }

<p class="showcase-hinweis" markdown>One Docker container, open source, a FileBot alternative for your home server. [All pages at a glance](overview.md)</p>

</div>

<div class="showcase-shot showcase-shot--hero" markdown>
![namarr rename page: a season of Severance with old and new names side by side, the sample file skipped, and the button that moves seven files](screenshot-workbench.png){ width="1600" height="960" }
</div>

<div class="showcase-feature showcase-feature--ganz showcase-feature--flip" markdown>
<div markdown>
<span class="showcase-kicker">Matching</span>

## From release name to library name

`Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv` looked up in TMDB, TheTVDB, TVmaze or AniDB,
with the match and its confidence. IDs in folder names (`{tmdb-1399}`, `[tvdbid-72073]`) are read
directly, ffprobe fills in resolution and codec where the name has none. The rename page shows old → new
first, as above, and nothing moves until you press the button; pick another match if one is wrong.

[Metadata sources](metadata.md) · [The list](workbench.md#the-list)
</div>
<div class="showcase-shot" markdown>
![namarr renames Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv to Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.mkv, matched on TMDB with 92 %](banner-light.png#only-light){ width="1280" height="360" loading="lazy" }
![namarr renames Severance.S02E01.German.DL.1080p.WEB.h264-GRP.mkv to Severance (2022)/Season 02/Severance (2022) - S02E01 - Hallo, Frau Cobel.mkv, matched on TMDB with 92 %](banner.png#only-dark){ width="1280" height="360" loading="lazy" }
</div>
</div>

<div class="showcase-feature" markdown>
<div markdown>
<span class="showcase-kicker">Dashboard and inbox</span>

## From download to library on its own

Watch folders wait for finished downloads, the hook for qBittorrent, SABnzbd and NZBGet starts a job
when one is done. Sure matches go through, uncertain ones wait in the inbox for your approval.

[Watch folders](automation.md#watch-folders) · [Inbox](automation.md#inbox)
</div>
<div class="showcase-shot" markdown>
![namarr dashboard: renamed today, inbox, matched automatically and undoable operations, three files waiting for approval, two watch folders and the recent jobs](screenshot-dashboard.png){ width="1600" height="960" loading="lazy" }
</div>
</div>

<div class="showcase-feature showcase-feature--flip" markdown>
<div markdown>
<span class="showcase-kicker">Library</span>

## What is there, and what is wrong with it

Films, series, film series and albums with what is missing, there twice or wrongly named. Videos that
could be better, what takes the space, a table to clean up, and conversion to H.265 or AV1 with the
original kept until you delete it. Connect Quasarr to search for what is missing or a better version right there.

[Library](library.md) · [Could be better](library.md#could-be-better) · [Clean up](library.md#clean-up) · [Quasarr](automation.md#quasarr)
</div>
<div class="showcase-shot" markdown>
![namarr library: seven films and series, marked with missing episodes, a duplicate and wrong names](screenshot-library.png){ width="1600" height="960" loading="lazy" }
![namarr library: five albums with their covers, one with a missing song](screenshot-albums.png){ .showcase-next width="1600" height="960" loading="lazy" }
</div>
</div>

<div class="showcase-center" markdown>

<span class="showcase-kicker">Features</span>

## Everything between download and library

</div>

<div class="showcase-cards showcase-cards--sechs" markdown>
<div markdown>
**Undo, always**

Per file, per job or everything since a day, as long as the target is unchanged.
[Actions](workbench.md#actions)
</div>
<div markdown>
**Conflicts**

Skip, overwrite (the old file goes to the trash), suffix, or *keep better* by resolution, source, HDR, codec and audio.
[Conflicts](workbench.md#conflicts)
</div>
<div markdown>
**Your naming format**

Plex, Jellyfin, Emby and Kodi built in, your own template, or the format detected from your library.
[Formats](workbench.md#formats)
</div>
<div markdown>
**Rules**

16 ReNamer-style rules for everything else: replace, regex, numbering, photos by EXIF date.
[Rules](workbench.md#rules)
</div>
<div markdown>
**Music**

Albums matched against MusicBrainz by tags, track count and lengths; files are only changed when you ask for tags.
[Music](workbench.md#music)
</div>
<div markdown>
**After a job**

Library refresh for Jellyfin, Emby and Plex; ntfy, Gotify, Telegram, Discord or webhook.
[After a job](automation.md#after-a-job)
</div>
</div>

<div class="showcase-center" markdown>

## And why namarr?

<p class="showcase-claim">Your library deserves better names than <code>Show.S02E01.1080p.WEB.h264-GRP.mkv</code>.</p>

</div>

<div class="showcase-cards showcase-cards--sechs" markdown>
<div markdown>
**Preview instead of "trust me"**

Every name shows old → new with the match, its confidence and the reason.
</div>
<div markdown>
**Next to your downloads**

One container for amd64 and arm64, with SQLite, ffmpeg and ffprobe inside, or an AppImage for your Linux desktop. [Installation](installation.md)
</div>
<div markdown>
**Every source**

TMDB, TheTVDB, TVmaze, AniDB and MusicBrainz; series and movies from different ones.
</div>
<div markdown>
**For agents too**

An MCP server: an agent previews, corrects, renames and undoes like you do. [AI agents](automation.md#ai-agents-mcp)
</div>
<div markdown>
**English and German**

The interface and every server message in both languages.
</div>
<div markdown>
**Open source**

AGPL-3.0; issues and pull requests welcome. [Development](development.md)
</div>
</div>

<div class="showcase-hero" markdown>

## Your library. <span class="showcase-akzent">Named right.</span>

<p class="showcase-claim">Get the example compose file, set your media mount, then start it:</p>

```bash
curl -o compose.yml https://raw.githubusercontent.com/firsttris/namarr/main/docker/compose.example.yml
docker compose up -d
docker compose logs namarr    # the setup code for the first visit
```

[Install](installation.md){ .md-button .md-button--primary } [Source on GitHub](https://github.com/firsttris/namarr){ .md-button }

</div>
