//! The shell's pure rules: the restart budget, reading the engine's ready line, the engine's node flags, the navigation lock, which log lines are kept,
//! the console's hand-off script, the shell's own engine connection (the WS ticket request and answer, the v2_notify message), the no-downgrade
//! rule for updates, and how a Linux update package is installed.
//! Kept apart from the window and the engine so `cargo test` checks them on any machine.
use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// Byx Desktop's data folder name under the OS app-data folder on Windows and macOS (Linux: byx-desktop). Not "Byx": a Server's %LOCALAPPDATA%\byx is
/// the same folder there, since Windows names are case-blind.
#[cfg_attr(all(unix, not(target_os = "macos")), allow(dead_code))]
pub const DATA_DIR_NAME: &str = "Byx Desktop";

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

/// The navigation lock: the window may only show the bundled console (Tauri's own origin), never a remote or engine page.
pub fn is_app_url(scheme: &str, host: Option<&str>) -> bool {
    matches!((scheme, host), ("tauri", Some("localhost")) | ("http", Some("tauri.localhost")) | ("https", Some("tauri.localhost")))
}

/// Engine output kept out of the log file: a Server-mode gate prints its one-time setup address (a secret) on this line.
pub fn keep_in_log(line: &str) -> bool {
    !line.trim_start().starts_with("SETUP REQUIRED")
}

/// Lowercase hex, for the per-launch secret.
pub fn hex(bytes: &[u8]) -> String {
    bytes.iter().map(|b| format!("{b:02x}")).collect()
}

/// The origin this platform's webview sends (local-auth.js platformOrigins): the engine accepts only these, so the shell's own connection sends it too.
pub fn app_origin() -> &'static str {
    if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" }
}

/// The webview initialization script (runs before the console's own scripts on every page load): the engine connection for web/src/lib/transport.js,
/// which reads window.__BYX_DESKTOP__ once and deletes it. Only on the app's own origin (the navigation lock keeps the window there anyway).
pub fn init_script(port: u16, secret: &str) -> String {
    let cfg = serde_json::json!({ "baseUrl": format!("http://127.0.0.1:{port}"), "headers": { "X-Byx-Launch": secret } });
    format!(
        "(function(){{var o=location.origin;if(o!==\"http://tauri.localhost\"&&o!==\"https://tauri.localhost\"&&o!==\"tauri://localhost\")return;\
Object.defineProperty(window,\"__BYX_DESKTOP__\",{{value:{cfg},configurable:true,writable:true,enumerable:false}});}})();"
    )
}

/// The request for a one-time WebSocket ticket (local-auth.js): POST /api/local/ws-ticket with the exact Host, the app Origin and the launch secret.
pub fn ticket_request(port: u16, secret: &str, origin: &str) -> String {
    format!("POST /api/local/ws-ticket HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: {origin}\r\nX-Byx-Launch: {secret}\r\nContent-Length: 0\r\nConnection: close\r\n\r\n")
}

/// The ticket in the engine's answer ({"ok":true,"ticket":"..."} with status 200), when there is one. A ticket is base64url (local-auth.js), so it goes
/// into a URL as it is; anything else is refused.
pub fn ticket_from_response(raw: &[u8]) -> Option<String> {
    let text = std::str::from_utf8(raw).ok()?;
    let (head, body) = text.split_once("\r\n\r\n")?;
    let mut status = head.lines().next()?.split_whitespace();
    if !status.next()?.starts_with("HTTP/1.") || status.next()? != "200" { return None; }
    let (a, b) = (body.find('{')?, body.rfind('}')?);
    let v: serde_json::Value = serde_json::from_str(body.get(a..=b)?).ok()?;
    let t = v.get("ticket")?.as_str()?;
    (!t.is_empty() && t.len() <= 128 && t.chars().all(|c| c.is_ascii_alphanumeric() || c == '-' || c == '_')).then(|| t.to_string())
}

/// A notification the engine asked for: its v2_notify message (src/protocol.ts), for the native OS notification.
#[derive(Debug, PartialEq)]
pub struct Notice {
    pub kind: String,
    pub title: String,
    pub body: String,
}

