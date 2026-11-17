# pi-web security runbook

pi-web can run shell commands, use your Claude and GitHub logins and ssh to your other machines. Treat it as the key to all of them.

The machine-specific inventory (device names, server names, key names, token details) lives in `SECURITY.local.md`. That file is git-ignored and stays on the host. This file is the generic version.

## What stands between the internet and it
1. **Not exposed publicly.** It listens on 127.0.0.1 only (default port 8601). Reachable only through `tailscale serve`, i.e. only from your tailnet.
2. **Tailscale identity.** The request must carry an allowed login (`PI_WEB_ALLOWED`, required: the server refuses to start without it).
3. **Device allowlist** (`PI_WEB_DEVICES`, set in your `run.bat`; see `run.example.bat`): only the listed tailnet device names get in. Another device on your tailnet, even signed in as you, is refused. To add a device: look up its name with `tailscale status`, add it to `run.bat`, then restart.
4. **Second factor**, either or both: an **authenticator-app code**, and/or a **passkey** (password manager, Face ID, Windows Hello, a security key). Asked at `/unlock`, valid 24 h per device, 5 failures = 5 min lockout (shared by both). On when the TOTP file (`PI_WEB_TOTP`, default `~/.pi-web-totp`) exists and/or a passkey is registered (`PI_WEB_PASSKEYS`, default `~/.pi-web-passkeys.json`). Passkeys only work on the https `*.ts.net` address, not plain http.
5. **CSRF guard** on every state-changing endpoint (same-origin + custom header + JSON).
6. **ssh from here** is non-interactive, host keys must already be trusted, only aliases from `~/.ssh/config`, no forwarding.

### Where those layers are decided: `gate.js`
Layers 2 to 5 are decided in one in-process module, `gate.js`; `server.js` only asks it (`checkHttp` for requests, `checkUpgrade` for `/ws` and `/term-ws`). The order, strictest first:
- **The host's own doors** (`/api/new`, `/hook/<name>`): a local Bearer token (`~/.pi-web-token`), and only from the host itself. "From the host itself" is one rule everywhere: the connection comes from `127.0.0.1`, `::ffff:127.0.0.1` or `::1`, **and** none of `x-forwarded-for`, `tailscale-user-login` or `tailscale-ip` is present (even empty), because `tailscale serve` also connects from loopback but always adds those. The token is compared as sha256 hashes with `timingSafeEqual`, so odd or non-ASCII input is refused instead of throwing, and an empty token file means no token works.
- **`/hook/<name>`** also accepts the signed-in console, but only with the identity gate, a valid second factor **and** the CSRF guard (same-origin + `X-Pi-Web` + JSON). An identity alone is not enough. The webhook's own `x-hook-secret` is still checked by the workflow.
- **Everything else:** Tailscale identity and device, then the https redirect, then the second factor (an unlocked cookie), then the route. `/unlock`, `/api/stepup` and the passkey sign-in steps are open before the second factor; `/2fa` and passkey register/remove are not.
- **WebSocket upgrades** ask the same questions in the same order (identity, second factor) and additionally need a same-origin `Origin` header (a missing, empty or `null` Origin is refused). A refused identity is audited the same way as over http.
- **The CSRF guard** treats an `Origin` header that is present but empty as a refusal (it used to count as absent), and an `Origin` can only match a non-empty `Host`.
- **What the audit log records as "blocked":** a refused identity or device (http, `/hook`, websocket); a refused local-token call (`/api/new`, `/hook`); on `/hook` and websockets also a refused second factor, a failed CSRF guard (`/hook`) and a wrong or missing `Origin` or socket path (`/ws`, `/term-ws`). The same caller and reason is written at most once a minute. **Not** audited: a non-POST call to `/api/new` or `/hook`, a malformed request line, and the plain 401 / 303 an ordinary page request gets while locked (those are in `server.log` only, or nowhere).
- **Passkey registration** (`reg-options` and `register`) is refused while the caller is locked out after failed attempts, like sign-in is.

