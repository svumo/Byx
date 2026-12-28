# Byx Desktop (shell)

The Tauri v2 shell of Byx Desktop: a tray app whose window shows the bundled Web console (`public/v2`), and which runs the Byx engine on this
computer with the official Node binary bundled next to it. Design: process architecture and lifecycle (the shell spawns and supervises the
engine, closing the window goes to the tray, Quit stops the engine).

Status: internal Windows and macOS (Intel; Apple Silicon built and run by hand, see "Tested on Apple Silicon") builds, unsigned (Windows) and ad-hoc signed (macOS); Linux `.deb` and `.rpm` build and run (milestone M7). The shell starts the engine on its desktop profile (`BYX_PROFILE=desktop`) and hands the window's
console the engine's address and per-launch secret; the shell keeps a connection of its own for native notifications.

## What is here

| Path | What |
|---|---|
| `package.json` | the pinned Tauri CLI and the build scripts |
| `setup/` | Byx Setup, the Windows installer new users download (`Byx-Setup.exe`), a small Tauri app of its own: see "Byx Setup (Windows)" |
| `scripts/assemble.js` | makes `engine-dist/` (the engine's runtime files, production dependencies, no `.pdb`, the pre-stripped `.ts` cache from `server/prestrip.js`, `desktop-engine.json` with the node flags) and `node/` (the node running the script) |
| `src-tauri/src/main.rs` | window (with the console's engine hand-off; on Windows its zoom follows the size of the screen it is on, maximized or not: a total with Windows' display scaling of 1.25 on a 2560x1440 screen, at most 1.75; the zoom is 1.25 there at 100% and 1 at 125%), tray, Quit and its question, start at login, the window's commands, single instance, native notifications |
| `src-tauri/src/engine.rs` | supervising the engine: the restart budget, the ready timeout, Quit and the other stops, what it is started with. It starts the engine through one process seam, so `engine/tests.rs` tests it with a fake process |
| `src-tauri/src/engine/` | `process.rs` the real process and the real machine (the environment, macOS's read of the login shell's PATH), tested against a real child, `job.rs` the Windows job object, `rules.rs` the supervisor's pure rules with unit tests (restart budget, ready line, node flags, kept log lines, the macOS PATH), `tests.rs` |
| `src-tauri/src/notify.rs` | the shell's own engine connection: WS ticket, `/ws`, `v2_notify` to native notifications, reconnecting after a restart; the running-chat count for Quit |
| `src-tauri/src/linked.rs` | Linked Servers: the six window commands, the device keys in the OS keychain, the challenge-response and the 15-minute tokens in memory, the list in `<app data>/linked-servers.json` |
| `src-tauri/src/device.rs` | pure rules with unit tests: the `*.ts.net` address, the Ed25519 key and its proof, the token cache, the Server's answers, the list file |
| `src-tauri/src/chrome.rs` | Settings > Accounts > Open Chrome: finds Google Chrome and starts one profile with an argument list, when the engine asks over the shell's own socket |
| `src-tauri/src/update.rs` | The automatic check, the banner's install and "Check for updates" in the tray: the Tauri updater against the fixed `desktop-updates` feed, signature and signed version checked, never a downgrade |
| `src-tauri/src/policy.rs` | pure rules with unit tests: navigation lock, the external-link check, the command allow-list, the hand-off script, the ticket request and answer, `v2_notify`, the running-chat count and Quit's question, the no-downgrade rule, the interface scale for a screen's size |
| `isolation/` | the isolation app (Tauri's isolation pattern): every IPC message of the window passes its hook first, which lets only the allow-listed commands with their exact arguments through |
| `RELEASING.md` | the release runbook: build hosts, signing, the smoke test, promote, the update key (rotation, loss) |

## Build (Windows)

Needs: Rust (MSVC toolchain) with the Visual Studio C++ build tools, Node 24 (its `node.exe` is the one bundled), WebView2 (part of Windows 11), git.
From a git checkout of the repo:

```
cd desktop
npm ci
npm run build          # node scripts/assemble.js, then tauri build
```

`assemble.js` builds the Web console when it is missing or out of date (it is not committed), so a first build needs a network connection.

The installer lands in `src-tauri/target/release/bundle/nsis/` (or under `$CARGO_TARGET_DIR` when that is set). The first build compiles
every crate and takes several minutes. `cargo test` in `src-tauri/` runs the shell's unit tests; `npm test` at the repo root checks
`tauri.conf.json` and the capability (`test/desktop-config.test.js`).

### A test build beside an installed copy

`tauri.test.conf.json` gives the build another identifier, so it has its own data folder, window lock, webview data and keychain entries, and no update address. Use a separate checkout with `CARGO_TARGET_DIR` unset, in PowerShell:

```powershell
cd desktop
npm ci
node scripts/assemble.js
npx tauri build --no-bundle --config src-tauri/tauri.test.conf.json
.\src-tauri\target\release\byx-desktop.exe
```

Start it in the signed-in desktop session. It makes no installer: do not run one for this, and leave "Start at login" off. It uses your real Claude account folders; matches and settings are its own. First check the separation: with the installed copy running, start the test copy. Both stay open, and the installed copy's data folder, saved links and running chats are unchanged. To clean up, quit it from its tray icon, then delete `%LOCALAPPDATA%\Byx Desktop Test` and `%LOCALAPPDATA%\io.github.svumo.byx.test`.

## Byx Setup (Windows)

`Byx-Setup.exe` shows Byx's own install, remove and error screens and runs Byx Desktop's NSIS installer silently underneath. Windows only. Its rules
(screens, folders, progress, causes, data removal) are `setup/src-tauri/src/model.rs`, which has no Tauri or Windows call; `cargo test` in
`setup/src-tauri/` runs its unit tests. `win.rs` does the Windows calls, `main.rs` the window and its six commands, `setup/ui/` the screens (the two
fonts are copied in at build time), `setup/isolation/` the isolation app. `npm test` at the repo root checks the config, the capability and the
screens (`test/desktop-setup.test.js`).

A dev build, after `npm ci` in `desktop/`:

```
cd desktop/setup
npm run build
```

It holds no installer, so it opens on a "no payload" error. To get one that installs, build the NSIS installer first (above), then, from the repo
root in PowerShell:

```
$nsis = (Resolve-Path "desktop\src-tauri\target\release\bundle\nsis\*-setup.exe").Path
$version = (Get-Content package.json -Raw | ConvertFrom-Json).version
node scripts/release/lib.js payload-manifest desktop desktop\src-tauri\target $version "$nsis.manifest.json"
$env:BYX_SETUP_PAYLOAD = $nsis
cd desktop\setup
npm run build          # target: src-tauri\target\release\byx-setup.exe
```

The screens can also be looked at without building: open `setup/ui/index.html` in a browser with `?screen=welcome` (or `installing`, `done`,
`uninstall`, `removing`, `removed`, `error`) and `&theme=light` or `dark` (the fonts show once a build has copied them).

- **Arguments:** none installs, `--uninstall` opens the Remove screen, anything else is an error. There is no silent or automation flag: a person
  clicks.
- **Folder:** `%LOCALAPPDATA%\Programs\Byx` by default. When Byx Desktop is already installed, its folder is used and can't be changed (Reinstall,
  or Remove Byx), and a newer installed version is never replaced. Refused: the two data folders (`%LOCALAPPDATA%\byx`, a Server's, and
  `%LOCALAPPDATA%\Byx Desktop`), a drive root, Program Files and Windows, and a non-empty folder that is not a Byx install.
- **Running Byx:** Setup never closes it. While any `byx-desktop.exe` of yours runs (the installer's silent mode closes by name), install and remove
  stop with "Byx is still running. Close it from the tray, then try again."
- **Data removal:** only with the box ticked, and only `%LOCALAPPDATA%\Byx Desktop`. It must be a real folder (no junction or symlink) inside
  `%LOCALAPPDATA%`, and must not be or contain `%LOCALAPPDATA%\byx`, `.claude`, `.codex`, `.copilot` or a project folder; otherwise it is kept and
  Setup says why.
- **Apps & Features** keeps the stock NSIS uninstaller; Byx Desktop itself has no uninstall command.

## Build (macOS)

Needs: the Command Line Tools (`xcode-select --install`), Rust (rustup, stable), Node 24 from the official tarball (its `bin/node` is the one
bundled; it keeps the official build's signature). Nothing outside the home folder: rustup and the unpacked tarball (for example `~/opt/node`)
put on PATH for the build. Then, from a git checkout:

```
cd desktop
npm ci
npm run build          # tauri.macos.conf.json: an ad-hoc signed .app (no Developer ID yet, no hardened runtime)
ditto -c -k --keepParent "src-tauri/target/release/bundle/macos/Byx Desktop.app" "Byx Desktop.zip"
```

The Dock icon is `src-tauri/icons/macos/icon.icns` (a dark rounded square, made from `icons/macos/app-icon-macos.svg` with `npx tauri icon`): macOS puts a bare glyph on a light plate, where the white C disappears. The menu bar keeps the transparent PNGs. Linux (`tauri.linux.conf.json`) takes the same dark square at 128 px and up from `icons/linux/` (the dock and app menu); the 32 and 64 px icons stay transparent and first, for the tray.

`assemble.js` ad-hoc signs node-pty's `pty.node` and `spawn-helper` before the bundle seals them. The app needs macOS 13.5 or newer (the
bundled Node 24's own minimum). An unsigned or ad-hoc signed app downloaded from elsewhere is quarantined: open it with right-click, Open (or
`xattr -dr com.apple.quarantine` on it). A copy built on the Mac is not quarantined.

### Tested on Apple Silicon

Built and run by hand on 2026-11-30 from `feat/redesign`: an arm64 Mac on macOS 26.6, the Command Line Tools only (no Xcode), Rust 1.100 stable from rustup,
Node 24.22.3 from the official `darwin-arm64` tarball in `~/opt/node`, both put on PATH just for the build.

- `npm ci` and `npm run build` work as written. The first build takes about 3 minutes; the `.app` is about 128 MB and arm64 only (no universal binary).
  `codesign --verify --deep --strict` passes on the ad-hoc signed bundle. The build prints 13 `dead_code` warnings for Linux-only code in
  `policy.rs` (harmless) and skips notarization (no Apple ID set, expected).
- `assemble.js` needs a git checkout (`git ls-files`): a copy of the tree without `.git` fails, so clone it.
- The app starts, the engine is ready in about 300 ms (`BYX_READY` in `engine-console.log`) and the window connects. Data is under
  `~/Library/Application Support/Byx Desktop/data` (logs in `data/logs/`).
- First run with `claude` not installed: New chat says it is missing; after installing it (the official script puts it in `~/.local/bin`),
  "Check again" finds it.
- **First chat on a Mac where Claude Code had never run:** the CLI stops at its own first-run setup before any session starts: "Choose the text
  style" (an unnumbered menu with no footer), then "Select login method", then the sign-in link and "Paste code here". Byx did not recognise
  either screen, so the chat sat on "Starting" with no card and the first message waited silently. Now `v2/startup-prompt.js` reports them as
  the `setup` and `login` startup cards, the login screen marks the account as not signed in (`claudeNeedsSignIn` in
  `src/terminals/agents/claude.ts`: the "not signed in" card and the Log in button), and the first message waits on that screen until the sign-in
  is done in the Terminal tab instead of failing. The captured screens are `test/fixtures/v2-term/screens/firstrun-*.txt`.

Not checked yet on Apple Silicon: Cmd+Q and Dock Quit, start at login, updates, and a second account.

## Build (Linux)

Releases are built by CI on Ubuntu 22.04 (RELEASING.md, "Hosted release"), or locally by `scripts/release/release.js build linux`. By hand,
on Ubuntu 22.04 with Node 24 and Rust:

```
sudo apt install build-essential pkg-config file libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev libssl-dev libxdo-dev libdbus-1-dev
cd desktop
npm ci
node scripts/assemble.js
npx tauri build --bundles deb,rpm
```

The packages land in `src-tauri/target/release/bundle/deb/` and `.../rpm/`. The `.deb` is gzip; the release build repacks it with xz to get
under 40 MB. By hand, with `<deb>` the built package, `<out.deb>` the new one and `repack` a folder that does not exist yet:

```
dpkg-deb -R <deb> repack
dpkg-deb --root-owner-group -Zxz -z9 --build repack <out.deb>
```

`ar t <out.deb>` then lists `data.tar.xz`. The `.deb`'s Maintainer is `authors` in `src-tauri/Cargo.toml`. Installed, the shell is `/usr/bin/byx-desktop` and node and the engine are under
`/usr/lib/Byx Desktop/`.

## How it runs

- Data: `%LOCALAPPDATA%\Byx Desktop` (macOS `~/Library/Application Support/Byx Desktop`, Linux `~/.local/share/byx-desktop`), never a Server's
  `%LOCALAPPDATA%\byx`. The engine's own data (`BYX_DATA`) is its `data` folder.
- The shell spawns `<resources>/node/node.exe --optimize-for-size --max-semi-space-size=1 --require <resources>/engine/ts-hook.js server.js` in
  `<resources>/engine` (the flags come from `engine/desktop-engine.json`), with `BYX_PROFILE=desktop`, `BYX_DATA`, `PORT=0` and a 256-bit
  `BYX_LAUNCH_SECRET` (hex) made for each launch, and no inherited `NODE_*`, `BYX_*` or `PORT`. HOME is the person's real one: the CLIs' logins,
  the library and memory are there (the desktop profile keeps Byx's own state in `BYX_DATA` and never reads a Server's 2FA files). Its stdin is a pipe
  that stays open; closing it is the signal to stop.
- Ready: the engine prints `BYX_READY <port>` on stdout once it listens on 127.0.0.1. Its log is `<data>/logs/engine.log` (the engine rotates it);
  what it prints before that, and the shell's own notes, go to `<data>/logs/engine-console.log` (one old copy kept past 5 MB).
- The window opens once the engine is ready (`--tray` starts without it). Its initialization script sets `window.__BYX_DESKTOP__` (the engine's
  base URL and the `X-Byx-Launch` header) before the console's scripts run (`web/src/lib/transport.js`). Closing it destroys the webview; the tray
  icon (click, or "Open Byx") builds a new one. After an engine restart an open window is built again on the new port and secret.
- Notifications: the shell gets a one-time ticket (`POST /api/local/ws-ticket` with the secret and the app Origin) and holds its own `/ws`; each
  `v2_notify` becomes a native notification, window open or not, except while the window has the focus (the console shows it there). It
  reconnects after an engine restart.
- If the engine stops on its own it is restarted, at most 3 times a minute (and at most 3 failed starts in a row); after that a dialog
  says so and it stays down.
- Quit (the tray's "Quit Byx", or Settings > This app in the window) first asks the engine how many chats run (`GET /api/local/running`, desktop
  only) and, when any do, asks "N chats are running. Quit stops them." (Quit / Cancel; on macOS and Linux "them too", since tmux would otherwise
  keep them). Then it writes the line `quit` to the engine's stdin and closes it, waits up to 3 s for it to stop, then kills it. On that
  line the engine stops its chats (tmux sessions included) before it exits. Only this confirmed Quit sends `quit`: any other exit of the app (or an
  update) only closes stdin, so tmux chats keep running. On Windows the engine runs in a job object, so its PTYs end with it, and the engine ends if the shell dies. On Linux the engine ends if the shell dies too (its stdin closes), but chats run in tmux (socket
  `byx-desktop` under `<data>/terminals/tmux`): they outlive an engine crash and an in-app update (`Engine::stop_for_update` only closes stdin), and the next engine re-attaches them.
- macOS: an app started from Finder, the Dock or `open` gets launchd's bare PATH and no locale. At start the shell reads the PATH of the
  person's login shell once (`$SHELL -l -i`, 5 s at most), so CLIs under nvm or a custom npm prefix are found. The engine's PATH keeps the
  login shell's and the person's own entries first, then `~/.local/bin`, Homebrew and MacPorts ahead of the system folders, then the bundled node's folder (for
  `#!/usr/bin/env node` CLIs); LANG is `en_US.UTF-8` when no locale is set. Chats run in tmux (socket `byx-desktop`) when tmux 3.2 or
  newer is found, as on a Server; without tmux they run directly under the engine and end when it stops. The tray's Quit stops the engine as
  described above; whether Cmd+Q, Dock Quit and a quit Apple Event take the same path (or are held by the shell's exit guard) has not been checked
  on a Mac yet. Clicking the Dock icon with no window open builds one.
- Start at login, in the tray: off by default; the tray's check item and Settings > This app turn it on or off (the official autostart plugin:
  the HKCU Run key on Windows, a LaunchAgent on macOS, an XDG autostart entry on Linux, each starting Byx with `--tray`).
- `pick_folder` is "Browse…" for a project folder: the OS's own folder dialog (File Explorer, Finder, GTK on Linux), shown from Rust with the dialog
  plugin, so the window gets no `dialog:*` permission. It takes nothing and answers the chosen path or nothing.
- The window may call three of the shell's commands and nothing else (`build.rs` lists them, `capabilities/default.json` grants them):
  `start_at_login`, `set_start_at_login`, `quit_app` (`web/src/lib/shell.js`). No plugin permission is granted.

- Hardening: the window shows only the bundled console (`on_navigation` refuses every other page, `on_new_window` refuses every new window); links to other
  sites go through `open_external` (one of the few commands the window may call), which opens an https link to a web site in the system browser after
  `policy::external_url`'s check (the console checks first, `web/src/lib/firstRun.js`). The command allow-list is `policy::COMMANDS`, `commands.in`
  (`build.rs`'s `AppManifest::commands`), `generate_handler!` and `capabilities/default.json`, kept equal by `test/desktop-config.test.js` and, in
  debug and test builds, by `cargo test` and a check at start. The isolation pattern is
  on; `freezePrototype` is off because the bundled xterm.js throws at load with a frozen `Object.prototype` (the test says when it can go on).
  The CSP's `frame-src` allows only the isolation frame's own origin: `tauri.conf.json` says `'none'`, and at start `main.rs` `context()` swaps in
  that origin (`http://isolation-<id>.localhost` on Windows, `isolation-<id>:` elsewhere; the id is made at build time). Tauri adds it only to
  `default-src`, which a `frame-src` overrides, so it has to be named there.
- First run (desktop only): New chat shows which of claude, codex and copilot are installed (`GET /api/v2/clis`, `src/desktop/clis.ts`), with the
  official install command and link for a missing one and "Check again"; nothing is installed. The first chat needs a folder picked on purpose.
  A Server answers the same route, and its Web console's New chat shows the short "CLIs on this Server" list (no first-run cards).
- Updates: Byx Desktop looks for a newer version by itself (at start, then at most every 6 hours; Settings > Updates has the off switch) and rings What's new; Download and install is in the banner there, and "Check for updates" in the tray also works (the M3 posture, with a per-user NSIS install). The feed is the `desktop-updates` release of the public repo
  `svumo/Byx`. The feed and the public key are in `tauri.conf.json` (`plugins.updater`); the key there
  is the owner's real update key (id `03C39B35976FDC11`). Releases: `RELEASING.md` and `scripts/release/`.
- Linked Servers (Settings > Linked Servers): the console checks the Server's `GET /api/hello`, the shell makes a key pair (OS keychain,
  service `io.github.svumo.byx.device`, one item per Server) and asks to pair; the code shown is approved on the Server's Security page.
  The window may call the six `server_*` commands (part of `policy::COMMANDS`); it gets 15-minute tokens, never the key.
  Linux builds need `libdbus-1-dev` (Secret Service).

Not done yet: Windows code signing; macOS Developer ID signing and notarization (macOS builds are ad-hoc signed for now); whether Quit may leave tmux chats running on macOS/Linux (M7).
