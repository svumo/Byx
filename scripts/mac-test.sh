#!/usr/bin/env bash
# Run the whole test suite on a Mac over ssh, from this checkout (Git Bash on Windows, or any bash with ssh and scp).
#
#   BYX_MAC_HOST=<ssh host> scripts/mac-test.sh        or        scripts/mac-test.sh <ssh host>
#
# What it does:
#   1. bundles HEAD (git bundle, so uncommitted changes are NOT tested: commit first) into a mktemp -d folder;
#   2. copies it to ~/byx-test.bundle on the Mac;
#   3. sends scripts/mac-test-remote.zsh over ssh's stdin to `zsh -l -s` (a login shell, so /usr/local/bin and brew are on PATH),
#      which checks the commit out in ~/byx-test, runs npm ci, npm run typecheck and scripts/run-tests.js (node --test) with a junit reporter;
#      The tests' temp folders are in one run folder under /tmp, removed at the end.
#   4. copies the junit file back to local/mac-test-results.xml and the console output to local/mac-test-output.txt (local/ is git-ignored).
# The exit code is the remote run's. No host, user or address is written in this file: the host comes from the argument or BYX_MAC_HOST.
# Use a separate macOS user for this (see the plan): the tests never sit next to real logins.
set -euo pipefail

HOST="${1:-${BYX_MAC_HOST:-}}"
if [ -z "$HOST" ]; then
  echo "usage: scripts/mac-test.sh <ssh host>   (or set BYX_MAC_HOST)" >&2
  exit 2
fi
case "$HOST" in
  -*) echo "mac-test: the host must not start with '-'" >&2; exit 2 ;;
esac

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

REF_NAME="$(git rev-parse --abbrev-ref HEAD)"
SHA="$(git rev-parse HEAD)"
# the ref name goes into the remote command line, so it must be plain (a branch name, or HEAD when detached)
if ! printf '%s' "$REF_NAME" | grep -Eq '^[A-Za-z0-9._/-]+$'; then REF_NAME="detached"; fi
if [ -n "$(git status --porcelain --untracked-files=no)" ]; then
  echo "mac-test: warning: uncommitted changes are not in the bundle; testing $SHA as committed" >&2
fi

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

echo "mac-test: bundling $REF_NAME ($SHA)"
git bundle create "$tmp/byx.bundle" HEAD
scp -q "$tmp/byx.bundle" "$HOST:byx-test.bundle"

mkdir -p local
echo "mac-test: running the suite on the Mac (this takes a while)"
set +e
ssh "$HOST" 'zsh -l -s' -- "$REF_NAME" "$SHA" < scripts/mac-test-remote.zsh 2>&1 | tee local/mac-test-output.txt
code=${PIPESTATUS[0]}
set -e

if scp -q "$HOST:byx-test/mac-results.xml" local/mac-test-results.xml; then
  echo "mac-test: junit results in local/mac-test-results.xml"
else
  echo "mac-test: no junit results came back" >&2
fi
echo "mac-test: console output in local/mac-test-output.txt"
echo "mac-test: exit $code"
exit "$code"
