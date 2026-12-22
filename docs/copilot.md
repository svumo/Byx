# GitHub Copilot

New chat can start a **GitHub Copilot CLI** terminal next to the Claude Code and Codex ones. The real `copilot` runs in a pseudo-terminal on your PC under the login it already has. Byx reads Copilot's own session log to show the conversation as a chat, and its screen to show permission questions as cards.

## Set up

1. Install it yourself: `npm i -g @github/copilot`. Set `BYX_COPILOT_BIN` to its full path if Byx cannot find it.
2. Sign in once, in a terminal: `copilot login` (or `/login` inside a Copilot chat), or from Byx: **Settings → Accounts → Sign in** opens a terminal already running `copilot login` in that account's folder (`--device-code` on a Server). Byx never reads, stores or forwards a GitHub token; it shows the GitHub user name from Copilot's `config.json` so you can tell two logins apart.
3. Pick **GitHub Copilot** in New chat.

## Several Copilot logins

Give each login its own folder and list it, with a `copilot=` prefix or `"kind": "copilot"` (see [accounts.md](accounts.md)):

```
BYX_ACCOUNTS=copilot=cp2:Copilot work:D:\copilot-work
```

A chat on that account is launched with that folder as `COPILOT_HOME`. `GH_TOKEN` and `GITHUB_TOKEN` are removed from the terminal's environment, so Copilot's own login is the one used.

## Modes, model and what you see

- **Modes:** plan, ask each time (default), and bypass only when the host sets `BYX_ALLOW_BYPASS=1` (Byx Desktop: its "Allow Bypass perms" switch).
- **Model:** a launch flag. Changing it (or the mode) restarts the terminal and resumes the conversation. New chats start on **Auto**, passed as `--model auto`, so Copilot picks the model, not the default in your own Copilot settings. A chat already set to Auto gets the flag too the next time it restarts. A saved choice is kept.
- **Chat:** your messages, replies, tool calls with results, turn end, token use and failures, read from the session log (`events.jsonl` under `COPILOT_HOME`). Permission questions are read off the screen and shown as cards; a refusal is sent as Esc, because on Copilot's "No, and tell Copilot..." row a digit only moves the cursor.
- Ctrl+C stops a turn. Copilot terminals do not get the live browser tab, and Byx does not answer Copilot's own start-up questions (use the Terminal tab).

## The model list

Byx runs `copilot help config` with the account's `COPILOT_HOME` and reads the names under the `model` setting. No prompt is sent and there is no timer: it runs when a list is asked for and is over a day old or Copilot's version changed, or on Refresh. The list may include a model your plan cannot use.

## What Byx does not do with Copilot

It does not read tokens. In the login folder it reads your GitHub user name from `config.json` and a chat's own session log, to show that chat. Copilot chat history is not read to find your projects. It does not call GitHub, and does not run Copilot headlessly or choose logins for you. This is GitHub's tool under GitHub's terms, not Anthropic's: read [GitHub's terms](https://docs.github.com/en/site-policy) for yourself, and see [COMPLIANCE.md](COMPLIANCE.md).

"GitHub" and "GitHub Copilot" are trademarks of GitHub, Inc. Byx is not affiliated with, endorsed by or sponsored by GitHub.

Custom providers (Settings) are separate: they add other Claude-compatible endpoints as extra accounts for a *Claude Code* terminal; the key is read only when a terminal starts.

Code: `server/copilot-events.js`, `v2/copilot-transcript.js`, `server/terminals.js`, `v2/custom-providers.js`.
