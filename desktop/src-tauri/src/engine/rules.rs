//! The engine supervisor's pure rules: the quit line, the engine's node flags, the restart budget, reading the ready line, which log lines are kept, and
//! what macOS adds to the engine's environment. Kept apart from the supervisor (engine.rs) so `cargo test` checks them on any machine.
use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// The line the shell writes to the engine's stdin before EOF on a confirmed Quit only (engine.rs Engine::quit): the engine then stops its chats,
/// tmux ones included (server.js, src/desktop/startup.ts). Any other stop is a bare EOF, and tmux chats live on.
pub const QUIT_LINE: &[u8] = b"quit\n";

/// The V8 size flags (prestrip.js SIZE_FLAGS), used when engine/desktop-engine.json does not list its own.
pub const SIZE_FLAGS: [&str; 2] = ["--optimize-for-size", "--max-semi-space-size=1"];
/// The pre-strip hook (ts-hook.js at the repo root), used when engine/desktop-engine.json does not name it.
pub const HOOK: &str = "ts-hook.js";

/// One node argument before server.js: a flag as it is, or the hook's file name (the shell makes it a full path in the engine folder).
#[derive(Debug, PartialEq)]
pub enum NodeArg {
    Flag(String),
    Hook(String),
}

/// The node arguments from engine/desktop-engine.json ({ "nodeArgs": [...], "hook": "ts-hook.js" }, written by scripts/assemble.js): its flags, or SIZE_FLAGS
/// when it has none; then `--require <hook>` when the hook file is there. Only plain `--name[=value]` flags pass (no --require, --import, --inspect or
/// any other way to load code), and the hook must be a bare .js file name in the engine folder.
pub fn node_args(cfg: &serde_json::Value, exists: impl Fn(&str) -> bool) -> Vec<NodeArg> {
    let plain = |s: &str| {
        let name = s.split('=').next().unwrap_or("");
        s.starts_with("--") && name.len() > 2 && name[2..].chars().all(|c| c.is_ascii_lowercase() || c.is_ascii_digit() || c == '-')
            && !["--require", "--import", "--loader", "--experimental-loader"].contains(&name) && !name.starts_with("--inspect")
    };
    let mut out: Vec<NodeArg> = match cfg.get("nodeArgs").and_then(|a| a.as_array()) {
        Some(a) => a.iter().filter_map(|v| v.as_str()).filter(|s| plain(s)).map(|s| NodeArg::Flag(s.to_string())).collect(),
        None => SIZE_FLAGS.iter().map(|s| NodeArg::Flag(s.to_string())).collect(),
    };
    let hook = cfg.get("hook").and_then(|h| h.as_str()).unwrap_or(HOOK);
    let bare = hook.ends_with(".js") && !hook.starts_with('.') && hook.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_' || c == '.');
    if bare && exists(hook) {
        out.push(NodeArg::Flag("--require".into()));
        out.push(NodeArg::Hook(hook.to_string()));
    }
    out
}

/// Engine restarts allowed in a sliding window (spec 4.4: at most 3 a minute, then an error instead of a fourth).
pub struct RestartBudget {
    max: usize,
    window: Duration,
    recent: VecDeque<Instant>,
}

impl RestartBudget {
    pub fn new(max: usize, window: Duration) -> Self {
        RestartBudget { max, window, recent: VecDeque::new() }
    }

    /// True, and the restart is counted, when one more fits in the window that ends at `now`.
    pub fn try_restart(&mut self, now: Instant) -> bool {
        while let Some(&t) = self.recent.front() {
            if now.saturating_duration_since(t) >= self.window { self.recent.pop_front(); } else { break; }
        }
        if self.recent.len() >= self.max { return false; }
        self.recent.push_back(now);
        true
    }
}

/// The port in the engine's ready line: `BYX_READY <port>` or `BYX_READY {"port":<port>,...}` (spec 4.2). Port 0 and anything else: None.
pub fn ready_port(line: &str) -> Option<u16> {
    let rest = line.trim().strip_prefix("BYX_READY")?;
    if !rest.starts_with(char::is_whitespace) { return None; }
    let rest = rest.trim();
    let port = if rest.starts_with('{') {
        serde_json::from_str::<serde_json::Value>(rest).ok()?.get("port")?.as_u64()?
    } else {
        rest.parse::<u64>().ok()?
    };
    u16::try_from(port).ok().filter(|p| *p != 0)
}

