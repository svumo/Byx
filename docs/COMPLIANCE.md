# Byx and the terms of the tools it runs

**This is not legal advice.** The author is not a lawyer. This page explains, in plain words, how Byx is designed with respect to Anthropic's published terms, and which passages you should read yourself. The terms change. Check the current versions before you rely on anything here. You are responsible for your own compliance.

Byx is unofficial. It is not affiliated with, endorsed by or sponsored by Anthropic, GitHub or OpenAI. The sections below are about Anthropic's terms, because Claude Code is what Byx was built for; [GitHub Copilot and OpenAI Codex](#github-copilot-and-openai-codex) have a section of their own at the end.

## What Byx does

- It starts the official, unmodified `claude` command line tool that **you** installed and signed in to, inside a pseudo-terminal on your own computer (Windows, Linux or macOS).
- It shows that terminal in a browser, so you can use your own session from your own devices, over your own private network (Tailscale).
- It lists Claude Code sessions that are already running on the machine (started outside Byx) and lets you attach to them.
- It shows files read-only, lists the SSH hosts you configured, and sends push notifications to your own devices.
- It has a live browser tab: a Chrome or Edge on your machine that the agent in **your** terminal can drive (through a small MCP server that Byx adds to that terminal) while you watch, and that you can take over. It runs signed out and cannot reach your private networks.
- It lists your skills, prompts, memory notes and MCP servers, and attaches them to a chat. It reads them from folders on your machine and never sends them anywhere itself.
- It can list more than one Claude login of **your own** (separate config folders). You pick one when you start a chat, and the chat stays on it.
- It can start GitHub Copilot CLI and OpenAI Codex CLI as terminals, each using the login its own program already has. Those are GitHub's and OpenAI's tools under their terms, not Anthropic's.
- It has Workflows, off until you turn them on: a short chain of steps (an AI step, your approval, a check such as your tests) that **you start by hand**, watch, and approve or stop. A workflow runs on an API key only, billed per use, never on a plan login (see [Workflows](#workflows)).
- It can point a Claude Code terminal at another service that speaks Claude's API (a "custom provider", for example DeepSeek or OpenRouter), using a key you enter for that service. Those requests go to that service, not to Anthropic.

## What Byx does not do

- It does **not** read, copy, store, proxy or send your Claude, GitHub or OpenAI login or tokens. Signing in is done by each program itself, in the normal way, outside Byx. Three things you set up yourself are different: a key you type for a custom provider is stored owner-only, so is a Claude API key you paste for Workflows, and Library > Credentials holds only references (never a value) that your password manager resolves when a chat starts.
- It has no model client of its own and makes no model calls itself (a Workflow's AI step is the official `claude` program making them). The one call Byx makes to Anthropic is the **Test** button of a workflow API key (Anthropic's model list), and only when you press it.
- **Chats** stay interactive and on your login: a person types in the terminal. Byx sends no prompt on a plan login without a person typing, and it runs nothing on a schedule, by webhook or when it starts. The non-interactive uses are a Workflow you start yourself on an API key, and narrow exceptions on your own login (one more is under [Crosstalk](#crosstalk)): **Find Chrome browsers** (Settings → Accounts). Only when you press it, the official `claude` runs for a few seconds in each signed-in account, without a terminal, and is asked which Claude in Chrome browsers are connected. No prompt is sent. `claude` itself contacts Anthropic with that account's login; Byx reads no token (see [accounts.md](accounts.md#find-chrome-browsers)). **Open Chrome** (Byx Desktop, beside it) repeats the same check for that one account, on a press or when you approve a chat's request, for up to about a minute, with no prompt. To set it up, Byx Desktop reads `Local State`, Chrome's own settings file, and keeps only each profile's folder, name and email (see [accounts.md](accounts.md#set-up-chrome-and-open-chrome)). A chat on that account can ask for the same open with `open_my_chrome`; you are asked every time.
- It does **not** switch, pool or rotate accounts for you, move a chat from one login to another, or spread work across several subscriptions. If you list several logins, they must be yours, and they are meant for the usual case of a work and a personal account, not for getting more usage than one plan gives. The one related thing is manual: the account chip of a chat can start a **new** chat on another of your own accounts, with a short note of the last turns. You press it, Byx never looks at limits to offer it, and the old chat stays on its own login (see [accounts.md](accounts.md#carrying-a-chat-on-in-a-new-chat)).
- It is **not** a hosted service, and it has no multi-user mode. One person, one machine, one subscription.
- It does **not** let anyone else use your login. Access is limited to the Tailscale identity and devices you allow, plus a second factor. A Byx Desktop can be paired with a Server only from a tailnet machine with your allowed login, after you approve it on the Server with a fresh authenticator code or passkey; pair your own computers only (see [SECURITY.md](../.github/SECURITY.md#paired-devices)). (The engine inside Byx Desktop, [below](#byx-desktop), answers only its own app on the same computer.)
- It does **not** poll your usage, limits or sign-in state. The usage numbers it shows come from the chat's own transcript on your machine.

For the model picker, Byx also reads the model catalogue Claude Code keeps in its own config folder (`cache/model-catalog/<organisation id>-*-cc.json`), picked by the organisation id in `.claude.json`. It is read only, sends nothing, and the id never leaves the server. The last good lists are saved in `<data>/model-lists.json`.

## Crosstalk

Crosstalk lets your Claude Code sessions on this computer send each other messages, also between your accounts. It is a separate plugin ([svumo/claude-crosstalk](https://github.com/svumo/claude-crosstalk)), not part of Byx, and it is off until you install it. **Byx itself never sends a prompt on its own. Crosstalk does:** a message from another session can wake a chat and use that account's plan without you typing.

Settings → Crosstalk installs, updates and removes it. Only when you press a button there (or on the first run's card), the official `claude` runs its own `plugin` commands for one account, without a terminal. No prompt is sent, and a question the CLI would ask is never answered for you.

Crosstalk has a usage guard of its own that can stop a session near its limit and offer to move the work to another account. Even with the guard off, a person can type `/crosstalk move`, and a session can open sessions on other accounts. Byx itself reads no usage or limits and moves nothing.

## Passages to read yourself

Section numbers and headings can move when the terms are updated, so search for the topic if you cannot find the number.

1. **Consumer Terms of Service, section 2 and section 3.** These cover how you may access the services. Look at what they say about automated or non-human access, and about sharing your account login or credentials with other people. Pairing a Byx Desktop with your Server is meant for your own computers: do not pair a device someone else uses.
2. **Claude Code documentation, section "Authentication and credential use".** This explains how Claude Code expects to be signed in, and what third-party tools may and may not do with subscription credentials.
3. **Usage Policy, the part on abusing the platform.** Look for what it says about routing requests through consumer subscriptions or circumventing limits. This matters most if you list several logins or use custom providers: keep every login your own, and do not use either to get around a limit. A paired Byx Desktop uses the Server's chats and logins; it does not add a subscription or spread work across accounts.
4. **Consumer Terms of Service, section 11.** Look at what it says about non-commercial use. As the author reads it, the consumer terms are meant for personal, non-commercial use. If you want to use Claude for work or for a business, look at Anthropic's commercial terms instead, and check what applies to you.

Please read the originals. Do not rely on this summary.

## Design decisions that follow from the terms

- **Official binary only.** Byx starts `claude` and nothing else in its place. It does not reimplement the client, patch it or send prompts to Anthropic's endpoints itself.
- **No token handling.** Byx never opens, copies or forwards credential files or tokens. To tell your accounts apart, Settings → Accounts shows the email (or GitHub user name) each login folder is signed in to, read locally from the tool's own settings file (`.claude.json`, Copilot's `config.json`); every other field is dropped and nothing is stored or sent. To know which Claude accounts bring their own key or cloud service, it also checks whether `settings.json` or `.claude.json` in that folder has one set. Only that yes or no is used: the key itself is never kept, shown or sent. Codex's `auth.json` holds its tokens, so it is never opened. To find your projects, Byx also opens Claude Code session files (`projects/<folder>/<id>.jsonl`, not `agent-*`) and Codex ones (`sessions/YYYY/MM/DD/rollout-*.jsonl`) in `~/.claude`, `~/.codex` and their `-<name>` siblings: the first 16 KB of each, only to find the folder each chat ran in. It keeps the folder path, a time and a chat count in memory, does this only for the first run and Settings' found list (never on a timer), follows no links inside those folders, and opens no credential, sign-in or settings file for it. (Showing a chat in Byx also reads that chat's own session file. While a Claude Code chat that Byx started is running, Byx also reads the new lines of its session file as they are written (it checks about twice a second) to count the sub-agents, background jobs and monitors it still has going; it keeps those counts and, for each piece of running work, its name (masked and cut short), state and start time, in memory. For this it also reads that chat's sub-agent files (`<session>/subagents/agent-*.jsonl` and `*.meta.json`), and, when you open the list or one sub-agent, their contents. All of it is read on this computer and goes only to your own devices that open Byx; nothing is sent anywhere else.) On macOS it never opens the Keychain, where Claude Code and Copilot keep their logins: no `security` command, and the Files tab refuses `Keychains` folders and keychain files. The environment given to `claude` is cleaned of API-key variables, so a terminal cannot quietly bill a different credential than the one you signed in with. (The one exception is a custom-provider terminal, which is started on purpose with the endpoint and key you entered for that provider.)
- **No automation on your plan.** Chats never get a prompt Byx made up to run on its own. A workflow runs only after you press Start, only on an API key, and waits for you at approvals, failed checks, permission questions and its limit. Push notifications only tell you that a session needs you or has finished. The live browser is driven by the agent inside your own interactive session, not by Byx.
- **Single user.** The security gate exists to keep it that way. Do not give other people access, and do not host it for other people.
- **No account pooling.** Byx has no feature that switches accounts, or moves work when a limit is near: it does not look at limits at all, and it has no automatic account switcher. A chat stays on the login it started with. Starting a new chat on another of your own accounts is something you do, by pressing the account chip (the new chat gets a short note); it is not triggered by anything.
- **No commercial hosting.** Byx is released for personal use on your own machine. It makes no promise that it is suitable for any other use.

## Workflows

Off until you turn them on in Settings > Workflows. A workflow is an ordered list of steps run one at a time.

- **Started by hand.** There is no timer, webhook, start when Byx starts, or start from another run. Nothing loops by itself. After a restart a run that was working is shown as interrupted and waits for Continue.
- **API key only.** An AI step runs on a Claude API key you added for workflows, or on a custom provider at a public address. Claude plan logins, Codex, Copilot, a Claude folder with its own key or endpoint, and any provider on this computer or your own network are refused when a run starts and again before every step. No setting turns that rule off. A plan token (`claude setup-token`) is refused as a key.
- **The official program.** Each AI step is one `claude -p` run of the Claude Code you installed, with a config folder of its own that is emptied before every step (only the transcript needed to resume stays). No user or project settings file is read and no hook runs, so neither a repository nor an earlier step can send your key elsewhere or approve a tool. Claude Code still reads the computer's managed settings; if those choose the sign-in, Byx starts no run and no step ([SECURITY.md](../.github/SECURITY.md#workflows)). The project's `CLAUDE.md` still applies. The key is given to that one process and masked in what it prints.
- **The address, not the route.** For a custom provider Byx checks that the address you configured is public, and drops a proxy on this computer or a private address from a step's environment. It cannot check where the provider, or a public proxy you set, sends the request on.
- **A limit.** 5 US dollars per run by default, shown live as an estimate. At the limit the run waits for you. Work already in progress can go slightly over.
- **Not a sandbox.** A step can do what Claude Code can do on your computer. Bypass is offered only where chats may use it, and neither Bypass nor a git worktree contains anything. A check runs the command you typed in your system's shell.
- **What a check can do.** A check gets no key, not `GH_TOKEN`, `GITHUB_TOKEN` or `OPENAI_API_KEY` either, and empty folders of its own for Claude Code, Codex, Copilot and `gh`, so they are not signed in there. The usual ways of starting `claude`, `codex` or `copilot` from the command are refused when saved and when run; not every way can be recognised. **Byx cannot police what a script inside a check does:** a script runs as you, and could reach a login on this computer another way. Do not put an AI tool in your tests. On macOS, where logins can sit in the Keychain, this has not been tested.

## GitHub Copilot and OpenAI Codex

Byx treats these two the way it treats Claude Code: it runs the official, unmodified program in a terminal on your machine, under the login that program already has, and a person types in it.

- It does **not** read, copy, store, proxy or send a GitHub or OpenAI login, token or API key. To find your projects (first run and Settings only), it reads the first 16 KB of Codex session files (`sessions/YYYY/MM/DD/rollout-*.jsonl` in `~/.codex` and `~/.codex-<name>`), for the folder each chat ran in, and keeps only the folder path, a time and a chat count in memory. Copilot's folder is not read for this. It does not call GitHub or OpenAI itself and has no model client for either.
- The terminal's environment is cleaned: `GH_TOKEN` and `GITHUB_TOKEN` for Copilot, and every `OPENAI_*` and `CODEX_*` variable for Codex (then `CODEX_HOME` is set to the login you chose), so a key in your environment cannot silently replace the login you picked.
- For the model picker it runs two official listing commands, `codex debug models` (with `--bundled` if that fails) and `copilot help config`, with no shell. No prompt is sent and no login file is opened. They run only when a list is asked for and is over a day old or the tool's version changed, or when you press Refresh: there is no timer and nothing at server start. Without `--bundled`, the official Codex program may contact OpenAI under its own login to refresh its list.
- It does not run either tool headlessly, through an SDK or app server, or on a schedule (no `codex exec`, no Copilot `-p`), and it does not switch, pool or rotate logins. If you list several logins of one of these tools, they must be your own, and a chat stays on the one it started with.
- **Share my setup between accounts** (Settings, off until you tick it) makes a link to a few named, non-credential items (instructions file, `skills`, `commands`, `agents`) in each account's folder, only where nothing exists yet, and removes only those links when you untick. It never opens or lists a login folder for this, never reads a credential, and passes MCP servers as launch flags. Nothing is sent anywhere by it.
- **Scan my setup** (Library, off until you press it, and you can take it back) reads the skills, instructions, commands, agents, MCP server settings and project memory notes inside each Claude Code and Codex account folder, to show them as one map. It never opens a login file (`.credentials.json`, `auth.json`) or a session file for this, never stores or shows a secret (only the names of the variables a server needs), never writes a tool's own settings file, and changes nothing until you press Adopt. Nothing is sent anywhere by it. See [ADR 0006](adr/0006-setup-scan-reads-login-folders.md).
- It reads each tool's own session file on your machine to show the conversation, and its screen to show permission questions. Nothing is sent anywhere by Byx.

Read the terms for yourself: [GitHub's site policies](https://docs.github.com/en/site-policy) (the Copilot and GitHub Terms) and [OpenAI's policies](https://openai.com/policies/) (the terms for ChatGPT and for Codex). As with Anthropic's terms, the author has not checked them against this use and this is not legal advice. Codex support in particular was built without a Codex account (see [codex.md](codex.md)).

## Byx Desktop

Byx Desktop is an app that runs Byx on your own computer with no Server (its source is in `desktop/`). It starts Byx's engine in a desktop mode (`BYX_PROFILE=desktop`). What is true of that engine:

- It runs the same official CLIs in the same way: in a terminal, under the login each CLI already has, with a person typing. The exceptions on your login, described [above](#what-byx-does-not-do), send no prompt: [Crosstalk](#crosstalk)'s plugin commands, only on a press and for up to a few minutes, and **Find Chrome browsers**, only on a press and for a few seconds (Open Chrome repeats the same check for one account, on a press or when you approve a chat's request, for up to about a minute). It has no model client and sends no prompts on its own.
- It is for the one person signed in to that computer. It listens on that computer only (127.0.0.1), never on your network or tailnet, and answers only its own app.
- It does not use Web Push or any other push service. Notifications go to the app on the same computer.
- It keeps its own state in a folder of its own, apart from any Server on the same computer. It shares your library, memory notes and the CLIs' own logins with that Server, and, as everywhere in Byx, never opens, copies or sends those logins.

A Server you link may offer extra pages. Byx Desktop shows them only for a Server that reports them, and only after you turn on that Server's own switch, which is off to begin with. The Server serves and runs those pages; Byx Desktop itself automates nothing.

Byx Desktop reads its own release file on GitHub once at start and then at most every 6 hours while it is open, to see if a newer version exists. It adds nothing about you to that request (GitHub sees your IP address, as with any download), and you can turn it off in Settings > Updates.

## If you are unsure

Ask Anthropic, or get advice from a qualified person. If you are not sure that your use is allowed, do not do it.

"Claude" and "Anthropic" are trademarks of Anthropic, PBC. "GitHub" and "GitHub Copilot" are trademarks of GitHub, Inc. "OpenAI", "ChatGPT" and "Codex" are trademarks of OpenAI. They are used here only to describe what Byx works with.
