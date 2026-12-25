<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/byx-logo-dark.svg">
    <img src="docs/images/byx-logo-light.svg" alt="Byx logo" width="84" height="84">
  </picture>
</p>

<h1 align="center">Byx</h1>

<p align="center"><b>One home for all your coding-agent accounts: Claude Code, Copilot and Codex, with shared memory and projects.</b><br>Desktop app or your own server.</p>

<p align="center">
  <a href="#install">Install</a> &middot;
  <a href="#what-it-does">What it does</a> &middot;
  <a href="#security">Security</a> &middot;
  <a href="#roadmap">Roadmap</a> &middot;
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center"><sub>Windows &nbsp;|&nbsp; macOS &nbsp;|&nbsp; Linux &nbsp;|&nbsp; MIT licence &nbsp;|&nbsp; Unofficial, not affiliated with Anthropic, GitHub or OpenAI</sub></p>

<p align="center">
  <img src="docs/images/desktop-windows.png" alt="Byx Desktop on Windows: three chats side by side, one running, one waiting for a permission answer, one idle" width="900">
</p>

I had several Claude Code accounts and got tired of juggling them, so I built one place where they all share the same memory and projects. Then I moved it onto a server, so long agent runs stopped slowing down my gaming PC. People wanted it without running a server, so it became a desktop app anyone can install. And if you do have a server, the app links to it and syncs your sessions there. Built by one person in under a month.

> **Unofficial.** Byx is an independent open-source project. It is not affiliated with, endorsed by or sponsored by Anthropic, GitHub or OpenAI. "Claude" and "Claude Code" are trademarks of Anthropic, PBC; "GitHub" and "GitHub Copilot" of GitHub, Inc.; "OpenAI", "ChatGPT" and "Codex" of OpenAI.

## What it does

- **All your logins in one place.** Each chat runs the real `claude`, `copilot` or `codex` CLI on the login you pick, and stays on it. Instructions, skills and MCP servers can be shared across every account. See [docs/accounts.md](docs/accounts.md).
- **Several chats at once.** Up to four windows side by side, each with its own tabs.
- **Answer from anywhere.** Permission prompts and questions show up as cards with buttons. On a Server, tap **Allow once** on your phone and the chat carries on.
- **See everything that is running.** Fleet lists every terminal, including Claude Code sessions you started outside Byx. Take one over or stop it.
- **Desktop and Server together.** Byx Desktop runs chats on your own computer, and can link to your Servers to open their chats and sync its session records to them.

<table>
  <tr>
    <td width="68%" valign="top"><img src="docs/images/fleet.png" alt="The Fleet page: every agent by state with its project, account and an Open or Answer button"></td>
    <td width="32%" valign="top"><img src="docs/images/phone.png" alt="The web console on a phone: a chat with a permission card offering Allow once, Allow for this task and Deny"></td>
  </tr>
</table>

All screenshots use made-up data.

## Install

You need at least one of **`claude`** (Claude Code), **`copilot`** (GitHub Copilot CLI) or **`codex`** (OpenAI Codex CLI), installed and signed in. Byx offers whichever it finds.

### Byx Desktop (the app)