/// Engine output kept out of the log file: a Server-mode gate prints its one-time setup address (a secret) on this line.
pub fn keep_in_log(line: &str) -> bool {
    !line.trim_start().starts_with("SETUP REQUIRED")
}

/// Where a macOS app started from Finder, the Dock or `open` looks for programs besides the PATH launchd gives it (only /usr/bin:/bin:/usr/sbin:/sbin):
/// the CLIs' own folders (~/.local/bin), Homebrew (arm64, then Intel) and MacPorts, as the Server's launchd agent has them (src/service/launchd.ts
/// servicePathDarwin). The engine finds claude, codex, copilot and tmux on this PATH, and the chats inherit it. An npm global folder elsewhere (nvm,
/// a custom prefix) comes from the login shell's PATH, read once at start (engine/process.rs login_shell_path, login_path_from_output below).
#[cfg(any(test, target_os = "macos"))]
pub const MAC_EXTRA_PATH: [&str; 5] = ["~/.local/bin", "/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin", "/opt/local/bin"];

/// The engine's PATH on macOS: the inherited entries other than the system folders, in their order (started from a terminal they are the person's own,
/// and they win); then each of MAC_EXTRA_PATH they lack, ahead of the system folders (so Homebrew's tools come before /usr/bin's, as on the Server's
/// launchd agent); then the bundled node's folder `node_dir`, last, so CLIs started with `#!/usr/bin/env node` run when no other node is found.
/// Empty entries are dropped (an empty entry means the current folder).
#[cfg(any(test, target_os = "macos"))]
pub fn mac_path(home: &str, inherited: &str, node_dir: &str) -> String {
    const SYSTEM: [&str; 4] = ["/usr/bin", "/bin", "/usr/sbin", "/sbin"];
    let mut out: Vec<String> = Vec::new();
    let extra = MAC_EXTRA_PATH.iter().map(|d| match d.strip_prefix("~/") { Some(rest) => format!("{}/{rest}", home.trim_end_matches('/')), None => d.to_string() });
    let own = inherited.split(':').filter(|d| !SYSTEM.contains(d)).map(str::to_string);
    for d in own.chain(extra).chain(SYSTEM.iter().map(|d| d.to_string())).chain([node_dir.to_string()]) {
        if !d.is_empty() && !out.contains(&d) { out.push(d); }
    }
    out.join(":")
}

/// What the login shell runs to print its PATH between two marks (rc files may print their own lines around it). printenv, not "$PATH": fish keeps
/// PATH as a list and would join it with spaces, but exports it with colons. sh, bash, zsh and fish all read this line.
#[cfg(any(test, target_os = "macos"))]
pub const LOGIN_PATH_SCRIPT: &str = "printf '__BYX_PATH__'; /usr/bin/printenv PATH; printf '__BYX_PATH__'";
#[cfg(any(test, target_os = "macos"))]
const LOGIN_PATH_MARK: &str = "__BYX_PATH__";

/// The PATH out of the login shell's output: the text between the first two marks, absolute entries only (an empty or relative entry would mean
/// the current folder). None when the marks are missing or nothing absolute is left.
#[cfg(any(test, target_os = "macos"))]
pub fn login_path_from_output(out: &str) -> Option<String> {
    let start = out.find(LOGIN_PATH_MARK)? + LOGIN_PATH_MARK.len();
    let rest = &out[start..];
    let body = &rest[..rest.find(LOGIN_PATH_MARK)?];
    let kept: Vec<&str> = body.trim().split(':').filter(|d| d.starts_with('/') && !d.contains(['\n', '\r', '\0'])).collect();
    if kept.is_empty() { None } else { Some(kept.join(":")) }
}

/// A macOS app's launchd environment has no locale, so the chats' terminals would not be UTF-8: the engine gets LANG=en_US.UTF-8 (as the Server's
/// launchd agent does) unless the person's environment names a locale already.
#[cfg(any(test, target_os = "macos"))]
pub fn mac_needs_lang(lang: Option<&str>, lc_all: Option<&str>, lc_ctype: Option<&str>) -> bool {
    [lang, lc_all, lc_ctype].iter().all(|v| v.map_or(true, |s| s.trim().is_empty()))
}

