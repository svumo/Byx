# Accounts: several logins, one console

Byx runs the real command line tools (`claude`, `copilot`, `codex`) in terminals on your own PC. Each tool keeps its login in a folder of its own. An **account** in Byx is just a name for one of those folders. Start a chat on an account and the terminal is launched with that folder, so it uses that login and no other.

That is how Byx handles more than one Claude subscription: you sign each one in once, with `claude` itself, in its own folder, and then pick one when you start a chat. The same goes for Copilot and Codex.

> **How many accounts?** Byx is made for the usual case: a work account and a personal one, or one each of Claude, Copilot and Codex. Do not add accounts to get more usage than one plan gives you. Anthropic's Usage Policy forbids using several accounts to get around limits or guardrails, and other providers have similar rules. That is why Byx has no automatic account switcher, and never will. Byx never uses these logins for a Workflow: they run on an API key or a custom provider only (see [COMPLIANCE.md](COMPLIANCE.md#workflows)).

> **What Byx never does.** It never reads, copies, stores, proxies or sends a login (no token or password). The only API keys it keeps are ones you type in yourself, for a custom provider or for Workflows. To tell accounts apart it shows the email (Claude) or GitHub user name (Copilot) each folder is signed in to, read on the machine Byx runs on from the tool's own settings file (`oauthAccount` in `.claude.json`, `last_logged_in_user` in Copilot's `config.json`); every other field is dropped at once and nothing is stored or sent anywhere but your own console. Codex keeps its login only in `auth.json`, next to its tokens, so that file is never opened: Byx only sees whether it is there. It never switches a chat from one account to another, rotates between accounts when a limit is near, or pools them. A chat stays on the login it started with, for good (also when you resume it). Every login you list must be your own. See [COMPLIANCE.md](COMPLIANCE.md).

> **What it reads inside a login folder, and when.** Your skills, instructions, commands, agents, MCP server settings and project memory are read only after you press **Scan my setup**, and never a login. That yes can be taken back at any time. Two things are read without it: the Library's skill list reads the name and description at the top of each `SKILL.md`, and Project memory, once you turn it on, lists `projects/` and reads the memory notes there. See [library.md](library.md#my-setup) and [ADR 0006](adr/0006-setup-scan-reads-login-folders.md).

## The built-in accounts

| Id | Tool | Login folder | Environment variable Byx sets |
|---|---|---|---|
| `default` | Claude Code | `~/.claude` | `CLAUDE_CONFIG_DIR` (kept as the server has it, if you set one) |
| `copilot` | GitHub Copilot CLI | `~/.copilot` | `COPILOT_HOME` |
| `codex` | OpenAI Codex CLI | `~/.codex` | `CODEX_HOME` |

With nothing configured you have these three. If a tool's program cannot be found when you start a chat, Byx says so in plain words and starts nothing. Install and sign in to each tool the normal way first (see [codex.md](codex.md) and [copilot.md](copilot.md) for those two).

## Adding more logins

### Folders you already have

If you already keep several logins in folders of your own (`~/.claude-work`, `~/.claude-personal`, `~/.codex-work`, `~/.copilot-work`; on Windows the same names under `%USERPROFILE%`), **Settings → Accounts** lists them under **Found on this computer**, and Byx Desktop's first run offers them next to its Accounts row. Each shows its folder and the email it is signed in to. Press **Add** and the folder becomes an account as it is, named after what follows the dash (change the name first if you like). Nothing inside the folder is copied, moved or changed. A folder counts when the tool made it: `.claude.json`, `.credentials.json`, or `settings.json` with `projects/` for Claude Code; `auth.json`, `config.toml` or `sessions/` for Codex; `config.json`, `settings.json` or `session-state/` for Copilot. A folder that only shares the name (a plugin's own folder, say) is not offered.

### The simple way: Settings → Accounts

1. Open **Settings → Accounts** and press **Add an account**.
2. Pick the tool (Claude, GitHub Copilot or OpenAI Codex) and give the account a profile name, for example *Work*. Byx makes a new, empty folder for it named after the profile (`~/.claude-work`, `~/.codex-work`, `~/.copilot-work`), so the tool and other programs find it the same way, and lists the account in New chat straight away. No other account's folder is touched. No restart.
3. Press **Sign in**. Byx opens a terminal at its **Terminal** tab that is already running the tool's own sign-in in that folder only: `claude auth login`, `codex login` or `copilot login` (on a Server, where your browser is on another machine, Codex and Copilot use their device code: `codex login --device-auth`, `copilot login --device-code`). A banner above it says which profile you are signing in as: "Sign in as Work: pick the account you want for Work".
4. When the tool says you are signed in, Byx checks which login the folder now holds. If it is a new login, the same chat goes straight on as a normal chat on that account (Claude Code, Codex or Copilot in that folder, named after the profile), so you can type at once; a short banner says "You're set up: Work is signed in as you@example.com" with **Hide** (it stays hidden for that chat) and a quiet "Wrong account? Sign in again". If it is the same login another profile already has, it says so ("This is the same login as Personal") and offers **Sign in again** instead of starting a chat, so two profiles never end up as one account by mistake; a sign-in that did not finish says so the same way. Settings → Accounts shows each account's email the same way and marks two that share a login.

