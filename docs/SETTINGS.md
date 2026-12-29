# Byx settings

A table of every `BYX_*` environment variable the code reads. Set them in your environment before `npm start`; a variable that is set and not empty wins over `data/config.json`. Only `BYX_ALLOWED` is required (the wizard saves it for you). Everything on this page is about a Server (the Byx you install and reach over your tailnet) unless it says otherwise; the engine inside Byx Desktop is set up differently, see [Byx Desktop's engine](#byx-desktops-engine).

## Access and security

| Variable | Meaning | Default |
|---|---|---|
| `BYX_ALLOWED` | Tailscale login(s) allowed in, comma separated. **Required**: the server refuses to start without it | none |
| `BYX_DEVICES` | Tailnet device names allowed in (see `tailscale status`). Empty means any device signed in as an allowed login | any |
| `BYX_HOSTS` | Extra host names passkeys may be used on, besides `*.ts.net` names | none |
| `BYX_HTTPS_ORIGIN` | Your https address, for example `https://box.example.ts.net:8443`. If you also publish a plain-http entry, Byx answers it with a redirect to this address | none |
| `BYX_TOTP` | Authenticator secret file | `~/.byx-totp` |
| `BYX_PASSKEYS` | Passkey store | `~/.byx-passkeys.json` |
| `BYX_STEP_HOURS` | How many hours an unlock stays valid | 24 |
| `BYX_ALLOW_BYPASS` | Set to exactly `1` to let terminals start with `--allow-dangerously-skip-permissions` and offer the bypass mode. Off by default. Byx Desktop has a switch for this instead (see [Byx Desktop's engine](#byx-desktops-engine)) | off |
| `BYX_AUTO_TRUST` | Set to exactly `1` to press Enter on Claude Code's "do you trust this folder" dialog for a folder Byx listed. Off by default | off |
| `BYX_SYNC` | Decides whether this Server accepts records paired Byx Desktops sync to it: `0` or `off` refuses them (`403 sync_disabled`), anything else accepts them. Unset: the console's "Accept synced records" switch (Fleet > Synced from devices, on by default) decides. Records already here stay readable in Fleet | unset (switch on) |
| `BYX_SYNC_RECORD_MB` | Most space one synced record may use (`413 record_full` past it) | 50 |
| `BYX_SYNC_DEVICE_MB` | Most Sync space one paired device may use, pictures included (`507 quota`) | 2048 |
| `BYX_SYNC_TOTAL_MB` | Most Sync space all devices together may use (`507 quota_total`) | 10240 |
| `BYX_SYNC_DISK_FLOOR_MB` | Sync pauses (`507 disk_low`) when the disk has less free than this, or less than `BYX_SYNC_DISK_FLOOR_PCT` | 2048 |
| `BYX_SYNC_DISK_FLOOR_PCT` | Sync pauses (`507 disk_low`) when less than this many percent of the disk is free (whole numbers) | 5 |
| `BYX_BROWSER_ALLOW_LOCALHOST` | Set to exactly `1` to let the live browser open this computer's loopback addresses (other private ranges stay blocked) | off |
| `BYX_PROVIDER_ALLOW_LOCALHOST` | Set to exactly `1` to let a custom provider point at a proxy on this computer (loopback, http) | off |

## Folders and files

| Variable | Meaning | Default |
|---|---|---|
| `BYX_DATA` | Where Byx keeps its own state (config, terminals, settings, push keys, audit log, provider keys). Setting it on an install that already has data starts empty from the new folder; copy the old files first. The unlock cookie is named after this folder, so after a move each browser unlocks once more | `data/` in the Byx folder. On Linux, when that folder does not exist: `$XDG_STATE_HOME/byx` (`~/.local/state/byx`). On macOS: `~/Library/Application Support/byx` |
| `BYX_PROJECTS` | The first project folder: its git repos are offered as projects, and its local folders once added. More folders, and single projects kept elsewhere, are added in Settings › Project folders (kept in `<data>/project-folders.json`); when this variable is set it stays first there and cannot be removed. Each folder is looked into two levels deep (`<folder>/<repo>`, and `<folder>/<group>/<repo>` when the group is not a repo itself), never into `node_modules`, dot folders or the home folder's `Library`, `Music`, `Pictures` and `Movies`. Without this variable, the guess below is the first folder until you change the list | `~/Documents/github`. On Linux: `~/projects`, else `~/src`, else `~/Documents/github`, else the home folder. On macOS: `~/Developer`, else `~/projects`, `~/src`, `~/code`, `~/github`, `~/Documents/github` (protected by macOS, see [macos.md](macos.md#1-where-your-repos-should-live)), else the home folder |
| `BYX_LIBRARY` | Library folder (skills, commands, agents, MCP definitions, plugins), read-only. Library › Credentials keeps this machine's credential list in `<library>/credentials.json` (references only, owner-only; see [Credentials](#credentials)) | `~/byx-library` |
| `BYX_MEMORY` | The memory store: memory notes folder (one folder per project, one `.md` per note, `hubs.json` with host names and aliases). See [memory.md](memory.md) | `~/byx-memory` |
| `BYX_SHARED` | The store: the folder for Settings → Accounts → Share my setup and for Library > My setup (`instructions.md`, `skills/`, `commands/`, `agents/`; a git repository of its own once something is adopted). While it is set, the store is fixed: My setup cannot switch to a shared folder it found. It must not be a login folder, hold one, or be a link into one. See [library.md](library.md#the-store) | `~/.byx/shared`, or the shared folder you chose in My setup |
| `BYX_MCP` | MCP servers file (an `mcpServers` map, same shape as Claude Code's `.mcp.json`). Byx writes it only when you adopt a server in My setup, or undo that. See [mcp.md](mcp.md) | `~/.byx/mcp.json` |
| `BYX_ACCOUNTS` | Your logins, `id:Label:folder,id2:Label2:folder2`. A plain entry is a Claude login (its config folder); `codex=id:Label:folder` and `copilot=id:Label:folder` add a login of that tool. Added together with the accounts you add in Settings → Accounts (those are kept in `data/accounts.json`; on an id clash this variable wins). Without either there are the built-in accounts `default` (Claude, `~/.claude`), `copilot` and `codex`. See [accounts.md](accounts.md) | built-in accounts |
| `BYX_ACCOUNTS_FILE` | A JSON file for the same list | `<data>/accounts.json` |
| `BYX_SESSIONS_DIR` | A folder of earlier chat transcripts (`.jsonl`) to list read-only. Nothing in Byx writes there | `~/.byx/sessions` |
| `BYX_WT_ROOT` | Where git worktrees made for a chat would go (the Worktree option on the new-chat screen is switched off in this release) | `~/byx-worktrees` |
| `BYX_CHANGELOG` | A `changelog.json` for the What's new page (written by `scripts/gen-changelog.js`); without one the page uses its built-in list | none |

My setup (Library) has no variable of its own. Its state is in `<data>/setup/`: `consent.json` (whether you allowed the scan), `adopt.json` (the list of adopts, and the shared folder you chose as the store), `backups/` (the originals an adopt moved out of account folders, kept for Undo), `mcp.json` ("Use only Byx's MCP servers", the project servers you allowed, the adopted servers) and `memory.json` (the memory adopts). See [library.md](library.md#my-setup).

## Credentials

Library › Credentials lists the secrets a chat may use as **references** into a password manager, never values. One entry: a name (a slug, unique on this machine), the manager, the reference, an optional note, where it applies (the Library's usual ticks: everywhere, a project, a chat), and optionally an environment variable name with **Load into the chat's environment** (off by default).

| Manager | Reference | How Byx reads it (only with loading on) | Signed in? |
|---|---|---|---|
| 1Password | `op://vault/item/field` | `op read <ref>` | `op whoami` |
| Dashlane | the item's title, or `dl://<id>/<field>` | `dcli password <title> --output console`, or `dcli read <ref>` | `dcli accounts whoami` |
| Bitwarden | the item's name or id | `bw get password <item>` (needs `BW_SESSION` in Byx's environment) | `bw status` (unlocked) |
| Doppler | `doppler://<project>/<config>/<SECRET>` (one secret, never a whole config) | `doppler secrets get <SECRET> --plain -p <project> -c <config>` | `doppler me` |
| Environment variable | a variable name | its value in Byx's own environment (never one of Byx's own `BYX_*` settings) | n/a |
| Other | a free-text hint | never read | n/a |

- **Where:** `<library>/credentials.json` (`BYX_LIBRARY`, default `~/byx-library`), owner-only. Each machine has its own list; nothing is copied between machines. A Byx Desktop linked to a Server shows that Server's list read only under the Server's group (a Read only device sees the names and managers only); chats on that Server use the Server's list, and the Desktop never sends its own.
- **Signing the managers in:** Byx never stores or asks for a manager's own login. Sign the CLI in on the machine, or on a headless server put its token in Byx's environment yourself (the systemd unit or the launchd plist): `OP_SERVICE_ACCOUNT_TOKEN` (1Password service account), `DOPPLER_TOKEN` (a Doppler service token), `BW_SESSION` (Bitwarden), `DASHLANE_SERVICE_DEVICE_KEYS` (Dashlane). The page shows each manager as signed in, not signed in or not installed (cheap checks, kept 30 s, **Check again**).
- **What a chat gets:** a short note when it starts and whenever the list or the ticks change: the names, references and the one-line read command, and the rule "use values only inside commands (`op run --`, `$(op read …)` piped into the tool); never print a value". Never a value.
- **Load into the chat's environment:** with it on, when a chat the credential applies to starts or resumes, Byx reads the value with the manager's CLI on the machine the chat runs on (no cache, 10 s limit each; Byx waits for it) and puts it only into that chat process's environment as the variable you named. Not into tmux's environment, the launch file, `terminals.json`, a log, Sync or any other machine. A value shorter than 4 characters is refused (too short to hide). The variable may not be one the chat itself relies on (`PATH`, `HOME`, `LD_*`, `NODE_OPTIONS`, `ANTHROPIC_*`, `CLAUDE_*`, `BYX_*` and the like), and two entries may not fill the same variable. If a value cannot be read (not signed in, no such item, the CLI missing), the chat starts anyway with a one-line note naming the credential and why.
- **Masking:** every value Byx loaded is shown as `[credential <name>]` wherever Byx shows or sends text: the chat's items, the Terminal tab's stream, Sync records, the log, push and native notifications. Claude Code's own transcript file on disk may still hold a value Claude printed.

## Crosstalk

Settings → Crosstalk respects the variables Crosstalk itself uses, as Byx's own environment has them: `CLAUDE_CROSSTALK_DIR` (else `CLAUDE_CROSSTALK_HOME` or the home folder, plus `.claude-crosstalk`) for the shared folder, `CLAUDE_CROSSTALK_USAGE_STOP` (it wins over the guard switch, which is then disabled) and `CLAUDE_CROSSTALK_NAME`.

## Programs

| Variable | Meaning | Default |
|---|---|---|
| `BYX_CLAUDE_BIN` | Full path to `claude` if it is not found on its own | found automatically |
| `BYX_COPILOT_BIN` | Full path to the GitHub Copilot CLI | found automatically |
| `BYX_CODEX_BIN` | Full path to the OpenAI Codex CLI | found automatically |
| `BYX_CHROME` | Full path to Chrome or Edge for the Browser tab | found automatically |
| `BYX_CHROME_DIR` | Folder for the live browser's profiles (wiped at every start) | `%LOCALAPPDATA%\byx\chrome-profiles`; on macOS `~/Library/Caches/byx/chrome-profiles` |
| `BYX_SSH_DIR` | ssh config folder | `~/.ssh` |
| `BYX_SSH_BIN` | The `ssh` program | Windows OpenSSH; on macOS `/usr/bin/ssh` |
| `BYX_PUSH_SUBJECT` | The contact address sent with push messages (the VAPID subject) | `mailto:byx@localhost.invalid` |

Two variables that are not `BYX_` ones: `PORT` (listen port, default 8601; on a Server `0` also means 8601) and `TAILSCALE_BIN` (full path to `tailscale`).

## Terminals

| Variable | Meaning | Default |
|---|---|---|
| `BYX_MAX_TERMINALS` | How many terminals may run at once, idle ones included (1 to 64). When all are taken, a new chat closes the terminal that has been idle longest: its conversation is kept and Resume carries it on. A terminal that is busy, waiting on you, starting or has a message queued is never closed; when every one is like that, the new chat is refused with a message saying so. Fleet and the sidebar show `N of 4 running` | 4 |
| `BYX_IDLE_CLOSE_MIN` | Close a terminal that has been idle this many minutes, by the same rules. Not one you had open in the last 5 minutes, and not one whose Claude Code background agents (subagents or a workflow) wrote under the session's `subagents` folder in the last 3 minutes: the 30 minutes count from their last write, and the same holds when a chat is closed to make room for a new one or by the memory watchdog. The idle time also counts from the last write to the chat's own session file: a chat that keeps working after its turn ended (a goal or a loop that carries on by itself) is not idle while the file grows. A write under 3 minutes old, made clearly after the turn ended, holds back idle closing, recycling for a new chat, and the memory watchdog's total-memory stop and critical-pressure close (not its per-chat limit). Each close is a line in the audit log, and the chat says `closed (idle), resume to continue`. `0` turns it off | 30 |
| `BYX_TMUX` | `1`: run terminals in tmux (Linux and macOS, tmux 3.2 or newer), so they keep running when Byx restarts and Byx attaches to them again. `0`: never. Unset: on for the service (`--install-service`: systemd on Linux, launchd on macOS) when tmux is installed, off otherwise. Windows never uses tmux. See [linux.md](linux.md#terminals-survive-a-restart) and [macos.md](macos.md#terminals-survive-a-restart) | on for the service |
| `BYX_TMUX_SOCKET` | The name of Byx's own tmux socket (`tmux -L <name>`). Letters, digits, `.`, `_` and `-` | `byx` |
| `BYX_TMUX_BIN` | Full path to `tmux` if it is not found on its own (on macOS Byx also looks in `/opt/homebrew/bin`, `/usr/local/bin` and `/opt/local/bin`) | found automatically |
| `BYX_CONPTY` | Windows: which ConPTY runs the terminals. `inbox`: the one built into Windows. `dll`: the `conpty.dll` that node-pty ships; it asks the terminal what it is when a terminal starts, and Byx answers so the start is not delayed by about 3 s. `auto`: `inbox` on Windows 11 24H2 (build 26100) or newer, `dll` on older builds (when the DLL cannot start a program, Byx falls back to the built-in one and logs it). The start-up log names the one in use. Ignored on Linux and macOS | `auto` |
| `BYX_TERMINALS_MEMORY_HIGH`, `BYX_TERMINALS_MEMORY_MAX` | Linux: the memory limits of `byx-terminals.slice` (all terminals together), read by `--install-service`: a percentage of the machine's memory or a size such as `6G` | `75%`, `85%` |
| `BYX_TERMINAL_MEMORY_MAX` | Linux: the memory limit of each terminal on the service (its own systemd scope in `byx-terminals.slice`): a percentage of the machine's memory or a size such as `3G`. An agent that goes over it is stopped by the kernel and only its terminal ends | `40%` |
| `BYX_WATCHDOG_RSS_MAX` | The memory watchdog's limit for one terminal (its process group, its tty and its descendants), where no cgroup holds the terminals: a size such as `3G`, a percentage, or `off`. At 80% the chat shows a warning; after two samples in a row over it (15 s apart) the terminal is closed, keeps its conversation and says `closed (memory limit), resume to continue`. It acts after the fact and counts resident memory only; see [macos.md](macos.md#memory-limits). Never active inside `byx-terminals.slice` (the Linux service), where the kernel's limits above apply | macOS: `3G` on the service, off otherwise. Linux: off |
| `BYX_WATCHDOG_TOTAL_RSS_MAX` | The memory watchdog's limit for all terminals together, the same formats: over it on two samples in a row, the largest terminal that may give way is closed | macOS: `85%`. Linux: off |

Not a `BYX_` one: `TMUX_TMPDIR`, the folder tmux keeps its socket in. On macOS Byx sets it to `<data folder>/terminals/tmux` (owner-only) for its own tmux, unless you set it yourself or that path is too long for a socket; elsewhere tmux's own default (`/tmp`) is kept.

## Zoom a chat

Each chat can be made bigger or smaller on its own, from 50% to 200% in 10% steps. The Chat tab and the Terminal tab of a chat have separate levels, and each chat remembers its own.

- **Keys:** with the pointer or focus on the chat (the mouse over it, or the keyboard focus inside it: click in it, or type in its message box), **Ctrl +** (or **Ctrl =**), **Ctrl -** and **Ctrl 0** (back to 100%) zoom the tab that shows. The focus wins: while you type in one chat, the keys zoom that one even if the pointer rests over another. The number pad's + and - work too. On macOS the key is **Cmd**.
- **Mouse wheel:** hold **Ctrl** and turn the wheel over the chat (a trackpad pinch does the same).
- **Buttons:** the **Zoom** button in the chat's header opens **Zoom out**, **Reset to 100%** and **Zoom in**. While the tab is not at 100%, an **N%** chip beside it shows the level; click or tap it to go back to 100%. This is the way to zoom on a phone or tablet.
- **What it covers:** on the Chat tab the transcript and the message box, not the header, banners, tabs, question card or queued follow-ups. On the Terminal tab the text size (13 px at 100%): the terminal gets fewer or more columns and rows, and the program in it redraws to fit. The zoom keys are not sent to the program. **Ctrl Shift -** (Ctrl+_, undo in a shell) is not a zoom key and reaches it.
- **Outside a chat** (the focus and the pointer both off every chat: the sidebar, Settings, the Library) the browser's own page zoom works as usual. In a split view each window zooms on its own, and a chat moved to the other window keeps its level.
- **Where it is kept:** per chat, in this browser only (`localStorage`, key `byx.v2.zoom`), for the 200 most recently zoomed chats; a chat at 100% takes no space. A chat on a Linked Server is kept apart from a local chat with the same number, and a new chat that reuses the number of a removed one starts at 100%. It is not synced to other browsers or devices. With browser storage blocked, zoom still works until the page is reloaded.

## Sound

**Settings › Notifications › Sound** can play a short, soft chime in the open Byx window (Byx Desktop or the web console) when a chat finishes its turn, needs you or fails. It is off until you turn on **Play a sound when a chat finishes**.

- **When it plays:** when a chat you can see in the list goes from working to idle, to "needs you" or to failed. Not when Byx loads or reloads, not for chats that were already stopped, and not for older changes when you turn the switch on. Several chats ending together, or within 1.5 seconds of each other, play one chime.
- **The chat you are looking at:** it stays quiet while its window is in front and has the keyboard focus. Turn on **Also for the chat I'm viewing** (shown while the main switch is on) to hear it too.
- **Play test sound** plays the chime now, and also lets the page start audio (a browser keeps sound silent until the page has had one click). Byx makes no audio until the setting is on or you press the test button, and a chime the browser would keep silent is dropped, not saved up for the next click.
- **Where it is kept:** on this device only, not on the Server and not synced; on another device, turn it on there too. The system volume decides how loud it is. With Byx open in two tabs of one browser, a finished chat chimes once, and not at all while you are looking at that chat in one of them. An old browser may chime once in each tab.
- **Limits:** it plays only while a Byx window is open. A chat that only answers an attachment note (an automatic turn) also chimes when it ends, because the page cannot tell that turn from another. Platform notes are in [platform-differences.md](platform-differences.md#sound).

## Memory

Node runs the engine's TypeScript files (`src/**/*.ts`) by stripping their types itself, and the stripper it loads for that (WebAssembly) costs about 35 MB of idle memory. Pre-stripping them once into a cache avoids it: on Linux with Node 24 idle goes from about 110 MB RSS (55 MB private) to about 74 MB (24 MB private), and to about 70 MB (19 MB private) with the V8 size flags too. `npm run idle-rss` measures it on your machine (Linux and macOS). Byx Desktop uses both; a Server pre-strips by default and takes the size flags when you ask.

| Variable | Meaning | Default |
|---|---|---|
| `BYX_PRESTRIP` | The server starts as `node --require server/ts-hook.js server/server.js`: the .ts files load from the pre-stripped cache. Set to exactly `0` to start it the plain way (`node server/server.js`). `npm start` reads it, and so does `--install-service` (run that again after changing it). At every start the hook checks the cache against the .ts files and rebuilds it (`node server/prestrip.js`, in a separate process) when one changed or a cached copy is missing or was changed; a file the cache still does not match loads the normal way, so the server always runs the code on disk | on |
| `BYX_SIZE_FLAGS` | Set to exactly `1` to start the server with the V8 flags `--optimize-for-size --max-semi-space-size=1` (about 4 MB less, slightly slower garbage collection under load). Read by `npm start` and `--install-service` | off |
| `BYX_TS_CACHE` | The cache folder (an absolute path). It holds code that runs as you, so keep it as protected as the Byx folder itself: on Linux and macOS a folder that is not yours (or root's) or that others may write to is not used | `build/ts` in the Byx folder |

`npm run build:ts` (`node server/prestrip.js`) builds the cache by hand, `node server/prestrip.js --check` says whether it is fresh, and `node server/prestrip.js --args --size` prints the node arguments a launcher should use (Desktop packaging builds the cache before it bundles the engine and starts node with those arguments).

## Spaces

Spaces (the sidebar section) are not an environment variable. They are kept with the sidebar settings of your login, under the key `sidebar.spaces` in `<data>/settings.json`: up to **3000** short entries (one per space, one per space colour and one per placed chat; past the limit the chats placed longest ago go first; the other sidebar lists hold 500, `archived` and `archivedSkills` 3000). They stay on this computer (or this Server): a Linked Server's chat placed in a space is noted here, never sent to that Server. Which spaces are folded open is remembered by the browser.

Pinned chats are kept the same way, under `sidebar.pinned`: up to **500** entries per login on this computer (or this Server), the last pinned first; past the limit the oldest pins drop off. A Linked Server's chat can be pinned here, and nothing is sent to that Server.

## Byx Desktop's engine

Byx Desktop runs the same Byx engine inside its app, on your own computer only, with no Tailscale and no second factor. The app sets these variables itself when it starts the engine; you never set them for a Server. Unset, or `server`, everything on this page works exactly as before.

| Variable | Meaning | Default |
|---|---|---|
| `BYX_PROFILE` | Which Byx this is. Unset, empty or `server`: a Server. `desktop`: Byx Desktop's engine. Any other value refuses to start, so a typo never runs a mix of the two. `npm start` (`server/start.js`) refuses `desktop`: it only sets up a Server | Server |
| `BYX_LAUNCH_SECRET` | Desktop only, **required**. A new random secret from the app at every launch: exactly 64 hex characters (32 random bytes). Anything else refuses to start. The engine reads it once and deletes it from its environment straight away, so nothing it starts can inherit it. Every request from the app carries it in the `X-Byx-Launch` header. Never written to disk or to a log | none |
| `BYX_UI_ORIGIN` | Desktop only. Narrows the allowed app origin to one of `http://tauri.localhost`, `https://tauri.localhost` or `tauri://localhost`. Any other value refuses to start | this platform's app origins: the two `tauri.localhost` ones on Windows, `tauri://localhost` on macOS and Linux |

What else changes on the desktop profile:

- **`BYX_DATA` is required** and must be an absolute path (the app passes its own app-data folder). The engine never uses `data/` in the Byx folder, and never moves an older install's terminals folder.
- **Byx's own files move into that folder**, so nothing of a Server on the same computer is read or shared. Unless you set the variable, `BYX_SESSIONS_DIR` is `<data>/sessions`, `BYX_MCP` is `<data>/mcp.json`, `BYX_SHARED` is `<data>/shared`, `BYX_WT_ROOT` is `<data>/worktrees` and `BYX_CHROME_DIR` is `<data>/chrome-profiles`. It never reads `~/.byx-totp` or `~/.byx-passkeys.json`.
- **Shared with a Server on purpose:** the library (`BYX_LIBRARY`, `~/byx-library`), memory (`BYX_MEMORY`, `~/byx-memory`), the extra logins (`~/.claude-<name>`, `~/.codex-<name>`, `~/.copilot-<name>`; older ones in `~/.byx/accounts`) and `~/.byx/providers`, and the CLIs' own login folders.
- **`PORT`:** unset or `0` means a free port the operating system picks. Once listening, the engine prints one line, `BYX_READY <port>`, on stdout for the app. Anything that is not a port number refuses to start.
- **The Server's tailnet settings refuse to start** if any of them has a value: `BYX_ALLOWED`, `BYX_DEVICES`, `BYX_HTTPS_ORIGIN`, `BYX_HOSTS`, `BYX_STEP_HOURS`.
- **Logs** go to `<data>/logs/engine.log` (five files of 5 MB, owner-only), not to the console. When the app closes the engine's stdin (Quit, or the app going away), the engine stops.
- **Terminals:** tmux is on by default on Linux and macOS when tmux 3.2 or newer is found (`BYX_TMUX=0` turns it off). The socket is `byx-desktop` (`BYX_TMUX_SOCKET` still wins), kept in `<data>/tmux` (when that path is too long for a socket, tmux's own folder under a name made from the data folder), so Byx Desktop and a Server on the same computer never see each other's chats.
- **Bypass perms:** the app does not pass `BYX_ALLOW_BYPASS` on, so it has a switch instead: Settings > Approvals and audit > **Allow Bypass perms**. It is off by default, saved in `<data>/bypass.json`, and every change goes in the audit log. On, chats can run any command or edit any file without asking, so only use it in folders you trust. New chats get it at once; a running chat gets it when it restarts (picking Bypass perms on a chat restarts it). Off, the choice leaves the mode menus at once, a chat already in Bypass perms keeps running, and its next start is without it. If the engine has `BYX_ALLOW_BYPASS=1` anyway (running it by hand), that decides and the switch is locked on. A Server has no switch.
- **No Web Push:** notifications go to the app, which shows them as normal system notifications. `BYX_PUSH_SUBJECT` is not used.

## Internal and test-only

You should not need these. Byx sets some itself, and others exist for the test suite.

| Variable | What it is |
|---|---|
| `BYX_BROWSER_FILE`, `BYX_BROWSER_TERM` | Set by Byx for the Browser tab's MCP server in each terminal when the tmux backend runs it (Linux, macOS). The file (owner-only, in the terminals folder) holds Byx's address and the chat's key; Byx writes a new key into it each time it starts, so a chat tmux kept running follows the restart and the old key stops working. Without tmux (Windows, or tmux off) a chat never outlives Byx, so it gets `BYX_BROWSER_URL` and `BYX_BROWSER_KEY` instead, as do chats started by an older Byx (those show a "Restart this chat to use its browser" notice after an upgrade). Never set them yourself |
| `BYX_PERM_WAIT_MS` | How long the permission hook waits for your answer, in milliseconds (default 300000, between 1000 and 600000) |
| `BYX_PERM_ALIVE_MS` | How fresh the server's heartbeat must be for the permission hook (default 8000). Tests shorten it |
| `BYX_TERMINALS_DIR` | Terminal state folder (default `<data folder>/terminals`; an older install that set `BYX_DATA` keeps `data/terminals` until the new folder exists). Meant for tests |
| `BYX_LOG_LEVEL` | Set to exactly `debug` to also print debug lines in the server log |
| `BYX_SSH_STUB` | Test hook: a script that stands in for ssh |
| `BYX_DENYLIST` | Development: a file of your own identifiers (one regex per line) that `scripts/prepush-scan.js` and `test/no-personal-data.test.js` also look for. Keep it outside the repository |
| `BYX_TEST_RUN_MINUTES`, `BYX_TEST_MEMORY_MAX` | Development: the time limit and the memory cap of a test run (`npm test`, `test:ci`, `test:fast`, `test:slow`, `test:changed`). Defaults and what each does are in [agents/tests.md](agents/tests.md#the-runaway-guard) |
| `BYX_TEST_FAST_LIMIT_MS` | Test hook: replaces the 3 s limit of `npm run test:fast` (9 s on Windows). Only `test/test-tiers.test.js` sets it, and `test:fast` says so when it is set |
| `BYX_WHOIS_STUB`, `BYX_TEST_WHOIS` | Test hooks for the `tailscale whois` check. Only honoured when `NODE_ENV=test` |

## Workflows

Settings > Workflows. Off by default. Turn it on, add a Claude API key (pasted, or a Library > Credentials reference read at each step) and press Test. Test shows that the key is accepted, not that it has credit. A sidebar entry then lists your workflows and runs.

- Steps: **AI step** (account, model, prompt, permissions), **Your approval**, **Check** (a command; it passes when it ends without an error, and the usual ways of starting `claude`, `codex` or `copilot` from it are refused). A Check does not get `GH_TOKEN`, `GITHUB_TOKEN` or `OPENAI_API_KEY`, so `gh` and tools that need those are signed out in it.
- Permissions of an AI step: **Ask me** asks before changes and commands; **Edit files without asking** lets it edit inside the run's folder; **Plan only** takes the write tools and commands away; **Bypass** (only where chats may use it) asks nothing.
- A run that has ended can be deleted. Remove its worktree first.
- Each run has a limit (5 US dollars by default). For a custom provider, type its prices to get a dollar limit; without them the cost shows as unknown and a token limit applies (2,000,000 by default).
- A run works in its own git worktree and branch unless you turn that off. Nothing is merged or pushed.
- On a computer whose managed Claude Code settings (set by an administrator) choose the sign-in, no run or AI step starts.
- The commands a step runs see the variables Byx pins for the sign-in (listed in [SECURITY.md](../.github/SECURITY.md#workflows)) as empty unless the step has a value for them. A project's `.env` loader that keeps existing variables therefore finds `ANTHROPIC_API_KEY` empty inside a step.
- One switch per computer. In Byx Desktop, a Linked Server's own pages are separate.
