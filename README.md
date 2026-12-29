<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/byx-logo-dark.svg">
    <img src="docs/images/byx-logo-light.svg" alt="Byx logo" width="84" height="84">
  </picture>
</p>

<h1 align="center">Byx</h1>

<p align="center"><b>Run Claude Code, GitHub Copilot and OpenAI Codex side by side, on all your own accounts, from one app.</b><br>A desktop app for Windows, macOS and Linux, or a server you can reach from your phone.</p>

<p align="center">
  <a href="https://github.com/svumo/Byx/releases/latest"><b>Download</b></a> &middot;
  <a href="#take-the-tour">Tour</a> &middot;
  <a href="#run-it-on-your-own-server">Your own server</a> &middot;
  <a href="#security">Security</a> &middot;
  <a href="docs/accounts.md">Docs</a> &middot;
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <a href="docs/images/hero.png"><img src="docs/images/hero.png" alt="Byx with two windows side by side: a Claude Code chat running tests on the left and a live Codex terminal on the right, each with a second chat in a tab, beside a sidebar of chats from several projects" width="100%"></a>
</p>

I had several Claude Code accounts and got tired of juggling them, so I built one place to run them all. Then I moved it onto a server, because long agent runs were slowing down my gaming PC. People wanted it without having to run a server, so it became a desktop app too. It's MIT licensed, and I build it on my own in my spare time.

Every chat is the real `claude`, `copilot` or `codex` program in a real terminal. Byx puts a proper interface around it.

> [!NOTE]
> Byx is unofficial. It is not affiliated with, endorsed by or sponsored by Anthropic, GitHub or OpenAI. The screenshots use made-up projects and accounts.

## Install

You need at least one of `claude` (Claude Code), `copilot` (GitHub Copilot CLI) or `codex` (OpenAI Codex CLI), installed and signed in. Byx offers whichever it finds.

