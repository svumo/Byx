# Platform differences

Byx runs on Windows, Linux and macOS and should behave and look the same on all three. This page lists the differences that are intended. The same table is in
`test/parity/differences.js`, and the parity suite reads it: a parity test asks the table what its OS should do and fails on anything else. So a difference that is
not on this page fails `npm test` on the OS where it shows up. `test/parity/table.test.js` keeps this page and the JS table in step.

## What the parity suite checks

`npm test` runs `test/parity/*.test.js` with the rest of the suite, on each OS:

- `api.test.js`: the shape of every read API (keys and types) against `test/parity/expected/api.json`.
- `ws.test.js`: the `/ws` console flows and `/term-ws`, against `test/parity/expected/ws.json`.
- `lifecycle.test.js`: a terminal with a fake agent (`test/fixtures/parity-agent.js`): start, send, a permission card answered through the hook, stop, Stop all.
- `cap.test.js` and `idle.test.js`: the running-terminal cap (`BYX_MAX_TERMINALS`) and idle close (`BYX_IDLE_CLOSE_MIN`).
- `restart.test.js`: what happens to a running terminal when Byx is killed and started again (`terminals.restart` below).
- `gate.test.js`: the security gate's decision for each kind of caller and route, against `test/parity/expected/gate.json`.
- `platform.test.js`: the platform facts in the table.

To refresh an expected file after an intended change: `BYX_PARITY_WRITE=1 node --test test/parity/<name>.test.js`, then check the diff.

## Where `npm test` puts its temp folders

`scripts/run-tests.js` makes one folder per run in the system temp folder and removes it at the end. On macOS it is under `/tmp`, because socket paths are
limited to 104 bytes and the default temp path there is long. On Windows the Chrome test profile folder stays fixed, outside the run folder: each new
profile folder costs a failed Windows logon.

## What the rest of `npm test` leaves out on Windows

Skipped with the reason in the test output; they run on Linux and macOS: the tests that write or read systemd and launchd service files (`service.test.js`,
`start.test.js`: Byx installs no service on Windows), the build-under-a-umask test (`prestrip.test.js`: `process.umask()` is always 0 on Windows), and some of the test runner's own tests
(`run-tests.test.js`, `test-tiers.test.js`): Windows has no SIGINT, SIGTERM, SIGHUP or SIGSTOP to send to one process, so the signal cases, the
detached-helper case and the two failed-stop cases are skipped, and so is the memory-cap case, since Windows gets a heap limit per process instead.
Two more of `run-tests.test.js` are skipped there: the run folder that cannot be removed (it needs file permissions that stop a delete) and the
short-tmp case (tmux sockets, which only Linux and macOS have).

## The table

