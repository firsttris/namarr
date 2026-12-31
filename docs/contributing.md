---
description: >-
  What a pull request for namarr needs: one topic, tests, sources, docs, and which checks run before the merge.
---

# Contributing

Bug reports, release names the parser gets wrong and improvements are welcome, by hand or with an AI agent. To build
and test namarr, see [Development](development.md).

For anything larger than a fix, open an issue first: not everything fits namarr.

## What belongs in a pull request

- **One topic**, described by what changes for the user, what you tested and what you did not.
- **A test for what changes.** A bug fix starts with a test that fails without the fix; a release name read wrong
  becomes an entry in the [corpus](development.md#parser-corpus).
- **Sources** for details of foreign systems, such as API documentation or a media server's naming guide.
- **Docs**, if the behaviour they describe changes.
- **Texts** in German and English.
- **Screenshots** before and after, if the look changes.
- **No secrets:** no API keys, tokens or private paths, not in fixtures either.

## Which checks a pull request needs

You need not run them yourself: the maintainer does what is missing before the merge.

| It changes | Check | Skill |
|---|---|---|
| anything | Do we want it, does it follow the sources, is it the simplest way? | `contribution-check` |
| code | Independent review: only bugs proven by a failing test | `tdd-review` |
| login, tokens, API, MCP, files and paths, calls of other programs, desktop mode, secrets, dependencies, Docker, workflows | Security: only holes proven by an attack test | `security-check` |
| the look of the UI | Design and accessibility | `design-review` |
| Markdown: docs, README, skills, `AGENTS.md` | Is it true, short, inviting and in one place? | `docs-review` |

- The skills are in [`.agents/skills`](https://github.com/firsttris/namarr/tree/main/.agents/skills), readable by
  people and other agents too.
- `contribution-check` comes first, the others can run side by side. A change to the docs alone needs only it and
  `docs-review`.
- The reviewer did not write the code, or is a fresh agent that has not seen how it came about.
- The results are posted as a comment on the pull request.

## Merge

The maintainer merges, or an agent they asked to, once the checks are done, every finding is fixed and CI is green on
the latest commit. A release needs the maintainer's explicit OK.
