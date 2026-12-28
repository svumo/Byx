# Releasing Byx Desktop

How a Byx Desktop release is built, signed, smoke-tested and promoted, and what to do when the update key is lost or must change. Releases are built
on GitHub's runners ("Hosted release" below; the rules live in `scripts/release/lib.js` and `scripts/release/ci.js`). The older flow over ssh to your
own build hosts, `node scripts/release/release.js <step> --dry-run | --run`, still works for local builds; run every step with `--dry-run` first: it
prints every command, check and remote script, and runs none.

Status: the updater key in the repo is still the **TEST update key** (see "Update key"), so the hosted release refuses to make a draft or to promote
until the owner's real public key replaces it. Windows code signing is not set up, so the Windows installer is unsigned.

## Where releases live

In the public source repo, `svumo/Byx`: each version's installers are in its release `v<version>`, and the update feed is the `desktop-updates`
pre-release there. The in-app updater reads GitHub Releases without a token, so the repo must be public before the first update works.

**The move from `svumo/byx-releases`.** Earlier plans put releases in a separate releases-only repo, `svumo/byx-releases`. That is dropped. A copy
built before this change still reads the old feed and will not see updates: install the new version by hand once. The local flow's config still
accepts a releases-only repo of your own as `repo`, but never another source repo.

## Hosted release (GitHub Actions)

`.github/workflows/release.yml`. Nothing in it runs on a timer or on its own beyond a pushed tag (docs/adr/0001-public-ci-and-release.md).

### Secrets (once)

In the repo's Settings > Secrets and variables > Actions, the owner adds:

| Secret | What |
|---|---|
| `TAURI_SIGNING_PRIVATE_KEY` | the contents of the real update key file ("Update key") |
| `TAURI_SIGNING_PRIVATE_KEY_PASSWORD` | its password |

They are given only to the `tauri build` and "stage" steps and are never printed. Keep the offline backup of the key. The repository variable
`SIGNPATH_ENABLED` gates the `sign-windows` step, which does nothing yet: leave it unset.

### 1. Push the tag: a draft release

Before the tag, add the release's What's new entry (`web/src/lib/changelog.js`): its line, without the leading version, becomes the `notes` in
`latest.json`, which the banner in What's new shows. With no entry the notes are only the version and a link, and the banner shows no notes line.

The tag must be `v` plus the one version in `package.json` and `desktop/src-tauri/Cargo.toml`; anything else stops the build. Pushing it:

- builds Windows (NSIS setup.exe), Linux on Ubuntu 22.04 (.deb, repacked with xz and signed again, and .rpm) and macOS on Apple Silicon (.app.tar.gz
  for updates and .dmg for a first install, ad-hoc signed);
- on macOS, starts the bundled engine without the window and fails unless it prints `BYX_READY` within 60 s;
- checks every `.sig` against the public key in `tauri.conf.json` and the version it was signed for, then makes a **draft** release `v<version>`
  with the installers, the `.sig` files and `SHA256SUMS`. The update feed is not touched, and nobody but the repo's maintainers sees the draft.

A tag that already has a release is refused: delete a failed draft by hand before running the build again. The one exception is the draft below
that waits for its macOS files.

### macOS on GitHub's runners

GitHub's macOS arm64 runners run short, mostly between 15:00 and 24:00 UTC. A job that gets no machine is cancelled after about 15 minutes with
no step run ("The job was not acquired by Runner"). Nothing is wrong with the code then; Windows and Linux never have this. So:

- **The draft does not wait for macOS.** When the macOS build was cancelled or failed, the draft is made from the Windows and Linux files, with a
  `SHA256SUMS` of those. Its notes start with "Mac files are still building", and the run stays red.
- **"Re-run failed jobs" on that same run** builds macOS again. When it succeeds, its files are added to the same draft, `SHA256SUMS` is written
  again with every file, and the notes lose that line. The result is the draft a first-time green run makes. The Windows and Linux files must be
  the ones already in the draft, or the step stops. Pushing the tag again is not the way: re-run the failed jobs.
