---
description: >-
  What a pull request for namarr needs: one topic, tests, sources, docs, and which checks run before the merge.
---

# Contributing

Bug reports, release names the parser gets wrong and improvements are welcome, by hand or with an AI agent. How to
build and test namarr is in [Development](development.md).

For anything larger than a fix, open an issue first, so that you do not build something namarr will not take.

## What belongs in a pull request

- **One topic**, and a description that says what changes for the user, what you tested and what you did not.
- **A test for what changes.** A bug fix starts with a test that fails without the fix. A release name that is read
  wrong becomes an entry in the [corpus](development.md#parser-corpus).
- **Sources:** where a detail of a foreign system comes from, for example the API documentation of a metadata source
  or the naming guide of a media server.
- **Docs** in the same pull request, if the behaviour they describe changes.
- **Texts** in German and English.
- **Screenshots** before and after, if the look changes.
- **No secrets:** no API keys, tokens or private paths, not in fixtures either.

## Which checks a pull request needs

| It changes | Check | Skill |
|---|---|---|
| anything | Do we want it, does it follow the sources, is it the simplest way? | `contribution-check` |
| code | Independent review: only bugs proven by a failing test | `tdd-review` |
| login, tokens, API, MCP, files and paths, calls of other programs, desktop mode, secrets, dependencies, Docker, workflows | Security: only holes proven by an attack test | `security-check` |
| the look of the UI | Design and accessibility | `design-review` |
| Markdown: docs, README, skills, `AGENTS.md` | Is it true, short, inviting and in one place? | `docs-review` |

The skills are in [`.agents/skills`](https://github.com/firsttris/namarr/tree/main/.agents/skills) and can be read by
people and other agents too. `contribution-check` comes first, the others can run side by side. Reviews are done by
someone who did not write the code, or by a fresh agent that has not seen how it came about. The results are posted
as a comment on the pull request. A change to the docs alone needs only `contribution-check` and `docs-review`.

You need not run them yourself: what is missing is done by the maintainer before the merge.

## Merge

The maintainer merges, or an agent they asked to, once the checks above are done, every finding is fixed and CI is
green on the latest commit. A release needs the maintainer's explicit OK.
