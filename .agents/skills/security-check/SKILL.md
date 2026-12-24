---
name: "security-check"
description: "Independent security check of namarr that reports a hole only with an attack test that fails. Alongside tdd-review when a pull request touches the login, tokens, the API, MCP, file names and paths, calls of other programs, the desktop mode, secrets, new dependencies, Docker or workflows; otherwise on request as an audit of an area or the whole project."
---

# Security check

An independent reviewer looks for holes an attacker can use and reports **only what an attack test proves**: a
test that carries out the attack and fails on the checked state because the attack works. Procedure, fixes and
merge are those of `tdd-review`; this skill adds where and how to look.

## 0. When and who?

- **Pull request:** when the diff touches one of these:
  - login, sessions, setup code, API tokens, proxy login (`auth.server.ts`, `env.server.ts`, `tokens.functions.ts`)
  - data from outside: API routes, the download client hook, MCP, answers of metadata sources, imported rule sets
  - file names and paths (`paths.server.ts`, `packages/core/src/fileops`, the formatter), calls of other programs
    (ffprobe, the browser window)
  - server functions: each one but the login goes through `authed`
  - the desktop mode (`desktop.server.ts`): token of the run, guard against other web pages
  - secrets, logs, error messages, `headers.server.ts`
  - new dependencies, `docker/`, `packaging/`, `.github/workflows/`

  If it touches none of them, say "not needed, because …" in the review.
- **Audit:** only on request. Agree on the area and the commit first, list the ways in, check them one trust
  boundary at a time (one subagent each, if available), what needs no login first. The report goes to the
  maintainer, not into a public issue.
- **Independent:** as in `tdd-review`, step 0.

## 1. Understand the attack surface

Note briefly, only for the target:

- **Who attacks?** Someone in the same network without a login; any website open in the user's browser; whoever
  named or filled a downloaded file; an AI agent misled by such a name; the author of a pull request.
- **Trust boundaries:** no login → login; website → namarr's API; file name or metadata → file system; API token →
  account; fork → repository with secrets.
- **What is at stake:** the media library, files outside the folders set up, API keys, the undo history.
- **What protects already:** the `authed` middleware and the gate in `start.ts`, the login lock, the cross-site check,
  `headers.server.ts`, the check that every path is inside the folders. A hole is where a way leads past them.

**Meant to be so, not a hole:** whoever is signed in, or has an API token, may rename everything inside the folders,
add folders and enter addresses for library refresh and notifications. There is one user with all rights. The folder
browser in the settings shows the whole container.

## 2. Search

- Follow every way from an input to a dangerous place, also through functions outside the diff.
- The questions for each area are in [references/checklist.md](references/checklist.md); read only what applies.
- Look at what the diff **removes or loosens**: a check, a wider rule, a new default, a test that no longer
  covers a protection.
- Nothing out of habit: a missing header or rate limit without a concrete way to harm is not a hole.

## 3. Prove it with an attack test

- One test per suspicion that attacks the way an attacker could and expects the safe result: a request without a
  session is refused, `../` stays in the folder, the secret is in no answer and no log.
- Best through the real functions with a database in memory (see `apps/server/test/auth.test.ts`, `server.test.ts` and `mcp.test.ts`). A unit test only if
  the hole is in pure logic.
- **Only a test that is red on the checked state is a finding.** Green: the suspicion is refuted.
- What cannot be tested automatically (a workflow, the Dockerfile) needs the attack step by step with file and
  line. Mark it **shown without a test**.
- Attack only your own test environment, never a metadata source, someone's server or a running installation.

## 4. Look for variants

Name the pattern ("joins a name from outside to a folder without a check") and search the whole repository
for it. Every further place gets its own test.

## 5. Report and fix

- For each finding: title, severity, file and line, the attack in two sentences, name and red output of the test.
  - **critical:** usable without a login, or opens accounts, secrets or other files
  - **high:** needs a login, or a click by the user on a prepared page
  - **medium:** needs unusual circumstances
- **The repository is public.** A hole that is already on `main` goes neither into a pull request, an issue nor
  a public branch: the test and the fix give it away as much as a description. Tell only the maintainer, who can
  open a security advisory on GitHub and fix it in its private fork. A hole that only the pull request brings in
  is fixed there as usual.
- Fix the cause, not just the tested case. Critical and high block the merge.

## Report back

What was checked as attack surface, findings with severity and state, variants, dropped suspicions in a sentence
each, and what was not checked.
