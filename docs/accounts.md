# Accounts: several logins, one console

Byx runs the real command line tools (`claude`, `copilot`, `codex`) in terminals on your own PC. Each tool keeps its login in a folder of its own. An **account** in Byx is just a name for one of those folders. Start a chat on an account and the terminal is launched with that folder, so it uses that login and no other.

That is how Byx handles more than one Claude subscription: you sign each one in once, with `claude` itself, in its own folder, and then pick one when you start a chat. The same goes for Copilot and Codex.

> **What Byx never does.** It never reads, copies, stores, proxies or sends a login. It never switches a chat from one account to another, rotates between accounts when a limit is near, or pools them. A chat stays on the login it started with, for good (also when you resume it). Every login you list must be your own. See [COMPLIANCE.md](COMPLIANCE.md).

## The built-in accounts

| Id | Tool | Login folder | Environment variable Byx sets |
|---|---|---|---|
| `default` | Claude Code | `~/.claude` | `CLAUDE_CONFIG_DIR` (kept as the server has it, if you set one) |
| `copilot` | GitHub Copilot CLI | `~/.copilot` | `COPILOT_HOME` |
| `codex` | OpenAI Codex CLI | `~/.codex` | `CODEX_HOME` |

With nothing configured you have these three. If a tool's program cannot be found when you start a chat, Byx says so in plain words and starts nothing. Install and sign in to each tool the normal way first (see [codex.md](codex.md) and [copilot.md](copilot.md) for those two).

## Adding more logins

### The simple way: Settings → Accounts

1. Open **Settings → Accounts** and press **Add an account**.
2. Pick the tool (Claude, GitHub Copilot or OpenAI Codex) and give the account a name, for example *Work*. Byx makes an empty folder for its login and lists the account in New chat straight away. No restart.
3. Press **Sign in**. Byx opens a chat on that account at its **Terminal** tab and you sign in inside the tool: Claude Code asks you to pick a text style and then to sign in (or type `/login`), Copilot asks you to trust the folder and then `/login`, Codex shows its own sign-in screen. The chat also shows a "not signed in" banner while the tool is on its sign-in screen.
4. When the tool shows its prompt, you are done. Pick the account in New chat. Add as many as you like, also several of the same tool.

The built-in accounts are on the same screen. Accounts added here can be renamed and removed. Removing one only forgets the name: the folder and the login in it are left alone, so adding the same name again brings the login back. "Use a folder I already have" points a new account at a login you already signed in somewhere else. Accounts added here are saved in `data/accounts.json`. Byx never reads what is in the folder.

### By hand

You can still list logins yourself. Both places below are read and added together with the ones from Settings (if an id is in both, the environment wins). List each extra login with a short id, a label and the folder it lives in. Either of two places works; the environment variable is read first.

**In the environment** (`BYX_ACCOUNTS`, comma separated, `id:Label:folder`):

```
BYX_ACCOUNTS=work:Claude work:D:\claude-work,home:Claude home:D:\claude-home
BYX_ACCOUNTS=work:Claude work:D:\claude-work,codex=cx2:Codex second:D:\codex-two,copilot=cp2:Copilot work:D:\copilot-work
```

A plain entry is a Claude login. A `codex=` or `copilot=` prefix makes it a login for that tool. The label may be empty, and a Windows folder may contain a colon (`D:\...`).

**In a file**, `data/accounts.json` (or the path in `BYX_ACCOUNTS_FILE`):

```json
{ "accounts": [
  { "id": "work",  "label": "Claude work",  "configDir": "D:\\claude-work" },
  { "id": "cx2",   "label": "Codex second", "configDir": "D:\\codex-two",   "kind": "codex" },
  { "id": "cp2",   "label": "Copilot work", "configDir": "D:\\copilot-work", "kind": "copilot" }
] }
```

Rules: an id is 1 to 20 letters, digits, `_` or `-`. `copilot`, `codex`, `new`, `me`, `all` and `everywhere` are reserved. An entry with the id `default` does not add an account, it only relabels the built-in Claude one (or points it at another folder). An entry that does not parse is ignored, never half-applied. Restart Byx after changing the environment variable.

### Signing a second login in

The Sign in button in Settings does this for you. To do it by hand, with the tool, once. For a second Claude login, in PowerShell:

```
$env:CLAUDE_CONFIG_DIR = "D:\claude-work"
claude          # then type /login
```

For Codex use `$env:CODEX_HOME` and `codex login`; for Copilot, `$env:COPILOT_HOME` and `copilot login`. You can also start a chat on the account in Byx and sign in on that chat's **Terminal** tab; Byx shows a "not signed in" message and does nothing else. The credential files stay in that folder, under your Windows user, and Byx never opens them.

## In the console

- New chat has an account picker.
- Each account has a colour, taken from a hash of its id, so it is the same on every device. It marks the chat in the sidebar and the Fleet view.
- The Context tab shows the account of the chat you are in.
- Models and modes are per tool: Claude has its aliases and modes, Codex and Copilot take a model name and a smaller set of modes. A model change on Codex or Copilot, and a mode change on any tool, restarts that terminal on the same conversation (Claude's model is changed in place).

## What a terminal gets (and does not get)

| | Claude Code | GitHub Copilot | OpenAI Codex |
|---|---|---|---|
| Login folder variable | `CLAUDE_CONFIG_DIR` | `COPILOT_HOME` | `CODEX_HOME` |
| Credentials from the host environment | API-key variables removed | `GH_TOKEN`, `GITHUB_TOKEN` removed | every `OPENAI_*` and `CODEX_*` variable removed |
| Reads the conversation from | its transcript | `events.jsonl` in its session folder | its `rollout-*.jsonl` session file |
| Live browser tab | yes | no | no |
| Permission prompts as cards | yes, through hooks | yes, read off the screen | yes, read off the screen |

The environment is cleaned so that a terminal cannot quietly bill a different credential than the login you chose. The one deliberate exception is a **custom provider** account (Settings), which is a Claude Code terminal started on purpose with the endpoint and key you entered.

## Choosing, not balancing

Byx does not look at your usage or limits (it makes no calls to Anthropic, GitHub or OpenAI), and it does nothing when a limit is reached except show you the tool's own message. If one login is out of room, you start the next chat on another of your own logins yourself, as you would in two terminal windows.