/// The notice in one message from the engine's /ws, when it is a v2_notify with a title; every other message is None. Title and body are cut to a length
/// an OS notification can show.
pub fn notice(text: &str) -> Option<Notice> {
    if !text.contains("\"v2_notify\"") { return None; }      // most messages are other types: skip the parse
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    if v.get("type")?.as_str()? != "v2_notify" { return None; }
    let cut = |s: &str, n: usize| -> String { let s = s.trim(); s.chars().take(n).collect() };
    let title = cut(v.get("title")?.as_str()?, 120);
    if title.is_empty() { return None; }
    let body = cut(v.get("body").and_then(|b| b.as_str()).unwrap_or(""), 240);
    let kind = cut(v.get("kind").and_then(|k| k.as_str()).unwrap_or(""), 20);
    Some(Notice { kind, title, body })
}

/// The no-downgrade rule (spec 6, update channel): an offered update is taken only when its version is strictly newer than the installed one. The same
/// version again (an old latest.json served again: a replay) and any older one are refused, and so is a version that is not semver. Build metadata
/// (`+...`) does not make a version newer. The updater's own comparison says the same and is not overridden (`allowDowngrades` stays off); this is the
/// shell's own check, before anything is downloaded. scripts/release/lib.js isNewer is the same rule for the release scripts.
pub fn offer_is_newer(installed: &str, offered: &str) -> bool {
    let parse = |v: &str| semver::Version::parse(v.trim().strip_prefix('v').unwrap_or(v.trim())).ok();
    match (parse(installed), parse(offered)) {
        (Some(i), Some(o)) => (o.major, o.minor, o.patch, &o.pre) > (i.major, i.minor, i.patch, &i.pre),
        _ => false,
    }
}

/// How a Linux update is installed (spec 11: .deb and .rpm, updated in-app behind a polkit prompt): the package tool for the format this copy was
/// installed as, run by pkexec as root after the polkit password prompt.
#[derive(Debug, PartialEq)]
pub struct LinuxInstall {
    /// The package tool, a full path (pkexec shows it in its prompt; never looked up on the person's PATH).
    pub tool: &'static str,
    pub arg: &'static str,
    /// The file name extension the downloaded package is saved with.
    pub ext: &'static str,
}

/// The Linux install for an update: `bundle` is the format the bundler marked this binary as ("deb" or "rpm"; None for an unpackaged build or an
/// AppImage), and the downloaded bytes must be a package of that same format. Anything else is refused with the reason, before the engine is stopped,
/// and the person installs the new version by hand. Only pkexec (polkit) is used: no password typed into a Byx dialog, no sudo.
pub fn linux_install(bundle: Option<&str>, bytes: &[u8]) -> Result<LinuxInstall, String> {
    const DEB: &[u8] = b"!<arch>\ndebian-binary";
    const RPM: &[u8] = &[0xed, 0xab, 0xee, 0xdb];
    match bundle {
        Some("deb") if bytes.starts_with(DEB) => Ok(LinuxInstall { tool: "/usr/bin/dpkg", arg: "-i", ext: "deb" }),
        Some("rpm") if bytes.starts_with(RPM) => Ok(LinuxInstall { tool: "/usr/bin/rpm", arg: "-U", ext: "rpm" }),
        Some(b @ ("deb" | "rpm")) => Err(format!("the download is not a .{b} package")),
        _ => Err("this copy of Byx Desktop was not installed from a .deb or .rpm package, so it cannot update itself".into()),
    }
}

/// What pkexec's exit status means for an update install (126: the password prompt was dismissed, 127: not allowed, or no polkit agent is running;
/// anything else is the package tool's own failure, after which dpkg may have unpacked the new files without configuring them).
pub fn pkexec_failure(code: Option<i32>) -> String {
    match code {
        Some(126) => "the administrator password prompt was cancelled".into(),
        Some(127) => "polkit did not allow it (no password prompt could be shown, or this account may not install software)".into(),
        Some(c) => format!("the package tool failed (exit {c}); if it left the package half installed, finish it in a terminal (sudo apt-get -f install, or install the new package by hand)"),
        None => "the package tool was stopped".into(),
    }
}