/// What macOS adds to the engine's environment: PATH (mac_path over the login shell's PATH, when it could be read, then what launchd or the terminal
/// gave the app) and, when no locale is named, LANG (mac_needs_lang).
#[cfg(any(test, target_os = "macos"))]
pub fn mac_env(home: &str, login_path: Option<&str>, path: &str, node_dir: &str, lang: Option<&str>, lc_all: Option<&str>, lc_ctype: Option<&str>) -> Vec<(&'static str, String)> {
    let inherited = match login_path { Some(p) => format!("{p}:{path}"), None => path.to_string() };
    let mut out = vec![("PATH", mac_path(home, &inherited, node_dir))];
    if mac_needs_lang(lang, lc_all, lc_ctype) { out.push(("LANG", "en_US.UTF-8".to_string())); }
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn three_restarts_a_minute_then_no_more() {
        let t0 = Instant::now();
        let mut b = RestartBudget::new(3, Duration::from_secs(60));
        assert!(b.try_restart(t0));
        assert!(b.try_restart(t0 + Duration::from_secs(1)));
        assert!(b.try_restart(t0 + Duration::from_secs(2)));
        assert!(!b.try_restart(t0 + Duration::from_secs(3)));
        assert!(!b.try_restart(t0 + Duration::from_secs(59)));
        // the first one has left the window: one more fits, and only one
        assert!(b.try_restart(t0 + Duration::from_secs(60)));
        assert!(!b.try_restart(t0 + Duration::from_secs(60)));
    }

    #[test]
    fn a_refused_restart_is_not_counted() {
        let t0 = Instant::now();
        let mut b = RestartBudget::new(1, Duration::from_secs(60));
        assert!(b.try_restart(t0));
        assert!(!b.try_restart(t0 + Duration::from_secs(30)));
        assert!(b.try_restart(t0 + Duration::from_secs(61)));
    }

    #[test]
    fn reads_both_ready_line_shapes() {
        assert_eq!(ready_port("BYX_READY 51234"), Some(51234));
        assert_eq!(ready_port("  BYX_READY 51234\r"), Some(51234));
        assert_eq!(ready_port(r#"BYX_READY {"port":51234,"pid":42}"#), Some(51234));
    }

    #[test]
    fn rejects_other_lines() {
        for l in ["", "BYX_READY", "BYX_READY 0", "BYX_READY 70000", "BYX_READY abc", "BYX_READY51234", "byx on 127.0.0.1:8601", r#"BYX_READY {"pid":1}"#, "x BYX_READY 1"] {
            assert_eq!(ready_port(l), None, "{l:?}");
        }
    }

    #[test]
    fn node_args_size_flags_and_the_hook() {
        let f = |s: &str| NodeArg::Flag(s.into());
        let cfg = serde_json::json!({ "nodeArgs": ["--optimize-for-size", "--max-semi-space-size=1"], "hook": "ts-hook.js" });
        assert_eq!(node_args(&cfg, |_| true), vec![f("--optimize-for-size"), f("--max-semi-space-size=1"), f("--require"), NodeArg::Hook("ts-hook.js".into())]);
        // no hook file: no --require
        assert_eq!(node_args(&cfg, |_| false), vec![f("--optimize-for-size"), f("--max-semi-space-size=1")]);
        // no config at all: the size flags and the default hook
        assert_eq!(node_args(&serde_json::Value::Null, |h| h == "ts-hook.js"), vec![f(SIZE_FLAGS[0]), f(SIZE_FLAGS[1]), f("--require"), NodeArg::Hook(HOOK.into())]);
    }

    #[test]
    fn node_args_refuse_code_loading_flags_and_odd_hooks() {
        let cfg = serde_json::json!({ "nodeArgs": ["--require=x.js", "--import", "--inspect", "--inspect-brk=0", "-e", "--loader=x", "--Optimize", 7, "--stack-size=900"], "hook": "../x.js" });
        assert_eq!(node_args(&cfg, |_| true), vec![NodeArg::Flag("--stack-size=900".into())]);
        for h in ["C:\\x.js", "/x.js", "x.mjs", ".x.js", "a/b.js"] {
            assert_eq!(node_args(&serde_json::json!({ "nodeArgs": [], "hook": h }), |_| true), vec![], "{h}");
        }
    }

    #[test]
    fn setup_address_never_reaches_the_log() {
        assert!(!keep_in_log("SETUP REQUIRED: the second factor is not set up ..."));
        assert!(keep_in_log("byx on 127.0.0.1:51234"));
    }

    #[test]
    fn mac_path_keeps_the_persons_entries_first_and_adds_what_launchd_lacks() {
        let node = "/Applications/Byx Desktop.app/Contents/Resources/node";
        // launchd's bare PATH (Finder, the Dock, open): Homebrew ahead of the system folders, the bundled node last
        assert_eq!(
            mac_path("/Users/you", "/usr/bin:/bin:/usr/sbin:/sbin", node),
            format!("/Users/you/.local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/usr/local/bin:/opt/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:{node}")
        );
        // from a terminal: the person's own order wins, nothing is repeated, empty entries (the current folder) go
        assert_eq!(
            mac_path("/Users/you/", "/Users/you/.nvm/bin::/usr/local/bin:/usr/bin", node),
            format!("/Users/you/.nvm/bin:/usr/local/bin:/Users/you/.local/bin:/opt/homebrew/bin:/opt/homebrew/sbin:/opt/local/bin:/usr/bin:/bin:/usr/sbin:/sbin:{node}")
        );
        assert!(mac_path("/h", "", "").starts_with("/h/.local/bin:"));
        assert!(mac_path("/h", "", "").ends_with(":/sbin"));
    }

    #[test]
    fn the_login_shell_path_is_read_between_the_marks_absolute_entries_only() {
        let out = "Last login: today\nnvm ready\n__BYX_PATH__/Users/you/.nvm/versions/node/v24/bin:/opt/homebrew/bin:/usr/bin\n__BYX_PATH__";
        assert_eq!(login_path_from_output(out).as_deref(), Some("/Users/you/.nvm/versions/node/v24/bin:/opt/homebrew/bin:/usr/bin"));
        assert_eq!(login_path_from_output("__BYX_PATH__.:bin::/usr/bin__BYX_PATH__").as_deref(), Some("/usr/bin"), "relative and empty entries go");
        assert_eq!(login_path_from_output("__BYX_PATH__.:__BYX_PATH__"), None);
        assert_eq!(login_path_from_output("__BYX_PATH__/usr/bin"), None, "no closing mark: the shell was cut off");
        assert_eq!(login_path_from_output("zsh: no such option"), None);
        assert!(LOGIN_PATH_SCRIPT.contains("printenv PATH") && LOGIN_PATH_SCRIPT.matches(LOGIN_PATH_MARK).count() == 2);
    }

    #[test]
    fn mac_lang_only_when_no_locale_is_set() {
        assert!(mac_needs_lang(None, None, None));
        assert!(mac_needs_lang(Some(""), None, Some(" ")));
        assert!(!mac_needs_lang(Some("de_DE.UTF-8"), None, None));
        assert!(!mac_needs_lang(None, Some("C"), None));
        assert!(!mac_needs_lang(None, None, Some("UTF-8")));
    }

    #[test]
    fn mac_env_puts_the_login_shells_path_first_and_names_a_locale_when_none_is_set() {
        let path_of = |env: &[(&str, String)]| env.iter().find(|(k, _)| *k == "PATH").map(|(_, v)| v.clone()).unwrap();
        // started from the Dock: the login shell's PATH (nvm), then launchd's, and LANG
        let env = mac_env("/Users/you", Some("/Users/you/.nvm/bin:/usr/bin"), "/usr/bin:/bin:/usr/sbin:/sbin", "/n", None, None, None);
        assert_eq!(path_of(&env), mac_path("/Users/you", "/Users/you/.nvm/bin:/usr/bin:/usr/bin:/bin:/usr/sbin:/sbin", "/n"));
        assert!(path_of(&env).starts_with("/Users/you/.nvm/bin:"));
        assert_eq!(env.iter().map(|(k, _)| *k).collect::<Vec<_>>(), ["PATH", "LANG"]);
        assert_eq!(env[1].1, "en_US.UTF-8");
        // no login shell PATH: the inherited one alone; a locale the person set stays
        let env = mac_env("/Users/you", None, "/opt/x/bin:/usr/bin", "/n", Some("de_DE.UTF-8"), None, None);
        assert_eq!(path_of(&env), mac_path("/Users/you", "/opt/x/bin:/usr/bin", "/n"));
        assert_eq!(env.len(), 1, "no LANG over the person's own");
    }
}
