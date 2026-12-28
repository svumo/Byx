# Byx security

Byx is a remote shell by design. It starts real Claude Code terminals on your machine, and whoever can type in them can run commands as the Windows user that runs Byx. Treat access to Byx as the key to that user account, and to every login, token and ssh key it can reach.

This file is the threat model, the layers in front of it, the known limits and how to report a problem. The list of hardening fixes made before the 1.0.0 release, each with the test that proves it, is in [docs/SECURITY-FIXES.md](../docs/SECURITY-FIXES.md). Keep your own inventory (device names, server names, key names, expiry dates) in a private note that is not in this repository.

## Supported versions

Only the latest **2.x** release gets security fixes.

## Reporting a vulnerability

Please report privately. Do not open a public issue.

Use GitHub private vulnerability reporting: on the repository **svumo/Byx**, open the **Security** tab, then **Report a vulnerability**. Include what you found, how to reproduce it, and the version. Do not include real tokens, real names or logs with personal data.

This is a spare-time project. Reports are read and answered when possible, but there are no response-time promises.

## Threat model

What Byx is meant to protect against:

- Anyone on the internet. Byx is never exposed publicly.
- Other people or devices on your tailnet that you have not allowed.
- A forged `Tailscale-User-Login` header from a web page or another tailnet device (the identity is checked with `tailscale whois`, see layer 2). A program running on the Byx computer itself is a different case: see "does not protect against".
- A first visitor enrolling their own authenticator before you do (first-run setup works only from the computer that runs Byx).
- A stolen or borrowed unlocked browser that has gone idle (unlocks expire).
- Cross-site requests from a web page in your own browser (CSRF, cross-origin WebSockets).
- An agent or a page driving the live browser into your private network, or the Files tab and custom providers being pointed at your secrets or private addresses.

What it does **not** protect against:

- Another program on the Byx computer, whatever user it runs as, getting past the Tailscale identity and device checks. It can send a copied identity header and the address of one of your devices, and `tailscale whois` truthfully names you. Only the second factor then stands in the way. Byx is meant for a single-user computer: do not run it on a machine shared with other people.
- Someone who controls the host, or who runs code as the same Windows user. They can read the secret files, the server log and the terminals' memory, and they already have your user account. Run Byx as its own Windows user if this matters to you.
- Someone who controls your Tailscale account, or has both an allowed device and your authenticator or passkey.
- A prompt-injected agent. Claude Code runs as your user and can reach the same files as Byx. Review what you let it do, and keep secrets away from projects you do not trust.

## What stands between the internet and it

1. **Not exposed publicly.** Byx listens on 127.0.0.1 only (default port 8601). It is reachable only through `tailscale serve`, so only from your tailnet. Do not publish it with Tailscale Funnel or another reverse proxy: requests that arrive that way are refused.
2. **Tailscale identity, verified.** The request must carry an allowed login (`BYX_ALLOWED`; the server refuses to start without it). The `Tailscale-User-Login` header alone proves nothing, because anything that can reach 127.0.0.1:8601 can type it. It is believed only when the connection is from the local `tailscale serve` proxy (loopback socket, no Funnel header, a valid `X-Forwarded-For`) **and** `tailscale whois` for the connecting address names the same login (`auth.js`, SG-1). This stops a page or another tailnet device. It does not stop a program on this computer, which can write any `X-Forwarded-For` it likes (see "does not protect against"). Set `TAILSCALE_BIN` if `tailscale` is not on the path. Every failure denies.
3. **Device allowlist** (`BYX_DEVICES`). Only the listed tailnet device names get in. Another device on your tailnet, even signed in as you, is refused. Look up a device name with `tailscale status`.
4. **Second factor, mandatory.** An **authenticator-app code** and/or a **passkey** (password manager, phone, Windows Hello, a security key). With no second factor set up Byx is **closed to everyone**, not open (SG-2). The first authenticator is set up only on the computer that runs Byx: at start the console prints `SETUP REQUIRED` with an address `http://127.0.0.1:<port>/setup?token=...`. The token is one-time and random, kept in memory only and new on every start. Open it in that computer's own browser, scan the QR, type the first code. Nothing on the tailnet can start or finish that. After that the second factor is asked at `/unlock` and is valid for 24 hours per device (`BYX_STEP_HOURS`). Five failures lock that person and device for five minutes, and 20 failures in 15 minutes cause a global wait (SG-4); the counters use the verified identity, not headers. An authenticator code works once, also across a restart. A new authenticator QR, adding or removing a passkey, and the panic switch need a fresh code (SG-5), or a passkey you already have. Adding a passkey needs a fresh code too, or a passkey you already have. With passkeys and no authenticator app, a new authenticator QR or another passkey needs a fresh passkey. Passkeys only work on the https `*.ts.net` address (or a host you list in `BYX_HOSTS`), not on plain http.
5. **CSRF guard** on every state-changing endpoint: same origin, a custom header, a JSON body **and** a per-session token (`X-Csrf-Token`, from `GET /api/stepup`; WebSocket messages that change anything carry it too) (SG-3). A page that is merely unlocked cannot write without it.
6. **ssh from Byx** is non-interactive. Host keys must already be trusted, only aliases from your ssh config are used, there is no forwarding, no private-key upload and no background polling (SG-6b, SG-8).

