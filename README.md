# pi-web

A small Node web app (no framework) that works as a private remote control for your own machines: chat with the `pi` coding agent, real interactive Claude Code terminals in the browser, workflows, a prompt library and ssh-reachable servers. It can run shell commands and use your logins, so it is security-sensitive.

## Requirements
- Windows host, Node.js 24
- [Tailscale](https://tailscale.com) (pi-web only listens on 127.0.0.1 and is published to your tailnet with `tailscale serve`)
- The `pi` and `claude` command line tools for the features that use them

## Install
```
npm install
copy run.example.bat run.bat   (then edit run.bat: at least PI_WEB_ALLOWED)
run.bat
```
`run.bat` starts `supervise.js`, which runs `server.js` on port 8601 and restarts it if it exits. If `PI_WEB_ALLOWED` is not set the server refuses to start (the reason is in `server.log`). Then publish it to your tailnet, for example `tailscale serve --bg --https=8443 http://127.0.0.1:8601`.

## Environment variables
| Variable | Required | Meaning |
|---|---|---|
| `PI_WEB_ALLOWED` | **yes** | Tailscale login(s) allowed in, comma separated. No default: unset means the server will not start |
| `PI_WEB_DEVICES` | no | Tailnet device names allowed. Empty = any device signed in as an allowed login |
| `PI_WEB_HOSTS` | no | Host names passkeys may be used on |
| `PI_WEB_TOTP` | no | Authenticator secret file (default `~/.pi-web-totp`) |
| `PI_WEB_PASSKEYS` | no | Passkey store (default `~/.pi-web-passkeys.json`) |
| `PI_WEB_STEP_HOURS` | no | How long an unlock stays valid (default 24) |
| `PI_PROJECTS` | no | Folder listing your projects (default `~/Documents/github`) |
| `PI_LIBRARY` | no | Prompt library folder (default `~/pi-library`) |
| `PI_SSH_DIR` | no | ssh config folder (default `~/.ssh`) |
| `PORT` | no | Listen port (default 8601; `supervise.js` sets 8601) |
| `TAILSCALE_BIN` | no | Path to `tailscale.exe` |
| `PI_WEB_DEPLOY` | no | Set to `1` to enable the deploy action in the UI |

## Tests
```
npm test
```
(runs `node --test "test/*.test.js"`; takes about a minute.) CI (`.github/workflows/test.yml`) runs the same on Node 24 with no secrets.

Before publishing anything run `node scripts/prepush-scan.js --history`: it looks for secrets and for the identifiers in your git-ignored `scripts/.pii-denylist.txt`, in the files and in every commit. `node scripts/install-hooks.js` installs a `pre-push` hook that runs it and blocks the push if it does not print `clean`.

## Deploy overview
Develop in a clone, deploy to the running copy deliberately with `scripts/deploy.ps1` (PowerShell 5.1). Preview with `powershell -File scripts\deploy.ps1 -WhatIf`, then run it without `-WhatIf`. It refuses on uncommitted changes, failing tests or changed dependencies; backs up the running copy to `%USERPROFILE%\backups\pi-web-<timestamp>`; copies only changed tracked files (never `data`, `run.bat`, logs, docs or tests); runs `node --check` on them; kills only the node on the port so the supervisor restarts it; waits for a new process to answer; and restores the backup if anything fails (exit 2). Terminals stop when pi-web restarts; Terminals -> Resume continues them. Real deployment config (`run.bat`, `start.bat`, `run-hidden.vbs`), `SECURITY.local.md` and `local/hosts.json` stay on the host and are git-ignored.

## Security
See [SECURITY.md](SECURITY.md): the gates in front of it, the panic switch (`panic.ps1`, host names for its rotate checklist come from `local/hosts.json`, example in `local/hosts.example.json`), and the known gaps.
