<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/images/byx-logo-dark.svg">
    <img src="docs/images/byx-logo-light.svg" alt="Byx logo" width="84" height="84">
  </picture>
</p>

<h1 align="center">Byx</h1>

<p align="center"><b>Your coding agents, on your own PC, in your pocket.</b><br>Claude Code, GitHub Copilot and OpenAI Codex in one private web console that you host yourself.</p>

<p align="center">
  <a href="#get-started">Get started</a> &middot;
  <a href="#a-quick-tour">Tour</a> &middot;
  <a href="#several-logins">Accounts</a> &middot;
  <a href="#security">Security</a> &middot;
  <a href="docs/SETTINGS.md">Settings</a> &middot;
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center"><sub>Windows 11 &nbsp;|&nbsp; Node.js 24 &nbsp;|&nbsp; MIT licence &nbsp;|&nbsp; Unofficial, not affiliated with Anthropic, GitHub or OpenAI</sub></p>

<p align="center">
  <img src="docs/images/split-view.png" alt="Byx split view: three chats side by side. One is running, one is waiting for a permission answer, one is idle." width="900">
</p>

You start a big job with Claude Code at your desk, then you have to leave. Halfway through, it stops and asks whether it may run a command. Normally it would sit there until you got back.

Byx fixes that. It runs the real `claude`, `copilot` or `codex` program on your own Windows PC, under your own login, and lets you reach it from any browser or phone you own. You can read along, answer its questions, start new chats and stop runaway ones. When you sit back down, everything is exactly where you left it.

There is nothing to sign up for. Byx is a small Node program that only listens on your own computer. Tailscale makes it reachable from your other devices, and a second factor guards the door.

> **Unofficial.** Byx is an independent open-source project. It is not affiliated with, endorsed by or sponsored by Anthropic, GitHub or OpenAI. "Claude" and "Claude Code" are trademarks of Anthropic, PBC; "GitHub" and "GitHub Copilot" of GitHub, Inc.; "OpenAI", "ChatGPT" and "Codex" of OpenAI.

## What it is like to use

- **Several chats at once, side by side.** Open up to four windows in a split view, each with its own tabs. Watch one chat build while another waits for you and a third finishes. On a phone (under 600 px) the same open chats are a row of tabs above the chat, and the **+** in the chat header opens a second one.
- **Answer from anywhere.** Permission prompts and questions show up as cards with buttons. Tap **Allow once** on your phone and the chat carries on.
- **See everything that is running.** The Fleet page lists every terminal, including Claude Code sessions you started outside Byx. Stop one, or stop them all.
- **Keep your logins apart.** Have a personal and a work subscription? Each chat runs on the login you pick, and stays on it.
- **Get a nudge.** A push notification tells you when a chat needs you or has finished.

## A quick tour

All screenshots use made-up data.

**Split view.** Three chats side by side: one running, one waiting on a permission answer, one finished. Each window has its own chat tabs (the **+** adds another), and you can drag windows around or switch between a grid, columns and rows.

**The side panel.** Every chat has a side panel with tabs for the chat's context (model, account, context window, tokens and estimated cost), its files, a live browser, its process and its terminals. Light, dark or follow the system, with an accent colour of your choice.

<p align="center"><img src="docs/images/chat-light.png" alt="A chat in light mode with the Context tab open: folder, model, account, a context meter, token use and estimated cost" width="900"></p>

**Fleet.** Every agent on the machine, grouped by project or by account, with a Stop button on each card and **Stop all live** at the top. Sessions running outside Byx are marked, and you can take them over or stop them.

<p align="center"><img src="docs/images/fleet.png" alt="The Fleet page: counts of chats that need you, are working and are ready, the machines, and every agent by state with its project, account and an Open or Answer button" width="900"></p>

**New chat and your phone.** Describe the task, pick Agent or Plan, the model, the account and the folder, and go. On a phone you get the same chats, with the approval right under your thumb. Add Byx to your home screen and it opens like an app.

<table>
  <tr>
    <td width="68%" valign="top"><img src="docs/images/new-chat.png" alt="The New chat screen: a task box with Agent and Plan, a model picker, an account picker, the folder, a list of chats to pick up and the CLIs on this Server"></td>
    <td width="32%" valign="top"><img src="docs/images/phone.png" alt="Byx on a phone: a chat with a permission card offering Allow once, Allow for this task and Deny"></td>
  </tr>
</table>

## Get started

