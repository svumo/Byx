# pi-web

A small Node web app (no framework) that works as a private remote control for your own machines: real interactive Claude Code terminals in the browser (every chat is one; old `pi` chats stay as a read-only "Earlier chats (pi)" list with a Continue in Claude Code button), workflows, a prompt library and ssh-reachable servers. It can run shell commands and use your logins, so it is security-sensitive.

## Requirements
- Windows host, Node.js 24
- [Tailscale](https://tailscale.com) (pi-web only listens on 127.0.0.1 and is published to your tailnet with `tailscale serve`)
- The `claude` command line tool, and `pi` only for workflow steps that run on it

## Install
```
npm install
copy run.example.bat run.bat   (then edit run.bat: at least PI_WEB_ALLOWED)
run.bat
```
`run.bat` starts `supervise.js`, which runs `server.js` on port 8601 and restarts it if it exits. If `PI_WEB_ALLOWED` is not set the server refuses to start (the reason is in `server.log`). Then publish it to your tailnet, for example `tailscale serve --bg --https=8443 http://127.0.0.1:8601`.

pi-web itself only ever speaks plain http, on 127.0.0.1; `tailscale serve` is what adds https. If you also publish a plain-http entry so a short address works (`--http=80`), set `PI_WEB_HTTPS_ORIGIN=https://<your-host>.<tailnet>.ts.net:8443` (in `run.bat`) and pi-web answers those plain-http visits with a 308 redirect to the https address instead of serving a second copy. It only redirects requests that carry the Tailscale identity header, so the host's own loopback calls are untouched, and a value that is not a plain `https://host[:port]` is ignored.

## Environment variables
| Variable | Required | Meaning |
|---|---|---|
| `PI_WEB_ALLOWED` | **yes** | Tailscale login(s) allowed in, comma separated. No default: unset means the server will not start |
| `PI_WEB_DEVICES` | no | Tailnet device names allowed. Empty = any device signed in as an allowed login |
| `PI_WEB_HOSTS` | no | Host names passkeys may be used on |
| `PI_WEB_TOTP` | no | Authenticator secret file (default `~/.pi-web-totp`) |
| `PI_WEB_PASSKEYS` | no | Passkey store (default `~/.pi-web-passkeys.json`) |
| `PI_WEB_STEP_HOURS` | no | How long an unlock stays valid (default 24) |
| `PI_WEB_DATA` | no | Where pi-web keeps its own state: folder map, per-chat accounts, workflow files, v2 files (default `data/` next to `server.js`). With the default folder, an old `folders.json` next to `server.js` is copied into it once at start (the old file is left in place). **Warning:** setting `PI_WEB_DATA` on an install that already has data makes the folder map, per-chat accounts and the workflow store start empty from the new folder; the old files in `data/` are not migrated, so copy them across first |
| `PI_PROJECTS` | no | Folder listing your projects (default `~/Documents/github`) |
| `PI_LIBRARY` | no | Prompt library folder (default `~/pi-library`) |
| `PI_SSH_DIR` | no | ssh config folder (default `~/.ssh`) |
| `PORT` | no | Listen port (default 8601; `supervise.js` sets 8601) |
| `TAILSCALE_BIN` | no | Path to `tailscale.exe` |
| `PI_WEB_DEPLOY` | no | Set to `1` to enable the deploy action in the UI |
| `PI_TERMINAL_GUARD` | no | `0` turns the terminal usage guard off (see below) |
| `PI_TERMINAL_STOP` | no | Usage percent where the guard steps in (default 93) |

## Tests
```
npm test
```
(runs `node --test --test-timeout=180000 "test/*.test.js"`, so one stuck test fails after 3 minutes instead of hanging; takes about a minute.) CI (`.github/workflows/test.yml`) runs the same on Node 24 with no secrets.

Before publishing anything run `node scripts/prepush-scan.js --history`: it looks for secrets and for the identifiers in your git-ignored `scripts/.pii-denylist.txt`, in the files and in every commit. `node scripts/install-hooks.js` installs a `pre-push` hook that runs it (`--pushed`: the current files plus only the commits being pushed, not the whole history again) and blocks the push if it does not print `clean`.

## Deploy overview
Develop in a clone, deploy to the running copy deliberately with `scripts/deploy.ps1` (PowerShell 5.1). Preview with `powershell -File scripts\deploy.ps1 -WhatIf`, then run it without `-WhatIf`. It refuses on uncommitted changes, failing tests or changed dependencies; backs up the running copy to `%USERPROFILE%\backups\pi-web-<timestamp>`; copies only changed tracked files (never `data`, `run.bat`, logs, docs or tests); runs `node --check` on them; kills only the node on the port so the supervisor restarts it; waits for a new process to answer; and restores the backup if anything fails (exit 2). Terminals stop when pi-web restarts; **Resume** (Fleet, or the banner in the terminal's own view) continues them. Real deployment config (`run.bat`, `start.bat`, `run-hidden.vbs`), `SECURITY.local.md` and `local/hosts.json` stay on the host and are git-ignored.

## What's new page
`#/changelog` (the bolt icon in the sidebar footer) lists every merged PR, newest first. Nothing is hand-maintained: after a healthy restart `scripts/deploy.ps1` runs `scripts/gen-changelog.js` against the clone (which has the git history; the running copy has none) and writes `changelog.json` next to `deployed.json`, and the server serves it at `GET /api/v2/changelog`. Each entry is a first-parent commit; a squash-merge title ending `(#52)` gives the PR number, and a leading `fix`/`test`/`refactor`... sets the label (New, Fixed, Under the hood). A PR whose title reads badly can be given better wording in `web/src/lib/changelog.js`, which also is what the page shows when no `changelog.json` exists yet. Use a clear PR title: it is the changelog line.

## One Chrome per Claude account
The Claude in Chrome extension only works for the claude.ai account it is signed in to, so a personal session has to use the personal Chrome. `browsers.js` keeps that mapping: spare is the normal Chrome, work and personal each have their own Chrome folder (`~/.chrome-profiles/<account>`). `POST /api/terminals/browser` opens (or re-opens at the sign-in page) the Chrome for one account; the console has no button for it yet. The sign-in itself is yours, pi-web never types a password. The extension's store page opens automatically while the extension is missing in a Chrome. Windows host only; `PI_CHROME_BIN` overrides the Chrome path. The same logic for Claude Code sessions is `~/.claude/chrome/chrome-account.ps1` and the `my-browser` skill.

## The v2 console (`web/`)
The console is a Vite app in `web/` that is served at `/` by the same server, behind the same gates (Tailscale identity, then the second factor). `/v2` and `/v2/` redirect to `/`. The previous (classic) console and `/classic` are gone. If a deploy has no `public/v2` build, `/` answers 503 and says to run `npm run web:build`. Its build output goes to `public/v2/`, which is git-ignored: nothing built is committed.
```
npm run web:install     (npm ci inside web/)
npm run web:build       (writes public/v2)
```
`npm test` does not need the build (the `/v2` test writes a stub when there is none). CI builds it before the tests. `scripts/deploy.ps1` builds it in the clone when there is no build yet or a `web/` file is newer (`-ForceBuild` rebuilds regardless), copies only the built `public/v2` to the running copy (never `web/`, so the running copy needs no Vite), and removes files of older builds after a healthy restart. For live editing run `npm --prefix web run dev` (port 5173).

## Security
See [SECURITY.md](SECURITY.md): the gates in front of it, the panic switch (`panic.ps1`, host names for its rotate checklist come from `local/hosts.json`, example in `local/hosts.example.json`), and the known gaps.
