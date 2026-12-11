# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added
- Byx Desktop with a Linked Server: a "One list" switch in the Chats header. On, Chats is one list of the newest chats across This computer and every Linked Server, with "Show N more". Off (the default), the groups for each machine stay as they were. The choice is kept in this browser.

## [2.0.1] - 2026-12-09

### Added
- Byx Desktop: an "Allow Bypass perms" switch in Settings > Approvals and audit. It is off by default. When on, new chats can use Bypass perms, and picking it on a running chat restarts that chat. Every change is in the audit log.

### Security
- Removing a passkey now asks for a fresh code, or a passkey you already have, the same as adding one.
- A flood of wrong codes no longer shuts passkey sign-in.
- "Cut off access" also stops notifications on every device.
- The live browser talks to Chrome over a pipe, not a debugging port, so no other program on the computer can attach to it.
- A saved provider key is only sent to the host it was typed for, and the connection test only connects to the address that was checked.
- Dependencies are pinned to exact versions.

## [2.0.0] - 2026-12-07

### Changed
- The server code moved into `server/`. `npm start`, installed services and Byx Desktop work as before.

The first public release of Byx: your own Claude Code, GitHub Copilot and OpenAI Codex, in a desktop app or on your own server.

### Added
- Zoom one chat's Chat or Terminal tab on its own, with the keyboard, the mouse wheel or a button in the chat header.
- Answer Claude Code's "do you trust this folder?" question from the chat.
- Fleet in Byx Desktop lists the chats on your Linked Servers and shows which ones are ready to look at.
- Byx Desktop on Windows scales up on screens larger than 1920x1080.
- Tests run on Windows, Linux and macOS for every change.
- A version tag builds the Windows (unsigned), Linux and Apple Silicon macOS installers into a draft release.

### Changed
- A plan from Claude Code shows as a plan card in Chat, with the plan and Claude's own three choices.
- The Fleet header says how many agents are live.
- Fleet rows no longer show a terminal's internal id.
- A Byx Desktop built before this release has to be updated by hand once, because the update address moved.
- Update Byx Desktop and your Linked Servers together, or they show a version note until both match.
- A new README, with development notes in [CONTRIBUTING.md](CONTRIBUTING.md).
- Unused code and leftover wording are gone.

### Fixed
- Ctrl+V on the Terminal tab pastes your own clipboard, and no longer sends ^V to the program.
- A message sent from Chat no longer goes to a background agent.
- A message waiting for your first sign-in is no longer failed just after you sign in.
- Split view no longer lags with three or four windows.
- Send stays at the far right in a split window while a chat is busy.
- First-run screens name the right tool and say what it needs.
- Settings › Servers no longer shows a stray "null".
- A Linked Server's badge no longer covers its name in the sidebar.
- Fleet says "just now" instead of "now ago".

### Security
- Adding a passkey or an authenticator app now asks for a fresh code, or for a passkey you already have.
- A used authenticator code stays refused after Byx restarts.
- The Files tab no longer shows a secret being set up when you keep it in your own location.
- A passkey change that cannot be saved is no longer shown as done.
- The security notes name the supported 2.x line and list the known limits.

## 1.x

- A web remote console for your own Claude Code terminals, over Tailscale and behind a second factor.
- GitHub Copilot and OpenAI Codex as terminal chats beside Claude Code.
- Fleet: every terminal in one view, with a way to stop them.
- Split view: several chats side by side, with tabs and your own layout.
- Accounts view: several logins of each tool, and you pick one for each chat.
- Linux and macOS service installs, with terminals on Linux that survive a restart through tmux.
- The Byx Desktop app, and Linked Servers to reach your other machines from it.
- Credentials: chats use secrets by reference from your password manager.
- Sync redaction: Copilot and Codex pictures and Copilot's encrypted reasoning are not sent.
- A redesign of the whole console.

[2.0.0]: https://github.com/svumo/Byx/releases/tag/v2.0.0
