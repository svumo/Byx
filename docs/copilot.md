> **STALE DOCUMENTATION — to be replaced.**

# Copilot

New chat can start a GitHub Copilot CLI terminal next to Claude Code ones. It is chat-only and uses the login the `copilot` program already has on this machine.

- Install it yourself (`npm i -g @github/copilot`) and sign in once in a terminal. Set `BYX_COPILOT_BIN` if it is not on PATH. Byx never reads, stores or forwards a GitHub token; `GH_TOKEN` / `GITHUB_TOKEN` are dropped from the terminal's environment so Copilot's own login is used.
- The Copilot session log (`events.jsonl` under `~/.copilot`) is read only to show the conversation, token use and failures.
- Modes: plan, ask each time (default), and bypass only when the host sets `BYX_ALLOW_BYPASS=1`. The model is a launch flag; changing it restarts the terminal. Copilot terminals do not get the built-in browser.
- Custom providers (Settings) add other Anthropic-compatible endpoints as extra accounts; the key is read only when a terminal starts.

Code: `copilot-events.js`, `v2/copilot-transcript.js`, `terminals.js`, `v2/custom-providers.js`.
