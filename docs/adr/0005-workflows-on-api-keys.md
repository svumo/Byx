# 0005: Workflows run on API keys only

## Decision

Byx has Workflows: ordered steps (AI step, your approval, check), started by hand, run with the official `claude -p`. They use a workflow API key or a public custom provider, never a plan login. The rule is one function (`v2/flows/accounts-rule.js`) with no setting to turn it off. No user or project settings file is read and no hook runs; the project's CLAUDE.md is passed in. The computer's managed settings cannot be switched off, so a computer whose managed settings choose the sign-in is refused (`v2/flows/managed.js`). The key is in no environment or command line: Claude Code gets it through an `apiKeyHelper` that Byx answers once per step. Claude Code's environment scrub is not used, because on Linux it starts a sandbox that leaves empty files in the project and makes files such as `package.json` read-only to the step. `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` is not used, because with it claude never asks the key helper. A step always runs in Claude Code's "default" permission mode, and each of Byx's modes is given its meaning with explicit allowed and disallowed tools. Code calls them "flows"; the page says "Workflows".

## Why

A short build-and-check chain is useful, and an API key is the way meant for non-interactive use. Plan logins stay for interactive chats.

## Left out

Schedules, webhooks, Codex and Copilot, account pooling, usage polling, merging, pushing, deploying.

## Consequences

- Byx is no longer "nothing headless": docs say what exactly is.
- A check is a command line the person typed, so it runs in the system shell. It is the only place a shell is used.
