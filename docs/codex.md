# OpenAI Codex

New chat can start an **OpenAI Codex CLI** terminal next to the Claude Code and Copilot ones. The real `codex` runs in a pseudo-terminal on your PC under the login it already has. Byx reads Codex's own session file to show the conversation as a chat, and reads its screen to show approval questions as cards.

> **How well is this tested?** The Codex support was written **without a Codex account**. It is built from OpenAI's open-source Codex CLI sources, the public description of its session files, and the unauthenticated `codex` program (version 0.171.0: its `--help`, its start-up and its sign-in screen). It has **not** been run against a signed-in Codex session. What *has* been run for real, with that same unauthenticated 0.171.0 binary: starting it in a terminal under its own `CODEX_HOME`, recognising its sign-in screen (the chat shows "This account is not signed in"), and two accounts keeping to their own folders. The automated tests use hand-made session lines and screens laid out from those sources, not captures (see [test/fixtures/codex-term/README.md](../test/fixtures/codex-term/README.md)). Expect rough edges, and please [open an issue](https://github.com/svumo/Byx/issues) with what you see. Reports and real captures from someone with a Codex login are the most useful thing you can send.

## Set up

1. Install it yourself: `npm i -g @openai/codex`. Set `BYX_CODEX_BIN` to its full path if Byx cannot find it.
2. Sign in once. Either in a terminal with `codex login`, or from Byx: **Settings → Accounts → Sign in** on the OpenAI Codex card opens a terminal already running `codex login` in that account's folder (`codex login --device-auth` on a Server). Byx never reads, stores or forwards the login, and never opens `auth.json`.
3. Restart Byx if it was running, then pick **OpenAI Codex** in New chat.

Byx works with Codex 0.171 or newer. Older versions are unlikely to have the flags it uses.

## Several Codex logins

Give each login its own folder and list it, with a `codex=` prefix or `"kind": "codex"` (see [accounts.md](accounts.md)):

```
BYX_ACCOUNTS=codex=cx2:Codex second:D:\codex-two
```

You can also add it in **Settings → Accounts** (pick OpenAI Codex, give it a name; Byx makes the folder) and press **Sign in**. Or sign in yourself with `$env:CODEX_HOME = "D:\codex-two"; codex login`. A chat on that account is launched with that `CODEX_HOME` and nothing else. If `CODEX_HOME` is already set for the Byx process, the built-in `codex` account uses that folder.

## How a Codex chat is started

| Choice in Byx | What Byx passes to `codex` |
|---|---|
| Ask each time (default) | `--sandbox workspace-write --ask-for-approval on-request` |
| Plan | `--sandbox read-only --ask-for-approval on-request` |
| Bypass | `--dangerously-bypass-approvals-and-sandbox`, **only** when the host sets `BYX_ALLOW_BYPASS=1` (Byx Desktop: its "Allow Bypass perms" switch) |
| Model | `--model <name>`. "Auto" passes no model, so Codex uses your own config. Otherwise a name from the account's list (any well-formed name while no list could be read) |
| Always | `--no-daemon` (each terminal on its own, under its own login), and `-c check_for_update_on_startup=false` (so an update prompt does not stop a chat before it starts) |

Byx creates the `CODEX_HOME` folder before it starts Codex (Codex exits if the folder is missing). It does not pass `--add-dir`: with an untrusted folder Codex's sandbox ends up read-only, and it then refuses to start with that flag.

The mode names are Byx's: they are a build choice that maps onto Codex's sandbox and approval settings, not Codex's own names. "Accept edits" does not exist for Codex. Changing the model or the mode restarts the terminal and resumes the same conversation.

## How the conversation is found

Codex chooses its own session id and writes its session file (`<CODEX_HOME>/sessions/YYYY/MM/DD/rollout-<time>-<id>.jsonl`) only when you send the first message. So Byx looks for a new file whose recorded folder is the chat's folder and that appeared after the terminal started, and then keeps following it. Resuming a chat runs `codex resume <id>`. A chat that never had a message has nothing to resume and starts fresh.

**Known edge:** if you start two new Codex chats in the **same folder** and neither has had its first message yet, Byx can pair the two session files the wrong way round. Send the first message in one chat before starting the other, or use different folders.

## What shows in the chat

Your messages, Codex's replies and its thinking summaries, tool calls (shell commands, patches, web search) with their results, turn end and duration, and context use. Text Codex adds to the conversation itself (AGENTS.md, environment details, instructions) is hidden. There is no price: a ChatGPT plan is not billed per token, so the Context tab shows tokens and the context window only.

Approval questions ("Would you like to run the following command?") are read off Codex's screen and shown as a card with the command; Yes, "Yes, and don't ask again" and No map to the three buttons. A refusal is sent as Esc. This is the part most likely to need a fix once someone tries it with a live session, and the Terminal tab always works.

Esc stops a turn (Ctrl+C is Copilot's key). Codex terminals do not get the live browser tab, and Byx does not answer Codex's own start-up questions (for example the Windows sandbox setup, if Codex asks it): answer those in the Terminal tab.

## The model list

Byx runs `codex debug models` with the account's `CODEX_HOME` (`--bundled` if that fails) and shows the listed models. The bundled list can lack newer models, so it never replaces a full list, a model it lacks still starts and resumes, and the full list is tried again when a list is asked for 10 minutes later. No prompt is sent and there is no timer: it runs when a list is asked for and is over a day old or Codex's version changed, or on Refresh. Without `--bundled`, Codex may contact OpenAI under its own login to refresh its list.

## What Byx does not do with Codex

It never reads `auth.json`. `config.toml` is read only after you press **Scan my setup**, and then only its `[mcp_servers.*]` tables: for the setup map, when you adopt a server, and, while "Use only Byx's MCP servers" is on, for the server names when a Codex chat starts (see [mcp.md](mcp.md)); it is never written. The same yes lets the scan read `AGENTS.md` and `skills/` in the folder ([library.md](library.md#my-setup)). Apart from that, from the login folder it reads session files only: a chat's own, to show that chat (plus the first line of recent ones, to find which file a new chat is writing), and, to find your projects during first-run and Settings discovery, the first 16 KB of each `sessions/**/rollout-*.jsonl`, for the folder. It does not call OpenAI, does not use the Codex SDK or app server, does not run `codex exec` or any headless run, and does not choose or switch logins for you. Every `OPENAI_*` and `CODEX_*` variable of the Byx process is removed from the terminal's environment (then `CODEX_HOME` is set to the chosen login's folder), so a key in your environment cannot silently replace the login you picked. Read [OpenAI's terms](https://openai.com/policies/) for yourself; see [COMPLIANCE.md](COMPLIANCE.md).

"OpenAI", "ChatGPT" and "Codex" are trademarks of OpenAI. Byx is not affiliated with, endorsed by or sponsored by OpenAI.

Code: `server/codex-session.js`, `server/codex-events.js`, `v2/codex-transcript.js`, `server/terminals.js`, `v2/dialog.js`.