You need:

- **Windows** (tested on Windows 11) and **Node.js 24** or newer.
- At least one of **`claude`** (Claude Code), **`copilot`** (GitHub Copilot CLI) or **`codex`** (OpenAI Codex CLI, 0.171 or newer), installed and signed in. Byx offers whichever it finds.
- **[Tailscale](https://tailscale.com)**, signed in on this PC and on the devices you want to use. Turn on HTTPS certificates for your tailnet in the Tailscale admin console if you want passkeys and push notifications.
- Optional: Chrome or Edge (for the live browser), `git` (projects and worktrees), `ssh` (the SSH hosts list).

Then:

```
git clone https://github.com/svumo/Byx.git
cd Byx
npm install
npm start
```

The first `npm start` walks you through a short setup. The web console is already built, so there is no build step.

> **On a Linux server with no desktop?** Run Byx as a systemd user service instead, and set up the authenticator from the terminal: see [docs/linux.md](docs/linux.md).
>
> **On a Mac?** Run Byx as a launchd user agent: see [docs/macos.md](docs/macos.md), which also covers where your repos should live (macOS privacy rules) and why someone must be logged in at the console (the Keychain).

> **One step you cannot skip.** Byx only answers requests that come through Tailscale. Run `tailscale serve --bg --https=8443 http://127.0.0.1:8601` (the setup offers to do it for you, `--yes` does not), then open `https://<this-computer>.<your-tailnet>.ts.net:8443` on any of your devices and unlock it with your authenticator code.

<details>
<summary><b>What the setup does</b></summary>

1. Checks for Node 24, the `claude` CLI and Tailscale, and tells you plainly what is missing (`copilot` and `codex` are optional).
2. Asks a few questions: which Tailscale login may open Byx, an optional device list, the port and your projects folder. The answers go in `data/config.json`, which holds no secrets. Environment variables always win over it.
3. Shows a **one-time setup address** on `127.0.0.1`. Open it in a browser **on this PC** to scan the authenticator QR code and type the first code. Until you do, Byx is closed to everyone.
4. Prints the `tailscale serve` line, and runs it only if you type `y`.

After that, `npm start` runs the same checks quickly and starts Byx under a small supervisor that restarts it if it ever exits. `npm run doctor` runs the checks without starting anything, and `npm start -- --reconfigure` asks the questions again. Until `tailscale serve` is on, `http://127.0.0.1:8601` answers 403 and every other address refuses to connect. `tailscale serve status` tells you whether it is on.

</details>

## Several logins

An **account** in Byx is simply the folder one tool keeps its login in. When you start a chat on an account, the terminal runs with that folder, so it uses that login and nothing else. Sign each login in once with the tool itself, add it to Byx, and pick one whenever you start a chat.

| Tool | Built-in account | Extra logins | Status |
|---|---|---|---|
| **Claude Code** | `default` (`~/.claude`) | as many as you like, each with its own `CLAUDE_CONFIG_DIR` | the original, fully supported |
| **GitHub Copilot CLI** | `copilot` (`~/.copilot`) | each with its own `COPILOT_HOME` | supported ([docs/copilot.md](docs/copilot.md)) |
| **OpenAI Codex CLI** | `codex` (`~/.codex`) | each with its own `CODEX_HOME` | new: built without a Codex account and not yet tried on a signed-in session ([docs/codex.md](docs/codex.md)) |

The easy way is **Settings → Accounts → Add an account**: pick the tool, give it a name, press **Sign in**. You can also list accounts in `BYX_ACCOUNTS` or `data/accounts.json`:

```
# two Claude subscriptions and a second Codex login (the folders are your own)
BYX_ACCOUNTS=work:Claude work:D:\claude-work,home:Claude home:D:\claude-home,codex=cx2:Codex second:D:\codex-two
```

Each account gets its own colour, so you can tell at a glance which login a chat is on. **Share my setup between accounts** (in the same Settings section) gives every account the same instructions, skills and MCP servers. The full details are in [docs/accounts.md](docs/accounts.md).

**What Byx never does with your logins:**

- It never reads, copies, stores, proxies or sends a login, token or API key. You sign in with the tool itself, and the credentials stay in that tool's own folder.
- It removes API-key variables from each terminal's environment (`OPENAI_*` and `CODEX_*` for Codex, `GH_TOKEN` and `GITHUB_TOKEN` for Copilot), so a stray key cannot quietly replace the login you picked.
- A chat **stays on the login it started with**, even when you resume it. Nothing switches, pools or rotates logins, and Byx does not watch your usage or limits. If one login runs out of room, the account chip under the composer starts a **new** chat on another of your accounts, with a short note of the last few turns.
- Every login you add must be your own.

<a id="using-byx-within-anthropics-terms"></a>
### The terms of the tools you run

Byx starts the official, unmodified `claude`, `copilot` or `codex` program on your PC and shows it in your own browser, and a person types in it. It is made for **personal, interactive use of your own tools from your own devices**, and nothing else. It is not for automation, scheduled or looped runs, sharing a login or hosting these tools for other people. It has no features for those, and pull requests that add them are declined ([CONTRIBUTING.md](CONTRIBUTING.md)).

Anthropic's terms do not mention a tool like this one. The author's reading is that it is **low risk, but not a green light**. This is not legal advice, the terms change, and your use is your responsibility. [docs/COMPLIANCE.md](docs/COMPLIANCE.md) lists what Byx does and does not do, and which passages of the Anthropic, GitHub and OpenAI terms to read.

## Everything else it does

- **Chat view and Terminal view.** Every chat is a real terminal. The Chat view reads it as a conversation, with cards for permission requests and questions. The Terminal view is the raw terminal. Switch at any time.
- **A live browser.** A Chrome or Edge window that the agent in a Claude Code chat can drive while you watch. Take over whenever you like, then hand it back. It runs signed out and cannot reach your private networks.
- **Files.** A read-only file browser for the chat's folder, with previews. Files that look like secrets are hidden.
- **Take over outside sessions.** A Claude Code session you started in a normal terminal shows up in Fleet. Take it over to carry on the same conversation inside Byx, or stop it.
- **A tidy sidebar.** Live chats come first, a **Live only** switch hides the rest, older chats fold away, and the sidebar itself can be dragged shut when you want the room.
- **Pictures.** Paste or attach up to four pictures in a chat.
- **SSH hosts.** Lists the hosts in your `~/.ssh/config` and checks a host only when you ask. No passwords stored, no private keys taken. An alias whose `RemoteCommand` opens a folder is marked as a folder host, and the connection check ignores `RemoteCommand` so it still works for those aliases.
- **Library, Memory and MCP.** Browse skills, commands, agents and saved prompts, edit Claude memory notes, see your MCP servers. Attach skills to a chat, a project or everywhere.
- **Custom providers.** Add a service that speaks Claude's API (DeepSeek, Moonshot, MiniMax, Qwen, OpenRouter or your own endpoint) as an extra account for Claude Code.
- **Projects and archive.** The git repos in your projects folder appear as projects. Put chats away without deleting them.

## Security

Byx is a remote shell by design: anyone who can type in one of its terminals can run commands as your Windows user. So it stays shut unless everything lines up.

- It listens on `127.0.0.1` only and is reachable only through `tailscale serve`, never from the internet (Tailscale Funnel requests are refused).
- Your Tailscale identity is **checked with `tailscale whois`**, not taken on trust from a header. You can also limit it to a list of devices.
- **A second factor is required**: an authenticator app, passkeys, or both. With neither set up, Byx is closed to everyone, and the first one can only be set up on the PC that runs Byx.
- Every change carries a per-session token. There are lockouts after wrong codes, an audit log, secret files only you can read, a panic switch, and bypass mode and auto-trust stay off unless you switch them on.

The full policy, how to report a problem (GitHub private vulnerability reporting) and the risks that remain are in [SECURITY.md](SECURITY.md). Every hardening fix made before release, with the test that proves it, is in [docs/SECURITY-FIXES.md](docs/SECURITY-FIXES.md). If you are going to run Byx, please read both.

## What Byx deliberately does not do

- **No credential handling.** It never reads, stores, proxies or sends your Claude, GitHub or OpenAI login, tokens or API keys.
- **No headless or automated runs.** No `claude -p` or `codex exec` loops, no SDK, no scheduler, no agent that sends prompts on its own. A person types in the terminal.
- **No account switching, pooling or rotating.** One login per chat, and it stays on it. Byx does not watch your usage or limits.
- **No hosted service.** One person, one machine. There is no multi-user mode.
- **No calls of its own** to Anthropic's, GitHub's or OpenAI's servers: no model client, no polling of usage or sign-in state.

## Look and feel

Byx keeps it calm: near-white or near-black surfaces, ink text, capsule-shaped controls and one accent colour. The default accent is Byx green (`#2bd373`) with ink text on it, and Settings offers eight others. Status colours never change: running is green, idle grey, needs-you amber, failed red. Text is set in Inter, anything that names a thing (paths, ids, models) in JetBrains Mono, and the name "Byx" in Space Grotesk Bold. The fonts are bundled.

<p align="center"><img src="docs/images/palette.svg" alt="The colour palette: light surfaces, dark surfaces, the green accent and the status colours" width="900"></p>

Tokens, fonts and the logo files are in [docs/design/byx-design-system](docs/design/byx-design-system/README.md), under the same MIT licence.

## Settings

Every setting is a `BYX_*` environment variable, and the setup saves the ones you need. Only `BYX_ALLOWED` (the Tailscale login or logins allowed in) is required. The full list, with defaults, is in [docs/SETTINGS.md](docs/SETTINGS.md).

## Documentation status

<details>
<summary><b>Which pages are current</b></summary>

| Topic | Page | Status |
|---|---|---|
| Library | [docs/library.md](docs/library.md) | stale, to be replaced |
| Memory | [docs/memory.md](docs/memory.md) | stale, to be replaced |
| MCP | [docs/mcp.md](docs/mcp.md) | stale, to be replaced |
| Server notes | [v2/README.md](v2/README.md), [v2/terminal-bridge.README.md](v2/terminal-bridge.README.md) | current, for contributors |

The other pages are current: [docs/accounts.md](docs/accounts.md), [docs/codex.md](docs/codex.md), [docs/copilot.md](docs/copilot.md), [SECURITY.md](SECURITY.md), [docs/SECURITY-FIXES.md](docs/SECURITY-FIXES.md), [docs/COMPLIANCE.md](docs/COMPLIANCE.md), [docs/SETTINGS.md](docs/SETTINGS.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the [design notes](docs/design/README.md).

</details>

## Why it exists

I built Byx for myself, so that my own Claude Code chats, on more than one subscription, are never further away than my phone. It felt like a shame to leave it in a drawer, so here it is, in case it is useful to you too. It is MIT licensed, with no company behind it and no paid tier.

It is a spare-time project, so things move when I have time and there are no response-time promises. I may say no to things that do not fit (see [CONTRIBUTING.md](CONTRIBUTING.md)). Windows is the main platform; Linux ([docs/linux.md](docs/linux.md)) and macOS ([docs/macos.md](docs/macos.md)) run it as a service. CI tests every pull request on all three; please run the tests yourself too. [CHANGELOG.md](CHANGELOG.md) has the current version and what changed.

## Development

<details>
<summary><b>Commands and guards</b></summary>

```
npm test                  node --test --test-timeout=180000 "test/*.test.js" (about a minute; a stuck test fails after 3 minutes)
npm run web:install       npm ci inside web/
npm run web:build         builds the console from web/ into public/v2
npm run web:check         rebuilds into a temp folder and checks that the committed public/v2 is up to date
npm --prefix web run dev  Vite dev server on port 5173
```

The console is a Vite app in `web/`. The server (plain Node, no framework) serves the built `public/v2` at `/`, behind the same gates as everything else. If you change `web/`, rebuild and commit `public/v2`.

`npm test` includes some guards: no personal data in the tree (point `BYX_DENYLIST` at a file of your own identifiers to extend it), every security fix has a test (`test/security-release-gate.test.js`), and every visible "Byx" uses the brand font. Before you push, run `node scripts/install-hooks.js` once. It installs a pre-push hook that runs `scripts/prepush-scan.js`, which looks for secrets plus the identifiers in the file named by `BYX_DENYLIST` or in a git-ignored `scripts/.pii-denylist.txt`.

The screenshots come from the fake server in `test/fixtures/v2-term/fake-server.js` (`node test/fixtures/v2-term/fake-server.js`, then open `http://127.0.0.1:8618`), so they never show a real chat.

</details>

## Contributing

Small, focused pull requests are welcome. Please open an issue first for anything big. Read [CONTRIBUTING.md](CONTRIBUTING.md) and the [Code of Conduct](CODE_OF_CONDUCT.md). Never put tokens, tailnet names or personal data in an issue or pull request. Security problems go through [SECURITY.md](SECURITY.md), not a public issue.

## Licence

[MIT](LICENSE), copyright 2026 svumo. Third-party software and fonts are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