## Commands (run on the host)
| Want | Command |
|---|---|
| Is 2FA on? | `node totp-setup.js status` |
| **Set up / replace 2FA (easiest)** | In pi-web open **Security** in the sidebar and follow "Set up or change your authenticator and passkeys" (or go straight to `/2fa`): scan the QR (or tap "Open in authenticator app" on the phone itself), type the first code. "Reset" there makes a new QR; the old authenticator keeps working until you confirm the new one |
| Same from the server | `node totp-setup.js rotate` (or `create` when off), add the key to your app, type the first code at `/unlock` |
| **Locked out of the unlock page** | over ssh from a trusted machine: `node totp-setup.js disable` AND delete the passkeys file, then set up again |
| Panic: take pi-web off the network now | `powershell -File panic.ps1` (`-DryRun` to preview) |
| Bring it back after panic | `Enable-ScheduledTask pi-web; Start-ScheduledTask pi-web`, then re-add your `tailscale serve` entries (`tailscale serve --bg --https=8443 http://127.0.0.1:8601`, `tailscale serve --bg --http=80 http://127.0.0.1:8601`) |
| Restart pi-web (picks up `run.bat` changes) | stop the scheduled task, kill the `cmd` running `run.bat` and the node on the pi-web port, start the scheduled task |
| What did the server think at start? | last `security:` line in `server.log` |

## The Security screen (v2 console, `v2/security.js`)
Behind the same identity and second-factor gates as everything else. It shows who is unlocked until when, approvals waiting for you, what was decided today, and an **audit log** (`data/audit.jsonl`, append-only, last 2000 lines kept; unlock, lock, lockouts, blocked sign-ins and refused local calls, enrolling or replacing an authenticator, new pending QR codes, passkeys added or removed, "lock everything", Quick change merges/deploys, approvals and rejections, panic). The access gate, the second-factor code and the passkey store report these as typed events (not by parsing log text), and events from before the server starts listening are kept and written once it does. Enrolling an authenticator is logged as a setup step, never as an unlock. **Lock now** clears this browser's unlock cookie. **Cut off access** (the in-app panic switch, needs the words "cut off access" typed) locks every unlocked device (`stepup.revokeAll`, remembered across restarts), stops every chat process, terminal, workflow run, schedule and task, and closes every open connection; pi-web then stays idle until restarted. It does not touch the network: taking pi-web off the tailnet is still `panic.ps1` on the host, and the screen shows the full rotate-your-keys checklist. The audit log is a record, not a tamper-proof one: someone who controls the host can edit the file.