/// How long the shell's own connection waits before it tries again after `fails` failures in a row: 0.5 s, doubling, at most 30 s.
pub fn backoff(fails: u32) -> Duration {
    Duration::from_millis(500u64.saturating_mul(1u64 << fails.min(6)).min(30_000))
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
    fn origin_is_this_platforms_webview_origin() {
        assert_eq!(app_origin(), if cfg!(windows) { "http://tauri.localhost" } else { "tauri://localhost" });
    }

    #[test]
    fn init_script_hands_over_the_connection_as_json() {
        let s = init_script(51234, "ab\"cd</script>");
        assert!(s.contains(r#""baseUrl":"http://127.0.0.1:51234""#), "{s}");
        assert!(s.contains(r#""X-Byx-Launch":"ab\"cd</script>""#), "the secret is a JSON string, quotes escaped: {s}");
        assert!(s.contains("configurable:true"));
        assert!(s.starts_with("(function(){var o=location.origin;"));
    }

    #[test]
    fn ticket_request_carries_host_origin_and_secret() {
        let r = ticket_request(51234, "s3cret", "http://tauri.localhost");
        assert!(r.starts_with("POST /api/local/ws-ticket HTTP/1.1\r\n"));
        assert!(r.contains("\r\nHost: 127.0.0.1:51234\r\n"));
        assert!(r.contains("\r\nOrigin: http://tauri.localhost\r\n"));
        assert!(r.contains("\r\nX-Byx-Launch: s3cret\r\n"));
        assert!(r.ends_with("\r\n\r\n"));
    }

    #[test]
    fn reads_the_ticket_only_from_a_200() {
        let ok = b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"ok\":true,\"ticket\":\"Ab_9-x\",\"expiresInMs\":30000}";
        assert_eq!(ticket_from_response(ok), Some("Ab_9-x".into()));
        let chunked = b"HTTP/1.1 200 OK\r\nTransfer-Encoding: chunked\r\n\r\n2c\r\n{\"ok\":true,\"ticket\":\"T1\"}\r\n0\r\n\r\n";
        assert_eq!(ticket_from_response(chunked), Some("T1".into()));
        for bad in [&b"HTTP/1.1 403 Forbidden\r\n\r\n"[..], b"HTTP/1.1 200 OK\r\n\r\n{\"ok\":true}", b"HTTP/1.1 200 OK\r\n\r\n{\"ticket\":\"a b\"}", b"HTTP/1.1 200 OK\r\n\r\n{\"ticket\":\"\"}", b"garbage", b""] {
            assert_eq!(ticket_from_response(bad), None, "{:?}", String::from_utf8_lossy(bad));
        }
    }

    #[test]
    fn notice_from_v2_notify_only() {
        let m = r#"{"type":"v2_notify","kind":"needs_you","title":" t1 (work) ","body":"Has a question for you","url":"/v2/#/sessions/t1","tag":"t1:needs:1"}"#;
        assert_eq!(notice(m), Some(Notice { kind: "needs_you".into(), title: "t1 (work)".into(), body: "Has a question for you".into() }));
        for other in [r#"{"type":"ver","v":"1"}"#, r#"{"type":"v2_notify","title":""}"#, r#"{"type":"v2_term_list","note":"\"v2_notify\""}"#, "not json \"v2_notify\"", r#"{"type":"v2_notify"}"#] {
            assert_eq!(notice(other), None, "{other}");
        }
        let long = format!(r#"{{"type":"v2_notify","title":"{}","body":"{}"}}"#, "x".repeat(500), "y".repeat(500));
        let n = notice(&long).unwrap();
        assert_eq!((n.title.chars().count(), n.body.chars().count()), (120, 240));
    }

    #[test]
    fn backoff_doubles_up_to_30_s() {
        assert_eq!(backoff(0), Duration::from_millis(500));
        assert_eq!(backoff(1), Duration::from_secs(1));
        assert_eq!(backoff(3), Duration::from_secs(4));
        assert_eq!(backoff(6), Duration::from_secs(30));
        assert_eq!(backoff(99), Duration::from_secs(30));
    }

    #[test]
    fn data_folder_is_not_a_servers() {
        assert_eq!(DATA_DIR_NAME, "Byx Desktop");
        assert_ne!(DATA_DIR_NAME.to_ascii_lowercase(), "byx");
    }

    #[test]
    fn navigation_stays_on_the_bundled_console() {
        assert!(is_app_url("tauri", Some("localhost")));
        assert!(is_app_url("http", Some("tauri.localhost")));
        assert!(!is_app_url("http", Some("127.0.0.1")));
        assert!(!is_app_url("https", Some("example.com")));
        assert!(!is_app_url("file", None));
    }

    #[test]
    fn setup_address_never_reaches_the_log() {
        assert!(!keep_in_log("SETUP REQUIRED: the second factor is not set up ..."));
        assert!(keep_in_log("byx on 127.0.0.1:51234"));
    }

    #[test]
    fn only_a_newer_version_is_an_update() {
        assert!(offer_is_newer("1.3.0", "1.3.1"));
        assert!(offer_is_newer("1.3.0", "1.4.0"));
        assert!(offer_is_newer("1.3.9", "2.0.0"));
        assert!(offer_is_newer("1.3.1-smoke.1", "1.3.1"), "a smoke build updates to its release");
        assert!(offer_is_newer("v1.3.0", "1.3.1"));
    }

    #[test]
    fn refuses_a_downgrade_or_the_same_version_again() {
        for (installed, offered) in [("1.3.1", "1.3.0"), ("1.3.1", "0.9.9"), ("2.0.0", "1.99.99"), ("1.3.1", "1.3.1"), ("1.3.1", "v1.3.1"),
                                     ("1.3.1", "1.3.1-rc.1"), ("1.3.1", "1.3.1+rebuild"), ("1.3.1", "1.3.1+zzz")] {
            assert!(!offer_is_newer(installed, offered), "{installed} -> {offered}");
        }
    }

    #[test]
    fn a_linux_update_is_installed_with_the_tool_of_the_format_this_copy_came_in() {
        let deb = b"!<arch>\ndebian-binary   1764212345  0     0     100644  4         `\n2.0\n";
        let rpm = [0xed, 0xab, 0xee, 0xdb, 3, 0, 0, 0];
        assert_eq!(linux_install(Some("deb"), deb), Ok(LinuxInstall { tool: "/usr/bin/dpkg", arg: "-i", ext: "deb" }));
        assert_eq!(linux_install(Some("rpm"), &rpm), Ok(LinuxInstall { tool: "/usr/bin/rpm", arg: "-U", ext: "rpm" }));
    }

    #[test]
    fn a_linux_update_of_another_format_or_for_an_unpackaged_copy_is_refused() {
        let deb = b"!<arch>\ndebian-binary   ";
        let rpm = [0xed, 0xab, 0xee, 0xdb];
        assert!(linux_install(Some("deb"), &rpm).unwrap_err().contains("not a .deb"));
        assert!(linux_install(Some("rpm"), deb).unwrap_err().contains("not a .rpm"));
        assert!(linux_install(Some("deb"), b"!<arch>\nother").is_err(), "an ar archive that is not a Debian package");
        assert!(linux_install(Some("deb"), b"").is_err());
        for b in [None, Some("appimage"), Some("nsis")] {
            assert!(linux_install(b, deb).unwrap_err().contains("not installed from a .deb or .rpm"), "{b:?}");
        }
    }

    #[test]
    fn pkexec_failures_say_what_happened() {
        assert!(pkexec_failure(Some(126)).contains("cancelled"));
        assert!(pkexec_failure(Some(127)).contains("polkit"));
        assert!(pkexec_failure(Some(1)).contains("exit 1"));
        assert!(pkexec_failure(None).contains("stopped"));
    }

    #[test]
    fn refuses_what_is_not_a_version() {
        for (installed, offered) in [("1.3.0", ""), ("1.3.0", "1.4"), ("1.3.0", "latest"), ("1.3.0", "99999999999999999999.0.0"), ("", "1.3.1"), ("junk", "9.9.9")] {
            assert!(!offer_is_newer(installed, offered), "{installed:?} -> {offered:?}");
        }
    }

    #[test]
    fn hex_is_two_digits_a_byte() {
        assert_eq!(hex(&[0, 15, 255]), "000fff");
    }
}