- **Promote refuses a release with no macOS files**, so a draft that still waits cannot reach the update feed (`latest.json` always carries every
  platform).
- **Pull requests are not tested on macOS.** `test.yml` runs Linux and Windows on a pull request, and macOS as well on every push to `main`, so
  macOS is tested after the merge. Look at the newest `test` run on `main` before you promote a release: a red macOS job there is either dropped
  (re-run it) or a real failure that must be fixed first.

`scripts/ci-retry-dropped.js` does the re-running for you. Run it on your own machine with the `gh` CLI signed in; nothing in CI starts it:

```
node scripts/ci-retry-dropped.js --tag v2.4.0       the newest release run of that tag
node scripts/ci-retry-dropped.js --branch main      the newest test run on main
node scripts/ci-retry-dropped.js 1234567890         one run, by its id
```

It waits for the run to end. When every job that did not pass was dropped (cancelled with no step run), it waits 10 minutes (`--wait <minutes>`),
re-runs the failed jobs, and tries up to 6 times (`--max <n>`). A job that ran and failed is never re-run. A run somebody cancelled before its
jobs started looks the same as a dropped one, so point it only at runs you want finished. Its last line is the answer:

| Line | Meaning | Exit code |
|---|---|---|
| `RESULT: PASS` | the run is green | 0 |
| `RESULT: REAL_FAILURE` | a job ran and failed: read its log | 1 |
| `RESULT: STILL_DROPPED` | still no runner after every try: run it again later | 2 |
| `RESULT: SUPERSEDED` | a newer run of the same branch exists, so this one was left alone | 4 |

Exit code 3 with no `RESULT` line means the script itself could not go on: bad arguments, no run found, or `gh` failing 5 times in a row.

### 2. Smoke-test the draft

Download the installers from the draft (signed in to GitHub), check them against `SHA256SUMS` (Windows: `Get-FileHash <file> -Algorithm SHA256`),
install, and check that the app starts and a Local session runs one prompt.

**Unsigned Windows (SmartScreen).** The browser may warn that the file is not commonly downloaded: choose Keep. When you run it, "Windows protected
your PC" appears: choose **More info**, then **Run anyway**. Say the same in the release notes. macOS: the .app is ad-hoc signed, so open it the
first time with right-click, Open (or `xattr -dr com.apple.quarantine` on it).

A draft's files are not public, so the in-app update itself cannot be tried from a draft; the local flow's smoke feeds ("Smoke test") cover that.

### 3. Promote (by hand)

Actions > release > Run workflow, with the version (no `v`). It checks out that tag, downloads the draft, checks the signatures and `SHA256SUMS`
again, and refuses unless the version is newer than the one the feed serves and every platform is there (a draft still without its macOS files is
refused first, by name: "macOS on GitHub's runners"). Then it publishes the release and uploads
`latest.json` to the `desktop-updates` pre-release (made on the first promote). Only now do installed apps see the update.

Not covered by either flow yet: a key rotation release (its pubkey and its signing key differ on purpose, and both flows check one against the other).

## The node-pty pin

`@lydell/node-pty` is pinned to the exact beta `1.2.0-beta.18`, and Dependabot ignores it: it is the build checked on Windows, Linux and macOS. Bump
it by hand and test terminals on all three.

## Update posture for M3 (owner decision, the check part replaced by [ADR 0003](../docs/adr/0003-automatic-update-check.md))

- **Automatic check, on by default, with an off switch.** The app asks the feed when it starts and then at most every 6 hours while it is open (a failed try waits as long;
  none in a debug build). Settings > Updates has the switch; "Check for updates" in the tray works either way. A newer version found by the check only rings What's new and shows
  a banner there: nothing is downloaded until the person picks Download and install (or the tray's item). The person is then asked, and on yes it installs at once (stopping running
  chats, as described below). Installing on quit or when no chat runs is later work.
