# 1. Public CI and a hosted release, promoted by hand

Status: accepted (2026-12-06)

## Context

The repo had no CI: releases were built over ssh on the maintainer's own machines, and nothing tested pull requests on the three systems Byx supports.
The Desktop update feed was planned for a separate releases-only repo while the source was private. The source is the public `svumo/Byx` now.

docs/COMPLIANCE.md forbids headless, scheduled or automated runs. That rule is about Byx automating Claude, Copilot or Codex.

## Decision

- Repo CI is allowed because it only builds, tests and analyses code. `.github/workflows` holds exactly `test.yml`, `release.yml` and `codeql.yml`;
  none starts on a schedule or from another run or outside call, and none runs an AI CLI. `test/stripped.test.js` enforces this. CodeQL therefore has
  no weekly run. `dependabot.yml` is a GitHub service setting that runs none of our code, so its weekly interval is allowed.
- A pushed `v*` tag only makes a **draft** release. A person tries it, then promotes it with a manual run. A bad `latest.json` would reach every
  install, so no tag publishes by itself.
- Releases and the update feed (`desktop-updates`) live in `svumo/Byx`. This address is built into every install.
- Jobs read the repo only; the two that change releases (publish, promote) may write. The update key is a repository secret with an offline backup;
  while the committed key is the TEST key, no draft or promote is made.
- macOS is built for Apple Silicon only. Windows ships unsigned for now, with a step reserved for SignPath.
- Added 2026-12-22: GitHub's macOS arm64 runners run short and drop jobs. Pull requests are therefore tested on Linux and Windows only, and macOS
  on every push to `main`. A draft release is made without the macOS files when that build is missing and gets them from a re-run of the failed
  jobs in the same run; promote refuses a release with no macOS files. Re-running dropped jobs is a script a maintainer runs
  (`scripts/ci-retry-dropped.js`), not a fourth workflow and not a chained run.
- Added 2026-12-26: a test job runs up to 5 failed test files once more itself (`npm run test:ci`) and keeps what failed on the first try as an
  artifact of the run. No fourth workflow, and access stays read-only.
- The release logic is `scripts/release/ci.js` over `lib.js`, so `npm test` covers it. `release.js` stays for local builds.

## Consequences

Copies built with the old feed address must be updated by hand once. The signing key exists on GitHub, so access to the repo's settings and workflows
must be guarded like the key itself.
