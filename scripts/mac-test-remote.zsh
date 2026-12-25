# Runs ON THE MAC, sent by scripts/mac-test.sh over ssh's stdin:   ssh <host> 'zsh -l -s' -- <ref name> <commit> < scripts/mac-test-remote.zsh
# zsh -l matters: a plain `ssh host cmd` has sshd's PATH (/usr/bin:/bin:/usr/sbin:/sbin), with no /usr/local/bin/node and no brew.
# It checks out the bundled commit in ~/byx-test (made once), then npm ci, npm run typecheck and the suite with a junit reporter.
# The tests use temp folders under /tmp (scripts/run-tests.js makes one per run and removes it), which TCC does not protect. The exit code is the test run's, or the typecheck's
# when the tests pass and the typecheck did not (build choice: a typecheck failure must not read as green).
# Everything is in main(), run with stdin from /dev/null: zsh -s reads this script from stdin, and a child (npm, node) that read stdin
# would otherwise eat the rest of the script.
main() {
  emulate -L zsh
  setopt pipefail

  REF_NAME="${1:-unknown}"
  SHA="${2:-}"
  BUNDLE="$HOME/byx-test.bundle"
  WORK="$HOME/byx-test"

  echo "== byx mac test: $REF_NAME ${SHA}"
  echo "-- uname -m: $(uname -m)"
  echo "-- macOS: $(sw_vers -productVersion 2>/dev/null) ($(sw_vers -buildVersion 2>/dev/null))"
  echo "-- node: $(node -v 2>/dev/null || echo 'not found')   npm: $(npm -v 2>/dev/null || echo 'not found')"
  echo "-- git: $(git --version 2>/dev/null || echo 'not found')"
  echo "-- tmux: $(tmux -V 2>/dev/null || echo 'not installed')"
  echo "-- ps lstart (LC_ALL=C TZ=UTC): '$(LC_ALL=C TZ=UTC /bin/ps -o lstart= -p $$ 2>/dev/null)'"
  echo "-- PATH: $PATH"

  if [[ ! -f "$BUNDLE" ]]; then echo "no bundle at $BUNDLE" >&2; exit 2; fi
  if ! command -v node >/dev/null 2>&1; then echo "node is not on the login PATH: install the Node 24 pkg" >&2; exit 2; fi

  if [[ ! -d "$WORK/.git" ]]; then git init -q "$WORK" || exit 2; fi
  cd "$WORK" || exit 2
  git fetch -q "$BUNDLE" HEAD || exit 2
  git checkout -qf FETCH_HEAD || exit 2
  git clean -qfdx -e node_modules -e web/node_modules || exit 2
  if [[ -n "$SHA" && "$(git rev-parse HEAD)" != "$SHA" ]]; then echo "checked out $(git rev-parse HEAD), expected $SHA" >&2; exit 2; fi
  echo "-- checked out $(git rev-parse --short HEAD) in $WORK"

  echo "== npm ci"
  npm ci --no-audit --no-fund || { echo "npm ci failed" >&2; exit 3; }

  echo "== npm run typecheck"
  npm run typecheck
  typecheck=$?
  if (( typecheck != 0 )); then echo "!! TYPECHECK FAILED (exit $typecheck); running the tests anyway"; fi

  echo "== node scripts/run-tests.js"
  rm -f mac-results.xml
  BYX_TEST_RUN_MINUTES=90 node scripts/run-tests.js --test-concurrency=2 --test-timeout=300000 \
    --test-reporter=spec --test-reporter-destination=stdout \
    --test-reporter=junit --test-reporter-destination=mac-results.xml \
    "test/*.test.js" "test/parity/*.test.js"
  tests=$?

  echo "== done: tests exit $tests, typecheck exit $typecheck"
  if (( tests != 0 )); then exit $tests; fi
  exit $typecheck
}

main "$@" </dev/null
