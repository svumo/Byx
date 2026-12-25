# Tests

| Command | What it runs | When |
|---|---|---|
| `npm run test:changed` | the test files a change can affect | while working |
| `npm run test:fast` | every test file that is not slow | before a push |
| `npm run test:slow` | `*-browser.test.js` and the files in `test/slow-tests.json` | when you want them |
| `npm test` | the whole suite | CI; locally when a change cannot be placed |

Run the whole suite only through `npm test`, so any limit the machine sets applies.

## test:changed

`npm run test:changed -- --list` prints the choice and runs nothing. The rules are in `scripts/tests/pick.js`. Changes are compared with where the
branch left `origin/main` (or `main`), uncommitted and untracked files included. A test is picked when it changed, names the changed file, is named
after it, or reaches it through `require` or `import`; a small table covers styles, split views, documents and the console build. The four
whole-repo guards always run. It runs everything for `package.json`, a lockfile, `tsconfig*.json`, `scripts/`, test helpers and fixtures, a source
file that finds no test, or when no main branch is found.

Tests that start the whole server are not followed through the server: they run when they name the file or its feature. CI runs the rest.

## Slow tests

`test:fast` fails on a test over 3 s (9 s on Windows) after running its file up to twice more on its own: it fails
only if the test is over the limit every time. Make it faster, or add the file to
`test/slow-tests.json` with a short reason.

## The runaway guard

`scripts/run-tests.js` stops a run that goes on too long (exit 124) and, on Linux and macOS, one that takes too much memory (exit 137), then removes
its temp folder and names the largest process.

| Setting | Default |
|---|---|
| `BYX_TEST_RUN_MINUTES` | 30; 90 on Windows |
| `BYX_TEST_MEMORY_MAX` | a size such as `6G`. For the whole run: on Linux half the machine's memory, at most 8 GB; on macOS the machine's memory. On Windows 2 GB of heap per Node process |

`0` or `off` switches a limit off. With `CI` set, both are off unless given.

The macOS cap is higher because macOS gives only resident sizes, which count shared pages once per process, and nothing to confirm them with. A
whole run measured there peaked at 3.0 GB on a 4-core machine with 8 GB. That machine is slow and took just under 30 minutes for `npm test`: on
one like it, set `BYX_TEST_RUN_MINUTES` higher. See [platform differences](../platform-differences.md).