## Terminals (real `claude` sessions in the browser)
The console's **Terminals** (New chat on a Claude account, Fleet, each terminal's chat) start a real interactive Claude Code in a pseudo-terminal on the host (`terminals.js`, `/api/terminals*`, WebSocket `/term-ws`). It is a **shell-equivalent surface**: whoever can type there can make Claude run commands as this user.
- Same gates as everything else: Tailscale identity, device allowlist, second factor (the `/term-ws` upgrade checks identity + step-up + same-origin Origin), CSRF guard on every POST. `test/terminals-http.test.js` covers these.
- A client can only pick a folder pi-web itself listed (a project name, or `~`), never send a path. Accounts are limited to the Claude profiles the host defines (each profile's own login in its `~/.claude*` directory). Models must match a safe pattern.
- **Bypass mode (`bypassPermissions`) is available in interactive terminals**, on every account: every terminal starts with `--allow-dangerously-skip-permissions` (so Shift+Tab can reach it) and the API accepts it as a start mode. **A chat started from the New chat screen starts in it** (the owner's choice, so chats do not stop on prompts; "Plan" still starts in plan mode, and the mode chip in the chat changes it). Other starts (resuming an earlier chat, terminals opened elsewhere) do not start in it unless chosen. That makes a terminal fully shell-equivalent without per-command prompts, so the gates above are the only protection. Modes: default, acceptEdits, plan, auto, dontAsk, bypassPermissions. **Workflow steps still cannot use it** (`workflow/nodes.js` has its own shorter list): in unattended runs a permission prompt stalls the turn (shown as "needs you", then fails on the stall/timeout), it is never auto-approved.
- The environment given to `claude` is cleaned: `ANTHROPIC_*`, `CLAUDE_API_KEY`, `CLAUDE_CODE_*`, `CLAUDECODE` and `CLAUDE_CONFIG_DIR` are removed and `CLAUDE_CONFIG_DIR` is set from the chosen account, so a terminal can never silently bill an API key instead of the subscription.
- Done-detection uses Claude Code hooks (`--settings` overlay -> `terminal-hook.js` -> `data\terminals\<id>.events.jsonl`), not an open HTTP endpoint. The first run in a folder auto-accepts Claude's one-time "do you trust this folder" dialog (only for folders pi-web listed).
- **Signing a Claude account in over the API** (`POST /api/terminals/login` and `/login-code`; the console has no screen for it since the classic console was removed): pi-web drives Claude's own `/login` (subscription option), takes the OAuth link from Claude's output and shows it with a box for the code. The link is only offered when it is `https://` on `claude.com` / `claude.ai` / `anthropic.com` and ends in `/oauth/authorize`; the code is typed into that terminal and is never logged or stored. Success is confirmed by `claude auth status` / the credentials file changing. Login-only terminals are not persisted and close themselves afterwards. Whoever can reach this page can sign an account in, so it relies on the gates above.
- **Opening an account's Chrome** (`POST /api/terminals/browser`, same CSRF and second-factor gates): starts `chrome.exe` on the host with a fixed argument list. Only an account name from the fixed three and a yes/no for "sign-in page" come from the client; the pages it can open are the extension's store page and `https://claude.ai/login`, and nothing a client sends becomes a URL or part of a command line. It never enters credentials.
- Terminals die when pi-web restarts (claude exits with the server, no orphans); they come back as *stopped* and **Resume** (Fleet, or the banner in the terminal's own view) relaunches `claude --resume <session>`. State: `data\terminals\terminals.json`.
- Depends on `@lydell/node-pty` (pinned to an exact beta version; only beta tags exist).
- Panic: `panic.ps1` takes pi-web off the network; killing the node process also kills all terminals.

## Credential inventory (what an attacker gets if the host is compromised)
Keep the real list (which token, which servers, which keys, expiry dates) in `SECURITY.local.md`. By type:

| Credential | Where | If compromised |
|---|---|---|
| GitHub token (`gh`) | `%APPDATA%\GitHub CLI\hosts.yml`, plaintext | Use a fine-grained token limited to the repos you need (contents + pull requests, no workflows or admin). Revoke it in your GitHub token settings |
| Claude logins | the `~/.claude*` profile folders | log out and in again on every machine that shares them |
| ssh keys | `~/.ssh` | remove the matching public key from each server's `authorized_keys` (use one key per server, with a comment naming this host) |
| Provider API keys | user environment variables | regenerate in the provider console |
| `.pi-web-token` | home dir | lets local processes create pi sessions; delete it, pi-web creates a fresh one on next start |
| `.pi-web-totp` | home dir | second-factor secret; `totp-setup.js rotate` |
| `.pi-web-passkeys.json` | home dir | public keys + a cookie-signing secret; no private keys (those stay in your password manager / phone). Remove the passkey on the Security page, or delete the file |

## Known gaps (not fixed yet)
- **Tailscale ACLs** (admin console): by default every device on your tailnet can reach this host's ports. Restrict so only the devices you use can reach it, and turn on 2FA on the identity provider account that signs in to Tailscale.
- **Agents and secrets share one user account.** A prompt-injected agent session runs with the same files as the tokens above. The proper fix is running sessions as a separate low-privilege user or container, with credentials handed in per project. Not done: large change.
- **Broad GitHub tokens.** If an old classic token with wide scopes still exists anywhere, revoke it once nothing needs it.
- **Other services on the host** that run with high privileges (e.g. as SYSTEM) widen the damage of any flaw in them.
- **Same Claude refresh tokens on two machines** can log each other out and double the blast radius. Separate logins per machine limit both; this needs an interactive login (run `claude` with `CLAUDE_CONFIG_DIR` pointing at the profile and `/login`).
- **No alerting.** Failed unlocks and denied devices are only in `server.log` (`step-up:` and `DENIED` lines).
