// The argv of the systemd-run call that puts an agent into a scope of its own (used by tmux-exec.js, tested on its own in test/terminal-tmux-unit.test.js).
// systemd-run gives every scope its own INVOCATION_ID (and JOURNAL_STREAM, SYSTEMD_EXEC_PID). Left in, the agent and everything it runs would look like the Byx service
// itself (src/service/profile.ts underService): a test suite or a second Byx started from a chat would pick the server profile and the live tmux socket. env -u drops them
// and then execs the agent, so the pane's pid is still the agent's.
// (not for a program path with "=" in it: env would read that as NAME=VALUE; and not when there is no env program)
export function unmarkArgv(envBin, file) {
  return envBin && !String(file).includes("=") ? [envBin, "-u", "INVOCATION_ID", "-u", "JOURNAL_STREAM", "-u", "SYSTEMD_EXEC_PID"] : [];
}

export function scopeArgv(systemdRun, sc, envBin, file, args) {
  return [systemdRun, "--user", "--scope", "--quiet", "--collect", "--slice=" + sc.slice, "--unit=" + sc.unit, "--property=MemoryMax=" + sc.memoryMax, "--property=OOMPolicy=stop", "--", ...unmarkArgv(envBin, file), file, ...args];
}