| Key | What | Windows | Linux | macOS | Why |
| --- | --- | --- | --- | --- | --- |
| `platform.name` | the platform module Byx loads | `"win32"` | `"linux"` | `"darwin"` | one module per OS behind one interface (src/platform/types.ts) |
| `platform.foldsCase` | paths are compared without case | `true` | `false` | `true` | NTFS and APFS (default) ignore case; ext4 does not |
| `platform.eol` | line ending of a new text file | `"\r\n"` | `"\n"` | `"\n"` | what each OS's own editors expect (an existing file keeps its own) |
| `platform.dirLinkType` | the kind of folder link Byx makes | `"junction"` | `"dir"` | `"dir"` | a junction needs no admin rights on Windows |
| `platform.processTable` | Byx can read the process table (memory watchdog, leftover checks) | `false` | `true` | `true` | Linux reads /proc, macOS one ps call; Windows has no cheap equivalent and ConPTY takes a terminal's tree down itself |
| `platform.memoryPressure` | Byx reads the kernel's memory-pressure level | `false` | `false` | `true` | only macOS has a single level (kern.memorystatus_vm_pressure_level); Linux uses cgroup limits instead |
| `platform.groupKill` | Stop also signals the terminal's process group (synchronous on exit) | `false` | `true` | `true` | POSIX background jobs outlive a PTY kill; ConPTY ends the whole tree |
| `platform.chromeArgs` | extra Chrome flags | `[]` | `["--disable-dev-shm-usage"]` | `[]` | a container's /dev/shm is often too small for Chrome |
| `platform.dataDefault` | the data folder when BYX_DATA is unset and the repo has no data folder | `"<repo>/data"` | `"~/.local/state/byx"` | `"~/Library/Application Support/byx"` | each OS's own place for app state (XDG on Linux) |
| `platform.secureFile` | how a secret file is made owner-only (the outcome, owner-only, is the same) | `"icacls"` | `"chmod"` | `"chmod+acl-strip"` | Windows ACLs, POSIX mode bits; macOS also removes ACL entries with chmod -N |
| `platform.service` | --install-service | `"refused"` | `"systemd"` | `"launchd"` | Windows runs Byx from a terminal or the Startup folder; Linux and macOS have a user service manager |
| `terminals.backend` | what holds a running terminal (with tmux 3.2+ installed on Linux and macOS) | `"conpty"` | `"tmux"` | `"tmux"` | tmux keeps terminals alive across a restart; Windows has no tmux, ConPTY ends with the server |
| `terminals.restart` | a terminal after Byx restarts (killed outright) | `"stopped"` | `"running"` | `"running"` | with tmux the agent keeps running and is re-attached with the same pid; on Windows the row comes back stopped and Resume continues the same conversation |
| `terminals.launcher` | how a script agent is started in the PTY (test harness and BYX_CLAUDE_BIN) | `"cmd"` | `"exec"` | `"exec"` | node-pty on Windows starts a .cmd through cmd.exe and cannot start a .js; POSIX runs an executable file |
| `terminals.pidAtCreate` | the pid in the reply to a new chat (v2_term_created, POST /api/terminals/new) | `"later"` | `"now"` | `"now"` | node-pty on Windows reports pid 0 until ConPTY has started the process; the real pid follows a few hundred ms later in a v2_term_state |
| `terminals.watchdog` | the memory watchdog with no BYX_WATCHDOG_* set (outside the systemd slice) | `"off"` | `"off"` | `"on"` | macOS has no cgroups, so Byx watches memory itself; Linux uses the slice; Windows has no process table |
| `usage.supported` | Settings > Server usage has numbers (the platform has a system reader) | `false` | `true` | `false` | Linux reads /proc, /sys/fs/cgroup and statfs; the macOS and Windows readers come later behind the same SysReader interface (src/sysstats/types.ts) |
| `look.textRaster` | how glyph edges are rasterised in screenshots | `"DirectWrite"` | `"FreeType"` | `"CoreText"` | each OS's own font rasteriser; the fonts (Inter, JetBrains Mono, Space Grotesk) are bundled, so only anti-aliasing differs |

## Crosstalk

On Windows a `claude.cmd` runs through `cmd.exe` with fixed arguments. On Windows an install can fail from folder paths of about 140 characters, and the guard switch says to try again when another program has `setup.json` open. On Linux and macOS the switch keeps the file's permissions. On Linux and macOS what is left of a command's process group is killed when it ends.

## Sub-agent view

The same on Windows, Linux and macOS: it reads files beside the chat's session file. A linked file in an agent folder is refused on all three, and so is an agent folder that is itself a link (a junction on Windows). The automatic tests check the file link on Linux and macOS only, because making one on Windows needs extra rights; the folder link is checked on all three. Built and tested on Linux, and tried on an iPhone against a Server on Linux; not yet tried by hand on Windows or macOS.

Esc in a sub-agent's view counts once however long it is held. Some Linux webviews and browsers (WebKitGTK, the Linux Desktop's webview; some Firefox versions) report a repeated key as a new press, and some send a release before each repeat, so the page does not rely on the browser's repeat mark: after going back it ignores Escape until the key is let go. Tested with made-up key events; not tried on an affected webview.

