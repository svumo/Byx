# Byx on a Linux server

This page sets Byx up on a Linux machine with no desktop, for example a VM or a small server you reach over ssh. Byx runs as a **systemd user service** under your own Linux user. It is not a system service and it never runs as root. Your Claude Code, Copilot and Codex logins, your repos and your ssh keys stay where they already are, in your home folder.

Byx Desktop on Linux (the `.deb` or `.rpm` app on your own desktop) is a different thing: building it by hand, with the xz repack of the `.deb`, is in [desktop/README.md](../desktop/README.md#build-linux).

What you need:

- A Linux machine with systemd (tested on Debian 13).
- **Node.js 24** or newer.
- At least one of `claude`, `copilot` or `codex`, installed and signed in **as the same user** that will run Byx.
- **[Tailscale](https://tailscale.com)**, signed in on this machine and on the devices you want to use.
- **tmux 3.2** or newer (`sudo apt install tmux`). The service runs every terminal in tmux, so a restart of Byx (an update, a crash, `systemctl --user restart byx`) leaves your chats running and Byx picks them up again. Without tmux, terminals stop whenever Byx stops. See [Terminals survive a restart](#terminals-survive-a-restart).
- The `acl` package (`sudo apt install acl`). With it, Byx gives its data folder an owner-only default ACL, so a file another program creates there is private too. Without it, Byx's own files are still owner-only.
- Usually nothing else: `npm ci` uses node-pty's prebuilt linux-x64 binary. If there is none for your machine, it compiles one and needs `sudo apt install build-essential python3`.

## 1. Install Node 24

Pin Node 24 LTS with [NodeSource](https://github.com/nodesource/distributions) (`node_24.x`) or a version manager such as [mise](https://mise.jdx.dev) (`mise use -g node@24`). Debian's own package is often older. Check it with `node --version`.

## Raise the inotify limits

Every `claude`, `copilot` and `codex` watches files, and so does Byx. Debian's default of 128 inotify instances per user runs out with a handful of terminals. Byx never changes system settings itself, so save this as `/etc/sysctl.d/90-byx.conf`:

```
# Byx: many CLIs and file watchers per user
fs.inotify.max_user_instances = 1024
fs.inotify.max_user_watches = 1048576
```

Then load it with `sudo sysctl --system`. The doctor checks both values.

## 2. Get Byx

```
git clone https://github.com/svumo/Byx.git ~/byx
cd ~/byx
npm ci
```

### Your own repos

Clone your projects again on Linux instead of copying them over from a Windows folder. A copy brings Windows line endings and loses the executable bits of scripts. Set `git config --global core.autocrlf input` first, clone, and carry across only uncommitted work, as patches (`git diff > work.patch` there, `git apply work.patch` here).

## 3. Install the service

```
BYX_ALLOWED=you@example.com npm run install-service
```

`BYX_ALLOWED` is the Tailscale login (or logins, comma separated) that may open Byx. If you ran `npm start` here before, the saved answers from `config.json` are used and you can leave the variable out. `npm run install-service` does the same thing.

This writes three files and runs nothing:

- `~/.config/systemd/user/byx.service`: runs `server/server.js` with this Node, restarts it 2 seconds after it stops (at most 10 times a minute), creates files readable by you only (`UMask=0077`), and stops every process a chat started when the service stops (`KillMode=control-group`). It allows 65536 open files (`LimitNOFILE`) and gives the terminals `TERM=xterm-256color`, `COLORTERM=truecolor` and `LANG=C.UTF-8`. Your home folder stays writable, because the agents work in it.
- `~/.config/systemd/user/byx-terminals.slice`: the slice the terminals' tmux server runs in, outside `byx.service`, with `MemoryHigh=75%` and `MemoryMax=85%` for all the terminals together. Set `BYX_TERMINALS_MEMORY_HIGH` or `BYX_TERMINALS_MEMORY_MAX` (a percentage, or a size such as `6G`) before you run `--install-service` to change them.
- `~/.config/byx/env` (owner-only): `BYX_ALLOWED`, `PORT`, `BYX_DATA` and any optional settings (`BYX_DEVICES`, `BYX_PROJECTS`, `BYX_HOSTS`). No secret goes in it.

It prints the next steps. Run them yourself, in this order. Byx never runs `sudo` for you.

```
systemctl --user daemon-reload
systemctl --user enable --now byx
sudo loginctl enable-linger $USER
journalctl --user -u byx -f
```

`enable-linger` keeps your user services running after you log out, and starts them at boot. Without it, Byx stops when your last ssh session ends.

In the journal, look for `byx on 127.0.0.1:8601` and the `SETUP REQUIRED` line.

### Where things are kept

- Data (settings, the audit log, push keys, chats): `$XDG_STATE_HOME/byx`, which is `~/.local/state/byx` by default. If the repo already has a `data` folder, or `BYX_DATA` is set, that folder is used instead, so an existing install does not move.
- Terminal state: `<data folder>/terminals` (`BYX_TERMINALS_DIR` overrides it).
- Projects: `~/projects` if it exists, else `~/src`, else `~/Documents/github`, else your home folder (`BYX_PROJECTS` overrides it).
- The authenticator secret: `~/.byx-totp` (`BYX_TOTP` overrides it).

### Terminals survive a restart

On the service, Byx starts each terminal's agent inside its own tmux session (`byx-t1`, `byx-t2` and so on) on a tmux server of its own: socket `-L byx`, and a config file Byx writes to `<data folder>/terminals/tmux.conf` (no status bar, no prefix key, no key bindings, so every key goes to the agent). Your own `~/.tmux.conf` and your own tmux sessions are never touched. The tmux server is started with `systemd-run --user --scope --slice=byx-terminals.slice`, so it is not part of `byx.service` and `KillMode=control-group` does not reach it. Each agent then moves into a scope of its own in the same slice (`byx-agent-<socket>-<id>-….scope`, `MemoryMax` from `BYX_TERMINAL_MEMORY_MAX`, default `40%`), and the tmux server's scope has `OOMPolicy=continue`: when one agent runs out of memory the kernel stops that agent only, and the other terminals and Byx carry on.

When Byx starts again it finds those sessions, checks each one against the lock file it wrote for it (`<id>.tmux.lock`: the session, the agent's pid and that pid's start time, or the conversation where a start time cannot be read), and attaches to it again. The chat shows the screen as it is, and the agent never noticed. A session that does not match any terminal (for example a chat removed while Byx was down) is listed in Fleet, on the Terminals tab, with a Stop button. Stop and Stop all end the whole session and every process it started.

To look at the sessions yourself: `tmux -L byx ls`. Please do not type into them by hand while Byx is attached.

- `BYX_TMUX=0` turns this off (terminals stop when Byx stops), `BYX_TMUX=1` turns it on outside the service too. Windows always runs terminals directly.
- Only one Byx may use a data folder's terminals at a time: a second one started on the same data folder (it would share the tmux socket) runs its terminals without tmux and says so in the log.
- `systemctl --user stop byx` leaves the terminals running too. Stop them first (Fleet, Stop all live) if you want them gone, or run `tmux -L byx kill-server`.

## 4. Let Byx ask Tailscale who is connecting

Byx checks every request with `tailscale whois`, and it runs as you, not as root. Make your user the Tailscale operator, then publish Byx on your tailnet:

```
sudo tailscale set --operator=$USER
tailscale serve --bg --https=8443 http://127.0.0.1:8601
```

Byx listens on `127.0.0.1` only. `tailscale serve` is the only way in from your other devices.

## 5. Set up the second factor

Byx stays closed to everyone until an authenticator is set up. There are two ways to do it on a machine with no browser.

**From the terminal (simplest).** In an ssh session on this machine:

```
cd ~/byx
npm run enrol
```

It draws a QR code in the terminal. Scan it with your authenticator app, then type the 6-digit code the app shows. Only a matching code saves the secret. A running Byx notices it within a few seconds. If your terminal shows the QR inverted, run it with `NO_COLOR=1` for the other drawing. You can also type the key it prints by hand.

If an authenticator already exists, `--enrol` refuses. To replace it, run `node server/start.js --enrol --reset`. It asks you to type `replace my authenticator` and a fresh code from your **current** authenticator. If you have lost it, `node server/totp-setup.js disable` removes the secret (Byx is then closed again), and `--enrol` starts over.

**Through an ssh tunnel to the setup page.** The `SETUP REQUIRED` line in the journal holds a one-time address on `127.0.0.1`. It only works from this machine, but an ssh tunnel makes your own computer count as this machine for that port. On your own computer run:

```
ssh -L 8601:127.0.0.1:8601 you@this-machine
```

Then open the address from the journal (`http://127.0.0.1:8601/setup?token=...`) in your own computer's browser, scan the QR code and type the first code.

Neither way works over the network. The setup page answers loopback only, and its token lives only in the server's memory.

Then open `https://<this-machine>.<your-tailnet>.ts.net:8443` on your phone and unlock it with a code.

## Check it

```
npm run doctor
```

On Linux the doctor also checks that `tailscale whois` works as you, that `claude`, `copilot` and `codex` are on the PATH the service uses, that the data folder is yours only, that the acl tools are there, that lingering is on, that the unit is installed and running, that tmux is 3.2 or newer, the inotify limits above, that systemd hands the `cpu`, `memory` and `pids` controllers to your user manager (`/sys/fs/cgroup/user.slice/user-<uid>.slice/user@<uid>.service/cgroup.controllers`), and that pressure stall information is on (`/proc/pressure/cpu`, for the [Server usage](#server-usage) view). It only reports. It changes nothing.

Missing controllers: most systemd distributions delegate only `memory pids` to user managers by default. A drop-in such as `/etc/systemd/system/user@.service.d/delegate.conf` with `[Service]` and `Delegate=cpu cpuset io memory pids`, then `sudo systemctl daemon-reload` and a fresh login, adds the rest. Byx does not need them yet; later versions use them to cap each terminal. Inside an LXC container the host decides what is delegated.

The service's PATH is `~/.local/bin`, the npm global bin, the folder Node is in, then the system folders. If `claude` is somewhere else, link it into `~/.local/bin`, or set `BYX_CLAUDE_BIN` in `~/.config/byx/env`.

## Server usage

Settings > Server usage shows how loaded the machine is: CPU (all cores and each one, iowait, steal), load, memory and swap, pressure, disks and disk IO, network, the top processes of every user (program name and user, never the command line), what each of Byx's terminals uses, and `byx-terminals.slice` (memory against its limits, OOM kills, CPU, pressure). It reads /proc, /sys/fs/cgroup and the mounted file systems; it starts no program.

The cost is small. A cheap read (about ten small files) runs once a minute, always, and fills a one-hour history kept in memory only (a restart starts it empty). The full sample, with the process list, the disks and the terminals, runs every 5 s, and only while someone has the page open; it stops 10 s after the last one leaves.

The Pressure section needs pressure stall information (`/proc/pressure/`). Most kernels have it; where it is off, boot with `psi=1` on the kernel command line (the kernel needs `CONFIG_PSI`). `--doctor` says which. The rest of the page works without it.

## Sizing

How much RAM and how many vCPUs a Byx machine needs, from `scripts/load-test.js`. It runs the real server with a fake agent (`test/fixtures/load-agent.js`): an Ink-like screen redrawn 10 times a second with 20 new lines a second, busy 20 s and idle 10 s in turn, hook events and a transcript, and 3 browsers that have every terminal open. Measured on Debian 13 with 2 vCPUs and 4 GB, 30 terminals, tmux on:

| | idle terminal | busy terminal |
|---|---|---|
| Byx server (about 105 MB to start with) | 1 MB | 4-5 MB |
| tmux server, per session | 8 MB | 8 MB |
| the agent itself | about 165 MB (one real `claude`, idle at its sign-in screen, not logged in) | not measured with a real `claude`: plan for 500 MB |

The fake agent is not `claude`: it uses 50 MB, so its numbers are left out of the agent row. A busy `claude` grows with its conversation and with the MCP servers it starts (each one is a process of its own), so 500 MB is a planning figure (build choice), not a measurement. To see your own, run `ps -o rss,cmd -u $USER` while your usual chats work.

Byx's own CPU is small: 9 % of one core with 30 busy terminals, and its event loop stayed under 3 ms at p99 (the budget is 50 ms). The agents use the CPU, mostly while they stream.

**RAM:** 4 GB headroom + 0.2 GB for Byx + N x (0.5 GB + 15 MB), where N is the number of terminals running at once (`BYX_MAX_TERMINALS`, default 4). With 4 that is about 6.3 GB, with 10 about 9.4 GB, with 30 about 19.7 GB. Add the RSS of the MCP servers each chat starts.

**vCPU:** 2 + 1 for every 4 terminals that are busy at the same time (build choice: an agent streaming a reply uses a good part of a core in bursts). 4 busy at once: 3 vCPUs; 10: 5.

Run it yourself (it starts its own isolated server, nothing of yours is touched):

```
node scripts/load-test.js --terminals 30 --seconds 120 --tmux on      # --cap 4: with the default cap, --idle: agents that never start a turn
```

It writes a JSON file and a short summary to `/tmp/byx-load/` (`--out` to change it).

## Signing in the agents on a headless machine

Sign each CLI in once, in an ssh session, as the user that runs Byx: `claude` (then `/login`), `codex login`, `copilot`. Expect a fresh sign-in per account; tokens copied from another machine often stop working when they rotate.

GitHub Copilot CLI keeps its token in the system keyring, and a headless server usually has none (no libsecret). Sign in with `gh auth login` (the GitHub CLI stores its token in a file), or let Copilot store it in a file under its own folder (`COPILOT_HOME`, `~/.copilot` by default) when it offers to.

## Change a setting

Edit `~/.config/byx/env`, or set the variables and run `npm run install-service` again. Then:

```
systemctl --user restart byx
```

## Update

```
cd ~/byx
git pull
npm ci
systemctl --user restart byx
```

`npm ci` also builds the web console, so it needs a network connection.

## Uninstall

```
npm run uninstall-service
```

This stops and disables the service (`systemctl --user`, as you) and removes the unit and `~/.config/byx/env`. Your data folder and your authenticator stay. If nothing else needs lingering, run `sudo loginctl disable-linger $USER`. To remove everything, delete the data folder, `~/.byx-totp` and the repo as well.
