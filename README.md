# Byx

**Your own private cloud harness for Claude Code. Self-hosted, on your own Windows PC.**

Byx is a web remote control for your own Claude Code terminals. The real `claude` runs in a pseudo-terminal on your machine, under your own login. You reach it from a browser or a phone, over your own private network (Tailscale), with a second factor in front. Start a chat at your desk, answer its permission prompts from the sofa, watch what it is doing in a live browser tab, pick it up again from your phone.

It is not a hosted service and not a SaaS. There is nothing to sign up for. It is one Node program that listens on `127.0.0.1` on your computer, and `tailscale serve` makes it reachable from your own devices only.

> **Unofficial.** Byx is an independent open-source project. It is not affiliated with, endorsed by or sponsored by Anthropic. "Claude" and "Claude Code" are trademarks of Anthropic, PBC.

![Byx in dark mode: a Claude Code chat with the 2x2 side panel showing Files, Browser, Context and Process](docs/images/hero-dark.png)

## Why I made this, and why it is public

I built Byx for myself, so my own Claude Code chats are never further away than my phone. I made it public because it felt like a shame to leave it in a drawer, and maybe it is useful to you too. It is all MIT licensed, with no company behind it and no paid tier. It is a spare-time project, so things move when I have time (see [Project status](#project-status)).

## What you need

- **Windows.** Byx is Windows-first and tested on Windows 11. Windows 10 and other systems are not tested.
- **Node.js 24** or newer.
- The **`claude` command line tool** (Claude Code), installed and signed in by you.
- **[Tailscale](https://tailscale.com)**, installed and signed in on this computer and on the devices you want to use. Byx only listens on 127.0.0.1; `tailscale serve` is how it reaches your tailnet. For `https` addresses (needed for passkeys and push notifications) turn on HTTPS certificates for your tailnet in the Tailscale admin console.
- Optional: Chrome or Edge on this computer (for the Browser tab), `git` (projects and worktrees), `ssh` (the ssh servers list), the GitHub Copilot CLI (a Copilot terminal).

## Install

```
git clone https://github.com/svumo/Byx.git
cd Byx
npm install
npm start
```

That is all of it. The first `npm start` runs a short wizard:

1. It checks Node 24, the `claude` CLI and Tailscale, and tells you plainly what is missing.
2. It asks a few questions (which Tailscale login may open Byx, an optional list of allowed devices, the port, the folder that holds your projects) and writes them to `data/config.json`. That file holds no secrets. Environment variables always win over it.
3. It shows a **one-time setup address** on `127.0.0.1`. Open it in the browser **on this computer** to scan the authenticator QR code and type the first code. Until you do, Byx is closed to everyone.
4. It prints the `tailscale serve` line that publishes Byx to your tailnet, for example `tailscale serve --bg --https=8443 http://127.0.0.1:8601`. It runs it for you only if you type `y`.

> **Byx is not usable until the `tailscale serve` step has been run.** Byx only accepts requests that arrive through Tailscale, so until then the only page that works on this computer is the one-time setup address; `http://127.0.0.1:8601` itself answers 403 and every other address refuses the connection. `npm start -- --yes` (and answering `N` at the prompt) does **not** run it for you: run `tailscale serve --bg --https=8443 http://127.0.0.1:8601` yourself, then open `https://<this-computer>.<your-tailnet>.ts.net:8443` from any device on your tailnet. `tailscale serve status` shows whether it is on.

The built web console (`public/v2`) is included in the repository, so you do not need Vite or any build step. Later runs of `npm start` check the same things quickly and then start the server under a small supervisor that restarts it if it exits. `npm run doctor` prints the checks without starting anything. `npm start -- --reconfigure` runs the questions again.

Then open `https://<this-computer>.<your-tailnet>.ts.net:8443` from any of your devices, unlock with your authenticator code, and start a chat. Add a passkey on the Security page if you want one (passkeys need that https address).

## How to use any Claude subscription

Byx does not know or care which Claude plan you have. It runs whatever login your own `claude` command line tool already has.

- **You sign in with `claude` itself**, the normal way, in a normal terminal (`claude`, then `/login`). Byx has no sign-in screen and never asks for a password or a token.
- **Byx never touches credentials.** It does not read, copy, store, proxy or send your Claude login. Each terminal is the real `claude` started with its own config folder (`CLAUDE_CONFIG_DIR`); Claude Code reads its own login from there.
- If you have more than one Claude login of your own (for example a personal one and a work one), list their config folders in `BYX_ACCOUNTS` and choose one when you start a chat. A terminal stays on the login it started with. Nothing switches, pools or rotates logins for you.
- Whether your plan allows this kind of use is for you to check. See [Using Byx within Anthropic's terms](#using-byx-within-anthropics-terms).

## Using Byx within Anthropic's terms

Byx launches the official, unmodified `claude` binary inside a pseudo-terminal (a PTY) on your own machine, and shows that terminal in your own browser. A person types in it. That is the whole idea, and it is the use Byx is built for: **personal, interactive use of your own Claude Code, from your own devices.**

We advocate personal interactive use, and only that. Byx is **not** for automation, scheduled or looped runs, sharing a login with other people, or hosting Claude for others. It has no feature for any of those, and pull requests for them are declined (see [CONTRIBUTING.md](CONTRIBUTING.md)).

Anthropic's published terms do not speak about a PTY wrapper like this one. The author's reading is that it is **low risk, not a green light**. This is not legal advice, the terms change, and you are responsible for your own use. [docs/COMPLIANCE.md](docs/COMPLIANCE.md) lists what Byx does and does not do and which passages of the terms to read yourself.

## What you get

**The side panel is the headline.** Every chat has a details panel that is a 2x2 grid. Drag its tabs between the four corners (or use the move menu on touch), resize the dividers, and the layout is remembered per browser. The tabs:

- **Files** is a read-only file browser for the chat's folder, with previews. Secret-looking files and places are hidden (see [Security](#security)).
- **Browser** is a live Chrome or Edge that the chat's agents drive through a built-in MCP server while you watch. You can take over the mouse and keyboard, then hand it back. It runs signed out and is blocked from your private networks.
- **Context** shows the folder, project, model, mode, account, a context-window meter, token use and an estimated cost from the chat's own transcript, and what skills are attached.
- **Process** shows the process id, status and uptime.
- **Terminals** shows this chat's terminal and the other live terminals in the same folder.

And around it:

- **Chat view and Terminal view.** Every chat is a real terminal. The Chat view reads its transcript as a conversation, with cards for permission requests and questions that you can answer with a tap. The Terminal view is the raw terminal (xterm). Switch at any time.
- **Fleet view and take-over.** One page lists all your terminals and also the Claude Code sessions running on this computer outside Byx. Take over closes the outside process and carries on the same conversation inside Byx. Terminals end when Byx restarts; Resume brings a stopped one back.
- **Picture paste.** Paste or attach up to four pictures into a chat, from the message box or the Terminal view. They are shrunk in the browser first.
- **Push notifications.** Your phone or browser is told when a chat needs you or has finished (never the transcript text). Needs the https address.
- **ssh servers.** Lists the hosts in your `~/.ssh/config`, adds one from a form, and checks a server only when you press Check. Byx stores no passwords and takes no private keys.
- **Library, Memory and MCP.** Browse your skills, commands, agents and saved prompts; browse and edit your Claude memory notes; see your MCP servers (read-only). Attach skills to a chat, a project or everywhere.
- **GitHub Copilot.** Start a Copilot CLI terminal next to the Claude Code ones. It uses the login the `copilot` program already has.
- **Custom providers.** Add other services that speak Claude's API (DeepSeek, Moonshot, MiniMax, Qwen, OpenRouter or your own endpoint) as extra accounts for a Claude Code terminal.
- **Archive and projects.** Put chats and skills away without deleting them. The git repos in your projects folder are offered as projects. Earlier chat transcripts (`.jsonl` files in the folder named by `BYX_SESSIONS_DIR`, if you have any) are listed read-only, with a Continue in Claude Code button.
- **Themes.** Dark, light or follow the system, and an accent colour of your choice. Phone-friendly, and installable to the home screen.

## Screenshots

All screenshots use made-up data.

| | |
|---|---|
| ![Byx in light mode with the 2x2 side panel](docs/images/hero-light.png) | ![The fleet view listing terminals and Claude Code sessions running outside Byx, with a Take over button](docs/images/fleet.png) |
| Light mode, with the side panel open. | The fleet view: your terminals and the sessions running outside Byx. |
| ![A permission request shown as a card in the chat, with Allow and Deny buttons](docs/images/permission.png) | ![The Security page showing who is unlocked and the audit log](docs/images/security.png) |
| A permission request answered from a card. | The Security page: unlocked devices, audit log, lock controls. |

![Byx on a phone showing a chat and its permission card](docs/images/phone.png)

On a phone: the same chat, with the approval at your thumb.

## Settings

Every setting is a `BYX_*` environment variable, and the first-run wizard saves the one you need. Only `BYX_ALLOWED` (the Tailscale login(s) allowed in) is required. The full list, with defaults, is in [docs/SETTINGS.md](docs/SETTINGS.md).

## Security

Byx is a remote shell by design: whoever can type in a terminal can run commands as your Windows user. So it is built to be closed unless everything lines up:

- Listens on 127.0.0.1 only. Reachable only through `tailscale serve`, never published to the internet (Funnel requests are refused).
- The Tailscale identity is **verified with `tailscale whois`**, not trusted from a header. Optional device allowlist.
- A **second factor is mandatory**: an authenticator app and/or passkeys. With none set up, Byx is closed to everyone. The first one can only be set up from the computer that runs Byx.
- Every write carries a per-session CSRF token. Lockouts, an audit log, secret files that are owner-only, a read-only Files tab with a secret deny-list, a live browser that cannot reach private networks, and bypass mode and auto-trust that are off unless you switch them on.

The policy, the reporting route (GitHub private vulnerability reporting) and the residual risks are in [SECURITY.md](SECURITY.md). Every hardening fix made before release, with the test that proves it, is in [docs/SECURITY-FIXES.md](docs/SECURITY-FIXES.md). If you are going to run Byx, read both.

## What Byx deliberately does not do

- **No credential handling.** It never reads, stores, proxies or sends your Claude login, tokens or API keys. Signing in is done by `claude` itself.
- **No headless or automated runs.** No `claude -p` loops, no scheduler, no agent that sends prompts on its own. A person types in the terminal.
- **No account switching or pooling.** Several logins can be listed, but you choose one per chat and a chat stays on it. Nothing moves work between logins or spreads it over subscriptions.
- **No hosted service.** One person, one machine. No multi-user mode, and no sharing your login with anyone.
- **No workflows.** There is no workflow engine in Byx.
- **No calls to Anthropic's servers of its own.** Byx has no model client and does not poll usage or sign-in state.

## Documentation status

| Topic | Page | Status |
|---|---|---|
| Library | [docs/library.md](docs/library.md) | stale, to be replaced |
| Memory | [docs/memory.md](docs/memory.md) | stale, to be replaced |
| MCP | [docs/mcp.md](docs/mcp.md) | stale, to be replaced |
| Copilot | [docs/copilot.md](docs/copilot.md) | stale, to be replaced |
| Server notes | [v2/README.md](v2/README.md), [v2/terminal-bridge.README.md](v2/terminal-bridge.README.md) | partly out of date (they mention features that are not in 1.0.0) |

The other pages are current: [SECURITY.md](SECURITY.md), [docs/SECURITY-FIXES.md](docs/SECURITY-FIXES.md), [docs/COMPLIANCE.md](docs/COMPLIANCE.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the design notes in [docs/design](docs/design/README.md).

## Project status

Version 1.0.0, the first release. It is the tool the author built for their own use, and it is a spare-time project: there are no response-time promises, and the author may say no to things that do not fit (see [CONTRIBUTING.md](CONTRIBUTING.md)). Windows is the supported platform. There is no CI in this repository; run the tests yourself. See [CHANGELOG.md](CHANGELOG.md).

## Development

```
npm test                  node --test --test-timeout=180000 "test/*.test.js" (about a minute; one stuck test fails after 3 minutes)
npm run web:install       npm ci inside web/
npm run web:build         builds the console from web/ into public/v2
npm run web:check         rebuilds into a temp folder and checks that the committed public/v2 is up to date
npm --prefix web run dev  Vite dev server on port 5173
```

The console is a Vite app in `web/`; the server (plain Node, no framework) serves the built `public/v2` at `/`, behind the same gates as everything else. If you change `web/`, rebuild and commit `public/v2`. `npm test` includes guards: no personal data in the tree (set `BYX_DENYLIST` to a file of your own identifiers to extend it), every security fix has a test (`test/security-release-gate.test.js`), and every visible "Byx" uses the brand font. Before you push, `node scripts/install-hooks.js` installs a pre-push hook that runs `scripts/prepush-scan.js` (secrets, plus the identifiers in the file named by `BYX_DENYLIST` or in a git-ignored `scripts/.pii-denylist.txt`).

## Contributing

Small, focused pull requests are welcome; open an issue first for anything big. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Never put tokens, tailnet names or personal data in an issue or pull request. Security problems go through [SECURITY.md](SECURITY.md), not a public issue.

## Licence

[MIT](LICENSE), copyright 2026 svumo. Third-party software and fonts are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
