<p align="center">
  <img src="public/brand/byx-mark.svg" alt="Byx logo" width="84" height="84">
</p>

<h1 align="center">Byx</h1>

<p align="center"><b>Your own private cloud harness for Claude Code.</b><br>Self-hosted, on your own Windows PC.</p>

<p align="center">
  <a href="#install">Install</a> &middot;
  <a href="#what-you-get">Features</a> &middot;
  <a href="#security">Security</a> &middot;
  <a href="#design-system">Design system</a> &middot;
  <a href="docs/SETTINGS.md">Settings</a> &middot;
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center"><sub>Windows 11 &nbsp;|&nbsp; Node.js 24 &nbsp;|&nbsp; MIT licence &nbsp;|&nbsp; Unofficial, not affiliated with Anthropic</sub></p>

<p align="center">
  <img src="docs/images/hero-dark.png" alt="Byx in dark mode: a Claude Code chat with the 2x2 side panel showing Files, Browser, Context and Process" width="900">
</p>

Byx is a web remote control for your own Claude Code terminals. The real `claude` runs in a pseudo-terminal on your machine, under your own login. You reach it from a browser or a phone, over your own private network (Tailscale), with a second factor in front. Start a chat at your desk, answer its permission prompts from the sofa, watch what it is doing in a live browser tab, pick it up again from your phone.

It is not a hosted service and not a SaaS: nothing to sign up for. It is one Node program that listens on `127.0.0.1`, and `tailscale serve` makes it reachable from your own devices only.

> **Unofficial.** Byx is an independent open-source project. It is not affiliated with, endorsed by or sponsored by Anthropic. "Claude" and "Claude Code" are trademarks of Anthropic, PBC.

## Why I made this, and why I released it

