# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to follow [Semantic Versioning](https://semver.org/).

## [Unreleased]

### Added

- A button at the top-left of every chat header and of the split view toolbar hides the left sidebar to give the chat more room, and brings it back (Ctrl+\ does the same, except inside the raw terminal). It was only reachable from the small icon at the bottom of the sidebar, and the way back appeared only once the sidebar was hidden.
- Split view: open up to four chats side by side (or stacked) and work in them at the same time. Each window is a full chat with its own tab strip (Chat, Context, Browser, Terminals, Files, Process), a grip to drag it to a new place, a close button and a "New chat" button; the toolbar above picks Auto grid, Side by side or Stacked and adds or exits the split. Open a chat beside the current one with the new button on a sidebar row or in the chat header. The layout is remembered per browser, and a phone still shows one chat at a time.
- A "Terminate session" button on the Process tab of a chat's side panel. The first click arms it ("Click again to terminate"), the second ends the terminal process; the chat stays in the sidebar and can be resumed.

### Fixed

- Tapping a push notification opened the Tasks inbox instead of the chat it was about. Every notification now carries the link of its own chat.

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

[1.1.1]: https://github.com/svumo/Byx/releases/tag/v1.1.1
[1.1.0]: https://github.com/svumo/Byx/releases/tag/v1.1.0
[1.0.0]: https://github.com/svumo/Byx/releases/tag/v1.0.0
