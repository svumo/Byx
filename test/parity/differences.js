"use strict";
// The ONE list of intended differences between Windows, Linux and macOS (Phase 10). docs/platform-differences.md is the same table for people; test/parity/table.test.js
// keeps the two in step and fails on a key that no parity test reads. Everything a parity test checks that is NOT in here must come out the same on every OS:
// a test asks this table for the value of its OS (expect(key)) and compares with what it saw, so a difference that is not listed fails the run on that OS.
//
//   const { expect } = require("./differences");
//   assert.equal(observed.tmux, expect("terminals.backend") === "tmux");
//
// Each entry: area, what, one value per OS, and why the difference is intended. A value is plain data (a string, number, boolean or array) so it can be printed in the doc.
const OSES = ["win32", "linux", "darwin"];

const DIFFERENCES = [
  // ---- the platform layer (src/platform/*.ts): the OS facts Byx branches on, in one place
  { key: "platform.name", area: "platform", what: "the platform module Byx loads", win32: "win32", linux: "linux", darwin: "darwin", why: "one module per OS behind one interface (src/platform/types.ts)" },
  { key: "platform.foldsCase", area: "platform", what: "paths are compared without case", win32: true, linux: false, darwin: true, why: "NTFS and APFS (default) ignore case; ext4 does not" },
  { key: "platform.eol", area: "platform", what: "line ending of a new text file", win32: "\r\n", linux: "\n", darwin: "\n", why: "what each OS's own editors expect (an existing file keeps its own)" },
  { key: "platform.dirLinkType", area: "platform", what: "the kind of folder link Byx makes", win32: "junction", linux: "dir", darwin: "dir", why: "a junction needs no admin rights on Windows" },
  { key: "platform.processTable", area: "platform", what: "Byx can read the process table (memory watchdog, leftover checks)", win32: false, linux: true, darwin: true, why: "Linux reads /proc, macOS one ps call; Windows has no cheap equivalent and ConPTY takes a terminal's tree down itself" },
  { key: "platform.memoryPressure", area: "platform", what: "Byx reads the kernel's memory-pressure level", win32: false, linux: false, darwin: true, why: "only macOS has a single level (kern.memorystatus_vm_pressure_level); Linux uses cgroup limits instead" },
  { key: "platform.groupKill", area: "platform", what: "Stop also signals the terminal's process group (synchronous on exit)", win32: false, linux: true, darwin: true, why: "POSIX background jobs outlive a PTY kill; ConPTY ends the whole tree" },
  { key: "platform.chromeArgs", area: "platform", what: "extra Chrome flags", win32: [], linux: ["--disable-dev-shm-usage"], darwin: [], why: "a container's /dev/shm is often too small for Chrome" },
  { key: "platform.dataDefault", area: "platform", what: "the data folder when BYX_DATA is unset and the repo has no data folder", win32: "<repo>/data", linux: "~/.local/state/byx", darwin: "~/Library/Application Support/byx", why: "each OS's own place for app state (XDG on Linux)" },
  { key: "platform.secureFile", area: "platform", what: "how a secret file is made owner-only (the outcome, owner-only, is the same)", win32: "icacls", linux: "chmod", darwin: "chmod+acl-strip", why: "Windows ACLs, POSIX mode bits; macOS also removes ACL entries with chmod -N" },
  { key: "platform.service", area: "platform", what: "--install-service", win32: "refused", linux: "systemd", darwin: "launchd", why: "Windows runs Byx from a terminal or the Startup folder; Linux and macOS have a user service manager" },
  // ---- terminals
  { key: "terminals.backend", area: "terminals", what: "what holds a running terminal (with tmux 3.2+ installed on Linux and macOS)", win32: "conpty", linux: "tmux", darwin: "tmux", why: "tmux keeps terminals alive across a restart; Windows has no tmux, ConPTY ends with the server" },
  { key: "terminals.restart", area: "terminals", what: "a terminal after Byx restarts (killed outright)", win32: "stopped", linux: "running", darwin: "running", why: "with tmux the agent keeps running and is re-attached with the same pid; on Windows the row comes back stopped and Resume continues the same conversation" },
  { key: "terminals.launcher", area: "terminals", what: "how a script agent is started in the PTY (test harness and BYX_CLAUDE_BIN)", win32: "cmd", linux: "exec", darwin: "exec", why: "node-pty on Windows starts a .cmd through cmd.exe and cannot start a .js; POSIX runs an executable file" },
  { key: "terminals.pidAtCreate", area: "terminals", what: "the pid in the reply to a new chat (v2_term_created, POST /api/terminals/new)", win32: "later", linux: "now", darwin: "now", why: "node-pty on Windows reports pid 0 until ConPTY has started the process; the real pid follows a few hundred ms later in a v2_term_state" },
  { key: "terminals.watchdog", area: "terminals", what: "the memory watchdog with no BYX_WATCHDOG_* set (outside the systemd slice)", win32: "off", linux: "off", darwin: "on", why: "macOS has no cgroups, so Byx watches memory itself; Linux uses the slice; Windows has no process table" },
  // ---- Server usage (src/sysstats)
  { key: "usage.supported", area: "usage", what: "Settings > Server usage has numbers (the platform has a system reader)", win32: false, linux: true, darwin: false, why: "Linux reads /proc, /sys/fs/cgroup and statfs; the macOS and Windows readers come later behind the same SysReader interface (src/sysstats/types.ts)" },
  // ---- look
  { key: "look.textRaster", area: "look", what: "how glyph edges are rasterised in screenshots", win32: "DirectWrite", linux: "FreeType", darwin: "CoreText", why: "each OS's own font rasteriser; the fonts (Inter, JetBrains Mono, Space Grotesk) are bundled, so only anti-aliasing differs" },
];

const BY_KEY = new Map(DIFFERENCES.map((d) => [d.key, d]));
/** The current OS's key in the table (anything that is neither Windows nor macOS is treated as Linux). */
const osKey = (p = process.platform) => (p === "win32" ? "win32" : p === "darwin" ? "darwin" : "linux");
/** The intended value of key on this OS (or the one given). Throws for a key that is not in the table, so a test cannot read a difference nobody wrote down. */
function expect(key, p = process.platform) {
  const d = BY_KEY.get(key); if (!d) throw new Error("not in test/parity/differences.js: " + key);
  return d[osKey(p)];
}

module.exports = { OSES, DIFFERENCES, expect, osKey };
