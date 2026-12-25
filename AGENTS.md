# Agent notes for Byx

## Agent skills

### Issue tracker

Local markdown under `.scratch/` (gitignored, never committed). See `docs/agents/issue-tracker.md`.

### Triage labels

The five default labels: `needs-triage`, `needs-info`, `ready-for-agent`, `ready-for-human`, `wontfix`. See `docs/agents/triage-labels.md`.

### Domain docs

Single-context: `docs/GLOSSARY.md` and `docs/adr/`, created when first needed. See `docs/agents/domain.md`.

## Tests

While working, run `npm run test:changed`; before a push, `npm run test:fast`. Leave the whole suite to CI unless the change cannot be placed, and run it only through `npm test`, so any limit the machine sets applies. See `docs/agents/tests.md`.

## Layout

The server code is in `server/`. The top-level `server.js` and `ts-hook.js` only load their namesakes there: installed services and Byx Desktop start Byx by those paths, so keep them.