I built Byx for myself, so my own Claude Code chats are never further away than my phone. I released it because it felt like a shame to leave it in a drawer, and maybe it is useful to you too. It is all MIT licensed, with no company behind it and no paid tier. It is a spare-time project, so things move when I have time (see [Project status](#project-status)).

## Requirements

- **Windows** (tested on Windows 11) and **Node.js 24** or newer.
- The **`claude` command line tool**, installed and signed in by you.
- **[Tailscale](https://tailscale.com)**, signed in on this computer and on the devices you want to use. For `https` addresses (needed for passkeys and push notifications) turn on HTTPS certificates for your tailnet in the Tailscale admin console.
- Optional: Chrome or Edge (Browser tab), `git` (projects and worktrees), `ssh` (servers list), the GitHub Copilot CLI (Copilot terminal).

## Install

```
git clone https://github.com/svumo/Byx.git
cd Byx
npm install
npm start
```

The first `npm start` runs a short wizard. The built web console is in the repository, so there is no build step.

> **Byx is not usable until the `tailscale serve` step has been run.** Byx only accepts requests that arrive through Tailscale. Run `tailscale serve --bg --https=8443 http://127.0.0.1:8601` (the wizard offers to; `--yes` does not), then open `https://<this-computer>.<your-tailnet>.ts.net:8443` from any device on your tailnet and unlock with your authenticator code. Add a passkey on the Security page if you like.

<details>
<summary><b>What the wizard does</b></summary>

1. Checks Node 24, the `claude` CLI and Tailscale, and says plainly what is missing.
2. Asks a few questions (which Tailscale login may open Byx, an optional device list, the port, your projects folder) and writes them to `data/config.json`. That file holds no secrets, and environment variables always win over it.
3. Shows a **one-time setup address** on `127.0.0.1`. Open it in the browser **on this computer** to scan the authenticator QR code and type the first code. Until you do, Byx is closed to everyone.
4. Prints the `tailscale serve` line, and runs it only if you type `y`.

Later runs check the same things quickly and start the server under a small supervisor that restarts it if it exits. `npm run doctor` prints the checks without starting anything. `npm start -- --reconfigure` asks the questions again. Until `tailscale serve` is on, `http://127.0.0.1:8601` answers 403 and every other address refuses the connection; `tailscale serve status` shows whether it is on.

</details>

## Claude accounts and Anthropic's terms

Byx does not know or care which Claude plan you have. It runs whatever login your own `claude` already has, and **never touches credentials**: it does not read, copy, store, proxy or send your login. You sign in with `claude` itself (`claude`, then `/login`). If you have more than one login of your own, list their config folders in `BYX_ACCOUNTS` and pick one per chat; a chat stays on the login it started with. Nothing switches, pools or rotates logins for you.

<a id="using-byx-within-anthropics-terms"></a>
Byx launches the official, unmodified `claude` binary in a pseudo-terminal on your machine and shows it in your own browser, and a person types in it. It is built for **personal, interactive use of your own Claude Code, from your own devices**, and only that. It is not for automation, scheduled or looped runs, sharing a login or hosting Claude for others; it has no feature for those, and pull requests for them are declined ([CONTRIBUTING.md](CONTRIBUTING.md)).

Anthropic's published terms do not speak about a wrapper like this one. The author's reading is that it is **low risk, not a green light**. This is not legal advice, the terms change, and your use is your responsibility. [docs/COMPLIANCE.md](docs/COMPLIANCE.md) lists what Byx does and does not do and which passages of the terms to read.

## What you get

**The side panel is the headline.** Every chat has a details panel laid out as a 2x2 grid. Drag its tabs between the four corners (or use the move menu on touch), resize the dividers, and the layout is remembered per browser.

| Tab | What it shows |
|---|---|
| **Files** | A read-only file browser for the chat's folder, with previews. Secret-looking files and places are hidden. |
| **Browser** | A live Chrome or Edge the chat's agents drive through a built-in MCP server while you watch. You can take over, then hand back. Signed out, and blocked from your private networks. |
| **Context** | Folder, project, model, mode, account, a context-window meter, token use and estimated cost, and attached skills. |
| **Process** | Process id, status and uptime. |
| **Terminals** | This chat's terminal and the other live terminals in the same folder. |

<details>
<summary><b>Everything around the panel</b></summary>

- **Chat view and Terminal view.** Every chat is a real terminal. The Chat view reads its transcript as a conversation, with cards for permission requests and questions you can answer with a tap. The Terminal view is the raw terminal (xterm). Switch at any time.
- **Fleet view and take-over.** One page lists all your terminals and the Claude Code sessions running on this computer outside Byx. Take over closes the outside process and carries on the same conversation inside Byx. Terminals end when Byx restarts; Resume brings a stopped one back.
- **Picture paste.** Paste or attach up to four pictures into a chat. They are shrunk in the browser first.
- **Push notifications.** Your phone or browser is told when a chat needs you or has finished (never the transcript text). Needs the https address.
- **ssh servers.** Lists the hosts in your `~/.ssh/config`, adds one from a form, and checks a server only when you press Check. No passwords stored, no private keys taken.
- **Library, Memory and MCP.** Browse skills, commands, agents and saved prompts; browse and edit Claude memory notes; see your MCP servers (read-only). Attach skills to a chat, a project or everywhere.
- **GitHub Copilot.** Start a Copilot CLI terminal next to the Claude Code ones, using the login `copilot` already has.
- **Custom providers.** Add other services that speak Claude's API (DeepSeek, Moonshot, MiniMax, Qwen, OpenRouter or your own endpoint) as extra accounts for a Claude Code terminal.
- **Archive and projects.** Put chats and skills away without deleting them. The git repos in your projects folder are offered as projects. Earlier chat transcripts (`.jsonl` files in `BYX_SESSIONS_DIR`, if you have any) are listed read-only, with a Continue in Claude Code button.
- **Themes.** Dark, light or follow the system, and an accent colour of your choice. Phone-friendly and installable to the home screen.

</details>

## Screenshots

All screenshots use made-up data.

| | |
|---|---|
| ![Byx in light mode with the 2x2 side panel](docs/images/hero-light.png) | ![The fleet view listing terminals and Claude Code sessions running outside Byx, with a Take over button](docs/images/fleet.png) |
| Light mode, with the side panel open. | The fleet view: your terminals and the sessions running outside Byx. |
| ![A permission request shown as a card in the chat, with Allow and Deny buttons](docs/images/permission.png) | ![The Security page showing who is unlocked and the audit log](docs/images/security.png) |
| A permission request answered from a card. | The Security page: unlocked devices, audit log, lock controls. |

<p align="center">
  <img src="docs/images/phone.png" alt="Byx on a phone showing a chat and its permission card" width="320"><br>
  <sub>On a phone: the same chat, with the approval at your thumb.</sub>
</p>

## Design system

Byx has a small, calm design system, released under the same MIT licence: white surfaces, pure-black ink, one thin green, and capsule-shaped controls.

<table>
  <tr>
    <td align="center" width="50%"><img src="public/brand/byx-mark.svg" alt="The Byx mark: a ring with a prompt chevron" width="72"><br><sub><b>Mark</b><br>A ring with a prompt chevron</sub></td>
    <td align="center" width="50%"><img src="public/brand/byx-app-icon.svg" alt="The Byx app icon" width="72"><br><sub><b>App icon</b><br>The mark in white on a brand-colour tile</sub></td>
  </tr>
</table>

<p align="center"><img src="docs/images/palette.svg" alt="The colour palette: light surfaces, dark surfaces, accent and status colours" width="900"></p>

- **Colour.** One green, `#2bd373`, used thin for ticks and status dots. Buttons, focus rings, toggles and text are ink, never green. The logo uses the brand colour `#c23b7a`.
- **Type.** Inter for text, JetBrains Mono for anything that names a thing (paths, ids, commands, models), and the name "Byx" always in Space Grotesk Bold. Fonts are bundled (SIL OFL 1.1).
- **Shape.** Capsule buttons, inputs and pills (fully rounded), 14px cards, hairline borders, very soft shadows. A 4px spacing base.
- **Voice.** Plain, calm and specific. Icons are simple 2px line icons.

The tokens, fonts, logo files and static preview cards you can open straight from disk are in [docs/design/byx-design-system](docs/design/byx-design-system/README.md).

## Settings

Every setting is a `BYX_*` environment variable, and the first-run wizard saves the one you need. Only `BYX_ALLOWED` (the Tailscale login(s) allowed in) is required. The full list, with defaults, is in [docs/SETTINGS.md](docs/SETTINGS.md).

## Security

Byx is a remote shell by design: whoever can type in a terminal can run commands as your Windows user. So it is closed unless everything lines up:

- Listens on 127.0.0.1 only, reachable only through `tailscale serve`, never the internet (Funnel requests are refused).
- The Tailscale identity is **verified with `tailscale whois`**, not trusted from a header. Optional device allowlist.
- A **second factor is mandatory**: an authenticator app and/or passkeys. With none set up, Byx is closed to everyone, and the first one can only be set up from the computer that runs Byx.
- Every write carries a per-session CSRF token. Lockouts, an audit log, owner-only secret files, a read-only Files tab with a secret deny-list, a live browser that cannot reach private networks, and bypass mode and auto-trust that are off unless you switch them on.

The policy, the reporting route (GitHub private vulnerability reporting) and the residual risks are in [SECURITY.md](SECURITY.md). Every hardening fix made before release, with the test that proves it, is in [docs/SECURITY-FIXES.md](docs/SECURITY-FIXES.md). If you are going to run Byx, read both.

## What Byx deliberately does not do

- **No credential handling.** It never reads, stores, proxies or sends your Claude login, tokens or API keys.
- **No headless or automated runs.** No `claude -p` loops, no scheduler, no agent that sends prompts on its own. A person types in the terminal.
- **No account switching or pooling.** You choose one login per chat and it stays on it.
- **No hosted service.** One person, one machine. No multi-user mode.
- **No workflows**, and **no calls to Anthropic's servers of its own**: no model client, no polling of usage or sign-in state.

## Documentation status

<details>
<summary><b>Which pages are current</b></summary>

| Topic | Page | Status |
|---|---|---|
| Library | [docs/library.md](docs/library.md) | stale, to be replaced |
| Memory | [docs/memory.md](docs/memory.md) | stale, to be replaced |
| MCP | [docs/mcp.md](docs/mcp.md) | stale, to be replaced |
| Copilot | [docs/copilot.md](docs/copilot.md) | stale, to be replaced |
| Server notes | [v2/README.md](v2/README.md), [v2/terminal-bridge.README.md](v2/terminal-bridge.README.md) | partly out of date |

The other pages are current: [SECURITY.md](SECURITY.md), [docs/SECURITY-FIXES.md](docs/SECURITY-FIXES.md), [docs/COMPLIANCE.md](docs/COMPLIANCE.md), [docs/SETTINGS.md](docs/SETTINGS.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the [design notes](docs/design/README.md).

</details>

## Project status

Byx is the tool the author built for their own use, and it is a spare-time project: there are no response-time promises, and the author may say no to things that do not fit (see [CONTRIBUTING.md](CONTRIBUTING.md)). Windows is the supported platform. There is no CI in this repository; run the tests yourself. See [CHANGELOG.md](CHANGELOG.md) for the current version and what changed.

## Development

<details>
<summary><b>Commands and guards</b></summary>

```
npm test                  node --test --test-timeout=180000 "test/*.test.js" (about a minute; one stuck test fails after 3 minutes)
npm run web:install       npm ci inside web/
npm run web:build         builds the console from web/ into public/v2
npm run web:check         rebuilds into a temp folder and checks that the committed public/v2 is up to date
npm --prefix web run dev  Vite dev server on port 5173
```

The console is a Vite app in `web/`; the server (plain Node, no framework) serves the built `public/v2` at `/`, behind the same gates as everything else. If you change `web/`, rebuild and commit `public/v2`. `npm test` includes guards: no personal data in the tree (set `BYX_DENYLIST` to a file of your own identifiers to extend it), every security fix has a test (`test/security-release-gate.test.js`), and every visible "Byx" uses the brand font. Before you push, `node scripts/install-hooks.js` installs a pre-push hook that runs `scripts/prepush-scan.js` (secrets, plus the identifiers in the file named by `BYX_DENYLIST` or in a git-ignored `scripts/.pii-denylist.txt`).

</details>

## Contributing

Small, focused pull requests are welcome; open an issue first for anything big. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Never put tokens, tailnet names or personal data in an issue or pull request. Security problems go through [SECURITY.md](SECURITY.md), not a public issue.

## Licence

[MIT](LICENSE), copyright 2026 svumo. Third-party software and fonts are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
