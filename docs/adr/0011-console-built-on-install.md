# The console is built on install, not committed

`public/v2` (the build of `web/`) used to be in git, so any two web pull requests conflicted on it. It is now ignored by git, and `server/build-console.js` builds it.

A stamp in `build/console.json` holds hashes of the source and of `web/package-lock.json`. It is outside `public/v2`, which the front-end version hashes. A build goes into a temporary folder first, and `index.html` is copied last, so a failed build leaves the earlier one. Only regular files count as source, not symlinks. When Vite fails and its tools were not installed in the same run, they are installed once more and it is tried again.

Who uses the build, and how each gets it:

- A Server from a git checkout: `npm ci` (postinstall), which fails when the console cannot be built.
- `npm start`: builds when missing or out of date, and starts anyway if that fails. Not under systemd or launchd.
- An installed service: never builds. The log and `npm run doctor` say when to run `npm ci`.
- Byx Desktop and releases: `desktop/scripts/assemble.js` builds it, copies it into the engine and stops if it is missing.
- CI: `npm ci` builds it, then `node server/build-console.js --check` fails the job if it is not there (the browser tests would skip).
- `release.js prep`: `npm run web:build` before the tests.

The engine inside Byx Desktop has no `web/`, so the script does nothing there. That is why it lives in `server/`.

The cost: `npm ci` needs a network connection for the build tools and takes longer.
