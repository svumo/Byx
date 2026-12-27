# 0008: Byx offers to install Crosstalk, a separate plugin

## Decision

Byx offers Crosstalk in the first run and manages it in Settings → Crosstalk. Offering a separate plugin does not change Byx's own rules: Byx sends no prompt, reads no usage or limits, and moves no chat or login. Crosstalk can do things Byx does not (wake a chat, offer to move work), so the screen says so before any Install button can be pressed: one short text that is always visible (optional, not part of Byx, can wake a chat and use that account without you typing). The owner chose the short form after trying the page; the number of wake-ups, the plain-text messages, the approval rule and the source are behind More, and in full in [accounts.md](../accounts.md#crosstalk) and [COMPLIANCE.md](../COMPLIANCE.md).

What is run, only on a press, in one module (`src/accounts/crosstalk.ts`), with fixed arguments, the account's folder as `CLAUDE_CONFIG_DIR`, Byx's data folder as working folder and a terminal's cleaned environment:

- `claude plugin list --json`
- `claude plugin install crosstalk --marketplace svumo/claude-crosstalk --scope user`
- `claude plugin marketplace update claude-crosstalk`, then `claude plugin update crosstalk@claude-crosstalk --scope user`
- `claude plugin uninstall crosstalk@claude-crosstalk --scope user --keep-data`

Each install, update or remove lists the plugins first, so an install never adds a second copy beside another one. The request is answered at once and the page reads the result from memory, because some web views drop a request that stays silent for about a minute.

What is read and written: only `setup.json` in Crosstalk's shared folder (`src/accounts/crosstalk-guard.ts`). Before the first install on a computer with no shared folder, Byx writes `usageStop: 0` and `usageLarge: false`, so the guard starts off; a confirmed failed install takes it back. In an existing folder an install writes nothing. A guard switch changes one `usageProfiles` entry. The format is claude-crosstalk's `docs/setup-json.md` (commit 15a49d9, version 1.10.0).

What stays forbidden: opening anything else in the shared folder, passing `-y` or `--accept-command`, running any of this at start-up, on a timer, on page load or when an account is added. [0006](0006-setup-scan-reads-login-folders.md) is unchanged.
