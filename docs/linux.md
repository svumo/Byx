# Byx on a Linux server

This page sets Byx up on a Linux machine with no desktop, for example a VM or a small server you reach over ssh. Byx runs as a **systemd user service** under your own Linux user. It is not a system service and it never runs as root. Your Claude Code, Copilot and Codex logins, your repos and your ssh keys stay where they already are, in your home folder.

What you need:

- A Linux machine with systemd (tested on Debian 13).
- **Node.js 24** or newer.
- At least one of `claude`, `copilot` or `codex`, installed and signed in **as the same user** that will run Byx.
- **[Tailscale](https://tailscale.com)**, signed in on this machine and on the devices you want to use.

## 1. Install Node 24

Use your distribution's package, [NodeSource](https://github.com/nodesource/distributions) or a version manager. Check it with `node --version`.

## 2. Get Byx

```
git clone https://github.com/svumo/Byx.git ~/byx
cd ~/byx
npm ci
```

## 3. Install the service

```
BYX_ALLOWED=you@example.com node start.js --install-service
```

`BYX_ALLOWED` is the Tailscale login (or logins, comma separated) that may open Byx. If you ran `npm start` here before, the saved answers from `config.json` are used and you can leave the variable out. `npm run install-service` does the same thing.

This writes two files and runs nothing:

- `~/.config/systemd/user/byx.service`: runs `server.js` with this Node, restarts it 2 seconds after it stops (at most 10 times a minute), creates files readable by you only (`UMask=0077`), and stops every process a chat started when the service stops (`KillMode=control-group`). Your home folder stays writable, because the agents work in it.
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
node start.js --enrol
```

It draws a QR code in the terminal. Scan it with your authenticator app, then type the 6-digit code the app shows. Only a matching code saves the secret. A running Byx notices it within a few seconds. If your terminal shows the QR inverted, run it with `NO_COLOR=1` for the other drawing. You can also type the key it prints by hand.

If an authenticator already exists, `--enrol` refuses. To replace it, run `node start.js --enrol --reset`. It asks you to type `replace my authenticator` and a fresh code from your **current** authenticator. If you have lost it, `node totp-setup.js disable` removes the secret (Byx is then closed again), and `--enrol` starts over.

**Through an ssh tunnel to the setup page.** The `SETUP REQUIRED` line in the journal holds a one-time address on `127.0.0.1`. It only works from this machine, but an ssh tunnel makes your own computer count as this machine for that port. On your own computer run:

```
ssh -L 8601:127.0.0.1:8601 you@this-machine
```

Then open the address from the journal (`http://127.0.0.1:8601/setup?token=...`) in your own computer's browser, scan the QR code and type the first code.

Neither way works over the network. The setup page answers loopback only, and its token lives only in the server's memory.

Then open `https://<this-machine>.<your-tailnet>.ts.net:8443` on your phone and unlock it with a code.

## Check it

```
node start.js --doctor
```

On Linux the doctor also checks that `tailscale whois` works as you, that `claude`, `copilot` and `codex` are on the PATH the service uses, that the data folder is yours only, that lingering is on and that the unit is installed and running. It only reports. It changes nothing.

The service's PATH is `~/.local/bin`, the npm global bin, the folder Node is in, then the system folders. If `claude` is somewhere else, link it into `~/.local/bin`, or set `BYX_CLAUDE_BIN` in `~/.config/byx/env`.

## Change a setting

Edit `~/.config/byx/env`, or set the variables and run `node start.js --install-service` again. Then:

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

## Uninstall

```
node start.js --uninstall-service
```

This stops and disables the service (`systemctl --user`, as you) and removes the unit and `~/.config/byx/env`. Your data folder and your authenticator stay. If nothing else needs lingering, run `sudo loginctl disable-linger $USER`. To remove everything, delete the data folder, `~/.byx-totp` and the repo as well.
