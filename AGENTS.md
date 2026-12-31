# namarr

Self-hosted renamer for movies, series, anime and music: domain logic in `packages/core`, metadata sources in
`packages/providers`, SQLite in `packages/db`, server and UI (TanStack Start on Bun) in `apps/server`. Docs for
developers: `docs/development.md`, `docs/contributing.md`. Sibling project: [Haul](https://github.com/firsttris/haul),
same look, same login; an improvement there is often worth a look here.

The skills are in `.agents/skills` (`.claude/skills` links there); without support for skills, read the `SKILL.md`.

- **The user's files come first:** nothing moves without a preview, nothing is overwritten without a backup, every
  operation lands in the history and can be undone. A change to `packages/core/src/fileops` needs a test for the
  failure too, not only for the success.
- Checks: `bun run lint` (`bun run format` to fix), `bun run typecheck`, `bun run test`, `bun run corpus` for the
  parser, `bun run e2e` for the UI. With a browser that is already installed: `PLAYWRIGHT_CHROMIUM=<path>`.
- A bug fix starts with a test that is red without the fix. Tests describe the behaviour in German, code and comments
  are in English.
- Texts the user sees are always German and English (`apps/server/messages/{de,en}.json`); the server sends them with
  `msg()`. The log and the API answer in English.
- Docs are `docs/*.md`, built by `website/`: as much as needed, as little as possible. Start page and overview are
  English and German (`docs/de/`), changed in the same pull request. Every change to Markdown: skill `docs-review`.
- Schema changes: edit `packages/db/src/schema.ts`, then `bun run --cwd packages/db generate`. Never change a
  migration that is released.
- `server.ts` and the Start bundle each carry a copy of the server modules: state they share belongs in `runtime()`,
  and `instanceof` fails between them.
- Colours, fonts and base styles come from `@firsttris/design`; components use only the names in `styles.css`.
- Every pull request, your own or someone else's: the rules and the table of the checks it needs are in
  `docs/contributing.md`. Start with the skill `contribution-check`, then the ones from the table, and post the result
  as an English comment.
- Merge only when the maintainer asked for it, the checks are done and CI is green.
- A bug whose cause is not obvious: `narrow-down-bug`. A new version: `release`, only on the maintainer's OK.