- **Per-user NSIS install.** The Windows installer installs for the current user (`bundle.windows.nsis.installMode` is `currentUser`): no admin
  prompt, the app lives under the user's local app data. Spec section 6's per-machine install comes later, with code signing.

## How updates reach people

- The app reads one fixed feed: `https://github.com/svumo/Byx/releases/download/desktop-updates/latest.json` (`plugins.updater.endpoints` in
  `desktop/src-tauri/tauri.conf.json`). `desktop-updates` is a pre-release that holds only `latest.json`, so it is never `/releases/latest` and a
  Server-only release can never break Desktop updates.
- `latest.json` names the artefacts inside the version's own release (`v<version>`, in the same repo), with their Ed25519 signatures. It is replaced
  only by a promote (hosted: run by hand after the smoke test; local: only after the smoke test passed for that exact file). It always carries every
  OS that is built. The macOS .dmg is not in it.
- The app checks by itself (see "Update posture") and when the person picks "Check for updates" in the tray, from Rust (the window has no updater permission; it only asks the shell what it knows). It refuses:
  - a version that is not newer than the installed one, equal included (no downgrade, no replay): the updater's own comparison plus the shell's
    `policy::offer_is_newer`;
  - an artefact whose signature does not verify with the public key built into the app;
  - an artefact signed for a different version than `latest.json` announces (`requireSignedVersion`; every artefact is signed with `--app-version`).
- Installing stops the engine (the person is asked first), then Byx starts again. Windows: the NSIS installer runs in passive mode, and every
  running chat ends. Linux: `pkexec dpkg -i` or `pkexec rpm -U` behind the polkit password prompt, and running chats keep running in tmux (see
  "Linux updates"). Keep the packages' `Depends` stable: `dpkg -i` installs no new dependencies.

## One-time setup (local flow)

1. **Build hosts.** Copy `scripts/release/release.example.json` to `scripts/release/release.local.json` (gitignored) and name your own hosts there,
   by ssh alias. Never put a hostname in the repo: hosts move. Each host needs git, Node 24 (its node is the one bundled), Rust and the Tauri build
   dependencies, and key-only ssh (`BatchMode`: the scripts never type a password).
   - `windows`: a Windows 11 machine; `dir` under a short path such as `C:\wt\…` (path-length limit). Its login shell may be PowerShell 5.1: the
     scripts send it `-EncodedCommand`, never `&&`.
   - `linux`: the **oldest** target (an Ubuntu 22.04 VM or container), so the packages run on older glibc. Needs `dpkg-deb` (and `ar` for the
     xz check), and the Tauri build packages: `build-essential pkg-config libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev
     libssl-dev libxdo-dev libdbus-1-dev file`. When the Linux machine is newer than 22.04, build in an `ubuntu:22.04` container on it: for example a podman
     container kept running, and a separate login user on that machine whose login shell runs each ssh command inside it
     (`podman exec -i <container> /bin/sh -c "$2"`, through a sudo rule for exactly that command), so the alias in the config is `user@<alias>`.
     scp also goes through that shell, so the container needs `openssh-sftp-server`. Keep the toolchain (`CARGO_HOME`, `RUSTUP_HOME`, Node) and
     `cargoTargetDir` on a folder mounted into the container, so they survive a new container.
   - `macos` (later, milestone M7): the Mac VM; `arch` `x86_64` or `aarch64`; `path` for a user-space Rust and Node.
   - optional `cargoTargetDir`: a Rust build cache kept between releases (much faster); `gitUrl` may be a mirror or a git bundle path on the hosts.
2. **Update key** (see below): made offline, `updateKey.path` in the config points at it on the key machine. The build hosts never hold it.
3. The release repo (`repo` in the config, `svumo/Byx`, "Where releases live") must be **public** before the first update works: the updater reads
   Releases without a token. `gitUrl` names what the build hosts clone (it may also be a mirror or bundle).

## Each release (local flow)

The version is the shared Byx version (package.json; Desktop X.Y.Z bundles the X.Y.Z engine). The tag `vX.Y.Z` is made by the normal Byx release
first; these scripts never create a tag.