The built-in accounts are on the same screen. Accounts added here can be renamed and removed. Removing one only forgets the name: the folder and the login in it are left alone, so adding the same name again brings the login back. "Use a folder I already have" points a new account at any other folder you already signed in. Accounts added here are saved in `data/accounts.json`.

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
- Each account has its own model list, read from its tool (Claude Code's catalogue file, `codex debug models`, `copilot help config`; no prompt, no timer). Added providers show the names in their own settings.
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

### Byx Desktop keeps your login folder variables

Byx Desktop starts its engine without the `PORT`, `BYX_*` and `NODE_*` variables it inherits (`NODE_EXTRA_CA_CERTS` stays). It does keep `CLAUDE_CONFIG_DIR`, `COPILOT_HOME` and `CODEX_HOME` on purpose: each one points at the login the CLI itself uses when you run it, and removing it would quietly move you to a different login. Byx only passes the folder on; it never opens the credential files in it.

On macOS, an app started from Finder or the Dock does not read your shell's rc files, so it sees these variables only when they are set with `launchctl setenv` (for example `launchctl setenv CLAUDE_CONFIG_DIR "$HOME/.claude-work"`), followed by starting Byx again.

### Share my setup between accounts

Settings → Accounts has one tickbox, **Share my setup between accounts**. Tick it and every account, of any of the three tools, starts with the same instructions, skills and MCP servers, so a second login is not a blank install.

| Shared item | Claude Code | GitHub Copilot CLI | OpenAI Codex CLI |
|---|---|---|---|
| Instructions (one file you write in Settings) | `CLAUDE.md` in the account's folder | `copilot-instructions.md` | `AGENTS.md` |
| Skills | `skills/` | `skills/` | `skills/` |
| Commands, agents | `commands/`, `agents/` | no | no |
| MCP servers (from `~/.byx/mcp.json`) | all of them | those with no secret in them | those with no secret in them |

How it works, and what it will not do:

- **The source** is one folder of yours, the store: `~/.byx/shared` (`BYX_SHARED` to use another, for example a folder you already keep your Claude files in), holding `instructions.md`, `skills/`, `commands/`, `agents/`. It is the same store Library > My setup adopts into ([library.md](library.md#the-store)); when you chose a folder of your own as the store there, Share my setup links from that folder. You can write the instructions in Settings, or copy one account's existing file into it with one button.
- **Files are linked, not copied**, and only the named items above. A folder gets a link (a junction on Windows), a file gets a symbolic link, or a hard link on Windows when symbolic links are not allowed there. Nothing is copied, so there is nothing to drift apart.
- **It never replaces anything an account already has.** A real file or folder, or a link you made yourself, is kept and shown as "has its own, kept". To move such an item into the store, adopt it in Library > My setup: that backs the original up, links it, and can be undone. Untick removes only the links Byx made (the ones that point into the shared folder), and never the shared files.
- **It never opens a login.** It looks only at those few names in each account's folder (is there a link, is there a file); it does not list the folder, and it does not read `.credentials.json`, `auth.json`, `config.json` or any session file for this.
- **MCP servers are passed when a chat starts**, not written into any tool's folder. While "Use only Byx's MCP servers" is on, Claude Code and Codex chats get the flags described in [mcp.md](mcp.md#use-only-byxs-mcp-servers) instead of these: `--mcp-config` for Claude, `--additional-mcp-config` for Copilot, `-c mcp_servers.<name>…` for Codex. A server whose definition holds a secret (an `env` value, a header, a `${VAR}`) goes to Claude only, which fills the secret in itself; Settings says why it was left out of the other two.
- **Chat history is not shared**, because each tool keeps its own and Byx does not rewrite it. For one conversation, use Carry on in a new chat above.
- **Project memory is shared only when you turn it on** (Claude accounts only, off by default). Claude Code keeps what it learned about a project in `projects/<project>/memory` in the account's folder, so a second account knows nothing the first one learned. With "Project memory" on, that folder is a link to the same project's folder in your memory store (`~/byx-memory`, the [Memory page](memory.md)) in every Claude account. The link is made when a chat starts in the project, and on "Check again" for projects that already have notes. An account's memory folder that holds notes is kept as it is until you press "Merge into shared", which moves the notes into the store: the same note twice becomes one, and two that differ are both kept (the incoming one as `<name>-<account>.md`, and its line in `MEMORY.md` points at that name). A merge is all or nothing per project: when the folder also holds something that is not a note (a folder, a link, another kind of file, a note whose name has a space in it), no note is moved and Byx names the project and what is in the way. A memory folder with no notes in it, only other files, is shown as "has other files, kept" and left alone. For this item Byx lists the names in each Claude account's `projects` folder and in its memory folders, and reads a note only to compare and merge it. Turning it off removes the links Byx made, which it keeps a list of (also when the store's folder cannot be reached), and never a link you made yourself; the notes stay in the store. It cannot be turned on while shared setup is off. On "Check again", notes that chats wrote through the links are committed to the store's own git history. There must be a memory store first: create it on the Memory page.
- Where a link cannot be made (for example a file on another drive on Windows without Developer Mode), the card says so and links nothing, instead of copying quietly.
- If you already link your accounts to a shared folder yourself, nothing changes: those links show as "your own link, kept".

Tested with real Claude Code: the extra MCP config merges with Byx's own, and a link set made in Byx's tests (temporary folders). Not yet tested with a signed-in Copilot or Codex: their flags and file names come from each tool's help output and docs, and Codex's personal `AGENTS.md` and `skills/` locations were not run against a live account.

## Choosing, not balancing

Byx does not look at your usage or limits (it makes no calls to Anthropic, GitHub or OpenAI), and it does nothing when a limit is reached except show you the tool's own message. When a plan's limit is reached, wait for it to reset, or move to a bigger plan or an API key. Do not use another account to keep going (see "How many accounts?" above).

### Carrying a chat on in a new chat

The **account chip** under the composer (the coloured name next to the model) opens a menu of your accounts. Picking one starts a **new chat** on that account, in the same folder, whose first message is a short note: where the old chat ran, its last turns, and the summary the old chat wrote if it had compacted itself. The old chat is not touched, stays open on its own login and keeps its own history. It works the same way from and to Claude, Copilot and Codex chats, and the note says which tool and account each side is.

- It happens only when you press it. Byx does not decide when, and does not look at limits to offer it.
- It is a note, not a transfer: the new chat does not have the old one's memory, tool results or files read. For a long job it is a way to pick the thread up, not a copy of the conversation.
- The same account is in the menu too (marked "same account"): a fresh chat that starts with the note, which is the nearest thing to a compact start.

## Find Chrome browsers

**Settings → Accounts → Find Chrome browsers** lists, under each Claude account, the Chrome browsers connected to it through the Claude in Chrome extension: name, OS, whether it is on the computer Byx runs on and since when (each left out when Claude Code does not say). It only lists; it does not pick, open or drive a browser. Claude Code 2.1.358 does not say whether a browser is on this computer, only when it runs another operating system, so the place is often left out. Under WSL another operating system proves nothing (Chrome runs on Windows), so it is left out there too. Any change to the accounts, a rename too, clears the list; if that happens while a check runs, the page says so. The first check after the computer starts can take 15 seconds or more; the button shows a spinner until it ends.

Only when you press it, Byx starts the official `claude` with `--claude-in-chrome-mcp` in each signed-in account's folder for a few seconds, without a terminal, and asks for that one list. No prompt is sent. `claude` itself contacts Anthropic with that account's login, and Byx reads no token. The answers stay in the open page and are not saved.

| It says | What it means |
|---|---|
| No connected browser found | Claude Code answered with an empty list. Check that Chrome is open and the extension is signed in to this same account. |
| Claude Code could not reach Chrome | `claude` said the extension is not connected. Byx asks a few times first, as `claude` may still be connecting; with Chrome closed that takes about 25 seconds. |
| The Claude extension asks for a new sign-in | `claude` got an authentication error. Open the extension in Chrome and sign in to this same account. Byx does not ask again by itself. |
| Not checked: no Claude sign-in | The account's folder holds no login, so nothing was started. |
| Not checked: API key or another service | The folder has its own key, key helper, Bedrock, Vertex, Foundry or another endpoint, or its settings cannot be read, so nothing was started. |
| Claude Code did not answer in time | No answer within 25 seconds. Try again. |
| This Claude Code could not list browsers | An error or an answer Byx does not understand. Updating Claude Code may help. |
| Claude Code was not found | There is no `claude` on the computer Byx runs on. |

The `--claude-in-chrome-mcp` flag is not documented by Anthropic and can change or stop working with any Claude Code update.

## Crosstalk

[Crosstalk](https://github.com/svumo/claude-crosstalk) is a separate plugin, not part of Byx. It works with normal Claude plans and with API accounts. It lets your Claude Code sessions on this computer send each other messages, also between your accounts. **Byx itself never sends a prompt on its own. Crosstalk does:** a message from another session can wake a chat and use that account's plan without you typing. An idle chat can be woken up to 25 times in a row. Messages are plain text on disk.

Settings → Crosstalk (also offered on the first run): **Set up** asks each Claude account what it has, then **Install** works per account, with **Update** and **Remove** in the account's ⋯ menu. Restart open chats on the account afterwards. Remove keeps the messages and settings in the shared folder (`~/.claude-crosstalk`). A copy from another source, or one for a single project, is left alone. A signed-out account must sign in first. On an account with its own key or service, messages that wake a chat are billed to it.

**Usage guard.** From Crosstalk 1.10.0 each account has a switch, **Stop near limit**. An older version has one setting for all accounts; the page says it needs an update. Switching it off and on again keeps a percentage you set yourself, until Byx restarts. On a computer that never had Crosstalk, Byx starts the guard off. Byx cannot see `CLAUDE_CROSSTALK_USAGE_STOP` set outside its own environment, or a session's own `/crosstalk usage here`. See [adr/0008](adr/0008-crosstalk-plugin.md).

## Set up Chrome and Open Chrome

Byx Desktop only, for Google Chrome. **Settings → Accounts → Set up Chrome** on a Claude account lists your Chrome profiles; you confirm which one belongs to it. A single profile with the account's email is preselected. Two accounts can share a profile only when they hold the same Claude login.

- **Read, only on a press or a chat request you approve:** `Local State`, Chrome's own settings file, of which Byx keeps only each profile's folder, name and email, and whether the Claude extension's folder exists in a profile. Nothing inside the extension is listed or read.
- **Saved:** `chrome-matches.json` in Byx's data folder, owner-only: account id, profile folder and Chrome name. No email. Removing the account drops its match.
- **Open Chrome** has the app start that profile, then asks the account's browser list (as Find Chrome browsers does) until about 30 seconds after (about 10 when a browser that may be on this computer was already listed), so up to about a minute in all. It says connected only for a browser that was not listed before or has a newer connected-since time, and never for one known to be on another computer. The first read holds up the opening for 4 seconds at most: with Chrome closed `claude` waits much longer before it answers. A browser that shows up after such a read is reported as connected now, not as new. When a connected-since time is missing or the reads fail, it says it could not check; it never compares those times with this computer's clock. Right before asking the app, the account, the profile and the sharing rule are read again, and the app refuses a profile folder that is missing or a link.
- **Get the extension** and **Open sign-in page** only open the extension's Chrome Web Store page or claude.ai in that profile.
- The app starts Chrome, not the engine: on Windows everything the engine starts is closed when Byx quits.
- Snap, Flatpak, Chromium and WSL are not supported.
- A Chrome data folder moved by the `UserDataDir` policy is not found: Byx reads the usual folder. On Linux, with `CHROME_USER_DATA_DIR` or `CHROME_CONFIG_HOME` set, setup says it is not supported.
- **From a chat:** a Claude Code chat on a matched account has `open_my_chrome`, from its next start. Claude Code asks you every time, and Byx opens nothing unless it saw that question (good for 6 minutes, counted again when the question is left to the Terminal tab; a refusal, Stop, an interrupt or the chat moving on ends it sooner). A turn stopped before Chrome is started opens nothing. Each such call is noted in the audit log with the account's id in Byx only. The answer names no profile or email. The question covers this tool only: a chat that may already run commands could start Chrome itself.

## What each tool gets in Byx

| | Claude Code | GitHub Copilot CLI | OpenAI Codex CLI |
|---|---|---|---|
| Several accounts, Settings → Accounts, sign-in chat | yes | yes | yes |
| Chat view of the conversation, follow-up queue, Stop | yes | yes (Ctrl+C) | yes (Esc) |
| Permission questions as cards | yes (plus its question forms and plan approval) | yes | yes (read off the screen, hand-made fixtures only) |
| Model and mode chips | model typed as `/model`; plan, asks first, edits allowed, auto, bypass | model is a launch flag (restart); plan, asks first, bypass | model is a launch flag (restart); plan, asks first, bypass |
| Compaction shown in the chat | yes | yes | yes |
| Context window in the header | yes | yes | yes |
| Tokens and an API-price cost estimate | yes | tokens only | tokens only |
| "Hit its usage limit" banner | yes (from Claude Code's own hook) | no: read the Terminal tab | no: read the Terminal tab |
| Carry on in a new chat, to any account | yes | yes | yes |
| Live browser tab | yes | no | no |
| Skills and library attachments (a text note to the chat) | yes | offered, not checked against Copilot | offered, not checked against Codex |
| Earlier chats (read-only history of the old agent) | yes | no | no |
