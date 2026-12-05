# 0001. Byx Setup wraps the NSIS installer

Status: accepted (2026-12-05). Windows only.

## Context

The first thing a new Windows user saw was the stock NSIS wizard. Byx Desktop installs per user (no admin prompt), and its in-app updater takes the
signed NSIS installer and runs it in passive mode.

## Decision

Ship a second small Tauri app, **Byx Setup** (`desktop/setup/`, `Byx-Setup.exe`), as the download for new Windows users. It embeds the NSIS installer
at build time and runs it silently (`/S /D=<folder>`); removing runs the installed `uninstall.exe /S`.

- The NSIS installer stays the only install engine and the updater artefact. `latest.json`, the signatures and the passive update do not change.
  `Byx-Setup.exe` is download only, under a fixed name, with no update key and no `.sig`.
- Setup runs as the person, never elevates, never ends a running program, and takes no silent or automation flag: only `--uninstall`.
- Progress is measured against a manifest made at build time and stops at 95% until the installer has exited 0 and the program, the Start-menu
  shortcut and the uninstall key are all there.
- The only folder it may delete is Byx Desktop's data folder, only when asked.
- Apps & Features keeps the stock NSIS uninstaller; the branded Remove screen is in `Byx-Setup.exe` only, and Byx Desktop gains no uninstall command.

## Considered

- **Theming the NSIS wizard:** its pages cannot be made to look like Byx.
- **A custom install engine** (copying files and writing the registry ourselves): two engines to keep alike, and updates would still need NSIS.
- **Sending updates through Setup too:** more to download and to sign, for a passive box that already works.
- **Downloading the installer when Setup runs:** a second thing to verify, and it needs the network. Embedding costs only size.

## Consequences

- The Windows release builds twice (NSIS, then Setup), and Setup is a second crate with its own lock file and licence notices to look after.
- Setup relies on the NSIS installer's behaviour (silent mode, `/D=`, the uninstall key, the shortcut), so an update of the Tauri CLI needs the
  Windows smoke test again.