| Step | Where | What |
|---|---|---|
| `prep --run` | this checkout, at the tag | clean tree, tag here and on origin, one version in package.json and Cargo.toml, the updater endpoint is the feed, the pubkey is not the TEST key, typecheck, the console build, `npm test` |
| `build all --run` | each build host over ssh | fresh clone of the tag, `npm ci`, `scripts/assemble.js`, `tauri build` (Windows NSIS, then `Byx-Setup.exe` around it; Linux deb + rpm; macOS app), artefacts copied into `local/release/<version>/` under fixed names, the host folder removed. Prints each file's sha256 and size. |
| `sign --run` | the key machine (the person, never an agent) | `tauri signer sign --app-version <version>` for every updater artefact (not `Byx-Setup.exe`; asks for the key password, or reads `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`), then every `.sig` is checked against the pubkey in tauri.conf.json and for the version it names |
| `manifest --run` | anywhere | `latest.json` with every platform, and `SHA256SUMS` |
| `prerelease --run` | anywhere with `gh` | a **pre-release** "Byx Desktop Preview <version>" in the releases repo, under the shared tag name, with the artefacts, `.sig` files, `latest.json` and `SHA256SUMS`. Refuses if the tag already has a release. Nobody's app sees it yet. |
| smoke test | a test machine | below |
| `promote --run` | anywhere with `gh` | refuses without a passed smoke test for this exact `latest.json`; fetches the served `latest.json` and refuses unless the new version is newer; replaces `latest.json` on `desktop-updates` (made on the first promote), reads it back, removes `smoke-feed.json` from the pre-release |

**Linux .deb with xz.** Tauri 2.12 writes the `.deb` with gzip (1.3.0: 48.1 MiB, over the 40 MB target; 31.2 MiB with xz). Until Tauri ships its
`bundle.linux.deb.compression` option, the Linux build repacks it: `dpkg-deb -R` then `dpkg-deb --root-owner-group -Zxz -z9 --build`. The repack
changes the file, so it must happen **before** signing, which is the order here (build, then sign). If a `.deb` is ever repacked again after
`sign`, sign it again: the old `.sig` no longer matches and the updater refuses it. The `.rpm` is already xz (`bundle.linux.rpm.compression`).

**Windows code signing** (when a certificate is chosen): it must run inside `tauri build` (`bundle.windows.signCommand`), because Tauri patches the
bundle type into the exe and that would break a signature added afterwards. The update signature (`sign`) is separate and stays.

## Byx Setup (Windows)

`Byx-Setup.exe` is the file a new Windows user downloads: a small branded window (`desktop/setup/`) in front of the NSIS installer, which it carries
inside and runs silently ([ADR 0001](../docs/adr/0001-byx-setup-wraps-nsis.md)). The NSIS installer stays the install engine and the updater
artefact, so `latest.json`, signing and the passive update are as before.

