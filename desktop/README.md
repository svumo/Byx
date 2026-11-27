# Byx Desktop (shell)

The Tauri v2 shell of Byx Desktop: a tray app whose window shows the bundled Web console (`public/v2`), and which runs the Byx engine on this
computer with the official Node binary bundled next to it. Design: process architecture and lifecycle (the shell spawns and supervises the
engine, closing the window goes to the tray, Quit stops the engine).

Status: an internal Windows build, unsigned. The engine does not have its desktop profile yet, so the shell starts it with a clearly marked
temporary environment (a placeholder `BYX_ALLOWED`, a private HOME inside Byx Desktop's data folder) and the window's console is not
connected to it yet (that needs the web transport layer and the local auth gate).

## What is here

| Path | What |
|---|---|
| `package.json` | the pinned Tauri CLI and the build scripts |
| `scripts/assemble.js` | makes `engine-dist/` (the engine's runtime files, production dependencies, no `.pdb`, pre-stripped `.ts`) and `node/` (the node running the script) |
| `scripts/tshook.js` | the loader hook that serves the pre-stripped `.ts` files (copied into `engine-dist/`) |
| `src-tauri/src/main.rs` | window, tray, Quit, single instance |
| `src-tauri/src/engine.rs` | spawning and supervising the engine |
| `src-tauri/src/policy.rs` | pure rules with unit tests: restart budget, ready line, navigation lock |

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

- The shell spawns `<resources>/node/node.exe --optimize-for-size --max-semi-space-size=1 --require tshook.js server.js` in
  `<resources>/engine`, with a 256-bit `BYX_LAUNCH_SECRET` made for each launch, no inherited `NODE_*` or `BYX_*` variables, and
  `BYX_DATA` in `%LOCALAPPDATA%\Byx\data`. Its stdin is a pipe that stays open; closing it is the signal to stop.
- Ready: with an engine that prints `BYX_READY <port>` (or `BYX_READY {"port":...}`) it gets `PORT=0`; an older engine gets the fixed
  loopback port 47123 and counts as ready on its `byx on 127.0.0.1:47123` line. `assemble.js` records which in `engine-dist/desktop-engine.json`.
- The window opens once the engine is ready (`--tray` starts without it). Closing it destroys the webview; the tray icon (click, or
  "Open Byx") builds a new one.
- If the engine stops on its own it is restarted, at most 3 times a minute (and at most 3 failed starts in a row); after that a dialog
  says so and it stays down.
- Quit closes the engine's stdin, waits up to 3 s for it to stop, then kills it. Today's engine does not watch its stdin yet (the startup
  contract adds that), so an engine without the ready line is killed at once. On Windows the engine runs in a job object, so its PTYs end with it, and
  the engine ends if the shell dies.
- The engine's console output goes to `%LOCALAPPDATA%\Byx\data\logs\engine-console.log` (one old copy kept past 5 MB).

Not done yet: the "chats are running" question on Quit, the "start at login" setting (off by default), the Tauri isolation pattern,
handing the port and secret to the window, native notifications, signing.
