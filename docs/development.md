---
description: >-
  Build and test namarr: setup with Bun, the architecture, tests, the parser corpus, screenshots, AppImage and releases.
---

# Development

Requires [Bun](https://bun.sh/) 1.5.

```bash
bun install
bun run dev          # TanStack Start on http://localhost:8420 (NAMARR_DEMO=1 for the demo catalog)
bun run test         # Vitest: core, providers, db, server (under the Bun runtime because of bun:sqlite)
bun run e2e          # build + Playwright: rename flows against the demo backend with fake files
bun run lint         # Biome
bun run typecheck
bun run corpus       # parser against the release name corpus, hit rate per category
bun run build && bun run start
```

**Migrations**: change the schema in `packages/db/src/schema.ts`, then run
`bun run --cwd packages/db generate`. They run automatically at startup.

**Texts**: all texts live in `apps/server/messages/{de,en}.json`
([Paraglide JS](https://inlang.com/m/gerre34r/library-inlang-paraglideJs)), keys follow
`area_group_name` (`settings_title`, `rules_describe_pad`). `bun run i18n` compiles them to
`apps/server/src/paraglide` (dev, build, typecheck and test do that on their own). Components call
them directly: `m.settings_title()`, `m.workbench_run({ n, count, test })`; a key chosen at runtime
goes through `pickMsg(msgGroup.actions, action)`. Placeholders are `{name}`, a literal brace is `\{`.

Texts the server produces (match reasons, file errors, provider errors) use `msg("key", inputs)`
from `@namarr/core/i18n`: they travel as key and inputs and are rendered in the viewer's language by
the UI (`useLocalize()`), or by the server where it answers itself (`localizeIn()`, notifications
in the title language). Entries stored by older versions, with both texts side by side, still render.

The first visit follows the browser language (everything but German → English), later the switch in
the navigation or the settings; the choice is kept in the `namarr_lang` cookie, and every request is
rendered in it (`lang.server.ts`). `apps/server/test/i18n.test.ts` checks that both languages have
the same keys and placeholders, that every message is used and every used key exists, and that no
German is left in English.

The theme works the same way: the switch *Auto / Light / Dark* next to DE | EN keeps the choice in
the `namarr_theme` cookie, and the server renders `<html data-theme>` with it, so no wrong theme
flashes (`src/lib/theme.tsx`). The colours, fonts and base styles come from
[`@firsttris/design`](https://github.com/firsttris/design), shared with haul: its `tokens.css` turns
`data-theme` into `color-scheme` (*Auto* is `light dark`, so it follows `prefers-color-scheme` live),
and every colour token is a `light-dark(light, dark)` pair. `styles.css` maps them to namarr's Tailwind
names in `@theme`; components only use those. `apps/server/test/theme.test.ts` checks the cookie, the
Auto resolution and the contrast of both palettes as namarr pairs them (text 4.5:1, field frames 3:1).

## Architecture

```
packages/
  core/       domain logic without a framework: parser, matcher, formatter, rules, scanner, fileops, jobs
  providers/  TMDB, TheTVDB, TVmaze, AniDB, MusicBrainz, AcoustID (cache, rate limit, episode orders), demo catalog
  db/         Drizzle schema, migrations, repositories (bun:sqlite)
apps/
  server/     TanStack Start: routes, server functions (thin adapters with Zod), server routes, worker
scripts/      corpus.ts, the parser benchmark
docker/       Dockerfile, compose example, Quadlet, templates for Synology, TrueNAS and Unraid
```

One Bun process: `apps/server/server.ts` runs the migrations at startup and starts the job queue and
the watch folders exactly once (a singleton on `globalThis`, also in Vite dev mode). Server functions
only create jobs; scanning, matching and execution run in two queues
(analysis and files, one job at a time each), progress arrives over SSE.
The server functions (UI) and the MCP tools (`server/mcp.server.ts`, agents) are both thin adapters:
they validate with the same inputs (`lib/inputs.ts`) and run the same code (`server/commands.server.ts`). The
rename page renders on the client (`ssr: false`).

The build writes `.br` and `.gz` next to the client assets (`apps/server/scripts/precompress.ts`);
`server.ts` serves the variant the browser accepts, answers HEAD and 304 (ETag, Last-Modified) and gzips the
SSR HTML and the JSON of the API and the server functions. The event stream passes unchanged, and so does an
answer with a fresh secret in it: `set-cookie`, or `cache-control: no-store`, which a function that hands
out a token has to set (BREACH). Live events are collected for half a second and then refetch only what they
concern, in a job's list only the changed files (`lib/refresh.ts`). Route search params are read without zod
(`lib/search.ts`) and numbers shared with the server are in `lib/constants.ts`, so zod stays out of the
initial bundle.

## Tests

| Area | What is tested |
|---|---|
| Parser | every rule on its own, folder context, IDs in folder names, snapshots, YAML corpus |
| Matcher | Jaro-Winkler, year, ambiguity (The Office US/UK), grouping (one search per series), overrides, absolute numbers, lookups by ID, one entry per season |
| Formatter / rules | template language incl. error positions, presets, snapshots; property tests (fast-check): sanitising is idempotent and never produces invalid paths, rules never change the extension |
| Samples | real tiny videos (same frame old and new, HDR10 carried, source untouched); the service with stand-ins for ffmpeg: one at a time, cancel, time and size limit, temporary files removed |
| Theme songs | a stand-in script for yt-dlp (arguments, environment, time limit, refusals) and stand-ins for ThemerrDB; neither it nor YouTube is ever called |
| FileOps | in temporary folders: all actions, conflicts, quality comparison for *keep better*, backup on overwrite, undo refused for changed files, cancel in the middle of a job |
| Unpacking | small real archives (`packages/core/test/fixtures/archives`: RAR4, RAR5, volumes, encrypted, links, `../`, a bomb), skipped without 7-Zip and its RAR part; a stand-in script (`packages/core/test/unpack-helpers.ts`) for hanging, crashing and lying programs, always |
| Providers | TMDB, TheTVDB, TVmaze and AniDB against responses in their documented format (no live API), cache TTL, 429 retry, login, error messages, IDs from folder names |
| Music | MusicBrainz against recorded responses (`packages/providers/test/fixtures/musicbrainz`, recorded with `scripts/musicbrainz-fixture.ts`, never live in tests): 1 request per second, User-Agent, 503 retry; album matching: multi-disc, compilations, editions told apart by track count and lengths, hidden tracks, files without tags; naming formats per media server; album jobs end to end; the music library (scan, header-only tag reading, lookups, list and album page) |
| AcoustID | a stand-in script for fpcalc and hand-made answers in the documented form, the real fpcalc on a generated tone where it is installed; the service itself is never asked: refusals, pauses, the limit per job, what waits for the user |
| DB / server | migrations, paging, inbox, dashboard numbers; job pipeline end to end, watch folders with real files, download client hook, auth, SSE, notifications |
| E2E | Playwright: preview, match picker, approval, formats, undo, album preview, rename and undo, rule mode, history, hook, English and German UI |

## Parser corpus

`bun run corpus`, currently:

| Category | Names | Correct | Hit rate |
|---|---:|---:|---:|
| Anime | 16 | 16 | 100.0 % |
| Folder and file together | 26 | 26 | 100.0 % |
| German | 31 | 31 | 100.0 % |
| Match (parser and matcher) | 38 | 38 | 100.0 % |
| Movies | 47 | 47 | 100.0 % |
| Series | 46 | 46 | 100.0 % |
| **Total** | **204** | **204** | **100.0 %** |

The corpus is a start (the goal is 500+ real names) and was written together with the parser, so the
100 % says little. Every reported miss becomes a new entry in
`packages/core/test/corpus/releases.yaml`; when the name is read right but the wrong title, episode or confidence
comes out, in `matches.yaml` next to it.

## Screenshots

The pictures `docs/screenshot-*.png` come from the demo backend, in English:
`apps/server/scripts/screenshots.spec.ts` sets up three library folders, two watch folders and three
download-client jobs (one renamed, two in the inbox) on the fake files of `scripts/screenshots-setup.ts`,
then takes the rename page with a season of Severance, the inbox, the history, the dashboard and the
library (films and series, and albums). The README, the home page and the AppImage's AppStream metadata
use them. The demo backend is offline, so films and series show their title instead of a poster; the
album covers are drawn by the setup, and a stand-in answers for `ffprobe`. `bun run docs:screenshots`
builds, takes them and renders `docs/social-preview.png` from them (`bun run docs:social-preview` alone
renders only that). The fake files go to `/data`, like in the container, so the paths in the pictures read
as in real use; `SHOTS_DATA=/tmp/namarr-shots` puts them elsewhere.

After a change to the look, run **Update screenshots** (Actions → Run workflow,
`.github/workflows/screenshots.yml`) on the branch: it takes the pictures in the official
Playwright image and commits the ones that changed.

## AppImage

The AppImage for the Linux desktop ([Desktop (AppImage)](installation.md#desktop-appimage)) holds
the Bun runtime, the built server from `apps/server/dist` and static `ffmpeg` and `ffprobe`; `AppRun` starts
`bun usr/lib/namarr/entry.js --desktop`. It is not a `bun build --compile` binary: the server loads its
SSR bundle, the client assets and the database migrations as files next to it, as in the Docker image.
The files are in [`packaging/appimage/`](https://github.com/firsttris/namarr/tree/main/packaging/appimage):
the build script, `AppRun`, the desktop file and the AppStream metadata (`@VERSION@` and `@DATE@` are
filled in at build time).

To build it locally on an x86_64 Linux with Docker or Podman, `appstreamcli` and
`desktop-file-validate`:

```bash
bun run build
packaging/appimage/build.sh x86_64          # or: x86_64 aarch64
./out/namarr-x86_64.AppImage --help         # options, without starting namarr
```

The script downloads Bun in the version from `packageManager` (checked against the release's
checksums), the pinned `appimagetool` and AppImage runtime, and copies `ffmpeg` and `ffprobe` out of the same image
the Dockerfile uses. The output in `out/` is the AppImage, its `.zsync` (updates) and `.sha256`.

To try the desktop mode without building the AppImage: `bun run build`, then
`bun run --cwd apps/server start --desktop` (data in `~/.local/share/namarr`; use `--hidden` and
another `HOME` to keep it apart from yours).

`packaging/appimage/smoke.sh` starts a built AppImage as the AppImage catalog tests it, without
network, and checks health, the window, a preview, the protection against other web pages and the
second start. CI ([`appimage.yml`](https://github.com/firsttris/namarr/blob/main/.github/workflows/appimage.yml))
builds both AppImages on Ubuntu 22.04 (see below for when) and runs this under Xvfb and firejail on
an x86_64 and an ARM runner:

```bash
xvfb-run -a -s "-screen 0 800x600x24" firejail --noprofile --net=none \
  packaging/appimage/smoke.sh out/namarr-x86_64.AppImage window
```

## Releases

A version is a tag. Without a checkout: *Actions → Bump version → Run workflow* with patch, minor or
major ([`bump.yml`](https://github.com/firsttris/namarr/blob/main/.github/workflows/bump.yml), the shared
[`bump-version`](https://github.com/firsttris/workflows#bump-version)); it raises the version, commits it
as `Release vX.Y.Z`, tags it and starts the release. Or on an up-to-date `main`, with a clean working
tree:

```bash
bun run release:minor      # or release:patch / release:major
```

This runs `npm version`, which writes the new number into `package.json`, commits it and creates the
tag `vX.Y.Z` from the same number; the `postversion` script then pushes commit and tag
(`git push --follow-tags`).

A pull request that changes `docker/Dockerfile` builds and starts the image in the *Docker image* workflow; other changes
build it only on release.

The tag push starts the *Release* workflow (CI here, the rest from the shared
[`docker-release.yml`](https://github.com/firsttris/workflows) in `firsttris/workflows`):

1. the tag must match `version` in the root `package.json`,
2. the full CI (lint, typecheck, tests, parser benchmark, build, E2E), unless `main`'s CI already
   passed for the same code (a *Bump version* commit only changes the version),
3. the image as `x.y.z`, `x.y` and `latest` on Docker Hub and GHCR, plus the Docker Hub description,
4. only then the GitHub release with generated notes,
5. the AppImages (`namarr-x86_64.AppImage`, `namarr-aarch64.AppImage`, each with `.zsync` and
   `.sha256`), built and started as above, are added to it.

Started by hand on `main` (Actions → *Release* → Run workflow), the workflow runs the same checks and
pushes the image as `edge`; the AppImages are an artifact of the run; nothing is released.

CI runs lint, typecheck, tests, the parser benchmark, the build and the E2E tests on every push to
`main` and on every pull request. The AppImage build with its smoke test runs for every release, for
pull requests that change `packaging/appimage/` or the desktop mode, and by hand (Actions → AppImage →
Run workflow).

## Roadmap

- **M0 foundation, M1 core, M2 web UI and Docker**: done.
- **M3 automation**: watch folders, inbox, learned overrides, library refresh, notifications and the
  download client hook are done.
- **M4 rule mode**: rule engine, rules UI, rules after the lookup and YAML export and import are done.
- **M5 anime**: absolute numbers, TMDB episode groups, TheTVDB and AniDB are done; mapping AniDB
  entries onto TVDB seasons (anime lists) is open.
- **M6 libraries and formats**: folders with movie and series libraries, naming formats instead of
  profiles and detecting the format of an existing library are done.
- **Music**: album matching against MusicBrainz, recognising tracks by their sound (AcoustID), tags and covers are done.
- **Library**: the overview with films, series, film series and albums, *Could be better*, upcoming
  episodes, storage, clean up, trash and making videos smaller are done.
- **AppImage and license** (AGPL-3.0): done.

Still open: name reservation.