- **How it is built** (the `build windows` step): the NSIS bundle first; then `node scripts/release/lib.js payload-manifest` counts what that installer
  puts in the install folder and writes `<installer>.manifest.json` beside it (Setup's progress bar measures against it); then `desktop/setup` is
  built with `BYX_SETUP_PAYLOAD` set to the full path of that fresh installer, which `build.rs` embeds with the manifest. The result is copied into
  the release as `Byx-Setup.exe`.
- **Download only.** The name never changes, so `releases/latest/download/Byx-Setup.exe` keeps working. It has no `latest.json` key and no `.sig`;
  it is listed in `SHA256SUMS` and in the build step's size report. Expect it to be about the NSIS installer plus a few MB.
- **Unsigned for now.** Windows SmartScreen shows "Windows protected your PC": check the file's SHA-256 against `SHA256SUMS`
  (`Get-FileHash .\Byx-Setup.exe` in PowerShell), then choose **More info**, **Run anyway**. Smart App Control, where it is on, blocks unsigned
  files outright.
- **No crate notices yet.** `THIRD_PARTY_NOTICES.md` is made from `desktop/`'s lock files; Setup's own crates are not in it, and Setup has no
  committed `Cargo.lock` until its first build. Both are owed before a public release.

## Linux updates

The `.deb` and `.rpm` update themselves in-app (spec 11), with the same feed, signatures and no-downgrade rule as Windows. What differs:

- The bundler marks the binary with the format it went into (deb or rpm), and the updater asks `latest.json` for `linux-x86_64-deb` or
  `linux-x86_64-rpm` (lib.js `artefacts`). A copy that was not installed from a package (a plain `tauri build` binary, an AppImage) cannot
  update itself: it says so and the person installs the new version by hand.
- The shell installs the package itself (`update.rs`), not the updater plugin: it checks that the download is a package of the installed format
  (after the plugin checked its signature and signed version), saves it in a new owner-only folder under the temp folder, and runs
  `pkexec /usr/bin/dpkg -i <file>` or `pkexec /usr/bin/rpm -U <file>`. polkit shows its own password prompt. There is **no fallback**: the
  plugin's own install would try a zenity or kdialog password box next and hand the password to `sudo -S`, then a terminal `sudo`; Byx never
  asks for or handles that password. Without pkexec (polkit) or without a polkit agent in the session (every GNOME and KDE desktop has one; a bare
  window manager may not), the update is refused with the reason and Byx starts again as it was.
- The engine is stopped before the install, but chats run in tmux (socket `byx-desktop`, a `Depends` of both packages), so they keep running
  and the new engine re-attaches them. Checked on Ubuntu 22.04: a chat survived `kill -9` of the engine (the shell restarted it in about 0.35 s and
  it re-attached the same pane) and a Quit and new start. That a Quit leaves them running too is today's behaviour, not a decision.
- `Depends` (deb) / `Requires` (rpm): what Tauri adds (`libwebkit2gtk-4.1-0`, `libgtk-3-0`, `libayatana-appindicator3-1`, as sonames in the
  rpm) plus `tmux` (`bundle.linux.deb.depends`, `bundle.linux.rpm.depends`): `tmux (>= 3.2)` in the .deb, the oldest the engine uses; plain
  `tmux` in the .rpm, because Tauri's rpm writes a Requires string as one package name (`tmux >= 3.2` would ask for a package called that),
  and the rpm distributions with webkit2gtk-4.1 ship tmux 3.2 or newer anyway. Never add one in an update: `dpkg -i` and `rpm -U` do not
  fetch it, and the install fails.
- The glibc floor: the shell built on Ubuntu 22.04 needs glibc 2.34 symbols, the bundled official Node 2.28, and webkit2gtk-4.1 comes with Ubuntu
  22.04 and Debian 12 or later, and current Fedora (43 tested). Those are the oldest systems the packages are for.
- Not verified yet: a real update through pkexec (it needs a pre-release on GitHub and a desktop session with a polkit agent). Add it to the smoke
  test on a Linux desktop: install the smoke build's `.deb` (and the `.rpm` on Fedora), then steps 3 to 7 below.

## Smoke test

Before anything is promoted, a machine that has the **previous** version installed must update to the new one, and refuse bad updates. The installed
app reads only the real feed, so the smoke test uses a smoke build: the previous version built to read the pre-release's `smoke-feed.json` instead.
It is never published.

1. `smoke-build windows --from v<previous> --run` (the previous version must already have the updater). For the first release with an updater, or
   when the previous tag cannot be built any more: `--from-candidate` builds this tag under the version just below (1.3.1 as 1.3.0, 1.4.0 as 1.3.9999), plain numbers so the .rpm takes it.
   The installer lands in `local/release/<version>/smoke/`.
2. On a clean test machine (or one with only an older Byx Desktop): install the smoke build. It starts, the engine answers, the tray shows its
   version.
3. `smoke-feed older --installed <smoke build version> --run`, then "Check for updates": **up to date**, nothing offered (the same version again).
4. `smoke-feed mismatch --run` (announces <version>+1 with the real artefacts): an update is offered, and the download is **refused** (the
   signature names another version). The app keeps running as it was. From the banner too (quit Byx from the tray and start it again so the
   automatic look sees the new feed): Download and install ends in a plain sentence and Try again, and running chats keep running.
5. `smoke-feed tampered --run` (one byte of every signature changed): offered, download **refused** (bad signature), app unchanged.
6. `smoke-feed good --run`, then quit Byx from the tray and start it again: about 30 seconds later What's new rings by itself (or the button that
   opens the sidebar, when it is folded). Open What's new: the ring stops, the banner names <version> and its notes. Download and install asks
   first (Not now downloads nothing and the banner stays); on yes it shows Downloading, then Installing, and Byx starts again as <version>.