### Where the layers are decided: `gate.js`

Layers 2 to 5 are decided in one in-process module, `gate.js`. `server.js` only asks it: `checkHttp` for requests, `checkUpgrade` for WebSocket upgrades. The order: Tailscale identity and device, then the https redirect, then the second factor (an unlocked cookie), then the route. `/unlock`, `/api/stepup` and the passkey sign-in steps are open before the second factor. The setup page (`/2fa`) and passkey register and remove are not. The one other door is the live browser's agent route (`/api/browser-agent/`): loopback only, with a per-chat key. On a Server there is no local token door, so nothing on this machine can start a chat without a signed-in, unlocked browser. The one exception is Byx Desktop's engine, which is a different install with a door of its own (see [Byx Desktop's engine: the local door](#byx-desktops-engine-the-local-door)); a Server never has it.

- **WebSocket upgrades** ask the same questions in the same order and additionally need a same-origin `Origin` header. A missing, empty or `null` Origin is refused.
- The CSRF guard treats an `Origin` header that is present but empty as a refusal, and an Origin can only match a non-empty Host.
- **Passkey registration** is refused while the caller is locked out after failed attempts, like sign-in is.
- A test lists every route in the source and sends every method to each without the right headers, and the same for every WebSocket upgrade (`test/security-release-gate.test.js`, "Gate").
- Every response carries security headers (CSP without inline script or eval, `X-Frame-Options: DENY`, `nosniff`, `Cache-Control: no-store`, and others). Request bodies and WebSocket payloads have size limits.

## Byx Desktop's engine: the local door

Byx Desktop runs the same engine inside an app on your own computer, started with `BYX_PROFILE=desktop` (see [docs/SETTINGS.md](../docs/SETTINGS.md#byx-desktops-engine)). It is a separate install from any Server, with its own data folder and its own tmux socket. It has no Tailscale door and no second factor, so it has a different gate, in the same `gate.js` (`createGate({ local })`, with the checks in `local-auth.js`). A Server never loads `local-auth.js`.

**Who is trusted.** The person signed in to the computer as the same OS user, as for any desktop app or terminal. There is no Desktop login and no unlock. As on a Server, malware running as the same user or as an administrator is out of scope: it could read the engine's start-up environment (`/proc/<pid>/environ` on Linux, the process block on Windows) and the data folder.

**What every request must show.** The engine listens on 127.0.0.1 only, on a port the operating system picks at every launch. A request gets in only when all of these hold:

- it came over loopback and carries no `Tailscale-*`, `X-Forwarded-*`, `Forwarded` or `X-Real-IP` header (nothing proxies to this engine, so such a header means something is wrong);
- `Host` is exactly `127.0.0.1:<port>`, which stops DNS rebinding (`localhost` is refused too: one spelling only);
- `Origin` is the app's own origin (`http(s)://tauri.localhost` on Windows, `tauri://localhost` on macOS and Linux). A missing, `null` or other Origin is refused. The Origin is not a credential: it stops a web page in your browser before the secret is even looked at;
- the per-launch secret in the `X-Byx-Launch` header, compared in constant time. The app makes a new random one at every launch and passes it in `BYX_LAUNCH_SECRET`; the engine deletes it from its environment on reading, never logs it, never writes it to disk, and never puts it in a URL or a cookie. Children get no `BYX_*` settings, so a terminal never holds it.

**The same bare 403.** Every refusal, whichever check failed, is the same empty 403 with the same headers: no Byx page, no JSON, no reason. A page on this computer probing ports cannot tell that Byx is there. The reason goes to the audit log, never the secret.

**WebSockets use a ticket.** A browser cannot put a header on a WebSocket, so the app first asks `POST /api/local/ws-ticket` (with the secret) for a one-time ticket, and opens the socket with `?ticket=`. A ticket is 128 random bits, works once, lasts 30 seconds, and is spent by the first upgrade that shows it, even one refused for another reason. The upgrade also gets the loopback, Host and Origin checks.

**No step-up.** There is no second factor to ask for: `/setup`, `/unlock`, `/2fa` and `/api/passkey/*` answer 404, and the engine never loads the second-factor code. `GET /api/stepup` answers `enabled: false, unlocked: true, profile: "desktop"` with a per-launch CSRF token, which every write still has to carry (with `X-Byx` and a JSON body), as on a Server.

**Cross-origin on purpose.** The app's bundled console runs on its own origin, so the engine answers CORS for that origin only (a preflight passes the loopback, Host and Origin checks without the secret, and serves nothing). A Server sends CORS headers only to a paired Byx Desktop (its preflight and its token requests, see [Paired devices](#paired-devices)); its console never gets one.

**What else is different.**

- The live browser's agent door (`/api/browser-agent/`) is the same as on a Server: loopback only, its own per-chat key, and never the launch secret.
- No Web Push: notifications go to the app as a message, and the app shows them. `/api/v2/push/*` answers 404.
- The Security page is the audit log only: there is no Lock now (nothing to lock) and no Cut off access (Quit stops everything).
- The engine refuses to start without the secret or its own data folder, or with any of the Server's tailnet settings (`BYX_ALLOWED`, `BYX_DEVICES`, `BYX_HTTPS_ORIGIN`, `BYX_HOSTS`, `BYX_STEP_HOURS`).

Tests: `test/local-auth.test.js` (every refusal, the ticket, CORS, the 404 pages), `test/desktop-startup.test.js` (the secret, the port, stdin, the log) and `test/profiles-matrix.test.js`, which starts a Server and a desktop engine side by side and checks the same requests get each profile's own answers, so desktop behaviour can never leak into a Server.

## Cookies

Unlocking sets a signed cookie that is valid for the configured number of hours. Browsers keep cookies per host name, not per port, so each install gives its cookie its own name (`byx_step_` and a short hash of its data folder's path) and signs that name too: two installs on one host name do not overwrite or accept each other's unlock. It is `HttpOnly`, `SameSite=Strict` and, over https, `Secure`. The signature is tied to the signed-in Tailscale identity, so it is no use to a different identity. **Lock now** on the Security page clears it. "Cut off access" revokes every unlocked device, and the revocation is remembered across restarts.

## Opening Chrome (Byx Desktop)

**Open Chrome** (Settings → Accounts) starts one of your own Google Chrome profiles. The app starts it, asked by the engine over the shell's own socket; an answer from any other socket is ignored. A request names only a profile folder (a strict rule, checked by the engine and again by the app) and a fixed target. The program and the two web addresses are in the app's code, with an argument list and no shell. A Server refuses the route before reading anything of Chrome's. From Chrome's `Local State` only profile folder, name and email are kept in memory; folder and name are saved.

A chat can ask too (`open_my_chrome`, on the live browser's loopback route with the chat's key, which fixes the account). Claude Code gets an explicit ask rule for it, and the engine also requires that Byx's permission hook reported the question, once per question. That question covers this tool only: a chat which may already run commands could start Chrome itself or use its own key.

## Secret files

The authenticator secret, the passkey store and its cookie secret, the push (VAPID) keys and subscriptions, the custom-provider API keys and the audit log are written owner-only (`icacls` on Windows, `chmod 600` elsewhere), and the data folder is locked at start (SG-6). If the permissions cannot be set, the secret is not written. Secrets are never logged, and the audit log redacts anything that looks like a code, token or key (SG-5). Children that Byx starts (claude, copilot, ssh, git, chrome, powershell, tailscale) get a cleaned environment with no `BYX_*` settings or secrets (SG-1).

## Audit log

Security events are written to an append-only log in the data folder (`audit.jsonl`, the last 2000 lines are kept). It records unlocks, locks, lockouts, blocked sign-ins, enrolling or replacing an authenticator, passkeys added or removed, "cut off access", opening and closing the live browser and similar. Blocked requests from the same caller for the same reason are written at most once a minute, and the ones held back are counted in one more line when the minute is over ("refused 1,234 more times since 12:00:00 UTC"). This holds for a Server's gate and for Byx Desktop's local door alike; past 20 callers for one reason in a minute, the rest share one line ("several callers" and the first names seen), so a caller that names itself cannot flood the log either. When the log is cut back to 2000 lines (also while Byx runs), the oldest refused requests go first, so a flood of them cannot push an unlock or a setup change out. Enrolling an authenticator is logged as a setup step, never as an unlock.

Not audited: ordinary requests that are refused while the browser is simply locked (these go to `server.log` at most). The audit log is a record, not a tamper-proof one: someone who controls the host can edit the file.

## The Security page

Open **Security** in the sidebar (behind the same gates). It shows who is unlocked and until when, the audit log, and the controls: **Lock now**, and **Cut off access** (needs the words typed and a fresh authenticator code). Cut off access locks every unlocked device, stops every terminal and closes every open connection; Byx then stays idle until restarted. It does not touch the network. Set up or change your authenticator and passkeys from the same page (or go straight to `/2fa`).

| Want | Command (run on the host) |
|---|---|
| Is the second factor on? | `node server/totp-setup.js status` |
| Set up or replace the authenticator | Use the Security page. Or `node server/totp-setup.js rotate` and add the key to your app (`create` only prepares a secret: finish it on the local setup page) |
| Locked out of the unlock page | Over ssh from a trusted machine: `node server/totp-setup.js disable` **and** delete the passkey store, restart Byx, then use the `SETUP REQUIRED` address it prints. Until then Byx stays closed |
| What did the server think at start? | The last `security:` line in `server.log` |

## Paired devices

A Byx Desktop on one of your own computers can be paired with a Server, so the Desktop can list and use that Server's chats (`devices.js`, `gate.js` `checkDevice`).

- **Pairing.** The Desktop makes an Ed25519 key pair and keeps the private key (its shell holds it in the OS keychain). It asks the Server to pair from a tailnet machine with an allowed login; both sides show a short code (`XXX-XXX`). You approve the request on the Server's own **Security** page with a **fresh** authenticator code or passkey, after checking the codes match. Requests expire after 10 minutes; at most 10 devices. The Server stores only the public key, in `<data>/devices.json` (owner-only); no shared secret.
- **Full control or Read only.** You choose on the approval card. Full control (the default) can send, Stop, Resume, type in the Terminal, upload and start chats. A Read only device sees the chats and their Terminal and changes nothing.
- **Every request.** Tailscale identity (whois) is still checked on every device request. A device then signs a one-time 60-second challenge for a 15-minute access token (`Authorization: Bearer`), which is looked up on every request. A device's key and tokens work only from the tailnet machine it paired from.
- **`BYX_DEVICES`.** When a device list is in use and the Desktop's machine is not on it, that machine reaches **only the paired device's own requests** (its challenge, token and token-bearing calls, and its sockets) while the device stays paired. It never opens the browser console: a browser on that machine is refused at the identity gate as before. This is worked out from the current list each time (the Security page marks such a device), never stored.
- **What a token never opens.** The Security page (and with it pairing, Revoke, Lock and Cut off access), the second-factor pages and passkeys. Those need the Server's own console and a fresh code.
- **Sockets.** A device opens a socket with a one-time 30-second ticket fetched with its token. The socket is closed when that token expires (code 4440, at most 15 minutes), and the Desktop opens a new one with a new token. The same locked and https checks apply as on its HTTP requests.
- **Revoke** (Security page, no fresh code needed: build choice, kept by the owner) is immediate: the next request is refused and the device's open sockets are closed (4401).
- **Every 30 days** a device must give a fresh authenticator code again (re-confirm). **Cut off access** ends every device token and makes every device re-confirm.
- **Locked or broken.** While the Server is locked (no usable second factor), over plain http when it has an https address, or while `devices.json` is unreadable, a device is refused with that reason, never told it was removed (a Desktop deletes its key only on "removed").
- **CORS** answers name only the Tauri app origins, only on device requests, never with credentials. Every pairing, approval, revoke and refusal is in the audit log (refusals at most once a minute per caller and reason).
- The signed proof does not name the Server; the binding to the tailnet machine stands in for it (owner decision).

## Terminals

The console's terminals start a real interactive `claude` (or Copilot CLI) in a pseudo-terminal on the host. This is a **shell-equivalent surface**: whoever can type there can make Claude run commands as this user.

- Same gates as everything else: identity, device, second factor (the terminal WebSocket upgrade checks identity, second factor and a same-origin Origin), and the CSRF token on every write, including every keystroke message.
- A client can only choose a folder that Byx itself listed (a project name, or the home folder). It can never send a path. Models must match a safe pattern. Accounts are limited to the Claude config folders the host lists.
- **Bypass mode is off by default** (SG-11). Only the host can turn it on, with `BYX_ALLOW_BYPASS=1`. Off, `--allow-dangerously-skip-permissions` is not passed, the mode picker has no bypass, and the API refuses it. With it on, a terminal is fully shell-equivalent without per-command prompts, so the gates above are the only protection. Claude's one-time "do you trust this folder" dialog is answered only when you click a button on the chat card ("Trust" or "No, exit"; the card warns first when the folder is your home folder), or by the host's own `BYX_AUTO_TRUST=1`, which is unchanged; the "add a directory" dialog stays Terminal-tab only. The server re-checks the screen before it presses anything, and never presses Enter on a row other than the one you clicked.
- The environment given to `claude` is cleaned of API-key variables, so a terminal cannot quietly use a different credential than the login you signed in with. (A terminal on a custom provider is started on purpose with the endpoint and key you entered for that provider.) Byx never reads, stores or sends your Claude login. Signing in is done by `claude` itself.
- "Finished" detection uses Claude Code hooks that write to a local file in the data folder. It does not use an open HTTP endpoint.
- Terminals end when Byx restarts (no orphans). They come back as *stopped*, and **Resume** relaunches the session.
- The Fleet view also lists Claude sessions running outside Byx and can take them over. Only people who pass the gates can do that.

## Credentials (Library › Credentials)

Library › Credentials (`credentials.js`, [docs/SETTINGS.md](../docs/SETTINGS.md#credentials)) keeps **references** into a password manager (1Password, Dashlane, Bitwarden, Doppler), an environment variable name or a free-text hint. Never a value, and never a manager's own login.

- **Stored:** `~/byx-library/credentials.json` (`BYX_LIBRARY`), written owner-only through `secure-file.js`; references only. Each machine has its own list; a linked Byx Desktop reads a Server's list read only (a Read only device gets names and managers only) and never sends its own. Every add, change and removal is in the audit log.
- **What chats are told:** names, references, the read command and the rule never to print a value. Never a value.
- **Loading a value (off by default, per entry):** at a chat's start and resume only, Byx runs the manager's CLI (`execFileSync`, an argument array, no shell, Byx's own environment minus its `BYX_*` settings, stdin closed, 10 s limit) on the machine the chat runs on. The value goes only into that one process's environment: with node-pty it is merged into the spawn's environment; with tmux it is handed to the pane over a one-time local socket (a random name in the owner-only data folder, a 32-byte token in the owner-only launch file, closed after one hand-over or 30 s), never into the launch file, the tmux command line or tmux's global or session environment. It is not cached, not written to disk, not logged, not synced and not sent to any other machine. The CLI's error text is never kept (it could echo a value), only read for a reason ("not signed in", "not found").
- **Masking:** every value Byx loaded is kept in the server's memory only, to replace it with `[credential <name>]` in every socket message and HTTP answer, the terminal stream (a value cut across two chunks is joined first), the chat's transcript items, the log, Sync (`sync-redact.js`, kind `credential`, on the Desktop and again on the Server) and notifications. A value is masked only as it was read: a program that prints it encoded (base64, split by escape codes) gets past the masking, and a running chat re-attached after a Byx restart is masked again only once it is resumed.
- **Trust model:** the chat itself has the value (that is the point) and can do with it what its tools allow; the note asks it never to print one. Claude Code's own transcript file on disk may still hold a value Claude printed, and the page says so. Processes running as the same OS user (the chat's own tools included) can read the chat's environment (`/proc/<pid>/environ`), Byx's memory and the manager's own session; that is out of scope, as for the rest of Byx (see [Residual risks](#residual-risks-and-known-gaps)). Other users on the machine see neither the value nor its hand-over.

## The live browser (Browser tab)

A real Chrome or Edge that Byx owns, which the agents of a chat drive through the `byx-browser` MCP server while you watch (and can take over) in the Browser tab. It is a second shell-adjacent surface: a prompt-injected agent can open pages in a browser on the host.

- Every navigation, redirect hop and sub-resource is checked after DNS by one list (`netguard.js`): every address must be public. Loopback, private ranges, link-local, tailnet (`100.64.0.0/10`, `*.ts.net`), `*.local`, addresses with a user name or password and every scheme except http(s) are refused, in any spelling. The browser's own debugging port and Byx's port are blocked. The address Chrome really connected to is checked again (DNS rebinding), and a check that throws is a refusal (SG-7). `BYX_BROWSER_ALLOW_LOCALHOST=1` opens loopback only, on purpose, for testing an app on this machine.
- The agent's door is loopback-only and needs a key that belongs to one chat. It stops working when Byx restarts.
- The browser runs signed out and its cookies and storage are wiped at each start. `type` refuses a password field, downloads are refused, pop-ups are closed. Only `snapshot`, `screenshot`, `scroll` and `wait_for` are pre-approved; navigate, click, type, press, back and close ask.
- Page text is untrusted: the MCP server marks it as data. This reduces prompt-injection risk, it does not remove it.

## Files tab, custom providers, XSS

- The Files tab is read-only (only GET is served). A deny-list of secret names and places, checked on the path as asked and as the real path it resolves to, hides things like `.ssh`, `.env*`, key files, browser profiles, `AppData`, `.claude*` and Byx's own data (SG-9).
- Changed in this folder (Files tab) runs git, read-only, in the chat's folder and shows only paths git itself lists there. The same deny-list and protected folders apply to every listed path and to each diff, which is served only for a path the list holds. Paths go to git as literal pathspecs. Git runs with no pager, no external diff, no textconv, no fsmonitor and no optional locks; every filter driver named in the repository's config is turned off for the call (`filter.<name>.clean`, `smudge` and `process` empty), and when that config cannot be read git is not run at all. Submodules are not looked inside (`--ignore-submodules=dirty`), so a submodule's own config never runs a program; a moved submodule commit is still listed. Each git call has a time and size limit, and the answer says when it was cut.
- Server usage (Settings > Server usage) lists processes by pid, program name, user, state, CPU and memory only, what `ps` shows any local user; it never reads a process's command line or environment. Its subscribe message is read-only and its pushes go only to the browsers that asked.
- Custom-provider endpoints go through the same address check as the live browser, with a DNS lookup before any request, https only and no redirects. Keys are stored owner-only and are never shown again (SG-10). `BYX_PROVIDER_ALLOW_LOCALHOST=1` allows a proxy on this machine.
- Untrusted text is only ever added to the page as text. One audited markup parser remains, and a test fails if any file adds another unsafe sink.

## If you suspect compromise

Do these in this order. Speed matters more than tidiness.

1. **Cut off the network.** On the host run `tailscale serve reset` (removes every published entry), or turn off the specific entry, for example `tailscale serve --https=8443 off`. If you are not sure, disconnect the host from Tailscale (`tailscale down`) or from the network.
2. **Lock everything.** If you can still reach the Security page, use Cut off access. Otherwise stop Byx: end the node process (and the console window running it). That also ends every terminal.
3. **Rotate what the host could reach.** See the table below.
4. **Look at the audit log** and `server.log` for what happened and when. Keep copies.
5. **Rebuild trust before restarting.** Replace the authenticator, remove and re-add passkeys, review the device allowlist, then bring Byx back.

## What an attacker gets if the host is compromised

| Credential | Where | What to do |
|---|---|---|
| GitHub token (`gh`) | `%APPDATA%\GitHub CLI\hosts.yml` | Use a fine-grained token limited to the repos you need. Revoke it in your GitHub token settings |
| Claude login | The `.claude` folders in your home folder | Sign out and in again with `claude` on every machine that shares it |
| ssh keys | `~/.ssh` | Remove the matching public key from each server's `authorized_keys`. Use one key per server |
| Provider API keys | User environment variables, and the custom-provider store in the data folder | Regenerate them in the provider console |
| Authenticator secret | Home folder (`BYX_TOTP`) | Second-factor secret. Rotate it |
| Passkey store | Home folder (`BYX_PASSKEYS`) | Public keys and a cookie-signing secret. No private keys are here (those stay in your password manager or phone). Remove the passkey on the Security page, or delete the file |

## Residual risks and known gaps

These are not fixed, on purpose or because they cannot be, and are repeated here so nobody is surprised. The per-fix limits are in [docs/SECURITY-FIXES.md](../docs/SECURITY-FIXES.md).

- **Same Windows user.** A process running as the same user can read Byx's secret files, the server log and a terminal's data, and can talk to 127.0.0.1:8601 with a header copied from a real tailnet peer (it needs that peer's address and login). That is the boundary of "same OS user". Run Byx as its own user if that matters.
- **The setup token is in the console.** If you redirect the console to a log, a same-user process could read the token and enrol first, but only before you do and only from the host itself.
- **Removing a passkey asks for nothing.** An unlocked session can remove one with no fresh code or passkey (adding one does need it). The console cannot be set up with a passkey alone. A passkey-only user cannot use the panic button (it asks for an authenticator code).
- **XSS defence is the CSP.** A hostile script inside the console page could read the CSRF token. The CSP (no inline script, no eval, same-origin only) is the defence. Inline *styles* are still allowed.
- **Agents and secrets share one user account.** A prompt-injected agent session runs with the same files as the secrets above. The proper fix is running sessions as a separate low-privilege user or in a container. Byx does not do this.
- **DNS rebinding window.** For the live browser and custom providers, a name that changes its answer after the check is caught after the fact (the connection is dropped and reported), not before. Claude Code itself connects to a custom provider's endpoint later, so Byx cannot see a change there.
- **Tailscale ACLs.** By default every device on your tailnet can reach this host's ports. Restrict them so only the devices you use can, and turn on two-factor sign-in on the identity provider account you use for Tailscale.
- **Broad tokens.** An old GitHub token with wide scopes is a risk. Revoke it once nothing needs it.
- **Other high-privilege services on the host** widen the damage of any flaw in them.
- **The same Claude login on two machines** can log each other out and double the blast radius. Use separate logins per machine where you can.
- **No alerting.** Failed unlocks and denied devices are written to the log only. Nothing tells you when they happen.
- **Byx Desktop can reach any tailnet address.** The Desktop app's content rules (`desktop/src-tauri/tauri.conf.json`, `policy.rs`) and its address check (`server_origin()` in `desktop/src-tauri/src/device.rs`) allow any https `*.ts.net` address, not only the Servers you linked.
- **Lockouts are kept in memory.** The wait after too many wrong unlock attempts is held by the running server only, so restarting Byx clears it.

## Workflows

Workflows (off by default) run `claude -p` on an API key you add. Keys are kept owner-only in `<data>/flow-keys.json` or as a Library > Credentials reference, never returned to the page, refused by the Files tab and masked in step output. Masking is best effort: it covers the key as it is, base64 (also inside base64 of a longer text) and URL-encoded, not a key split, reversed or encoded another way. The key is not in the environment or the arguments of a step or of the commands it runs: Claude Code asks Byx for it through an `apiKeyHelper`, over a local pipe or socket, and Byx answers once per step. That lowers the risk and does not remove it. It is not a sandbox: a program running as your user can still read what you can read (Claude Code's memory, or the step's one-time secret file if it gets there before Claude Code does). A Check runs the command you typed with no key and with empty AI-tool folders, but a script in it runs as you and Byx cannot police what it does. An AI step can change the files a later Check runs. A Read only device can watch a run and do nothing else. A run's steps and output are kept in `<data>/flows`, owner-only.

Claude Code always reads the computer's **managed settings** (set by its administrator), and no flag turns that off. They could add a plan token to a step's requests or send the key elsewhere. So before a run and before every AI step, Byx reads them (`managed-settings.json`, `managed-settings.d/*.json`, the Windows policy value, the macOS managed preferences) and refuses to start if they set `apiKeyHelper`, `policyHelper`, `enforceAnthropicSignIn`, `allowedProviders`, `inferenceIdpOidc`, `customHeadersHelper`, a forced login, or a sign-in, key, address, header or provider variable in `env`, or if they cannot be read. Settings an organisation serves from Anthropic are not read by Byx; according to Anthropic's docs (looked up 2026-12-23) Claude Code does not fetch them for a key that comes from an `apiKeyHelper`. Not checked: the Windows policy as seen from inside WSL, and a proxy set in managed settings.

A program that a Check left running could write variables into Claude Code's own `.claude.json` while a step starts. Byx therefore passes the ones that matter itself, each with the step's own value or empty, and those win: the address (`ANTHROPIC_BASE_URL`), `ANTHROPIC_AUTH_TOKEN`, `ANTHROPIC_API_KEY`, `ANTHROPIC_CUSTOM_HEADERS`, `CLAUDE_CODE_USE_BEDROCK`, `CLAUDE_CODE_USE_VERTEX`, `CLAUDE_CODE_USE_FOUNDRY`, `CLAUDE_CODE_USE_MANTLE`, `CLAUDE_CODE_USE_ANTHROPIC_AWS`, `CLAUDE_CODE_USE_ANTHROPIC_GOOGLE_CLOUD`, `CLAUDE_CODE_OAUTH_TOKEN`, `ANTHROPIC_AWS_API_KEY`, `HTTPS_PROXY`, `HTTP_PROXY` and `ALL_PROXY` (both spellings), `NODE_EXTRA_CA_CERTS` and `NODE_TLS_REJECT_UNAUTHORIZED`. This is a list of names: a variable that is not on it, such as one a later Claude Code adds, is not covered.
