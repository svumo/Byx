# Byx Desktop (shell)

The Tauri v2 shell of Byx Desktop: a tray app whose window shows the bundled Web console (`public/v2`), and which runs the Byx engine on this
computer with the official Node binary bundled next to it. Design: process architecture and lifecycle (the shell spawns and supervises the
engine, closing the window goes to the tray, Quit stops the engine).

Status: an internal Windows build, unsigned. The shell starts the engine on its desktop profile (`BYX_PROFILE=desktop`) and hands the window's
console the engine's address and per-launch secret; the shell keeps a connection of its own for native notifications.

## What is here

| Path | What |
|---|---|
| `package.json` | the pinned Tauri CLI and the build scripts |
| `scripts/assemble.js` | makes `engine-dist/` (the engine's runtime files, production dependencies, no `.pdb`, the pre-stripped `.ts` cache from `prestrip.js`, `desktop-engine.json` with the node flags) and `node/` (the node running the script) |
| `src-tauri/src/main.rs` | window (with the console's engine hand-off), tray, Quit, single instance, native notifications |
| `src-tauri/src/engine.rs` | spawning and supervising the engine |
| `src-tauri/src/notify.rs` | the shell's own engine connection: WS ticket, `/ws`, `v2_notify` to native notifications, reconnecting after a restart |
| `src-tauri/src/linked.rs` | Linked Servers: the six window commands, the device keys in the OS keychain, the challenge-response and the 15-minute tokens in memory, the list in `<app data>/linked-servers.json` |
| `src-tauri/src/device.rs` | pure rules with unit tests: the `*.ts.net` address, the Ed25519 key and its proof, the token cache, the Server's answers, the list file |
| `src-tauri/src/policy.rs` | pure rules with unit tests: restart budget, ready line, node flags, navigation lock, the hand-off script, the ticket request and answer, `v2_notify` |

## Build (Windows)

Needs: Rust (MSVC toolchain) with the Visual Studio C++ build tools, Node 24 (its `node.exe` is the one bundled), WebView2 (part of Windows 11), git.
From a git checkout of the repo:

```
cd desktop
npm ci
npm run build          # node scripts/assemble.js, then tauri build
```

The installer lands in `src-tauri/target/release/bundle/nsis/` (or under `$CARGO_TARGET_DIR` when that is set). The first build compiles
every crate and takes several minutes. `cargo test` in `src-tauri/` runs the shell's unit tests; `npm test` at the repo root checks
`tauri.conf.json` and the capability (`test/desktop-config.test.js`).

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
- Quit closes the engine's stdin, waits up to 3 s for it to stop, then kills it. On Windows the engine runs in a job object, so its PTYs end with
  it, and the engine ends if the shell dies.

- Linked Servers (Settings > Linked Servers): the console checks the Server's `GET /api/hello`, the shell makes a key pair (OS keychain,
  service `io.github.svumo.byx.device`, one item per Server) and asks to pair; the code shown is approved on the Server's Security page.
  The window may call only the six `server_*` commands (`build.rs`, `capabilities/default.json`); it gets 15-minute tokens, never the key.
  Linux builds need `libdbus-1-dev` (Secret Service).

Not done yet: the "chats are running" question on Quit, the "start at login" setting (off by default), the Tauri isolation pattern, signing.