7. After the update: the engine starts, a Local session runs one prompt in its CLI; installer under 40 MB; idle memory and CPU still meet the M2
   targets on the installed build.
   - **Windows, a folder of its own.** On a throwaway machine, install the smoke build into a folder other than the default, as Byx Setup does it
     (`<installer> /S /D=<folder>`; smoke builds have no `Byx-Setup.exe`), then run steps 6 and 7: the passive update must stay in that folder (the
     Start menu opens it, Apps & Features still lists one Byx Desktop, nothing new appears elsewhere).
   - **Byx Setup itself**, on the candidate: a fresh install with the default folder, Open Byx, start at sign-in shows as on in the tray; running it
     again offers Reinstall and Remove Byx; with Byx running it says to close it from the tray; Remove keeps `%LOCALAPPDATA%\Byx Desktop` unless
     the box is ticked.
8. `smoke --run` asks each check in turn (type `yes`); one `no` stops it. It writes `smoke.json` with the sha256 of this `latest.json`, which
   `promote` requires. A failed check means a new version, never a re-promote of a fixed-up file.

GitHub may cache a downloaded asset for a minute or two; if a check sees the previous feed, wait and check again.

## Update key

The update key is an Ed25519 (minisign) key pair: the public half is built into every app (`plugins.updater.pubkey`), the private half signs
every artefact. Whoever holds the private key can ship code to every install, so:

- Make it offline, on the key machine only: `npx tauri signer generate -w <offline path>/byx-desktop-update.key` (from `desktop/`), with a strong
  password. Keep the key file and its password apart (for example the file on an encrypted drive, the password in the password manager), and keep
  one backup copy of the file offline in a second place.
- Never in the repo, on one of your build hosts, in an environment file or in an agent's session. For the hosted release it is a repository secret
  (plus the offline backup) that only the release build reads; `sign` in the local flow is run by the person.
- Put the public half (`.key.pub`, one base64 line) into `plugins.updater.pubkey`, and note its key id (`node -e "console.log(require('./scripts/release/lib').keyId(process.argv[1]))" <pubkey>`) in the release notes.

### The TEST key (now)

The committed `pubkey` is the real update key (key id `03C39B35976FDC11`, made by the owner on 2026-12-06). Its private half and password are the repository secrets
`TAURI_SIGNING_PRIVATE_KEY` and `TAURI_SIGNING_PRIVATE_KEY_PASSWORD`, kept by the owner in their password manager. Losing either means installed copies can
never update again. The release scripts still refuse the old TEST key (`5DC3A2059B6E7E21`) so it cannot come back by accident.

### Rotating the key (planned)

The app trusts exactly one public key, the one it was built with. To move to a new key:

1. Make the new key pair (offline, as above).
2. Release N: built with the **new** public key in tauri.conf.json, and its artefacts signed with the **old** private key (that is what installed
   apps check). Smoke-test as usual: the update from N-1 must work.
3. From release N+1 on, sign with the new key. Smoke-test that N updates to N+1 (proves the new key is in the field).
4. Keep the old private key until nobody is on a version older than N (then destroy it). People who skip N cannot update in-app past it; they
   install N+1 by hand once.

### Losing the key, or a leak

