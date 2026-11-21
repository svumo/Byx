# Changelog

All notable changes to this project are recorded here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project aims to follow [Semantic Versioning](https://semver.org/).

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

[1.0.0]: https://github.com/svumo/Byx/releases/tag/v1.0.0