## Model lists

On Windows an npm-installed `codex` or `copilot` is a `.cmd` shim, which cannot run without a shell. Byx runs the package's own script with Node instead; if it cannot find it, the built-in list is shown.

## Keys

Zoom a chat (Ctrl + - 0 with the pointer or focus on the chat, and Ctrl with the mouse wheel over it, see [SETTINGS.md](SETTINGS.md#zoom-a-chat)) uses **Cmd** instead of Ctrl on macOS. Ctrl+wheel behaves the same in a Linux desktop browser as on Windows. Ctrl+Alt (AltGr on Windows keyboards) is never a zoom key, and neither is Ctrl+_ (Ctrl+Shift+-) on any system: it reaches the terminal as undo.

The sidebar's right-click menus (New chat and the rest) also open with the context-menu key or Shift+F10 on Windows and Linux. macOS has no such key: right-click or Ctrl+click there, or use the ... button of a Space.

## Doctor

- macOS only: when you have no GUI login session of your own, `npm run doctor` also asks who holds the console (`/usr/bin/stat -f %Su /dev/console`, which only reads)
  and names that user if it is somebody else. Windows and Linux have no such check.

## Byx Desktop

- **Release builds.** Published macOS builds are Apple Silicon (arm64) only and come from CI (`.github/workflows/release.yml`), ad-hoc signed; there is no
  universal or Intel build from CI. Windows (x64, unsigned) and Linux (x86_64 .deb and .rpm, built on Ubuntu 22.04) come from the same run.

- `CLAUDE_CONFIG_DIR`, `COPILOT_HOME` and `CODEX_HOME` reach Byx Desktop's engine on every OS ([accounts.md](accounts.md#byx-desktop-keeps-your-login-folder-variables)). On Windows
  and Linux it sees what the desktop session has; on macOS an app started from Finder or the Dock sees them only when they are set with `launchctl setenv`,
  not in a shell rc file.
- **Updates.** The automatic look for a newer version, the ring on What's new and the banner are the same on Windows, macOS and Linux. Installing differs: Windows runs the installer passively and restarts Byx and every chat with it; macOS replaces the app bundle and, like Windows, stops every running chat; Linux installs the .deb or .rpm with pkexec, behind the system's password prompt, and chats keep running in tmux. An unpackaged Linux build cannot install itself and says so.

## Notes outside the table

- **Messages waiting in Claude's queue across a restart of Byx.** With tmux (Linux and macOS) the terminal keeps running and they keep waiting. On Windows the terminal ends with Byx, so they come back into the message box as a draft.
- **Find Chrome browsers with a `.cmd`.** On Windows, a `claude.cmd` or `.bat` named in `BYX_CLAUDE_BIN` is started through `cmd.exe`; a path with a double quote, a percent sign or a line break is refused. On Linux and macOS the program is started directly. A helper claude started that outlives it is killed with its process group on Linux and macOS; on Windows it can stay running.
- **Set up Chrome and Open Chrome (Byx Desktop).** Chrome's profiles are read from `%LOCALAPPDATA%\Google\Chrome\User Data` (Windows), `~/Library/Application Support/Google/Chrome` (macOS) and `google-chrome` under `XDG_CONFIG_HOME` or `~/.config` (Linux). Chrome is started from Program Files or the user's `LOCALAPPDATA` on Windows, with `/usr/bin/open -n` on macOS, and from `google-chrome-stable`, `google-chrome` or `/opt/google/chrome/chrome` on Linux. Snap, Flatpak, Chromium and WSL are not supported, and on Linux neither is a data folder moved with `CHROME_USER_DATA_DIR` or `CHROME_CONFIG_HOME`.
- **Home folder on the folder-trust card.** The card warns when the folder Claude Code asks about is your home folder. Byx compares real paths (`v2/files.js` `isHomeFolder`), so on Windows a short 8.3 spelling of the home folder, a junction to it and a different letter case all count as home, because NTFS and the Windows API ignore case. On Linux the comparison is case-sensitive (`/home/you` and `/home/You` are different folders), and on macOS (APFS, case-insensitive by default) a link to home counts, and a spelling that differs only in case counts when it is the same folder on disk (same device and inode), because realpath there does not always return the stored case. A subfolder of home never counts.
- **Name of the unlock cookie.** A Server names its unlock cookie after its data folder's real path (`server/stepup.js` `cookieNameFor`). Two spellings of `BYX_DATA` that differ only in case give the same name on Windows and macOS, and two names on Linux, where they are two folders. Byx Desktop's own engine has no unlock cookie.
- **Console resize handles (macOS, WebKit).** A registered non-inheriting custom property set on `.app` does not reach a child that inherits it explicitly (`--sidebar-w: inherit`): WebKit keeps the child's old value, Chromium updates it. So Byx writes the layout widths (`--sidebar-w`, `--panel-w`) onto the sidebar and panel resize handles and the details panel directly (`web/src/ui/resizer.js` `setWidthVar`); Windows and Linux behave as before.

- **Credential masking across a redraw.** A redraw that splits a loaded credential value is seen with tmux (Linux and macOS): it puts cursor moves inside the value. Windows has no tmux; ConPTY output goes through the same masking code.

- **Terminal tab fits above the on-screen keyboard (phone browsers).** The page is as tall as the visual viewport (`--vvh`, `web/src/lib/viewportHeight.js`) at 899 px and below, because iOS Safari does not shrink `100dvh` for the keyboard. On Windows, macOS and Linux desktops nothing visible changes: a window 900 px wide or more never sets it, and in a desktop window under 900 px `--vvh` is set to the window's own height, since there is no on-screen keyboard. While the page is pinch-zoomed the height is left as it was. iOS can also slide the page up to show the field: Byx puts the page back to its top, and where iOS keeps it slid the app follows (`--vvt`), and so do sheets, dialogs and the details panel. While the keyboard is up (`.kb-open` on the root) the room for the home bar is dropped and the message box stops at about four lines (a quarter of what shows, from 70 to 120 px), then scrolls, and in a chat the model, permission and account row is hidden. Some iPhones shrink the window itself for the keyboard: on a touch screen with a text field focused, Byx also takes the keyboard as up when more than 120 px less shows than the most that has shown at that width. The first version of that part was tried on one iPhone; turning the phone, and a keyboard that changes height while open, only in desktop Chrome. The first version was tried on one iPhone in Safari; what came after it, sheets and the details panel among them, only in desktop Chrome. Android was not tried.

- **Finding projects.** Byx looks under the project folders and at the folders chats ran in (`docs/adr/0002-project-discovery.md`). Windows and macOS
  compare those paths without case, Linux with it. `~/Library`, `~/Music`, `~/Pictures` and `~/Movies` are never walked. A folder the system refuses to
  open (macOS privacy rules, TCC) is named with its error code on the first run and in Settings, not shown as having no projects.

- **Browse… for a project folder.** Byx Desktop opens the system's own folder dialog: File Explorer's on Windows, Finder's on macOS, a GTK dialog on
  Linux. A console in a browser has no dialog for the Server's disk, so it opens Byx's folder sheet (projects, folders recent chats ran in, a path box).

- **Changed in this folder (Files tab).** Byx runs the `git` on the Server's PATH; with no git there the section is not shown. A new file's diff is
  taken against `NUL` on Windows and `/dev/null` elsewhere. Starting a process is slower on Windows, so the list can take a moment longer there; each git
  call stops after 8 s and the tab says the list may be incomplete.

- **Background work.** The counts come from the chat's session file, which Claude Code writes the same way on every OS, so a sub-agent, a background shell
  job (Bash or PowerShell) and a monitor count the same everywhere. One guard reads the screen: once Claude Code's footer under the prompt box (`❯` or `>`)
  has named background work, a footer that then names none for 4 s while the file still counts some ends that work. That footer reading was checked with recorded screens on
  Linux and macOS (tmux) and with the same screens in the Windows test run, not against a live Claude Code chat in a Windows console.

- **Custom colour… for a project or a space.** It opens the colour picker of the browser, or of the system's web view in Byx Desktop, so the picker looks different on
  each OS. The colour is saved and drawn the same way everywhere.

## The test runner's runaway guard

`npm test`, `test:ci`, `test:fast`, `test:slow` and `test:changed` go through `scripts/run-tests.js`. On Linux and macOS it reads the process tree and stops a
run over its memory cap (Linux confirms with shared pages counted once; macOS adds up resident sizes, so its default cap is three quarters of
the machine's memory and the time limit is its main protection). Windows has no such reading: each Node process
gets a heap limit, so Chrome, buffers and many small processes are not capped, a process over the limit is an ordinary test failure with Node's own
message, and the time limit stops the tree with `taskkill`. `taskkill` follows live parents only, so on Windows a detached helper whose parent has
already ended is not stopped with the run; Linux and macOS remember such a helper and stop it. The default time limit is 90 minutes on Windows, 60 on macOS and 30 on Linux, and `test:fast` calls a
test slow over 9 s on Windows and 3 s elsewhere.

## Sound

The optional chime (Settings › Notifications › Sound, [SETTINGS.md](SETTINGS.md#sound)) is made with Web Audio in the page, so it depends on the webview or browser.

- **Linux Desktop (WebKitGTK)** needs the GStreamer base plugins installed for Web Audio (on Debian and Ubuntu, `gstreamer1.0-plugins-base` and `gstreamer1.0-plugins-good`). Without them the sound is skipped and nothing else breaks: the page makes no sound, Play test sound is silent, and chats, notifications and every other setting work as before. Byx catches an audio context that cannot be made, or that never starts, and carries on without sound.
- **Browsers** may stay silent until you click the page once; **Play test sound** does that. Until then a finish plays nothing, and it is not saved up: the first click does not play it later. A key such as Shift or Ctrl alone does not count as a click for the browser. With two tabs of one browser, only a tab that has had a click can play, and a finish plays in one tab only, however late the other tab hears of it. The tab you are looking at stays quiet for its own chat, and a tab behind it stays quiet for that chat too. Both are decided by the browser's Web Locks (`navigator.locks`), which is in Chrome, Edge, WebView2, Safari and WKWebView since 15.4, and WebKitGTK, so every Desktop webview and current browser has it: the front tab holds a lock for each chat it shows for as long as it shows it, and the tab that plays holds a lock for the finish until that chat runs again. Nothing is a time window, so a slow computer gets it right too. A rare old browser without Web Locks has no coordination at all: each open tab plays, so two tabs there may chime twice. A browser tab in the background may play the chime late, because the browser slows its timers.
- **Byx Desktop** plays no sound while the window is closed to the tray: the chime belongs to the open window.
- **macOS Desktop (WKWebView)** suspends a minimised or hidden web view after a few minutes (macOS 14 and later), which would stop the page and the chime. The Desktop window is therefore built with background throttling disabled (`BackgroundThrottlingPolicy::Disabled`, desktop/src-tauri/src/main.rs). The option is not tied to the sound setting: on a Mac it applies with the sound off too, so a minimised or hidden Byx window keeps running its page and its timers instead of being paused by macOS. Windows and Linux ignore the option. This was added without a Mac to try it on: **confirm on a real Mac before release** that a minimised Byx window still chimes after 10 minutes.
- **Known limit, all platforms:** a chat that only answers an attachment note (Byx sends the chat a note about an attached file, and the chat's reply is automatic) also chimes when that reply ends. The server skips its own "finished" notification for that turn, but the chat list the page receives does not say which turn it was, and a protocol change is out of scope for the sound.
- Audio is made only while the setting is on or while you press Play test sound. The audio context is suspended after each chime, and closed when the setting goes off.
- Windows, macOS and Linux Desktop each use the system's sound output and volume. macOS and Linux Desktop were not tried by hand when this was added.

## The Desktop installers

**Byx Setup** (`Byx-Setup.exe`, `desktop/setup/`) is Windows only: a branded window in front of Byx Desktop's NSIS installer. macOS and Linux keep
their current bundles (the `.app`, the `.deb` and the `.rpm`), and the Linux Server and the Web console are not touched. It is not a row in the
table above: the parity suite runs the Server, not the installers.

## The look

Byx Desktop on Windows shows the whole interface bigger on a screen larger than 1920x1080 pixels, by three quarters of how much larger the screen is, up to
1.75x. It follows the screen the window is on, not the window's size, so maximized or not it is the same. That size includes Windows' display scaling: Byx
zooms by what the scaling does not already give, and never below 1. A 2560x1440 screen gives 1.25x both at 100% (zoomed by Byx) and at 125% (not zoomed),
and still fits a little more than a 1080p one; at 150% Windows' own 1.5x stays. The macOS and Linux Desktop builds and the console in a browser keep their
sizes.

`scripts/parity/shots.js` renders the console from the fake server's data (`test/fixtures/v2-term/fake-server.js`, with the clock frozen) in headless Chrome at
390, 768, 1280 and 1920 px: the sidebar, Fleet, two chats with cards, Settings, Security, New chat and split view. It fails if any text is drawn with a font that is
not bundled (Inter, JetBrains Mono, Space Grotesk), checked both with Chrome's own list of the fonts it used and with the computed font-family of every element.

```
node scripts/parity/shots.js --out local/parity/<os>
node scripts/parity/diff.js local/parity/linux local/parity/<os> local/parity/diff-<os>
```

Linux is the baseline. `diff.js` compares two runs in two ways:

1. Layout: every element with text, and every run of text, must have the same box on both OSes, to 0.1 px. A line that wraps elsewhere or a box a pixel lower fails
   and is named.
2. Pixels: outside the text runs, every pixel must be the same. Inside a text run a pixel may differ, because each OS draws glyph edges with its own rasteriser
   (`look.textRaster`). Outside text, a pixel up to 3 of 255 off is counted as edge coverage (a rounded corner's anti-aliased edge, rounded differently between Chrome
   builds) and is invisible. Anything else fails.

Some things the scripts pin so that the runs can be compared:

- Hover and pointer type are set with `--blink-settings`: the 390 px run is a touch screen (no hover, coarse pointer), the others a mouse. A headless Chrome
  otherwise takes them from the machine, and a Linux container has no mouse, so it drew the touch buttons in the sidebar.
- Font hinting and LCD text are off. Subpixel positioning is left on: with it off, Chrome on Linux and macOS rounds the baseline differently from Windows, and text sat
  a pixel higher.

## Workflows

- **macOS logins in the Keychain:** that a Check's empty tool folders keep a Keychain login from being picked up has not been tested on a Mac.
- **What a Check or step leaves running** is ended with it: by process group on Linux and macOS, by walking the process tree on Windows. A program that detaches itself on purpose can escape.
- **Checks** run in `cmd.exe` on Windows and `/bin/sh` on Linux and macOS.
- **Permission questions** travel over a named pipe on Windows and a local socket elsewhere.
- **Bypass** is refused for root on Linux and macOS.
- **Managed Claude Code settings** that choose the sign-in refuse Workflows. They are read from `/etc/claude-code` (Linux), `/Library/Application Support/ClaudeCode` and the managed preferences (macOS), or `Program Files\ClaudeCode` and the policy value `SOFTWARE\Policies\ClaudeCode` in the registry (Windows).
- **Stop** ends the whole process tree (taskkill on Windows, the process group elsewhere).
