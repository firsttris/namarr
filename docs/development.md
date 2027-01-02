---
description: >-
  Build and test namarr: setup with Bun, the architecture, tests, the parser corpus, screenshots, AppImage and releases.
---

# Development

Get namarr running from source, check your change and ship it. For pull requests see [Contributing](contributing.md).

Requires [Bun](https://bun.sh/) 1.5.

```bash
bun install
bun run dev          # http://localhost:8420 (NAMARR_DEMO=1 for the demo catalog)
bun run test         # Vitest (under the Bun runtime because of bun:sqlite)
bun run e2e          # build + Playwright: rename flows against the demo backend with fake files
bun run lint         # Biome
bun run typecheck
bun run corpus       # parser against the release name corpus, hit rate per category
bun run build && bun run start
```

### Migrations

Change the schema in `packages/db/src/schema.ts`, then run `bun run --cwd packages/db generate`. They run at startup.

### Texts

All texts live in `apps/server/messages/{de,en}.json`
([Paraglide JS](https://inlang.com/m/gerre34r/library-inlang-paraglideJs)). Placeholders are `{name}`, a literal
brace is `\{`.

- **Keys:** `area_group_name` (`settings_title`, `rules_describe_pad`).
- **Compile:** `bun run i18n`, into `apps/server/src/paraglide`; dev, build, typecheck and test do it on their own.
- **In components:** `m.settings_title()`, `m.workbench_run({ n, count, test })`; for a key chosen at runtime
  `pickMsg(msgGroup.actions, action)`.
- **From the server** (match reasons, errors): `msg("key", inputs)` from `@namarr/core/i18n`, rendered in the
  viewer's language by `useLocalize()` or `localizeIn()`.

The first visit follows the browser language (everything but German → English), later the choice made in the UI
(cookie `namarr_lang`). `apps/server/test/i18n.test.ts` fails on missing or unused keys, differing placeholders and
German left in English.

### Theme

*Auto / Light / Dark* is kept in the `namarr_theme` cookie (`src/lib/theme.tsx`). Colours, fonts and base styles come
from [`@firsttris/design`](https://github.com/firsttris/design), shared with haul. `styles.css` maps them to namarr's
Tailwind names in `@theme`; components only use those. `apps/server/test/theme.test.ts` checks the contrast of both
palettes (text 4.5:1, field frames 3:1).

### Docs website

`website/` (Astro Starlight) builds `docs/` into the website:

```bash
cd website && bun install && bun run build && bun run check:dist
bun run dev          # preview, also in website/
```

A new page goes into `website/src/nav.ts` and needs a `description` in its front matter. The start page and the
overview also exist in `docs/de/`.

## Architecture

```
packages/
  core/       domain logic without a framework: parser, matcher, formatter, rules, scanner, fileops, jobs
  providers/  metadata sources (TMDB, TheTVDB, TVmaze, AniDB, MusicBrainz, AcoustID, …), demo catalog
  db/         Drizzle schema, migrations, repositories (bun:sqlite)
apps/
  server/     TanStack Start: routes, server functions (thin adapters with Zod), server routes, worker
scripts/      corpus.ts (parser benchmark) and other developer scripts
docker/       Dockerfile, compose example, Quadlet, templates for Synology, TrueNAS and Unraid
```

- **One Bun process:** `apps/server/server.ts` runs the migrations and starts the job queue and watch folders.
- **Jobs:** server functions only create them; progress arrives over SSE.
- **UI and agents:** server functions and MCP tools (`server/mcp.server.ts`) validate with the same inputs
  (`lib/inputs.ts`) and run the same code (`server/commands.server.ts`).
- **Secrets:** a function that hands out a token has to set `cache-control: no-store`, so the answer is not
  compressed (BREACH).
- **Bundle size:** keep zod out of the initial bundle (`lib/search.ts`, `lib/constants.ts`).

## Tests

No test calls a live service or YouTube: metadata sources answer from recorded or hand-made responses, programs
such as yt-dlp are stand-ins. CI installs 7-Zip with its RAR part, ffmpeg, mkvtoolnix and fpcalc; without them the
tests with real archives, videos and music are skipped.

| Area | Where to look |
|---|---|
| Parser, matcher, formatter, rules | unit, snapshot and property tests, YAML corpus |
| File operations | temporary folders: all actions, conflicts, backup, undo, cancel |
| Unpacking | real archives in `packages/core/test/fixtures/archives`, stand-in `packages/core/test/unpack-helpers.ts` |
| Music | recorded MusicBrainz answers in `packages/providers/test/fixtures/musicbrainz` (record with `scripts/musicbrainz-fixture.ts`) |
| DB, server | migrations, job pipeline, watch folders, auth, notifications |
| E2E | Playwright flows through the UI, English and German |

## Parser corpus

`bun run corpus` prints the hit rate per category; CI fails below 95 %. The corpus is a start (the goal is 500+ real
names) and was written together with the parser, so a high rate says little.

Every reported miss becomes an entry:

- name read wrong: `packages/core/test/corpus/releases.yaml`
- name read right, but wrong title, episode or confidence: `matches.yaml` next to it

## Screenshots

After a change to the look, run **Update screenshots** (Actions → Run workflow,
`.github/workflows/screenshots.yml`) on the branch: it takes the pictures
`docs/screenshot-*.png` and commits the ones that changed.

Locally, `bun run docs:screenshots` does the same from the demo backend (`apps/server/scripts/screenshots.spec.ts`,
fake files from `scripts/screenshots-setup.ts`, drawn posters from `scripts/screenshots-posters.ts`) and renders
`docs/social-preview.png`; `bun run docs:social-preview` renders only that. The fake files go to `/data`;
`SHOTS_DATA=/tmp/namarr-shots` puts them elsewhere.

## AppImage

The [desktop AppImage](installation.md#desktop-appimage) holds Bun, the built server and static `ffmpeg` and
`ffprobe`. Its files are in [`packaging/appimage/`](https://github.com/firsttris/namarr/tree/main/packaging/appimage).

To build it you need an x86_64 Linux with Docker or Podman, `curl`, `unzip`, `sha256sum`, `appstreamcli`,
`desktop-file-validate` and `zsyncmake`:

```bash
bun run build
packaging/appimage/build.sh x86_64          # or: x86_64 aarch64
./out/namarr-x86_64.AppImage --help         # options, without starting namarr
```

The AppImage, its `.zsync` (updates) and `.sha256` land in `out/`.

To try the desktop mode without building it: `bun run build`, then `bun run --cwd apps/server start --desktop`. Data
goes to `~/.local/share/namarr`; use `--hidden` and another `HOME` to keep it apart from yours.

CI ([`appimage.yml`](https://github.com/firsttris/namarr/blob/main/.github/workflows/appimage.yml)) builds both on
Ubuntu 22.04 and runs `packaging/appimage/smoke.sh` without network on x86_64 and ARM, for every release, pull
requests that change the AppImage or the desktop mode, and by hand (Actions → AppImage → Run workflow):

```bash
xvfb-run -a -s "-screen 0 800x600x24" firejail --noprofile --net=none \
  packaging/appimage/smoke.sh out/namarr-x86_64.AppImage window
```

## Releases

A version is a tag. Without a checkout: *Actions → Bump version → Run workflow* with patch, minor or major
([`bump.yml`](https://github.com/firsttris/namarr/blob/main/.github/workflows/bump.yml), the shared
[`bump-version`](https://github.com/firsttris/workflows#bump-version)). Or on an up-to-date `main` with a clean
working tree:

```bash
bun run release:minor      # or release:patch / release:major
```

This raises the version in `package.json`, commits, tags `vX.Y.Z` and pushes both. The tag starts the *Release*
workflow:

1. the full CI, unless `main`'s CI already passed for the same code,
2. the shared [`docker-release.yml`](https://github.com/firsttris/workflows): the tag must match `version` in the
   root `package.json`, then the image goes to Docker Hub and GHCR as `x.y.z`, `x.y` and `latest`, with the Docker
   Hub description,
3. only then the GitHub release with generated notes,
4. the AppImages (`namarr-x86_64.AppImage`, `namarr-aarch64.AppImage`, each with `.zsync` and `.sha256`) are added
   to it.

Started by hand on `main` (Actions → *Release* → Run workflow), it runs the same checks and pushes the image as
`edge`; the AppImages are an artifact of the run; nothing is released.

CI runs lint, typecheck, tests, the parser benchmark, the build and the E2E tests on pushes to `main` and on pull
requests; not on drafts, and not when only Markdown, `docs/` or `LICENSE` changed. A pull request that changes
`docker/Dockerfile` or `.dockerignore` also builds and starts the image (*Docker image* workflow).

## Roadmap

Done: core, web UI and Docker, automation, rule mode, libraries and naming formats, music (including AcoustID), the
library page, AppImage and license (AGPL-3.0).

Still open:

- mapping AniDB entries onto TVDB seasons (anime lists)
- name reservation
