# Checklist for security-check

Questions for step 2. None is a finding by itself: a finding needs the attack test from step 3. Read only the
sections that apply.

## Login, sessions, tokens

- Does a new server function go through `authed`, a new route through the gate in `start.ts`? If it is in
  `isPublicPath`, is that meant, and what does it give away?
- Does the setup code hold against guesses sent all at once, and is it gone once there is an account?
- Do old sessions end after signing out or changing the password? Does a removed API token stop working at once?
- Can an API token do something only a person should (`mayManageTokens`)?
- Proxy login: does the header count only from a trusted address? Bun knows the peer only for the original request.
- Are secrets compared in constant time and stored only as hashes, where namarr need not read them?

## Websites against namarr (CSRF, framing)

- Can a page in the user's browser change something with the user's session? No change over `GET`.
- Over plain http in the LAN browsers send no `Sec-Fetch-Site`: does the check still hold with `Origin` alone?
- Can a file name, a title from a metadata source or an error reach the UI as HTML, or a link as `javascript:`?
- After the login: does `next` lead only to namarr itself (`safeNext`)?

## Files and paths

- Names come from downloads, metadata, templates, rules and imported rule sets: do `../`, absolute paths, `\`, null
  bytes, very long names and reserved names stay inside the target folder?
- Is every path checked by name **and** by real path? A symbolic link in a download must not lead out of the folders.
- Does something check a path first and use it later, while it can change in between?
- Is a file overwritten or deleted that namarr did not make? Undo only touches a target that is unchanged.
- Does an answer tell whether a path outside the folders exists?

## Other programs and addresses

- Arguments as a list, never through a shell. Can a file name that starts with `-` become an option of ffprobe?
- Do secrets end up in arguments or in the environment of a program that does not need them?
- Requests to media servers and notification services: does the token stay with that host, also after a redirect?

## Agents (MCP)

- Is a tool that changes files marked as destructive and left out with `NAMARR_MCP=readonly`?
- What can a file name that reads like an instruction make an agent do without a person's OK?

## Secrets

- A key, token or cookie in the code, a fixture or the history of the pull request?
- Do API keys, tokens or passwords appear in logs, errors, API or MCP answers?
- A missing or example setting must not lead to a known secret or switch a check off.

## Docker, desktop, dependencies, workflows

- Is a new port open by default? The desktop mode listens on `127.0.0.1` only and refuses other hosts and origins.
- Who can read the files with secrets (`/config`, `instance.json`)?
- A new package: is it what it claims to be, is it maintained, is it needed at all? The lockfile is part of the change.
- `${{ github.event.* }}` with text from outsiders never directly in `run:`; `pull_request_target` never runs the pull
  request's code; `permissions:` as narrow as possible.

## Races

- Can the same request take effect twice when it is sent many times at once? Checking and writing belong in one
  transaction, or the attempt is counted before the check.