Download the installer for your system from the [latest release](https://github.com/svumo/Byx/releases/latest), and check its SHA-256 against the one on the release page.

| System | File | First run |
|---|---|---|
| **Windows 11** | `Byx_x.y.z_x64-setup.exe` (installs for your user, no admin) | The installer is not code-signed yet, so SmartScreen warns you. Choose **More info**, then **Run anyway**. |
| **macOS** | `Byx_x.y.z.dmg` | The app is not notarized yet, so macOS blocks the first launch. Open **System Settings > Privacy & Security**, scroll down and choose **Open Anyway**. Apple Silicon builds come from CI and have not been hand-tested yet. |
| **Linux** | `.deb` (Ubuntu 22.04+, Debian 12+) or `.rpm` (Fedora) | Nothing extra. Needs `tmux` 3.2 or newer, which the package pulls in. |

Byx Desktop looks for a new version by itself (when it starts, then at most every 6 hours; you can turn that off in Settings > Updates) and installs one only when you ask, and only accepts updates signed for that exact version.

### Your own Server (reach it from your phone)

A Server runs Byx on a machine you leave on, and you open it from any browser over [Tailscale](https://tailscale.com). Supported on **Linux** and **Windows**; **macOS** works but is best effort.

You need **Node.js 24** or newer and Tailscale, signed in on the Server and on the devices you want to use (turn on HTTPS certificates for your tailnet if you want passkeys and push notifications).

```
git clone https://github.com/svumo/Byx.git
cd Byx
npm ci
npm start
```

The first `npm start` walks you through a short setup: which Tailscale login may open Byx, your projects folder, and your authenticator, set up in a browser on the Server itself. Then run `tailscale serve --bg --https=8443 http://127.0.0.1:8601` (the setup offers to) and open `https://<this-computer>.<your-tailnet>.ts.net:8443` on your phone.

Running it as a service: [Linux (systemd)](docs/linux.md), [macOS (launchd)](docs/macos.md). Every setting: [docs/SETTINGS.md](docs/SETTINGS.md).

## Security

Byx starts real coding-agent terminals on your computer, so whoever can type in one can run commands as your user account. Treat access to Byx like access to that account.

**Server (reached from a browser over Tailscale)**
- Listens on `127.0.0.1` only. You reach it through `tailscale serve`; Tailscale Funnel and other proxies are refused.
- Your Tailscale login is checked with `tailscale whois`, not taken from a header. You can also limit it to named devices.
- A second factor is required: an authenticator app, a passkey, or both. With none set up Byx is closed, and the first one can only be set up on the machine itself.
- Every change needs a per-session token; wrong codes lock you out for a while; secret files are readable only by your user; there is an audit log and a "cut off access" switch.

**Byx Desktop (the app)**
- Its engine answers only on `127.0.0.1`, on a new port each launch, and only to its own window holding a fresh random secret. There is no login: anyone using your computer account can use it, as with any desktop app.
- The window can call only a short, fixed list of app commands. Updates are looked for at most every 6 hours (a switch turns that off), installed only when you ask, and must carry a valid signature for that exact version.
- Pairing with a Server uses a key kept in your OS keychain, is approved on the Server with a fresh code, and gives short-lived tokens you can revoke at any time.
- Installers are not code-signed yet (see [Install](#install)); the SHA-256 of every file is on the release page.

**Both**
- No telemetry or analytics, and no model client. Byx never reads, stores or sends your Claude, GitHub or OpenAI login or tokens: each CLI signs in by itself. A key you type for a custom provider or for Workflows is stored owner-only, and Library > Credentials holds only references that your password manager resolves when a chat starts (see [SECURITY.md](.github/SECURITY.md)).
- Not protected: other programs running as your user, and what an agent decides to do. Agents run with your files.

The full threat model and how to report a problem privately are in [SECURITY.md](.github/SECURITY.md). Every hardening fix, with the test that proves it, is in [docs/SECURITY-FIXES.md](docs/SECURITY-FIXES.md).

<a id="using-byx-within-anthropics-terms"></a>
## The terms of the tools you run

Byx starts the official, unmodified `claude`, `copilot` or `codex` program and shows it to you, and a person types in it. It is made for **personal, interactive use of your own tools on your own devices**, and nothing else. It is not for scheduled or looped runs, automation on a plan login, sharing a login or hosting these tools for other people. The non-interactive features are Workflows (off by default, started by hand, on an API key billed per use, never a plan login) and one narrow exception on your login: **Find Chrome browsers** in Settings → Accounts. Only on a press, the official `claude` runs for a few seconds without a terminal to list the connected browsers; no prompt is sent, `claude` itself contacts Anthropic with that account's login, and Byx reads no token. **Open Chrome** (Byx Desktop, beside it) repeats the same check for that one account, on a press or when you approve a chat's request, for up to about a minute, with no prompt. Pull requests that add the rest are declined ([CONTRIBUTING.md](CONTRIBUTING.md)).

Anthropic's terms do not mention a tool like this one. My reading is that it is **low risk, but not a green light**. This is not legal advice, the terms change, and your use is your responsibility. [docs/COMPLIANCE.md](docs/COMPLIANCE.md) lists what Byx does and does not do, and which passages of the Anthropic, GitHub and OpenAI terms to read.

## What Byx deliberately does not do

- **No automated runs on your login.** Chats are interactive: a person types in the terminal. No `codex exec` loops, no SDK, no scheduler. Workflows, which you start by hand, run `claude -p` on an API key only. The one exception on your login is Find Chrome browsers: a press, a few seconds of the official `claude` without a terminal, no prompt. Open Chrome in Byx Desktop repeats the same check for one account, on a press or when you approve a chat's request, for up to about a minute.
- **No account switching, pooling or rotating.** One login per chat, and it stays on it. Byx does not watch your usage or limits.
- **No hosted service.** One person, their own machines. There is no multi-user mode.
- **No calls of its own** to Anthropic's, GitHub's or OpenAI's servers, except the Test button of a workflow API key when you press it. It never reads, copies or sends a CLI's login.

## Roadmap

- Reach a Byx Desktop from your phone, the way you can a Server.
- Code-signed Windows installers.
- A signed and notarized macOS app.

## Contributing

Small, focused pull requests are welcome; please open an issue first for anything big. Forks are welcome too, it is MIT. CI runs the tests on Windows and Linux for every pull request, and on macOS as well once it is merged. Read [CONTRIBUTING.md](CONTRIBUTING.md) (which also covers development) and the [Code of Conduct](.github/CODE_OF_CONDUCT.md). Never put tokens, tailnet names or personal data in an issue or pull request; security problems go through [SECURITY.md](.github/SECURITY.md), not a public issue.

This is a spare-time project with no company behind it and no paid tier, so things move when I have time and there are no response-time promises.

## About the history

Byx started on 14 November 2026 as pi-web, a web console for the pi coding agent. I wasn't a fan of the wrapper it used, so after a few days new chats moved to running Claude Code in a real terminal through a PTY, Copilot and Codex followed, and that became Byx.

The first week is here as one commit per day. From 21 November every commit is here with its original date. Before the first public release the history was rewritten to take out personal details, client names, the names of private machines and repositories, and the parts that stay private, so commit ids differ from older copies. Pull requests and issues from before 2.0.0 are not in this repository, so old messages say "PR 42" instead of linking. The 1.x releases are summed up in [CHANGELOG.md](CHANGELOG.md).

There are other projects that do much the same thing. I built this one because I was bored and wanted my own. I also know about a fair few bugs that aren't filed as issues yet; they will be soon.

## Licence

[MIT](LICENSE), copyright 2026 svumo. Third-party software and fonts are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
