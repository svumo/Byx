# Tests

| Command | What it runs | When |
|---|---|---|
| `npm run test:changed` | the test files a change can affect | while working |
| `npm run test:fast` | every test file that is not slow, and the security tests, slow or not | before a push |
| `npm run test:slow` | `*-browser.test.js` and the files in `test/slow-tests.json` | when you want them |
| `npm test` | the whole suite | locally when a change cannot be placed |
| `npm run test:ci` | the whole suite, and a few failed test files once more | CI; by hand when you want the same |

Run the whole suite only through `npm test`, so any limit the machine sets applies.

## test:changed

`npm run test:changed -- --list` prints the choice and runs nothing. The rules are in `scripts/tests/pick.js`. Changes are compared with where the
branch left `origin/main` (or `main`), uncommitted and untracked files included. A test is picked when it changed, says the changed file's base name
(as a path part or a quoted string, also when several files share that name), is named after it, or reaches it through `require` or `import`; a small table covers styles, split views and documents. The four whole-repo
guards always run. It runs everything for `package.json`, a lockfile, `tsconfig*.json`, `scripts/`, test helpers and fixtures, a source file that
finds no test of its own, or when no main branch is found.

Saying a base name is enough to run a test, but not enough to make it the file's own. A test is a file's own when it is named after it,
requires or imports it, says its path (`desktop/isolation/index.js`; for the console's source also the path below `web/src`), or says its
base name while no other file in the repo has that name and the name is not a common one (`index.js`, `main.js`, `README.md` and the like).
A source file with no test of its own runs everything, whatever says its base name: a new `index.js` does not get by on the tests of some
other `index.js`.

These rules put safety before speed:

- A change to any code of the server (a code file under `server/`, `v2/` or `src/`) also runs every test that starts the whole server through
  `test/helpers/server.js`. That is about 70 files, so a server change runs about a quarter of the suite. A file that nothing requires by name
  (it is started by a path worked out at run time) also runs the tests that use the code next to it.
- A change under `web/src` or `public/v2` also runs every test that reads the built console and the checks of the build. A change under
  `web/src` runs every `*-browser.test.js` as well.
- Tests that walk a whole folder and name no file in it are listed in `SCAN_TABLE` in `scripts/tests/pick.js`: the brand-font and overlay
  rules for `web/src`, the pull-request-number check for the documents, the checks on the test files themselves, the command list of the
  desktop app's Rust code, and `test/prestrip.test.js` for every `.ts` file of the engine (`src/**/*.ts`), which it loads one by one. `test/test-changed.test.js` fails when a test that lists one of those folders is neither in the table nor on its
  "not a scanner" list.

What it cannot know: a test that walks some other folder, or reads a file by a path it works out, is left out, and `--list`
says "not known to read it some other way" for it. `npm run test:fast` and CI run those. Add such a test to the table when you write one.

A signal to any of the three commands is passed on to the run, which stops its tests and removes its folders.

## test:ci

`npm run test:ci [-- --record <file>]` (`scripts/tests/ci.js`) runs what `npm test` runs. `npm test` itself never tries again.

It runs the failed test files once more, only those, when the first run ended with exit code 1 and names 1 to 5 failed files, all of them files of
the suite. A `describe` that fails by itself, for example in its `after` hook, counts as a failure of its file. The second run's exit code is the
result, so any failure in it is red. `--test-shard` is taken out of `NODE_OPTIONS` for it, and a second run with no result for one of the files is
red. Otherwise (a guard stop, 124 or 137; a signal; no file named; a test defined in a helper; a failure
in the run's counts that is not named; more than 5 files) the first exit code stays and one line says why.

A test that passed only on the second try gets a `::warning::` line. With `GITHUB_STEP_SUMMARY` set, the first-try failures are added to the job
summary. With `--record`, a run that was not green on the first try also writes JSON: `version`, `os`, `shard`, `runId`, `attempt`, `commit`,
`retried`, `reason` (why not), and `tests` with `name`, `file`, `error` (first line, folders and the user and host name masked) and `second`
(`passed`, `failed`, `not run`, or `null` with no second run).

CI keeps each job's record as an artifact named `first-try-<os>-<shard>-<attempt>` for 90 days. `node scripts/ci-flaky.js [--days <n>] [--repo <owner/name>]`
(needs the gh CLI, signed in) adds them up per test, most frequent first, with run links. A fork's pull request can upload anything under these
names, so the script only shows what it has checked.

## Slow tests

`test:fast` fails on a test over 3 s (9 s on Windows) after running its file up to twice more on its own: it fails
only if the test is over the limit every time. A test with subtests is judged by its own time, and each subtest by its own. Make it faster, or add
the file to `test/slow-tests.json` with a short reason.

The security tests listed as `SECURITY` in `scripts/tests/suite.js` start real servers and are on the slow list, and `test:fast` runs them all
the same, without the 3 s check. `npm run test:fast -- --list` (or `test:slow`) names the files a tier runs and the ones it leaves out.

## The runaway guard

`scripts/run-tests.js` stops a run that goes on too long (exit 124) and, on Linux and macOS, one that takes too much memory (exit 137), then removes
its temp folder and names the largest process.

| Setting | Default |
|---|---|
| `BYX_TEST_RUN_MINUTES` | 30; 60 on macOS; 90 on Windows |
| `BYX_TEST_MEMORY_MAX` | a size such as `6G`. For the whole run: on Linux half the machine's memory, at least 4 GB and at most 8 GB, never more than the machine has; on macOS three quarters of the machine's memory. On Windows 2 GB of heap per Node process |

`0` or `off` switches a limit off. With `CI` set, both are off unless given, and the run says so in one line.

- Linux adds up resident sizes first. Over the cap, it counts again with shared pages once (`smaps_rollup`) and stops only if that is over too.
  Where that cannot be read (WSL 1, an old kernel, some sandboxes) the memory cap switches itself off with one line, and the time limit stays.
- macOS gives resident sizes only. A whole run measured there peaked at 3.0 GB on a 4-core machine with 8 GB, so the default is about twice a
  normal peak. A process that grows without end is compressed or swapped, and its resident size stays under the machine's memory, so the cap may
  never be reached: on macOS the time limit is the main protection. That slow machine took just under 30 minutes for `npm test`, hence 60.
- A stop that does not go through says "tried to stop" and names only what was done. On Windows, when `taskkill` fails, a kill was sent to
  `node --test` itself only. On Linux and macOS, when the processes cannot be read part-way, it went to `node --test` and to the processes
  already frozen. Either way, processes the run started may still be running.
- A helper that detaches and whose parent ends within about a second of starting it can be missed.
- On Windows a detached helper whose parent has already ended is not stopped with the run: `taskkill` follows live parents only. Linux and
  macOS remember such a helper and stop it.

See [platform differences](../platform-differences.md).
