# Byx on a Mac

This page sets Byx up on a Mac that you leave running, for example a Mac mini in a cupboard or a macOS VM. Byx runs as a **launchd user agent** (`com.byx.server`) under your own macOS user. It is not a system daemon and it never runs as root. Your Claude Code, Copilot and Codex logins, your repos and your ssh keys stay where they already are, in your home folder.

What you need:

- **macOS 15** (Sequoia). Tested on an Intel Mac (a macOS 15 VM). Apple Silicon is expected to work but has not been tested yet; see [Not verifiable yet](#not-verifiable-yet).
- **Node.js 24** or newer, from [nodejs.org](https://nodejs.org) (the macOS installer, or the tarball with its `bin` folder somewhere the service PATH covers). On Apple Silicon use the arm64 build.
- The **Command Line Tools** (`xcode-select --install`). Until they are installed, `/usr/bin/git` and `python3` are only stubs that offer to install them.
- At least one of `claude`, `copilot` or `codex`, installed and signed in **as the same user** that will run Byx. Claude Code from its official installer lands in `~/.local/bin`, which the service PATH includes.
- **[Tailscale](https://tailscale.com/download/mac)**: the Tailscale app, signed in on this Mac and on the devices you want to use.
- Optional: **tmux 3.2** or newer, through [Homebrew](https://brew.sh) (`brew install tmux`) or MacPorts (`sudo port install tmux`). With tmux, a restart of Byx leaves your chats running and Byx picks them up again. Without it, terminals run directly and stop whenever Byx stops. See [Terminals survive a restart](#terminals-survive-a-restart).
- **Someone logged in at the console.** The agent runs in your GUI login session, because Claude Code and Copilot keep their logins in your login Keychain, which only that session can use. On a Mac used as a server, turn on automatic login (System Settings, Users and Groups), or log in and lock the screen. Locking the screen does not lock the login Keychain.

## 1. Where your repos should live

macOS protects some folders with its privacy rules (TCC): `~/Documents`, `~/Desktop`, `~/Downloads`, iCloud Drive (`~/Library/Mobile Documents`) and external volumes (`/Volumes/...`). A `node` started by launchd may be refused these folders: with a GUI session a prompt appears on the Mac's screen and waits there, and with none the access is just denied (`EPERM`).

Keep your repos somewhere else. Byx looks for its projects folder in this order: `~/Developer`, `~/projects`, `~/src`, `~/code`, `~/github`, `~/Documents/github`, else your home folder. `~/Documents/github` comes last on purpose, and the doctor warns about it. `BYX_PROJECTS` overrides the search.

If a repo must stay under `~/Documents`, give the node binary only **Files and Folders, Documents** in System Settings, Privacy and Security. **Never give `node` Full Disk Access**: it would cover every node script on the Mac. The nodejs.org builds are signed and notarized, so the grant survives a Node update.

If Byx is refused a project folder, the list of projects on the first run and in Settings › Project folders names the folder and the code (`EPERM` or `EACCES`) instead of showing no projects. Allow it as above, or move the repos, then press **Look again**.

The agents ask for things of their own too (Documents, Desktop, network volumes, Contacts). Those prompts appear on the Mac's screen, not in Byx, and can name `claude` or a tool rather than `node`. A chat waiting on one looks busy or stalled. Approve them once at the console.

## 2. Get Byx

```
git clone https://github.com/svumo/Byx.git ~/byx
cd ~/byx
npm ci
```

**Clone it with git; do not download a zip in a browser.** Safari and Archive Utility put the quarantine flag on every file they unpack, and Gatekeeper then blocks node-pty's `spawn-helper`: every terminal fails with `posix_spawnp failed`. npm and git never set the flag. `npm ci` uses node-pty's prebuilt `darwin-x64` or `darwin-arm64` binaries, so nothing is compiled.

If you did download a zip, the doctor tells you, and prints the two lines to run yourself:

```
xattr -dr com.apple.quarantine ~/byx/node_modules
chmod +x ~/byx/node_modules/@lydell/node-pty-darwin-*/prebuilds/darwin-*/spawn-helper
```

## 3. Install the service

```
BYX_ALLOWED=you@example.com npm run install-service
```

`BYX_ALLOWED` is the Tailscale login (or logins, comma separated) that may open Byx. If you ran `npm start` here before, the saved answers from `config.json` are used and you can leave the variable out. `npm run install-service` does the same thing.

This writes two things and runs nothing (no `launchctl`, no `sudo`):

- `~/Library/LaunchAgents/com.byx.server.plist` (owner-only). Key by key:
  - `ProgramArguments`: this Node and `server/server.js`; `WorkingDirectory`: the repo.
  - `EnvironmentVariables`: `PATH` (below), `HOME`, `SHELL` (your login shell), `LANG=en_US.UTF-8`, `TERM=xterm-256color`, `COLORTERM=truecolor`, `BYX_PROFILE=server`, and `BYX_ALLOWED`, `PORT`, `BYX_DATA` and any optional settings (`BYX_DEVICES`, `BYX_PROJECTS`, `BYX_HOSTS`). No secret goes in it. launchd has no environment file, so the settings live here.
  - `RunAtLoad` and `KeepAlive`: start at login and restart after a stop, at most every 5 seconds (`ThrottleInterval`).
  - `ProcessType Interactive`: no App Nap and no background throttling of CPU and disk, because the terminals are interactive.
  - `Umask 63` (077): every file Byx and its children create is yours only.
  - `ExitTimeOut 15`: 15 seconds to stop before launchd kills it.
  - `NumberOfFiles` (soft and hard): the lower of 65536 and this Mac's `kern.maxfilesperproc`. launchd's own default is 256, which a few terminals run out of.
  - `StandardOutPath` and `StandardErrorPath`: the log, below.
  - **No `AbandonProcessGroup`, on purpose.** When the agent stops, launchd signals its process group: `node` and its plain children (headless Chrome, git, ssh, `tailscale whois`) stop with it. The tmux server has left that group by itself, and a direct terminal is a session of its own, so neither is reached by it. Setting `AbandonProcessGroup` would only leave Chrome running.
- `~/Library/Logs/byx/byx.log`, in a folder that is yours only (700), and the file itself 600 before launchd ever opens it. It has to be: the `SETUP REQUIRED` line holds the one-time setup address.

The service PATH is `~/.local/bin`, the npm global bin, the folder Node is in, `/opt/homebrew/bin` and `/opt/homebrew/sbin` (Homebrew on Apple Silicon), `/usr/local/bin` (Homebrew on Intel), `/opt/local/bin` (MacPorts), then the system folders.

It prints the next steps. Run them yourself, in this order:

```
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.byx.server.plist
launchctl print gui/$(id -u)/com.byx.server        # look for  state = running
tail -f ~/Library/Logs/byx/byx.log                 # look for the SETUP REQUIRED line
```

When you install over an install that is already loaded, it adds `launchctl bootout gui/$(id -u)/com.byx.server` first.

The agent lives in `gui/<uid>`, your GUI login session, not in `user/<uid>`: only the GUI session has your unlocked login Keychain. A launch daemon would start at boot, but it gets no Keychain and needs root to install, so Byx does not offer one.

macOS shows a "Background item added" notice. Keep the item allowed in System Settings, General, Login Items (Allow in the Background); if you turn it off there, the agent does not start, and the doctor says so.

Restart Byx with:

```
launchctl kickstart -k gui/$(id -u)/com.byx.server
```

### Where things are kept

- Data (settings, the audit log, push keys, chats): `~/Library/Application Support/byx`. If the repo already has a `data` folder, or `BYX_DATA` is set, that folder is used instead, so an existing install does not move. The path has a space in it; that is fine everywhere Byx passes it.
- Terminal state: `<data folder>/terminals` (`BYX_TERMINALS_DIR` overrides it).
- The live browser's profiles: `~/Library/Caches/byx/chrome-profiles` (`BYX_CHROME_DIR` overrides it). Byx looks for Chrome, then Chromium, then Edge, in `/Applications` and `~/Applications`.
- The log: `~/Library/Logs/byx/byx.log`. launchd never rotates it, so Byx does: at startup and every 30 minutes, a log over 20 MB is copied to `byx.log.1` (owner-only) and emptied. A line written in the instant between the copy and the emptying can be lost.
- Projects: see [section 1](#1-where-your-repos-should-live).
- The authenticator secret: `~/.byx-totp` (`BYX_TOTP` overrides it).

Byx makes its data folder 700 and removes every ACL entry from it and from what is in it (`chmod -N`): a macOS ACL "allow" entry would let others in whatever the mode bits say. Then it gives the folder two inherited entries, you allowed and everyone else denied, so a file another program makes there later is yours only even when its mode is 644 (the counterpart of the default ACL on Linux). Two optional extras Byx does not do for you: `touch "<data folder>/.metadata_never_index"` keeps Spotlight out, and `tmutil addexclusion "<data folder>"` keeps the secrets out of Time Machine.

### Terminals survive a restart

With tmux installed, the service starts each terminal's agent inside its own tmux session (`byx-t1`, `byx-t2` and so on) on a tmux server of its own: socket `-L byx`, and a config file Byx writes to `<data folder>/terminals/tmux.conf` (no status bar, no prefix key, no key bindings). Your own `~/.tmux.conf` and your own tmux sessions are never touched. Byx finds tmux on the service PATH, then in `/opt/homebrew/bin`, `/usr/local/bin` and `/opt/local/bin`; `BYX_TMUX_BIN` names it outright.

The tmux server leaves launchd's process group when it starts, so a restart of the agent (`kickstart -k`, an update, a crash) leaves your chats running, and the next start attaches to them again with the screen as it was.

tmux keeps its socket under `$TMUX_TMPDIR`, else `/tmp`, and macOS's periodic cleanup may remove old files from `/private/tmp`. So on macOS Byx sets `TMUX_TMPDIR` to `<data folder>/terminals/tmux` (yours only), unless you set `TMUX_TMPDIR` yourself or that path is too long for a socket (104 bytes on macOS), when tmux's own `/tmp` is kept and the log says so.

To look at the sessions yourself:

```
TMUX_TMPDIR="$HOME/Library/Application Support/byx/terminals/tmux" tmux -L byx ls
```

Please do not type into them by hand while Byx is attached.

Without tmux the log says `tmux backend off` and what to install, and terminals run directly. They stop when Byx stops or restarts, and Byx then ends each terminal's whole process group, background jobs and MCP servers included. `BYX_TMUX=0` turns tmux off even when it is installed.

## 4. Let Byx ask Tailscale who is connecting

Byx checks every request with `tailscale whois`, and it runs as you. With the Tailscale app, signing in to the app is all it takes: its command line tool (`/Applications/Tailscale.app/Contents/MacOS/Tailscale`) runs as you. Byx uses the app's tool first, then Homebrew's (`/opt/homebrew/bin/tailscale`, `/usr/local/bin/tailscale`); `TAILSCALE_BIN` names one outright. With Homebrew's `tailscaled` instead of the app, make your user the operator: `sudo tailscale set --operator=$USER`.

Then publish Byx on your tailnet:

```
tailscale serve --bg --https=8443 http://127.0.0.1:8601
```

(The app's tool is not on the PATH by default: use its full path, or `alias tailscale=/Applications/Tailscale.app/Contents/MacOS/Tailscale`.) Byx listens on `127.0.0.1` only. `tailscale serve` is the only way in from your other devices.

## 5. Set up the second factor

The same two ways as on Linux. At the Mac, or in an ssh session on it:

```
cd ~/byx
npm run enrol
```

It draws a QR code in the terminal. Scan it with your authenticator app, then type the 6-digit code the app shows. A running Byx notices it within a few seconds. `--enrol --reset` replaces an authenticator, as described in [linux.md](linux.md#5-set-up-the-second-factor).

Or through an ssh tunnel to the setup page: the `SETUP REQUIRED` line in `~/Library/Logs/byx/byx.log` holds a one-time address on `127.0.0.1`. From your own computer run `ssh -L 8601:127.0.0.1:8601 you@this-mac` and open that address in your own browser.

Neither way works over the network. The setup page answers loopback only, and its token lives only in the server's memory (and in the owner-only log).

Then open `https://<this-mac>.<your-tailnet>.ts.net:8443` on your phone and unlock it with a code. The authenticator entry is named after the Mac without `.local`.

## Check it

```
npm run doctor
```

On macOS the doctor checks, and changes nothing:

| Check | What it looks at |
|---|---|
| `whois` | `tailscale whois` works as you |
| `tailscale-path` | Which `tailscale`: the app's, or another one, and whether that one is new enough for `tailscale serve --bg` |
| `agent-claude`, `agent-copilot`, `agent-codex` | Each is on the service PATH. If not, link it into `~/.local/bin` |
| `agent-loaded` | The plist is there, `launchctl print` says it is running, and it is not turned off in Login Items |
| `gui-session` | Someone is logged in at the console (`launchctl print gui/<uid>`) |
| `tmux` | tmux 3.2 or newer on the service PATH, or in the Homebrew and MacPorts folders |
| `maxfiles` | The plist's open-files limit against `kern.maxfilesperproc` and launchd's default |
| `data` | The data folder is yours only and has no ACL "allow" entries for anyone else |
| `log` | `~/Library/Logs/byx` is 700 and `byx.log` is 600 |
| `tcc` | The projects folder is not under a protected folder ([section 1](#1-where-your-repos-should-live)), and whether the agent could list it at its last start (Byx writes that to `<data folder>/startup-checks.json`; it reads a folder listing only, never a file) |
| `node-pty` | The darwin prebuild is there, `spawn-helper` is executable, and neither it nor `pty.node` carries the quarantine flag |
| `rosetta` | An x64 Node running translated on Apple Silicon (works, but slower: install the arm64 Node) |
| `sleep` | The Mac does not go to sleep on its own |

The doctor runs in Terminal, which has privacy grants of its own, so it cannot see what the launchd-run `node` sees; that is why the `tcc` check also reads the agent's own result. It never runs `sudo`, never touches the Keychain (no `security` command) and never reads macOS's privacy database. A fix that needs a command is printed for you to run.

## Memory limits

macOS has no cgroups and no per-process memory limit that it enforces for user processes, so Byx cannot cap the terminals the way the Linux slice does. Instead it watches them: every 15 seconds it samples the memory (RSS) of each terminal and everything it started, and reads the kernel's memory-pressure level.

- `BYX_WATCHDOG_RSS_MAX`, per terminal: `3G` by default on the service, off otherwise. At 80% of it the chat shows a warning; after two samples in a row over it, the terminal is closed. Its conversation is kept, and the chat says `closed (memory limit), resume to continue`. Each close is a line in the audit log.
- `BYX_WATCHDOG_TOTAL_RSS_MAX`, all terminals together: a percentage of the Mac's memory or a size such as `12G`, `85%` by default. Over it, the largest terminal that may give way is closed, never one that is busy or waiting on you.
- While the pressure level is critical, new chats are refused, and idle terminals close by the usual idle rules.

These are the watchdog's own variables. `BYX_TERMINAL_MEMORY_MAX` and `BYX_TERMINALS_MEMORY_MAX` are the Linux service's systemd limits and do nothing here. On Linux the watchdog stays off inside `byx-terminals.slice` (the kernel's limits apply there) and runs elsewhere only if you set one of its variables.

What it cannot do:

- It acts after the fact. Nothing slows a terminal down before the limit, and a spike between two samples gets through.
- RSS counts shared memory more than once and misses compressed and swapped memory. macOS compresses and swaps rather than running out, so a terminal can use more than its RSS shows.
- A process that left the terminal's tree (it started a session of its own and was handed to launchd) is not counted.

## Signing in the agents

Sign each CLI in once, as the user that runs Byx, **at the Mac's console or in Terminal on it**: `claude` (then `/login`), `codex login`, `copilot`. Claude Code and Copilot store their logins in the login Keychain, which an ssh session and a Mac with nobody logged in do not have unlocked: a chat started there says the tool is not signed in. Byx never opens the Keychain.

## Sleep and energy

A Mac that sleeps takes Byx offline with it. In System Settings, Energy (or Battery, Options, on a laptop), turn on "Prevent automatic sleeping when the display is off" and, if you like, "Wake for network access". The doctor's `sleep` check reads `pmset -g`.

## Change a setting

Set the variables and run `npm run install-service` again (it rewrites the plist), then unload and load the agent, so launchd reads the new plist (`kickstart -k` would restart it with the old one):

```
launchctl bootout gui/$(id -u)/com.byx.server
launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/com.byx.server.plist
```

## Update

```
cd ~/byx
git pull
npm ci
launchctl kickstart -k gui/$(id -u)/com.byx.server
```

`npm ci` also builds the web console, so it needs a network connection.

## Uninstall

```
npm run uninstall-service
```

This stops and unloads the agent (`launchctl bootout gui/<uid>/com.byx.server`, as you) and removes the plist. Your data folder, your authenticator and the log folder stay. To remove everything, delete the data folder, `~/.byx-totp`, `~/Library/Logs/byx`, `~/Library/Caches/byx` and the repo as well. Remove the item from Login Items if macOS still lists it.

## Not verifiable yet

The macOS support was built and tested on an Intel macOS 15 VM (x86_64, 4 vCPUs), with the launchd agent installed, restarted, killed and removed for real. Not tested yet:

- **A real Apple Silicon Mac**: the arm64 node-pty prebuild and the code signature of its `spawn-helper`, Homebrew under `/opt/homebrew`, and the memory and pressure numbers on unified memory.
- **Real agent logins from the Keychain**: no agent was signed in on the test Mac, so a chat that reads its login from the login Keychain under the launchd agent was not run.
- A Mac reboot with the agent installed, the agent turned off in Login Items, and critical memory pressure (the watchdog's refusal and closing were tested with a fake pressure level only).
