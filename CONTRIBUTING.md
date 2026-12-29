# Contributing to Byx

Thanks for taking a look. Byx is a spare-time project, so please keep this simple.

## Scope

Byx is a single-user, Windows-first remote console for your own Claude Code terminals. Changes that fit that are welcome: bug fixes, small improvements, docs, tests, Windows polish.

Please open an issue first for anything big. These are out of scope on purpose, so a pull request for them will be declined:

- Handling, storing or forwarding Claude credentials or tokens
- Scheduled, looped or triggered runs (timers, webhooks, start on boot), and any headless run on a plan login. The headless uses are Workflows (started by hand, API key only, all in `v2/flows/`) and two narrow exceptions on your own login. One is Settings → Crosstalk (`src/accounts/crosstalk.ts`): only on a press, the official `claude plugin` commands for that one plugin, no prompt sent ([ADR 0008](docs/adr/0008-crosstalk-plugin.md)). The other is Settings → Accounts → Find Chrome browsers (`src/accounts/chrome-browsers.ts`), only on a press, the official `claude` for a few seconds without a terminal, no prompt sent; `claude` itself contacts Anthropic with that login and Byx reads no token. Open Chrome in Byx Desktop (`src/accounts/chrome-open.ts`) repeats the same check for one account, on a press or when you approve a chat's request, for up to about a minute
- Account switching or pooling
- Multi-user or hosted-service features

See [docs/COMPLIANCE.md](docs/COMPLIANCE.md) for why.

## Running the tests

Please run the tests yourself before you open a pull request. CI then runs them on Windows and Linux, with the type check, a check that the console built, and the Desktop shell's Rust tests. The macOS run follows on main after the merge, because GitHub's macOS runners are often short.

```
npm install            also builds the console
npm run test:changed   the tests your change can affect
npm run test:fast      everything but the slow tests, plus the security tests
```

It needs Node.js 24. The whole suite, `npm test`, took about 9 minutes on a busy 6-core Linux machine, and takes about 40 minutes on Windows in CI; leave it to CI unless `test:changed` cannot place your change. If you touch the web console, also run `npm run web:build` before the tests; commit only the source in `web/`.

## Development

```
npm test                  node scripts/run-tests.js --test-timeout=180000 "test/*.test.js" "test/parity/*.test.js" (about 9 minutes on Linux; a stuck test fails after 3 minutes)
npm run test:changed      only the tests a change can affect; "-- --list" prints the choice
npm run test:fast         every test file that is not slow, and the security tests; "-- --list" names what it leaves out
npm run test:slow         the browser tests and the files in test/slow-tests.json
npm run test:ci           what CI runs: npm test, and up to 5 failed test files once more (docs/agents/tests.md)
npm run web:install       npm ci inside web/
npm run web:build         builds the console from web/ into public/v2 (npm ci and npm start do it when needed)
npm run web:check         rebuilds into a temp folder and checks that your local public/v2 matches web/
npm --prefix web run dev  Vite dev server on port 5173
```