Get the app from the [latest release](https://github.com/svumo/Byx/releases/latest):

- **Windows 11:** [`Byx-Setup.exe`](https://github.com/svumo/Byx/releases/latest/download/Byx-Setup.exe). Installs for your user, no admin needed.
- **macOS, Apple Silicon:** the `.dmg`.
- **Linux:** the `.deb` (Ubuntu 22.04+, Debian 12+) or the `.rpm` (Fedora). Both need `tmux` 3.2 or newer, which the package pulls in.

The installers are not code-signed or notarized yet, so Windows and macOS will warn you. Check the file's SHA-256 against `SHA256SUMS` on the release page first. The macOS file is built in CI and has not been tried by hand yet.

<details>
<summary><b>Checking the file, and getting past the first-launch warning</b></summary>
<br>

To get a file's SHA-256, run `Get-FileHash <file>` in PowerShell on Windows, `shasum -a 256 <file>` on macOS or `sha256sum <file>` on Linux.

- **Windows:** SmartScreen says "Windows protected your PC". Choose **More info**, then **Run anyway**.
- **macOS:** open **System Settings > Privacy & Security**, scroll down and choose **Open Anyway**. Please report anything odd.

</details>

<details>
<summary><b>How updates work</b></summary>
<br>

Byx Desktop looks for a new version when it starts, then at most every 6 hours. You can turn that off in Settings > Updates. It installs one only when you ask, and only accepts an update signed for that exact version.

</details>

To reach your chats from a phone or another computer, [run a server](#run-it-on-your-own-server) instead, or as well.

## Take the tour

### Several chats side by side, in chat or terminal view

Put up to four windows side by side, each with its own tabs. Every chat has a **Chat** view, with folded activity, diffs and cards, and a **Terminal** view of the same session. Switch whenever you like, and type in either one.

<p align="center">
  <a href="docs/images/chat-terminal.png"><img src="docs/images/chat-terminal.png" alt="Two sessions side by side: on the left a chat asking whether it may run npm run build, on the right the live terminal of another chat" width="100%"></a>
</p>

When an agent needs you, its question appears as a card with buttons. You can also refuse a request and say why.

<details>
<summary><b>Four windows, Spaces, files and the built-in browser</b></summary>
<br>

<a href="docs/images/split-four.png"><img src="docs/images/split-four.png" alt="Four windows in one view: two Claude Code chats, a Copilot terminal and a Codex terminal" width="100%"></a>

- **Spaces** are your own groups of chats, with colours if you want them.
- **Files** lets you browse the project and see what changed. It is read-only, and files that hold secrets are blocked.
- **The live browser** opens beside a Claude Code chat. The agent drives it while you watch, and you can take over. It starts signed out and private addresses are blocked by default.
- **Notifications** tell you when a chat needs you or has failed.
- Copilot and Codex chats have fewer extras than Claude Code. The table at the end of [docs/accounts.md](docs/accounts.md) shows the differences.

</details>

### All your accounts, and other providers

Add your own Claude Code, Copilot and Codex logins, such as work and personal, and pick one when you start a chat. The chat stays on that login. This is not for getting around a plan's limits. You can also point Claude Code at another service that speaks Claude's API, such as DeepSeek or OpenRouter, with your own key.

<p align="center">
  <a href="docs/images/accounts.png"><img src="docs/images/accounts.png" alt="Settings, Accounts: two Claude Code logins, two GitHub Copilot logins and one OpenAI Codex login" width="100%"></a>
</p>

<details>
<summary><b>Starting a chat, and carrying one on elsewhere</b></summary>
<br>

<a href="docs/images/new-chat.png"><img src="docs/images/new-chat.png" alt="New chat with the account list open: personal, work, two Copilot accounts, Codex and DeepSeek" width="100%"></a>

Pick the project, account, model and permission mode, then type. To pick up a conversation on another of your accounts, press its account chip: Byx starts a **new** chat there with a short note of the last turns. The old chat stays where it was. Byx never does this by itself, and it does not watch your limits.

On Byx Desktop, each Claude account can also be matched to its own Google Chrome profile. See [docs/accounts.md](docs/accounts.md#set-up-chrome-and-open-chrome).

</details>

### One setup and one memory, shared

A second login normally starts as a blank install. Turn on **Share my setup** and your Claude accounts get the same instructions, skills and MCP servers, while anything they already have is kept. Copilot and Codex get the instructions, the skills and any MCP servers without secrets; that part is not yet tested with signed-in accounts. Your Claude accounts can share project memory too, so what one learns about a project, the others know.

<p align="center">
  <a href="docs/images/library-setup.png"><img src="docs/images/library-setup.png" alt="Library, My setup: the skills found in each account, which ones differ, and an Adopt button for each" width="100%"></a>
</p>

**Library > My setup** scans what your Claude Code and Codex accounts already have and puts it on one map. **Adopt** puts an item in the shared store, and you can undo it.

<details>
<summary><b>What is shared, and with which tool</b></summary>
<br>

Sharing is off until you turn it on, and project memory has its own switch. Byx links files instead of copying them, and never replaces something an account already has unless you adopt it.

| | Claude Code | Copilot | Codex |
|---|---|---|---|
| Instructions | yes | yes | yes |
| Skills | yes | yes | yes |
| Commands and agents | yes | no | no |
| MCP servers | all | those without secrets | those without secrets |
| Project memory | yes | no | no |
| Chat history | no | no | no |

Details: [docs/accounts.md](docs/accounts.md#share-my-setup-between-accounts).

</details>

<details>
<summary><b>What Adopt does</b></summary>
<br>

A skill, instructions file, command or agent is moved into the shared folder, with a backup, and linked back. MCP servers and memory notes are copied, and the account's own MCP file is not changed.

The first MCP server you adopt also turns on "Use only Byx's MCP servers". From then on, Claude Code and Codex chats started in Byx load Byx's servers instead of the account's own. You can turn that off.

</details>

<details>
<summary><b>MCP servers, memory, skills, prompts and credentials</b></summary>
<br>

<a href="docs/images/library-mcp.png"><img src="docs/images/library-mcp.png" alt="The MCP servers in the Library, each with its command or address and where it applies" width="100%"></a>

**MCP servers** live in one file. Once you turn on sharing or "Use only Byx's MCP servers", chats get them when they start. The Library shows what each one needs and whether it is ready. More in [docs/mcp.md](docs/mcp.md).

<a href="docs/images/library-memory.png"><img src="docs/images/library-memory.png" alt="The Memory page: the notes of one project, with tabs for the others" width="100%"></a>

**Memory** has its own page, where you can search, edit and restore notes. More in [docs/memory.md](docs/memory.md).

**Skills** can be switched on everywhere, for one project or for one chat. **Prompts** are your own saved texts. **Credentials** holds references to 1Password, Dashlane, Bitwarden, Doppler or an environment variable, never the secrets themselves. More in [docs/library.md](docs/library.md).

</details>

### Fleet: everything that is running

Fleet lists every agent and terminal on the computer Byx runs on, with the ones that need you first. Group them by state, project or account, then open one or stop it from there. It keeps your SSH machines in one list too, and Byx Desktop can add the chats of the servers it is linked to (a preview you turn on).

<p align="center">
  <a href="docs/images/fleet.png"><img src="docs/images/fleet.png" alt="Fleet: three agents waiting for you and five working, across Claude Code, Copilot and Codex accounts" width="100%"></a>
</p>

It also finds Claude Code sessions you started outside Byx on the same computer. **Take over** closes the original and resumes the conversation in Byx.

### Workflows: a job in steps, with you in the loop

Chain AI steps, checks such as your test suite, and points where you approve. Follow each step's log and estimated cost as it runs. Approve or refuse when it asks, send a failed check back to the AI step, or stop the run.

<p align="center">
  <a href="docs/images/workflow-run.png"><img src="docs/images/workflow-run.png" alt="A workflow run waiting for approval of its plan, with two finished steps and the cost so far, about $0.18 of $5.00" width="100%"></a>
</p>

Workflows are off until you turn them on. **You start each run by hand, and it runs on an API key billed per use, never on a plan login.** A run pauses at an estimated $5 unless you set another limit.

<details>
<summary><b>Workflow steps, worktrees and spending limits</b></summary>
<br>

<a href="docs/images/workflow-builder.png"><img src="docs/images/workflow-builder.png" alt="Editing a workflow: project folder, spending limit, an AI step on an API key and an approval step" width="100%"></a>

A workflow has up to 20 steps, run in order. It uses a Claude API key or another provider with a public address, and in a git project with a commit it works in its own worktree by default. Any other folder is changed directly. A worktree is not a sandbox. The cost is an estimate, and work already under way can go slightly over the limit.

</details>

### On your phone

Run Byx as a server and the same chats open in your phone's browser over [Tailscale](https://tailscale.com). A notification tells you when an agent is waiting, and you can answer it from wherever you are.

<p align="center">
  <a href="docs/images/phones.png"><img src="docs/images/phones.png" alt="Byx on a phone. Left: a chat asking to run a command, with Yes and No buttons. Right: Fleet, with the agents that need you first" width="530"></a>
</p>

Byx Desktop can link to your servers as well. It can show their chats beside your own (a preview you turn on) and send copies of its session records to them.

### Goes well with Crosstalk

[Crosstalk](https://github.com/svumo/claude-crosstalk) is my plugin for Claude Code that lets sessions message each other, across accounts. Ask one session to get a review from another, and the reply comes back by itself. Byx can install it for you, per Claude account, on the first run or in **Settings > Crosstalk**; restart the open chats after. Nothing is installed until you press the button. It links sessions on the same computer.

It is a separate project, not part of Byx, and what Byx promises about [your plan logins](#the-terms-of-the-tools-you-run) does not cover it: its messages can start turns on your plan without you typing, and near a usage limit it can offer to move work to another account. Read its [Costs and safety](https://github.com/svumo/claude-crosstalk#costs-and-safety) and your provider's terms first.

## Run it on your own server

Leave Byx running on a **Linux** or **Windows** machine and open it from any browser. **macOS** works too, but is best effort. You need **Node.js 24** or newer, and Tailscale signed in on the server and on the devices you want to use.

```
git clone https://github.com/svumo/Byx.git
cd Byx
npm ci
npm start
```

`npm ci` also builds the web console, so it needs a network connection.

<details>
<summary><b>First-run setup, HTTPS and running as a service</b></summary>
<br>

The first `npm start` walks you through a short setup: which Tailscale login may open Byx, your projects folder, and your authenticator, set up in a browser on the server itself.

Then run `tailscale serve --bg --https=8443 http://127.0.0.1:8601` (the setup offers to) and open `https://<this-computer>.<your-tailnet>.ts.net:8443` on your phone. Turn on HTTPS certificates for your tailnet if you want passkeys and push notifications.

- Run it as a service: [Linux (systemd)](docs/linux.md), [macOS (launchd)](docs/macos.md). Windows has no service yet, so start it from a terminal or the Startup folder.
- Every setting: [docs/SETTINGS.md](docs/SETTINGS.md)

</details>

## Security

Byx starts real coding-agent terminals on your computer, so whoever can type in one can run commands as your user account. Treat access to Byx like access to that account.

- **Your logins stay with the tools.** Each CLI signs in by itself. Byx never reads, stores or sends your passwords or login tokens. To tell accounts apart it shows the signed-in email where the tool's settings file has it, and does not store it.
- **No telemetry or analytics,** and no model client of its own.
- **The app answers only its own window.** A server listens on `127.0.0.1`, is reached only through your tailnet, and always asks for a second factor.
- **Not protected:** other programs running as your user, and what an agent decides to do. Agents run with your files.

<details>
<summary><b>How a server is protected</b></summary>
<br>

- Listens on `127.0.0.1` only. You reach it through `tailscale serve`; Tailscale Funnel and other proxies are refused.
- Your Tailscale login is checked with `tailscale whois`, not taken from a header. You can also limit it to named devices.
- A second factor is required: an authenticator app, a passkey, or both. With none set up Byx is closed, and the first one can only be set up on the machine itself.
- Every change needs a per-session token; wrong codes lock you out for a while; secret files are readable only by your user; there is an audit log and a "cut off access" switch.

</details>

<details>
<summary><b>How Byx Desktop is protected</b></summary>
<br>

- Its engine answers only on `127.0.0.1`, on a new port each launch, and only to its own window holding a fresh random secret. There is no login: anyone using your computer account can use it, as with any desktop app.
- The window can call only a short, fixed list of app commands. How it updates is under [Install](#install).
- Pairing with a Server uses a key kept in your OS keychain, is approved on the Server with a fresh code, and gives short-lived tokens you can revoke at any time.
- Installers are not code-signed yet (see [Install](#install)); the SHA-256 of every file is on the release page.

</details>

<details>
<summary><b>Keys and secrets you give Byx</b></summary>
<br>

A key you type for another provider or for Workflows is stored so that only your user can read it. Library > Credentials holds only references, which your password manager resolves when a chat starts. **Scan my setup** reads settings inside your accounts' folders only after you allow it, and never opens the login files.

</details>

The full threat model and how to report a problem privately are in [SECURITY.md](.github/SECURITY.md). Every hardening fix, with the test that proves it, is in [docs/SECURITY-FIXES.md](docs/SECURITY-FIXES.md).

<a id="using-byx-within-anthropics-terms"></a>
## The terms of the tools you run

Byx starts the official, unmodified `claude`, `copilot` or `codex` program, and a person types in it. It is made for **personal, interactive use of your own tools on your own devices**, and nothing else: not for scheduled or looped runs, sharing a login, or hosting these tools for other people.

Anthropic's terms do not mention a tool like this one. My reading is that it is **low risk, but not a green light**. This is not legal advice, the terms change, and your use is your responsibility.

What Byx leaves out on purpose:

- **No automated runs on your plan login.** No scheduler, no loops, no SDK. Workflows are started by hand and use an API key only. The exceptions are short checks that send no prompt: finding or opening Chrome browsers, installing or removing the Crosstalk plugin, and listing Codex models. Details below.
- **No automatic account switching, pooling or rotating.** Each chat stays on one login, and Byx does not watch your usage or limits. Carrying a conversation to another account starts a new chat, and only when you press it.
- **No hosted service and no multi-user mode.** One person, their own machines.

<details>
<summary><b>The exact exceptions</b></summary>
<br>

- **Find Chrome browsers** (Settings > Accounts) uses your Claude login without a chat. Only when you press it, the official `claude` runs for a few seconds without a terminal to list the connected browsers. No prompt is sent, `claude` itself contacts Anthropic with that account's login, and Byx reads no token.
- **Open Chrome** (Byx Desktop, beside it) repeats the same check for that one account, on a press or when you approve a chat's request, for up to about a minute, with no prompt.
- **Crosstalk** (Settings > Crosstalk, and the first run): only when you press a button there, the official `claude plugin` commands list, install, update or remove that plugin in the account you chose. No prompt is sent. Once installed, Crosstalk itself can wake a chat without you typing; Byx does not.
- **Codex model list:** Byx runs `codex debug models` to fill the model picker, which may contact OpenAI under your Codex login. No prompt is sent.
- **Test**, on a workflow API key, is the only call Byx itself makes to Anthropic, GitHub or OpenAI, apart from Byx Desktop's update check and downloads on GitHub. It happens only when you press it.

Pull requests that add scheduled runs, automation on a plan login, login sharing or hosting are declined ([CONTRIBUTING.md](CONTRIBUTING.md)).

</details>

[docs/COMPLIANCE.md](docs/COMPLIANCE.md) lists everything Byx does and does not do, and which passages of the Anthropic, GitHub and OpenAI terms to read.

## What's next

- **Voice input:** talk instead of typing, transcribed on your own machine ([#51](https://github.com/svumo/Byx/issues/51)).
- Reach a Byx Desktop from your phone, the way you can a server.
- Code-signed Windows installers, and a signed and notarized macOS app.

## Contributing

Small, focused pull requests are welcome; please open an issue first for anything big. Forks are welcome too, it is MIT. CI runs the tests on Windows and Linux for every pull request, and on macOS as well once it is merged. Read [CONTRIBUTING.md](CONTRIBUTING.md) (which also covers development) and the [Code of Conduct](.github/CODE_OF_CONDUCT.md). Never put tokens, tailnet names or personal data in an issue or pull request; security problems go through [SECURITY.md](.github/SECURITY.md), not a public issue.

This is a spare-time project with no company behind it and no paid tier, so things move when I have time and there are no response-time promises.

<details>
<summary><b>How Byx started, and why old commit ids differ</b></summary>
<br>

Byx started on 14 November 2026 as pi-web, a web console for the pi coding agent. I wasn't a fan of the wrapper it used, so after a few days new chats moved to running Claude Code in a real terminal through a PTY, Copilot and Codex followed, and that became Byx.

The first week is here as one commit per day. From 21 November every commit is here with its original date. Before the first public release the history was rewritten to take out personal details, client names, the names of private machines and repositories, and the parts that stay private, so commit ids differ from older copies. Pull requests and issues from before 2.0.0 are not in this repository, so old messages say "PR 42" instead of linking. The 1.x releases are summed up in [CHANGELOG.md](CHANGELOG.md).

There are other projects that do much the same thing. I wanted one that worked my way. I also know about a fair few bugs that aren't filed as issues yet; they will be soon.

</details>

## Licence

[MIT](LICENSE), copyright 2026 svumo. Third-party software and fonts are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md). "Claude" and "Claude Code" are trademarks of Anthropic, PBC; "GitHub" and "GitHub Copilot" of GitHub, Inc.; "OpenAI", "ChatGPT" and "Codex" of OpenAI.
