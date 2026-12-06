# Contributing to Byx

Thanks for taking a look. Byx is a spare-time project, so please keep this simple.

## Scope

Byx is a single-user, Windows-first remote console for your own Claude Code terminals. Changes that fit that are welcome: bug fixes, small improvements, docs, tests, Windows polish.

Please open an issue first for anything big. These are out of scope on purpose, so a pull request for them will be declined:

- Handling, storing or forwarding Claude credentials or tokens
- Headless, scheduled or automated Claude runs
- Account switching or pooling
- Multi-user or hosted-service features

See [docs/COMPLIANCE.md](docs/COMPLIANCE.md) for why.

## Running the tests

Please run the tests yourself before you open a pull request. CI then runs them on Windows, Linux and macOS, with the type check, the console build check and the Desktop shell's Rust tests.

```
npm install
npm test
```

It needs Node.js 24 and takes about a minute. If you touch the web console, also run `npm run web:install` and `npm run web:build`.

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

If you find a security problem, do not open a public issue. Follow [SECURITY.md](SECURITY.md).

## Conduct

Be kind. By taking part you agree to the [Code of Conduct](CODE_OF_CONDUCT.md).

## Licence

By contributing you agree that your contribution is released under the MIT licence in [LICENSE](LICENSE).