- **Lost** (file or password): installed apps can never be updated in-app again; nothing signed by another key is accepted. Make a new key, build a
  release with the new public key, publish it as a normal download, and tell people to install it by hand (it installs over the old version and
  keeps their data). From then on that key signs. This is why the key has an offline backup.
- **Leaked**: treat it as compromised at once. Whoever has it can sign an update that installed apps accept, but only if they can also serve it
  from the feed (`desktop-updates` in the release repo). So: secure the GitHub account (and any token with release rights), check `desktop-updates/latest.json`
  and every release asset against `SHA256SUMS`, make a new key, and ship a rotation release (as above, signed with the leaked key one last time if
  no attacker release is out, otherwise as for a lost key). Say so in the release notes and .github/SECURITY.md.

## Third-party notices

`desktop/scripts/assemble.js` writes `desktop/THIRD_PARTY_NOTICES.md` at every build (`scripts/release/notices.js`: every npm package in
`package-lock.json` and every crate in `Cargo.lock`, with its licence, copyright lines and licence texts, plus Node.js's own LICENSE), and the installer
bundles it next to the app. It needs `cargo metadata` (the build host has cargo) and is not committed. Node.js's LICENSE is read next to the node that
runs the build; the Windows MSI install has none, so point `BYX_NODE_LICENSE` at the LICENSE of the same Node version (from the official zip or tarball)
on a Windows build host, or the notices carry only a link for Node.js.

## Smoke-test log

### 2026-11-27, Windows 11 25H2 test VM, TEST key, no GitHub (B26)

Both builds came from `feat/desktop-m2` with the B26 notices change (the app code as in 78f8bad) and the TEST update key, built on the Windows build host with a test-only
config passed to `tauri build --config` (never committed): `plugins.updater.endpoints = ["http://127.0.0.1:8765/latest.json"]` and
`dangerousInsecureTransportProtocol: true`, and for N+1 `version: "1.3.1"`. N = 1.3.0 (25.94 MiB installer), N+1 = 1.3.1 (25.94 MiB). Each installer
was signed with `tauri signer sign --app-version <its version>`. A small Node static server on the test VM itself (127.0.0.1:8765) served
`latest.json` and the installers; each check replaced `latest.json` and then used the tray's "Check for updates" in the signed-in desktop session.

| Feed offered (installed: 1.3.0) | Result | Pass |
|---|---|---|
| 1.3.0 (the same version) | "Byx Desktop 1.3.0 is up to date." Nothing downloaded | yes |
| 1.2.9 (older, N-1) | "Byx Desktop 1.3.0 is up to date." Nothing downloaded | yes |
| 1.3.1 with one byte of the signature changed | offered; after "Install and restart" the download is refused: "The signature was created with a different key than the one provided". The engine was not stopped; still 1.3.0 | yes |
| 1.3.2 announcing the 1.3.1 artefact (signed for 1.3.1) | offered; refused on download: "The update was signed for version 1.3.1 but the update endpoint announced version 1.3.2 ..." (requireSignedVersion). Still 1.3.0 | yes |
| 1.3.1 (good) | offered, "Install and restart": downloaded, the engine stopped, the NSIS installer ran passive, Byx started again in the tray (the `--tray` it was started with is kept), engine ready in 1.6 s; the tray shows "Byx Desktop 1.3.1", Windows lists 1.3.1, `THIRD_PARTY_NOTICES.md` is in the install folder | yes |
| 1.3.1 again, now installed | "Byx Desktop 1.3.1 is up to date." | yes |

Not covered here: per-machine install (still `currentUser`), the real `desktop-updates` feed on GitHub, Windows code signing, a skew test against a
Linked Server.

## What the tooling does not do yet

- Windows code signing (route deferred: spec 16), and the per-machine NSIS install (`installMode` is `currentUser` for M3, see "Update posture").
- macOS: the hosted release builds Apple Silicon only, ad-hoc signed (no Developer ID, no notarization). No Intel Mac build from CI.
- Installing "on quit or when no chat runs" needs the running-chat count the Quit question uses.