`npm test` runs `node --test` inside one temp folder per run, which `scripts/run-tests.js` removes at the end (a killed run's folder is removed by the next one). A file run directly with `node --test` gets no such clean-up.

The runner also stops a run that passes its time limit (`BYX_TEST_RUN_MINUTES`, 30, on macOS 60, on Windows 90) or, on Linux and macOS, its memory cap (`BYX_TEST_MEMORY_MAX`, on Linux half the machine's memory, within 4 to 8 GB; on macOS three quarters of it, where the time limit is the main protection; on Windows a heap limit of 2 GB per Node process). `0` or `off` switches one off; in CI both are off unless set. To add a slow test, list its file in `test/slow-tests.json` with a short reason: `test:fast` fails on a test over 3 s (9 s on Windows). More in [docs/agents/tests.md](docs/agents/tests.md).

The console is a Vite app in `web/`. The server (plain Node, no framework) serves the built `public/v2` at `/`, behind the same gates as everything else. `public/v2` is not committed: `npm ci` builds it ([ADR 0011](docs/adr/0011-console-built-on-install.md)).

`npm test` includes some guards: no personal data in the tree (point `BYX_DENYLIST` at a file of your own identifiers to extend it), every security fix has a test (`test/security-release-gate.test.js`), and every visible "Byx" uses the brand font. Before you push, run `node scripts/install-hooks.js` once. It installs a pre-push hook that runs `scripts/prepush-scan.js`, which looks for secrets plus the identifiers in the file named by `BYX_DENYLIST` or in a git-ignored `scripts/.pii-denylist.txt`.

### Remaking the screenshots

The README pictures come from **demo data**, never from a real chat: the fake server in `test/fixtures/v2-term/fake-server.js` with `BYX_FAKE_DEMO=1` serves four made-up projects (tidepool, ledgerline, pantry-api, fieldnotes) on six accounts, with chats in Claude Code, Copilot and Codex. The chats live in `demo-data.js` and `demo-chats.js` in `test/fixtures/v2-term/`, and the other pages (Workflows, Library, Memory, Fleet, providers) in `demo-pages.js`. The data has no failures, usage or limit bars, and only placeholder names (`you`, `device-a`, `you@example.com`, `example.ts.net`). Without the flag the fake server answers as it always did.

```
npm run web:build
BYX_FAKE_DEMO=1 node test/fixtures/v2-term/fake-server.js     look at it: http://127.0.0.1:8618/v2/
node scripts/shots/readme.js                                 writes every README picture to docs/images
node scripts/shots/readme.js --only hero,fleet --out /tmp/shots     only some, somewhere else
```

The list `SHOTS` in that script has one entry per picture: its size, page and what is pressed first. Pictures are drawn in the dark theme at two device pixels per CSS pixel. GitHub shows a README at most 838 px wide, so take a page in a window of about 920 CSS pixels, and a split view in one of 1100 to 1280: a wider one makes the text too small and soft there. Every colour is kept, and the rounded corners and thin border are part of the file. An entry with `pages` puts several pages side by side in one file. The script fails when a word is drawn with a font that is not bundled. Signs the bundled fonts lack (▾, box lines) come from the machine and are listed.

The README does not use a picture of the Byx Desktop window at the moment. To take one, use a **debug** build. Start the fake server with `BYX_FAKE_DEMO=1` on a port, then start the debug build with `BYX_DESKTOP_DEMO_PORT=<that port>`: the window then talks to the fake server instead of its own engine. The override only exists in debug builds (`cfg(debug_assertions)`), and a release build ignores it. It takes a loopback port number only (`policy::demo_port`).

Before you commit a picture, look at it at full size and check it against your denylist (the same one as above): no real names, hosts, tailnet or LAN addresses, usernames in the title bar, taskbar or tray. Keep each file well under 1 MB.

The fake server has made-up Crosstalk accounts with `BYX_FAKE_CROSSTALK=1`: `/v2/first-run.html?reset=1` is a fresh Desktop's first run, `/v2/#/settings/crosstalk` the Settings section.

## Documentation status

<details>
<summary><b>Which pages are current</b></summary>

| Topic | Page | Status |
|---|---|---|
| Library, My setup | [docs/library.md](docs/library.md) | current |
| Memory | [docs/memory.md](docs/memory.md) | current |
| MCP | [docs/mcp.md](docs/mcp.md) | current |
| Server notes | [v2/README.md](v2/README.md), [v2/terminal-bridge.README.md](v2/terminal-bridge.README.md) | current, for contributors |

The other pages are current: [docs/accounts.md](docs/accounts.md), [docs/codex.md](docs/codex.md), [docs/copilot.md](docs/copilot.md), [SECURITY.md](.github/SECURITY.md), [docs/SECURITY-FIXES.md](docs/SECURITY-FIXES.md), [docs/COMPLIANCE.md](docs/COMPLIANCE.md), [docs/SETTINGS.md](docs/SETTINGS.md), [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md) and the [design notes](docs/design/README.md).

</details>

## Pull requests

- Keep them small and focused: one change, one pull request.
- Say what changed and why, and how you checked it. The pull request template asks for this.
- Add or update a test when you fix a bug.
- Windows comes first. If a change behaves differently on another system, say so.
- Follow the style of the code around your change. No new dependencies without a good reason.

## No secrets or personal data

Never put these in an issue, a pull request, a log or a screenshot:

- Tokens, API keys, authenticator secrets, cookies, passkey data
- Your Tailscale login, tailnet name or device names (use placeholders such as `you@example.com`, `device-a` and `example.ts.net`)
- Paths or logs that contain your name, and screenshots with personal data

If you find a security problem, do not open a public issue. Follow [SECURITY.md](.github/SECURITY.md).

## Conduct

Be kind. By taking part you agree to the [Code of Conduct](.github/CODE_OF_CONDUCT.md).

## Licence

By contributing you agree that your contribution is released under the MIT licence in [LICENSE](LICENSE).
