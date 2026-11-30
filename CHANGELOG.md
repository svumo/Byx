# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Fixed
- **A fresh computer, three rough edges (found on a new macOS VM).** Settings › Accounts no longer offers **Sign in** for GitHub Copilot or OpenAI Codex when its CLI is not installed (it could only fail with "copilot executable not found"): the tool shows as **Not installed** with its official install command (with **Copy**) and **Check again**, which looks again without a restart; an account you added for it stays, without Sign in until the tool is there. New chat (and the split window's quick new chat) no longer offers a Copilot or Codex account whose CLI is missing (`installed: false` in `/api/v2/accounts`). Byx Desktop's **System notifications** is now a real on/off switch, kept in settings (`notify.system`): off, the app shows no notifications at all; the choices of what notifies show while it is on. A note under it says the system has its own say and where to allow Byx, with **Open notification settings** on macOS and Windows (a new shell command, `open_notify_settings`, that opens a fixed page per OS). The **Memory** page on a computer with no memory store says what Memory is and offers **Create the memory store**, which makes the folder (`~/byx-memory`, or `BYX_MEMORY`) with a git repo in it (`POST /api/v2/claude-memory/create`), instead of "the memory store was not found on this host".

### Added
- **Project folders**: Byx no longer looks for projects in one folder only. Settings › Project folders lists the folders it looks in (starting with the old one: `BYX_PROJECTS`, which stays first and locked, or the per-OS guess) with **Remove**, and **Add folder** takes a typed path that the server checks (it must exist, be a folder, and not be the disk's root or `~/Library`). Every folder is scanned and merged: a repo reached twice is listed once, and two repos with the same name are told apart by their parent folder (`app (acme)`); the first keeps its plain name. Folders are looked into two levels deep, so `~/code/<client>/<repo>` is found, never `node_modules`, dot folders or `~/Library`, `~/Music`, `~/Pictures`, `~/Movies`. New chat's folder list takes a repo's full path too (**Add as a project**): a git repo outside every folder is remembered as an extra project, listed in the same Settings section with **Remove**. Kept in `<data>/project-folders.json` (`GET`/`POST /api/projects/folders`). Byx Desktop's shell has no native folder dialog yet, so a folder is typed there too.

- **Mode and model while Claude works.** The chips no longer refuse a busy chat. A mode goes in live with Shift+Tab while Claude works (no restart, the turn carries on); picking Bypass while a permission request waits allows that request first. A model, and anything that cannot go in live, is applied as soon as the turn ends.

- **A Linked Server's own features in Byx Desktop**: a Server that offers features beyond Byx's own gets a switch in Settings › Servers, **Show this Server's extra features** (one per Server, off by default). With it on, the pages that Server lists show in the sidebar's destinations under the Server's name (with its own badge), and each opens as that Server's own page inside the app, in a frame on the Server's address that gets only that Server's access token; a chat on that Server shows the actions it offers. The Server checks the device and its scope (Full control or Read only) on every request. With the switch off, or for a Server that offers none, nothing of them shows and nothing is asked. The window's CSP allows frames from `https://*.ts.net` only.

- **Sign-in chats no longer ask to sign in again on a good login**: a sign-in chat that ended under an older build is turned into a chat on its account when Byx starts (with "You're set up", Start chat and Hide; nothing is started by itself), Resume on an ended sign-in chat does the same and starts it, and a login list that cannot be read is checked again instead of asking for a sign-in. "This account is not signed in" is no longer shown on a chat whose account folder holds a login, and a finished turn clears it.

- **Signed in, then straight to work**: when a sign-in from Settings › Accounts finishes on a new login, the same chat goes on as a normal chat on that account (named after the profile) instead of ending on "[terminal ended]". A short banner says "You're set up: <profile> is signed in as <email>" with **Hide** (kept for that chat after a reload) and a quiet "Wrong account? Sign in again". The same login as another profile, or a sign-in that did not finish, keeps its warning with **Sign in again** and starts nothing.

- **Several logins of one tool, found and kept apart** ([docs/accounts.md](docs/accounts.md)): Settings › Accounts (and Byx Desktop's first run, next to its Accounts row) lists the login folders already on the computer under **Found on this computer** (`~/.claude-<name>`, `~/.codex-<name>`, `~/.copilot-<name>`, on Windows under `%USERPROFILE%`), each with the email it is signed in to; **Add** makes one an account as it is, named after what follows the dash, and nothing inside it is touched. A new account gets a new folder named after its profile (`~/.claude-work`) instead of one under `~/.byx/accounts`. **Sign in** now opens a terminal already running the tool's own sign-in in that account's folder (`claude auth login`, `codex login`, `copilot login`; Codex and Copilot use their device code on a Server) instead of a blank chat, under a banner that says which profile to sign in as. When it ends, the banner says which login the folder now holds and warns, with **Sign in again**, when it is the same login as another profile; Settings › Accounts shows each account's email and marks two that share a login, and New chat's account menu shows the email beside each account. Only the email (Claude, from `oauthAccount` in `.claude.json`) or GitHub user name (Copilot's `config.json`) is read, on the machine Byx runs on; no token is read, and Codex's `auth.json` is never opened. Protocol level 3 (`v2_term_create` takes `signIn`).

- **Split view layout is yours**: no more Auto grid / Side by side / Stacked. Drag a chat tab, a window's grip or a chat from the sidebar onto any of the four sides of a window (the side lights up) to put it beside, above or below it, or onto another window's tab row to move or merge it there; drag a tab onto another tab to reorder it. Drag the line between two windows to size them. The layout is kept with the split (`tree` in the saved state). The bar is one slim line: *Split view · 2 of 4 windows* and **Exit split** (each window's **+** adds a chat, so there is no Add chat button and no New chat button in the window; **+** sits right after the last tab).
- **Quick new chat**: the window's **+** list has **New chat** at the top. It turns the list into a small window with the first message, Agent or Plan, the model and the project folder; Enter starts the chat as a tab of that window.
- **Project tab groups**: two or more neighbouring tabs of one project get a card in the project's colour in front of them, and a line in it. Click the card to fold the group (the open tab stays), again to unfold.
- Menus no longer show scrollbars (they still scroll), long labels end in "…", and the permission mode reads **Bypass perms**. Every split window's header is the same height whether its chat is running or not. The sidebar's **Live only** pill and the **+** beside Projects are smaller.
- **Server folders**: **+ Add** in Servers offers *Add server* or *New folder*. Drag servers to reorder them, onto a folder to file them (or open a server's details and choose **Move to folder**, or right-click it, for a touch screen), or onto *This computer* to put them first; folders drag too, and × removes one (its servers go back to the top). Saved with the sidebar layout (`serverOrder`, `serverFolders`, `serverIn`).
- **Section grips**: every sidebar section has a grip under it, like the destinations: drag up to tuck it (the first row stays), down to stretch it; the section scrolls inside. Kept in this browser.
- **Project colours**: right-click a project in the sidebar to pick its colour (`projectColors` in the sidebar layout). It is used wherever the project shows (sidebar, chat header, chips, Fleet, the new-chat screen), and a running chat's dot is now its project's colour inside a flashing green ring. Every chat in a coloured project carries the colour, in the sidebar and the split-view tabs: an idle chat's dot is filled with it, an ended chat's is only its outline (needs you and failed keep their amber and red). **Custom colour…** opens the colour picker for any colour, and custom colours in use are offered again in the menu. Hovering a chat's or project's dot names the project.
- The sidebar's top row has the Byx name opposite the mark. Its hide button shows only on pages with no chat header of their own (Fleet, Library, Settings, New chat), where the header's toggle is missing; Ctrl+\ and dragging the edge shut still hide it everywhere. New session reacts to hover and press. The split-view tab rows are restyled (the open tab joins the row below it).
- A question that wraps onto more lines is read whole, without the quote bar down its left, so the needs-you card shows the full question; the card is tighter and joined to the composer as one framed piece (amber while it waits, green while typing).
- **Byx on a Mac** ([docs/macos.md](docs/macos.md)), macOS 15: `node start.js --install-service` writes a launchd user agent (`~/Library/LaunchAgents/com.byx.server.plist`, owner-only) and an owner-only log folder `~/Library/Logs/byx`, and prints the `launchctl bootstrap` steps; Byx never runs `launchctl bootstrap` or sudo. `--uninstall-service` unloads it (`launchctl bootout`) and keeps the data. The agent runs in your GUI login session, because Claude Code and Copilot keep their logins in the login Keychain, which Byx never opens. Byx rotates the log past 20 MB. Data lives in `~/Library/Application Support/byx`, and the projects folder is looked for in `~/Developer` first, away from the folders macOS's privacy rules protect. With tmux from Homebrew or MacPorts, terminals survive a restart (socket folder `<data>/terminals/tmux`); without it they run directly and Byx ends their whole process group when it stops. Sessions started outside Byx are matched by their start time, so a reused pid is not taken for a live session. `--doctor` on macOS checks the agent, the GUI session, tmux, open files, the data folder's ACLs, the log, the privacy-protected folders, node-pty's quarantine flag, Rosetta and sleep. A memory watchdog closes a terminal over `BYX_WATCHDOG_RSS_MAX` (3G on the service) or the largest idle one when all together pass `BYX_WATCHDOG_TOTAL_RSS_MAX` (85%), after the fact, since macOS has no cgroups. It never runs inside the Linux service's systemd slice, where each agent's scope (`BYX_TERMINAL_MEMORY_MAX`) and the slice are the limits. Tested on an Intel macOS 15 VM; not yet on a real Apple Silicon Mac.
- **Linux server profile** ([docs/linux.md](docs/linux.md)): `node start.js --install-service` writes a systemd user unit and an owner-only `~/.config/byx/env`, and prints the steps to start it (`systemctl --user`, `loginctl enable-linger`, `tailscale set --operator`, `tailscale serve`); Byx never runs sudo. `--uninstall-service` removes it and keeps the data. Under systemd the log goes to the journal. The unit allows 65536 open files and sets `TERM=xterm-256color`, `COLORTERM=truecolor` and `LANG=C.UTF-8` for the terminals.
- `node start.js --enrol`: set up the authenticator from a terminal on the machine (a QR code drawn in the terminal, then the first code), for a machine with no browser. `--enrol --reset` replaces one with the typed words and a fresh code from the current authenticator.
- `npm run doctor` on Linux also checks `tailscale whois` as your user, `claude`/`copilot`/`codex` on the service's PATH, the data folder's permissions, the acl tools, lingering, the unit, the inotify limits and cgroup delegation (cpu, memory, pids). It changes nothing.
- **Terminals survive a restart on Linux** ([docs/linux.md](docs/linux.md#terminals-survive-a-restart)): on the systemd service each terminal runs in a tmux session of Byx's own (`tmux -L byx`, its own config) when tmux 3.2 or newer is installed, so restarting or updating Byx leaves the chats running and the next start attaches to them again, with the screen as it was. The tmux server runs in `byx-terminals.slice` (written by `--install-service`, with `MemoryHigh` and `MemoryMax`), outside `byx.service`. A session no chat owns is listed in Fleet with Stop; Stop and Stop all end the whole session. `BYX_TMUX=0` / `1` turns it off or on; Windows runs terminals directly as before. `--doctor` checks the tmux version.
- **At most 4 terminals run at once** (`BYX_MAX_TERMINALS`). A new chat when all are taken closes the one idle longest, which keeps its conversation and says `closed (idle), resume to continue`; one that is busy, waiting on you, starting or has a message queued is never closed, and when every one is like that the new chat is refused with a message saying so. Fleet and the sidebar show `N of 4 running`.
- **Idle terminals close after 30 minutes** (`BYX_IDLE_CLOSE_MIN`, `0` = never), by the same rules, unless you had the chat open in the last 5 minutes. A chat whose Claude Code background agents (subagents or a workflow) wrote under the session's `subagents` folder in the last 3 minutes is never closed, and the 30 minutes count from their last write; this also holds when a chat is closed to make room for a new one or by the memory watchdog. Each close is a line in the audit log.
- **Server usage** on Linux (Settings > Server usage, [docs/linux.md](docs/linux.md#server-usage)): CPU, load, memory and swap, pressure, disks, network, the top processes (program name and user only, never the command line), Byx's terminals and `byx-terminals.slice`. Live every 5 s while the page is open, and a one-hour history from a cheap read once a minute, kept in memory only. `--doctor` on Linux also says whether pressure stall information is on.
- For contributors: `scripts/mac-test.sh <ssh host>` (or `BYX_MAC_HOST`) runs the test suite on a Mac over ssh. It bundles the committed `HEAD`, runs `npm ci`, `npm run typecheck` and the tests in `~/byx-test` under a login `zsh`, and brings the junit results back to `local/`. Byx itself does not run on macOS yet.

### Changed

- **A new look for the whole console.** Every screen is redrawn to one design: new colour tokens with a green accent and a light theme beside the dark one (six accent presets or your own colour in Settings › General), 8 px buttons, 12 px cards and 14 px sheets, and one set of pills, tags, cards, banners, sheets, menus, dialogs and toasts shared by every screen.
  - **Sidebar**: Fleet, Library and Memory on top, then Machines, Chats (the newest 8) and Projects (3 chats each), every section folding; search with Ctrl/⌘K. Below 900 px it is a drawer.
  - **A chat**: one header with the project, account, model, mode, status, Stop (or Esc), Split and Details, and a Chat | Terminal switch. Questions and permission prompts are cards joined to the composer, and each reason a chat stopped has its own banner. The composer's @, / and Attach buttons open grouped menus and an Attach sheet. `/btw <question>` asks Claude Code a side question while its turn runs: Byx types it into the chat's own terminal and shows Claude Code's answer.
  - **Details** has five tabs (Context, Files, Browser, Terminals, Process) and is a drawer below 1100 px.
  - **New chat** lists chats to pick up and the CLIs on this Server; the folder and project pickers are new. The split view's **+** opens a short list of chats or a quick new chat.
  - **On a phone** the Chat | Terminal switch and the 12 terminal keys are 44 px, and a small composer types into the terminal.
  - **Fleet**, **Library** and **Memory** are rewritten: counts on top, agents by state, project or account, two-step Stop all and Kill; Library tabs with counts and a tick tree for where an item applies; Memory in columns with a history and a save-conflict message.
  - **Settings** is one page with sections: This app (General, Accounts, Shared setup, Other providers, Notifications), Connections (Servers or Server usage), Safety (Sign-in and security, Approvals and audit, with the panic switch) and About (Updates). The Security page and the Server usage page moved here; `#/security` opens Approvals and audit.
  - The Earlier chat page, What's new (the bolt in the sidebar footer), the synced chat page and the sign-in pages (unlock, second factor, authenticator setup) match the console. Every list has an empty state, and a lost connection shows "Not connected to the server. Try again in a moment." over every screen.
- On Linux, a new install keeps its data in `$XDG_STATE_HOME/byx` (`~/.local/state/byx`) instead of `data/` in the repo. An install that already has `data/`, or sets `BYX_DATA`, keeps it.
- The terminals folder follows `BYX_DATA` (it stayed in the repo before). An older install with chats in `data/terminals` keeps using it until the new folder exists.
- The default projects folder on Linux is `~/projects`, else `~/src`, else `~/Documents/github`, else your home folder.
- The WebSocket messages are typed in one place (`src/protocol.ts`) and the server checks each one's type and basic shape before it acts on it. A known message with a field of the wrong kind now gets a `bad_request` error (`v2_term_error`, or `v2_web_error` for the Browser tab); a message that is not a JSON object is dropped. Which messages need the CSRF token is unchanged.
- The account table is one read-only snapshot (`src/accounts/store.ts`) that a change in Settings replaces whole, after checking it; a bad table is refused and the old one stays. The server no longer keeps copies of the account lists that it patched in place. What is listed, what a chat may start on and `data/accounts.json` are unchanged.
- **Many terminals cost less.** The events files, transcripts and permission folders are read when the OS reports a change (inotify on Linux) instead of on every tick, with a full read every 2 s as the fallback; the screen is parsed again only when it changed; a terminal's output buffer is trimmed in steps instead of on every chunk; the per-terminal work runs on one timer, spread over its period; a frame sent to several browsers is serialised once; the permission heartbeat and `terminals.json` are written asynchronously. With 30 busy terminals and 3 browsers on a 2 vCPU Linux box, Byx's event-loop p99 went from 12 to 2.5 ms and its CPU from 14 % to 9 % of a core. `scripts/load-test.js` measures it, and [docs/linux.md](docs/linux.md#sizing) has the sizing that follows from it.
- The terminal core is split into modules under `src/terminals/` (the records and `terminals.json`, the process, the status machine, one adapter per CLI, the sessions outside Byx, the bridge's parts), and the Claude Code, Copilot and Codex transcript readers share one engine. `terminals.js` and `v2/terminal-bridge.js` keep their API. Nothing a person sees changes.
- Memory names the hubs of a Linux machine plainly: `-home-<you>` and `/root` are your home folder, a hub under `~/projects`, `~/src`, `~/github` or `~/Documents/github` is the project's name, and `/tmp` is a scratch workspace. The Windows names are unchanged.
- The sidebar's This computer row shows only `N of 4 running` when the server sends its cap (the second count said the same), so its name fits. On a phone the destinations handle and the Thinking and Conversation compacted lines of a chat are 44px tap targets.
- The console's chat view and sidebar are split into smaller modules, and its message bus is typed from `src/protocol.ts`. Nothing a person sees changes.

### Fixed

- In a chat's **Terminal** tab, Shift+Enter and Ctrl+Enter start a new line in Claude Code instead of sending the message. The terminal sends them as ESC CR, the same bytes as Alt+Enter (the other CLIs get the same as their Alt+Enter), where before it sent a plain Enter. Enter on its own still sends and still answers Claude Code's choice lists (Shift+Enter there now does nothing), and the chat's own message box is unchanged (Shift+Enter there was already a new line). In a plain shell in the Terminal tab, Enter is now the only key that runs a command: Shift+Enter and Ctrl+Enter no longer do.
- Memory lists the hubs of a Linux machine. Their folder names start with `-` (`-home-<you>-projects-<repo>`), which the hub check refused, so they never showed. A hub name still cannot hold a separator, `:` or `..`, and git is always given it as a path, never as an option.
- On Windows, a chat whose program ended on its own no longer leaves about 16 MB, some 15 handles and a thread behind in Byx: the terminal's pseudo-terminal is now let go when the program exits, as Stop already did (node-pty issue #965). Linux and macOS are unchanged.
- In Fleet, a Stop (on a card, a row or an orphan session), Remove or Take over pressed once stays armed for its 4 seconds when the page redraws, so the second press confirms instead of starting over.
- The live-browser tests no longer use the real Chrome profile folders (`~/.byx/chrome-profiles`, `%LOCALAPPDATA%\byx\chrome-profiles`); they and the servers the tests start use a fixed folder under the temp folder, and a test fails if one does not.
- A git worktree folder in the projects folder (its `.git` is a file) is a project, so a chat can start in it; before, Byx skipped it and refused the folder. Worktrees elsewhere, and the ones Byx makes for chats (`BYX_WT_ROOT`), are not listed.
- A new chat's first message is no longer dropped after 90 s when Claude Code stops at its own first-run questions (the theme, the folder trust, a question after the session started). The chat shows "needs you", the message waits, and it is typed once the question has been answered in the Terminal tab. Byx never answers these for you.
- A message sent to a busy chat no longer sits unsent in Claude Code's input box when its Enter was swallowed: after Enter, Byx looks at the input box and, if the message is still there and nothing else is asked on the screen, presses Enter once more. A paste is also sent once it has settled on screen, instead of waiting out the whole paste wait while a busy chat's spinner keeps drawing.

## [1.3.0] - 2026-11-23

### Added

- **Settings → Accounts**: add, rename and remove logins of Claude Code, GitHub Copilot and OpenAI Codex without editing environment variables. Pick the tool, name the account, and Byx makes its login folder and lists it in New chat at once (no restart). **Sign in** opens a chat on that account at its Terminal tab; while a tool is on its own sign-in screen the chat says "This account is not signed in". Several accounts of one tool are supported. Removing an account leaves its folder and login alone.
- `GET/POST /api/v2/logins`, behind the same login and second factor as the rest. Accounts added in Settings are saved in `data/accounts.json` and are read together with `BYX_ACCOUNTS` (the variable wins on an id clash).
- **Carry a chat on in a new chat**: the account chip under the composer opens a menu of your accounts; picking one starts a new chat there with a note of the old chat's last turns and its newest compaction summary. Works between Claude, Copilot and Codex in any direction, only when pressed, and leaves the old chat alone (`v2_term_carry_on`). See [docs/accounts.md](docs/accounts.md#carrying-a-chat-on-in-a-new-chat), which also has a table of what each tool gets in Byx.
- **Share my setup between accounts** (Settings → Accounts, off until ticked): one set of instructions, skills, commands, agents and MCP servers for every Claude, Copilot and Codex account. Files are linked into each account's folder only where nothing exists yet (junction for folders; symbolic link or, where Windows refuses those, a hard link for a file), never over a real file or a link of yours; unticking removes only Byx's own links. MCP servers from `~/.byx/mcp.json` are passed as launch flags (Claude `--mcp-config`, Copilot `--additional-mcp-config`, Codex `-c mcp_servers`); a server with a secret goes to Claude only. `GET/POST /api/v2/shared`, `BYX_SHARED`. Chat history is not shared.
- A chat link can open on the Terminal tab: `#/sessions/<id>?tab=term`.
- A button at the top-left of every chat header and of the split view toolbar hides the left sidebar to give the chat more room, and brings it back (Ctrl+\ does the same, except inside the raw terminal). It was only reachable from the small icon at the bottom of the sidebar, and the way back appeared only once the sidebar was hidden.
- Split view: open up to four chats side by side (or stacked) and work in them at the same time. Each window is a full chat with its own tab strip (Chat, Context, Browser, Terminals, Files, Process), a grip to drag it to a new place, a close button and a "New chat" button; the toolbar above picks Auto grid, Side by side or Stacked and adds or exits the split. Open a chat beside the current one with the new button on a sidebar row or in the chat header. The layout is remembered per browser, and a phone still shows one chat at a time.
- Split view: chat tabs in every window. A window holds several chats as browser-style tabs above its panel tabs: click a tab to show that chat, the X on a tab closes it, and the **+** at the right of the strip adds another chat as a tab of that window. Choosing a chat in the sidebar while split now opens it as a new tab of the focused window instead of replacing what that window showed, and with all four windows open "Add chat" does the same. A chat is open in one window at a time (up to 8 tabs a window); dragging a window by its grip moves all its tabs. Layouts saved by an earlier version still open.
- Drag the sidebar's right edge well past its smallest width and let go to hide it (the toggle button or Ctrl+\ brings it back).
- The sidebar header: the logo and the hide button share the top row, and **New session** sits under them as wide as the search box, with a lighter outline. The hide button no longer sits next to your account name at the bottom.
- The sidebar's **Servers** and **Projects** titles fold their sections away (and open them again); the destinations under the search box (Fleet, Library and the rest) have a handle: drag it up to tuck them away, leaving the first one and the handle, and down to bring them back. Both are remembered in this browser. Searching shows matching chats whatever is folded.
- A "Terminate session" button on the Process tab of a chat's side panel. The first click arms it ("Click again to terminate"), the second ends the terminal process; the chat stays in the sidebar and can be resumed.

### Fixed

- Copilot and Codex chats no longer get Claude's choices and wording: the model menu lists that tool's models, the mode menu leaves out "Edits allowed" (the server already refused it), a model change on them counts as a restart like the server does, and the placeholder, status and error sentences, Fleet and Details name the right tool.
- The previous chat's question card stayed on screen after switching to another chat.
- Tapping a push notification opened the Tasks inbox instead of the chat it was about. Every notification now carries the link of its own chat.

Found by running the real, unauthenticated `codex` 0.171.0 in a terminal:

- Codex exits at once when its `CODEX_HOME` folder does not exist; Byx now creates it first.
- Codex refuses to start with `--add-dir` when its sandbox ends up read-only (an untrusted folder); Byx no longer passes it.
- A Codex chat counted as ready while Codex was still on its loading splash, just before the sign-in screen. It now waits for the screen to settle.

### Changed

- The sidebar shows each project's newest 3 chats, plus any chat that is running or waiting on you, any that was last active in the last 15 minutes, and the chat you have open. The rest fold behind "Show N older chats". The count on the project still shows the total, and searching or reordering shows everything.

## [1.2.0] - 2026-11-22

### Added

- **OpenAI Codex CLI** as a third kind of terminal chat, next to Claude Code and GitHub Copilot. Byx finds the session file Codex writes (it chooses its own id and creates the file at the first message), shows it as a chat (messages, thinking summaries, tool calls, turn end, context use), reads approval questions off the screen as cards, and resumes with `codex resume <id>`. Modes map to Codex's sandbox and approval flags (plan = read-only, ask each time = workspace-write, bypass only with `BYX_ALLOW_BYPASS=1`), the model is a launch flag, and Esc stops a turn. `BYX_CODEX_BIN` points at the program. **Built without a Codex account**, from the open-source sources, the public session-file format and the unauthenticated `codex` 0.171.0; not yet run against a signed-in session. See [docs/codex.md](docs/codex.md).
- **Several logins of Copilot and Codex**, like Claude: `codex=id:Label:folder` and `copilot=id:Label:folder` entries in `BYX_ACCOUNTS`, or `"kind"` in `data/accounts.json`. Each login is launched with its own `CODEX_HOME` / `COPILOT_HOME`.
- Every `OPENAI_*` and `CODEX_*` variable is removed from a Codex terminal's environment, so a key in the host environment cannot replace the chosen login.
- [docs/accounts.md](docs/accounts.md): how several logins work across the three tools, and what Byx never does with them.

### Changed

- README, `docs/COMPLIANCE.md`, `docs/SETTINGS.md` and `docs/copilot.md` now describe multiple accounts and all three tools (the Copilot page was marked stale).
- Account ids `copilot` and `codex` are reserved for the built-in accounts.

### Known limits

- Two brand-new Codex chats started in the same folder, before either has had its first message, can swap session files.
- The Windows sandbox set-up prompt and the keys Codex's approval dialog takes are untested on a live session. The Terminal tab always works.

## [1.1.1] - 2026-11-22

### Fixed

- The live browser's read-only tools (snapshot, screenshot, scroll, wait_for) were pre-approved, and advertised to the agent, under the old name `mcp__pi-browser__*`, but the server is registered as `byx-browser`. They now use `mcp__byx-browser__*`, so reading a page no longer asks for approval and the agent is told the right tool names.

## [1.1.0] - 2026-11-21

### Added

- Fleet can stop a Claude Code session running outside Byx (Stop in the agent drawer, after a fresh read and a creation-time check of the process), puts a Stop on every live agent card, and has a "Stop all live" button that lists what it will close first. Two new routes: `POST /api/terminals/kill-outside` and `POST /api/terminals/kill-all`, behind the same gate and CSRF token as the rest.
- The sidebar lists projects and chats that are live first, has a "Live only" toggle, and its "N live" badge opens Fleet already filtered to live. Fleet re-reads its saved filter every time it is shown.
- A card tells you when Claude Code is stopped at a question of its own before a chat starts (trust this folder, the fullscreen display offer). Byx does not answer these for you.
- The first-run setup page is redesigned, and the done page now opens Byx for you.

### Fixed

- A question form in plan mode no longer hangs on "Submit answers": the review page of Claude Code 2.1.330 was not recognised. The form now submits itself after the last answer, and a stalled answer shows the reason with an "Answer in the Terminal" button.
- The chat header shows the permission mode Claude Code is really in, not the one the chat was started with. After a plan is approved with accept edits or bypass, it no longer says "Plan only". Bypass is still only offered with `BYX_ALLOW_BYPASS=1`.
- The live browser tab shows the browser when the agent opens it after the tab was already open.
- The setup done page was unstyled because its assets were refused once setup had finished.
- The README says that `tailscale serve` is required, and `--yes` now prints that Byx is not usable until it has been run. Repository links use `svumo/Byx`.

## [1.0.0] - 2026-11-21

First release of Byx, a web remote control for your own Claude Code terminals. Windows-first, MIT licence.

- The real `claude` runs in a pseudo-terminal on your machine, under your own login. Byx never talks to the Claude API for you and never holds your credentials.
- You reach it from a browser or a phone over your tailnet (`tailscale serve`). Byx listens on 127.0.0.1 only.
- A second factor is mandatory: an authenticator app and/or passkeys, on top of the Tailscale identity (which is verified with `tailscale whois`, not taken from a header). Every write is protected by a per-session CSRF token.
- Chats are terminals: start, resume and stop them, answer permission and question dialogs from a card, switch between the Chat view and the raw Terminal view, paste pictures, attach skills, prompts and memory.
- Details panel with a 2x2 grid of tabs: Files (read-only), Browser (a live browser the agent drives and you can watch and take over, blocked from private networks), Context, Process and Terminals.
- Fleet view of all terminals and of Claude Code sessions running outside Byx, with take-over.
- ssh servers (checked only when you press Check), push notifications, per-chat usage and cost estimate from the chat's own transcript, archive and projects.
- Library, Memory and MCP screens, GitHub Copilot CLI as a terminal, and custom providers.
- Several Claude config folders (accounts) can be listed; you pick one for each terminal. Nothing switches or pools them for you.
- First run is a wizard (`npm start`): it checks Node 24, the `claude` CLI and Tailscale, writes the config, and prints the one-time local setup address and the `tailscale serve` line. The built UI is included, so no Vite is needed.
- Security hardening before release is listed in [docs/SECURITY-FIXES.md](docs/SECURITY-FIXES.md); the security policy is in [SECURITY.md](SECURITY.md).

### Notes

- Byx was extracted from a private codebase. Earlier history is not published.
- Left out on purpose: workflows, scheduled or headless runs, account pooling or switching, usage and sign-in polling, and deploy scripts. See [docs/COMPLIANCE.md](docs/COMPLIANCE.md).
- No CI is shipped. Run `npm test` locally.

[1.3.0]: https://github.com/svumo/Byx/releases/tag/v1.3.0
[1.2.0]: https://github.com/svumo/Byx/releases/tag/v1.2.0
[1.1.1]: https://github.com/svumo/Byx/releases/tag/v1.1.1
[1.1.0]: https://github.com/svumo/Byx/releases/tag/v1.1.0
[1.0.0]: https://github.com/svumo/Byx/releases/tag/v1.0.0
