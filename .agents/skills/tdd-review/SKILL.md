---
name: "tdd-review"
description: "Independent review of a namarr pull request that reports only bugs proven by a failing test, fixes them red to green and waits for green CI. For every pull request with code before the merge. Changes to the UI's look also get design-review, security-relevant ones security-check."
---

# TDD review

An independent reviewer checks a pull request and reports **only bugs a failing test proves**. A claim
without a test does not count. The bugs are then fixed red to green. Once everything is green, the
maintainer merges, or you do if they asked for it.

## 0. Who reviews?

Independent means: did not write the code. This is about the agent or person, not the account.

- **This session worked on the code:** do not review it yourself. Start a fresh subagent that has not
  seen how the code came about. Give it the repository, the pull request, the branch, the base branch and
  steps 1 to 4, and no assessment of your own. Then go on with step 5.
- **A fresh session that was only given a pull request:** you are independent, start with step 1.

Work in a worktree of your own (`git worktree add`), never in a checkout someone else is using, and
remove it afterwards.

`contribution-check` comes before this one. The other checks a pull request needs are in the table in
`docs/contributing.md`; they can run at the same time:

- `security-check` if the diff touches what its step 0 lists.
- `design-review` if the UI's look changes.

## 1. Review at once

- `git fetch origin main <branch>`, then `git diff origin/main...<branch>`. Do not run the test suite first.
- `git merge-tree --write-tree origin/main <branch>` shows whether it still merges cleanly.
- Look for real bugs: wrong logic, edge cases (none, empty, limits), error handling, races, regressions,
  changed logic without a test. Read the other callers of changed functions too.
- In namarr, look closely at:
  - **The user's files:** nothing is overwritten, deleted or left half copied; every operation lands in the history
    and undo brings it back, also after a crash, across two file systems and with companions (subtitles).
  - **Existing installations:** migrations on a filled database, new settings without a value, `/config`
    from an older version, Docker with `PUID`/`PGID`, the desktop mode.
  - **Jobs and watch folders:** cancel and restart in the middle of a job, a download that is still being written,
    the same file reported twice.
  - **Names:** no title, very long titles, characters a file system refuses, two files with the same target.
  - **The API:** requests of an older hook, script or MCP client without the new fields.
  - **Two bundles:** `server.ts` and the Start bundle each carry a copy of a module. State they share lives in
    `runtime()`, and `instanceof` does not work across them.
  - **Texts:** German and English (`apps/server/messages/{de,en}.json`), server texts through `msg()`.
- A test whose expected value is computed the way the code does it always passes and proves nothing.
- No remarks on style, names or taste. `bun run lint` takes care of that.

## 2. Prove each suspicion with a test

- Write a test that describes the expected behaviour and run only that one:

  | What | Where | Run |
  |---|---|---|
  | Parser, matcher, formats, rules, file operations | `packages/core/test` | `bun --bun vitest run packages/core/test/<file>` |
  | Metadata sources | `packages/providers/test`, never live | `bun --bun vitest run packages/providers/test/<file>` |
  | Database, migrations | `packages/db/test` | `bun --bun vitest run packages/db/test/<file>` |
  | Server | `apps/server/test` | `bun run i18n && bun --bun vitest run apps/server/test/<file>` |
  | In the browser | `apps/server/e2e`, demo backend | `bun run build`, then `bun run --cwd apps/server e2e <file>` |

- Work out the expected value without the code: a documented example, a case done by hand, a
  recorded answer of the source, the naming guide of the media server.
- **Only a test that is red on the pull request's state is a finding.** If it stays green, or the
  suspicion cannot be tested, drop it. At most, mention it under "Not proven".
- **Counter-check for missing tests:** if new logic that writes, deletes or decides seems untested, break
  the line on purpose and run the matching tests. If they stay green, write a test that is green on the
  pull request and red with the broken line. Then restore the line.

## 3. Report the findings

One comment on the pull request, in English. For each finding: title, file and line, name of the test, its
red output, a short explanation. Then what you checked without a finding, and the dropped suspicions in a
sentence each. No findings: say so. A subagent that was told not to post returns this instead.

## 4. Fix, red to green

- For each finding: the test, the smallest fix, green. Small commits (`test: …`, `fix: …`).
- Never weaken, skip or delete an existing test.
- Add commits to the pull request's branch, never rewrite someone else's. If you may not push there, say so
  and agree with the maintainer on where the fix goes.
- Then run the checks for what changed (see `AGENTS.md`). Report what ran and what did not; a skipped test
  has not passed.

## 5. Wait for green

- CI runs the whole suite. The review is not done before it is green on the latest commit.
- Red: read the job's log, repeat only the failed test locally, fix the cause. Do not skip a test, push an
  empty commit or restart a job until it happens to pass.
- After fixes to code, a second round checks only those fixes.
- Finish with a comment: which findings are fixed, which tests are new, the state of the checks.

## 6. Merge

Only if the maintainer asked for it, with every finding fixed, every check green on the latest commit and no
conflict. **Do not merge** if a finding is open, a check is red or a fix needs a decision. Ask instead.

## Report back

Link to the pull request, number of proven findings, what was fixed, state of the checks, merged or why not.
