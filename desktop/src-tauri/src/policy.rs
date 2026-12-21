//! The shell's pure rules: the restart budget, reading the engine's ready line, the engine's node flags, the navigation lock, the links that may open in the
//! system browser, the commands the window may call, which log lines are kept, the console's hand-off script, the shell's own engine connection (the WS
//! ticket request and answer, the v2_notify message, the engine's Sync token ask), what Quit asks, a chat's browser open, the no-downgrade rule for updates,
//! how a Linux update package is installed, and how far the interface is zoomed for the size of the screen a window is on.
//! Kept apart from the window and the engine so `cargo test` checks them on any machine.
use std::collections::VecDeque;
use std::time::{Duration, Instant};

/// Byx Desktop's data folder name under the OS app-data folder on Windows and macOS (Linux: byx-desktop). Not "Byx": a Server's %LOCALAPPDATA%\byx is
/// the same folder there, since Windows names are case-blind.
#[cfg(any(test, windows, target_os = "macos"))]
pub const DATA_DIR_NAME: &str = "Byx Desktop";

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

/// The navigation lock: the window may only show the bundled console (Tauri's own origin), never a remote or engine page.
pub fn is_app_url(scheme: &str, host: Option<&str>) -> bool {
    matches!((scheme, host), ("tauri", Some("localhost")) | ("http", Some("tauri.localhost")) | ("https", Some("tauri.localhost")))
}

/// The commands the window may call (spec 6: one allow-list). Debug and test builds only: it is what the copies are checked against (main.rs
/// check_command_list, the capability test below); a release build enforces the list through the permissions made at build time. build.rs generates a permission for each (AppManifest::commands), the main capability grants
/// exactly these, and the isolation app (desktop/isolation) passes no other command name on. main.rs registers the same set.
/// open_notify_settings: Settings › Notifications' button that opens the OS's own notification settings (notify_settings_url; a fixed address, no argument).
/// pick_folder: Browse… for a project folder, the OS's own folder dialog (no argument; only the chosen path comes back).
/// The last six are the Linked Servers' (linked.rs): the list, pairing, its status, a 15-minute token, the 30-day re-confirm, unlink.
#[cfg(any(debug_assertions, test))]
pub const COMMANDS: [&str; 16] = ["open_external", "start_at_login", "set_start_at_login", "quit_app", "window_control", "open_notify_settings", "pick_folder", "server_links", "server_link_start", "server_link_status", "server_access_token", "server_reconfirm", "server_unlink", "update_status", "install_update", "set_update_check"];

/// What the window's own title bar may ask of its window (window_control; the window has no OS frame): the three buttons and dragging. Nothing else.
pub const WINDOW_ACTIONS: [&str; 4] = ["minimize", "toggle_maximize", "close", "drag"];

/// The OS's own page for an app's notifications, for open_notify_settings: macOS System Settings › Notifications, Windows Settings › Notifications. Fixed addresses
/// only (the window names no target); None where there is no such page to open (Linux desktops differ), and the console then shows no button.
pub fn notify_settings_url(os: &str) -> Option<&'static str> {
    match os {
        "macos" => Some("x-apple.systempreferences:com.apple.preference.notifications"),
        "windows" => Some("ms-settings:notifications"),
        _ => None,
    }
}

/// The origin Tauri serves the isolation frame from (tauri's protocol/isolation.rs): `http://<schema>.localhost` on Windows (no https scheme is
/// asked for), `<schema>:` on macOS and Linux. The schema is `isolation-<uuid>`, made at build time, so it is read from the app's context at start
/// (main.rs). None for a schema that is not that shape: the CSP then keeps tauri.conf.json's frame-src 'none'.
pub fn isolation_frame_src(schema: &str, windows: bool) -> Option<String> {
    let ok = schema.len() <= 64 && schema.starts_with("isolation-") && schema.chars().all(|c| c.is_ascii_alphanumeric() || c == '-');
    if !ok { return None; }
    Some(if windows { format!("http://{schema}.localhost") } else { format!("{schema}:") })
}

/// The frames the window may show besides the isolation frame: a Linked Server's own pages (the console's ui/serverPage.js), on that Server's https tailnet
/// address only. They are cross-origin to the app, so they get no command (the capability names no remote origin), and the navigation lock still keeps the
/// window itself on the app's own origin.
pub const LINKED_FRAME_SRC: &str = "https://*.ts.net:*";

/// The window's frame-src sources: the isolation frame's origin, then the Linked Servers' pages.
pub fn frame_sources(isolation: &str) -> String { format!("{isolation} {LINKED_FRAME_SRC}") }

/// The window's CSP with its frame-src set to `src` alone: tauri.conf.json's frame-src (`'none'`) is replaced, every other directive kept. Tauri
/// itself adds the isolation origin only to default-src, which a frame-src overrides, so without this the isolation frame cannot load.
pub fn csp_with_frame_src(csp: &str, src: &str) -> String {
    let mut parts: Vec<&str> = csp.split(';').map(str::trim)
        .filter(|d| !d.is_empty() && !d.split_whitespace().next().is_some_and(|n| n.eq_ignore_ascii_case("frame-src")))
        .collect();
    let frame = format!("frame-src {src}");
    parts.push(&frame);
    parts.join("; ")
}

/// The longest link the shell opens in the system browser.
pub const EXTERNAL_MAX: usize = 2048;

/// The address an external link may open in the system browser (open_external, spec 6), normalised; None for anything else: https only, a real host
/// name with a dot in it (no IP address, no localhost or *.localhost, no user or password in it), no space or control character, at most EXTERNAL_MAX long.
/// The console checks the same before it asks (web/src/lib/firstRun.js safeExternal).
pub fn external_url(raw: &str) -> Option<String> {
    if raw.is_empty() || raw.len() > EXTERNAL_MAX || raw.chars().any(|c| c.is_whitespace() || c.is_control()) { return None; }
    let u = tauri::Url::parse(raw).ok()?;
    if u.scheme() != "https" || !u.username().is_empty() || u.password().is_some() { return None; }
    let host = u.host_str()?.to_ascii_lowercase();
    if host.starts_with('[') || host.chars().all(|c| c.is_ascii_digit() || c == '.') { return None; }      // an IP address (the parser has already normalised 0x7f.1 and the like)
    if !host.contains('.') || host == "localhost" || host.ends_with(".localhost") || host.ends_with('.') { return None; }
    let out = u.to_string();
    (out.len() <= EXTERNAL_MAX).then_some(out)
}

/// Engine output kept out of the log file: a Server-mode gate prints its one-time setup address (a secret) on this line.
pub fn keep_in_log(line: &str) -> bool {
    !line.trim_start().starts_with("SETUP REQUIRED")
}

/// Where a macOS app started from Finder, the Dock or `open` looks for programs besides the PATH launchd gives it (only /usr/bin:/bin:/usr/sbin:/sbin):
/// the CLIs' own folders (~/.local/bin), Homebrew (arm64, then Intel) and MacPorts, as the Server's launchd agent has them (src/service/launchd.ts
/// servicePathDarwin). The engine finds claude, codex, copilot and tmux on this PATH, and the chats inherit it. An npm global folder elsewhere (nvm,
/// a custom prefix) comes from the login shell's PATH, read once at start (engine.rs login_shell_path, login_path_from_output below).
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

/// The words for a file step that failed at start: what was tried, the full path, then the OS's own error. A bare "Permission denied" names neither.
pub fn fs_context(action: &str, path: &std::path::Path, err: impl std::fmt::Display) -> String {
    format!("{action} {}: {err}", path.display())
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

/// BYX_DESKTOP_DEMO_PORT (debug builds only, main.rs): the port of a fake server (test/fixtures/v2-term/fake-server.js with BYX_FAKE_DEMO=1) that the window talks to instead of an
/// engine of its own, for the README's Byx Desktop pictures. A plain decimal port number from 1 to 65535 and nothing else: no host (the address is always 127.0.0.1), no sign, no 0.
/// Not compiled into a release build, so a release build has no such override at all.
#[cfg(any(debug_assertions, test))]
pub fn demo_port(raw: &str) -> Option<u16> {
    let t = raw.trim();
    if t.is_empty() || !t.bytes().all(|b| b.is_ascii_digit()) { return None; }
    t.parse::<u16>().ok().filter(|p| *p != 0)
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

/// The question before Quit (spec 4.4): how many chats are running, from GET /api/local/running (server.js, desktop only).
pub fn running_request(port: u16, secret: &str, origin: &str) -> String {
    format!("GET /api/local/running HTTP/1.1\r\nHost: 127.0.0.1:{port}\r\nOrigin: {origin}\r\nX-Byx-Launch: {secret}\r\nConnection: close\r\n\r\n")
}

/// The count in the engine's answer ({"ok":true,"running":N} with status 200), when there is one.
pub fn running_from_response(raw: &[u8]) -> Option<u32> {
    let text = std::str::from_utf8(raw).ok()?;
    let (head, body) = text.split_once("\r\n\r\n")?;
    let mut status = head.lines().next()?.split_whitespace();
    if !status.next()?.starts_with("HTTP/1.") || status.next()? != "200" { return None; }
    let (a, b) = (body.find('{')?, body.rfind('}')?);
    let v: serde_json::Value = serde_json::from_str(body.get(a..=b)?).ok()?;
    u32::try_from(v.get("running")?.as_u64()?).ok()
}

/// What Quit asks first, or None to quit at once. `running`: the engine's count (None: it did not answer); `engine_up`: an engine is running at all (when none is,
/// no chat can be). Quit stops the engine and every chat with it on every OS; on macOS and Linux the chats run in tmux and would outlive a closed window, so the
/// question says they stop too (whether Quit may leave them running instead is decided in M7).
pub fn quit_question(running: Option<u32>, engine_up: bool, windows: bool) -> Option<String> {
    let also = if windows { "" } else { " too" };
    match running {
        Some(0) => None,
        None if !engine_up => None,
        Some(1) => Some(format!("1 chat is running. Quit stops it{also}.")),
        Some(n) => Some(format!("{n} chats are running. Quit stops them{also}.")),
        None => Some(format!("Byx could not tell whether chats are running. Quit stops any that are{}.", if windows { "" } else { ", tmux ones too" })),
    }
}

/// What one start of the shell's program is for. On Windows the engine's chats get BROWSER set to this program and CHAT_MARKER set beside it
/// (engine.rs), so a CLI that opens a page (a sign-in) starts it with the address as its only argument and the marker in its environment. That copy
/// starts this program again as `OPEN_ARG <address>` (Relay), whose single-instance hand-off gives the address to the running shell; the shell opens
/// it (main.rs), outside the engine's job object, so the browser does not end with the engine. Without the marker a one-argument start is the app.
#[cfg(any(test, windows))]
#[derive(Debug, PartialEq)]
pub enum Start<'a> {
    /// The app itself (no argument, --tray, a launch that does not come from a chat, ...).
    App,
    /// Open this address in the default browser (only the `OPEN_ARG <address>` form: what the running shell receives over the hand-off).
    OpenUrl(&'a str),
    /// A chat asked to open this address: start this program again as `OPEN_ARG <address>` so the hand-off carries the request in a form a plain
    /// launch never has.
    Relay(&'a str),
    /// A chat (marker set) gave one argument that is not an option or an http(s) address. Anything ShellExecute takes can get here: a file, a
    /// file: or mailto: address, another protocol (ms-settings:, search-ms:), a program name. This copy opens it with its default handler and
    /// exits, as the tool's own fallback did before BROWSER was set (inside the job, as then). Only a chat's own process starts it this way, and
    /// that process can already start any of these itself.
    OpenHere(&'a str),
    /// An http(s) argument that is not a plain address: refused (exit code 1), never the app.
    BadUrl,
}

/// Set beside BROWSER on the engine (and so on its chats): a start of this program that has it comes from a chat's browser open. Not BYX_-prefixed:
/// child-env.js drops every BYX_ name from a chat's environment, and this one must reach the chat's CLI.
#[cfg(windows)]
pub const CHAT_MARKER: &str = "BYXDESKTOP_CHAT_BROWSER";
/// The first argument of the relayed start that carries a chat's address to the running shell.
#[cfg(any(test, windows))]
pub const OPEN_ARG: &str = "--open-from-chat";

/// Longest address the browser open takes (a sign-in address with its state and challenge is well under 4 KB).
#[cfg(any(test, windows))]
pub const URL_MAX: usize = 16 * 1024;

/// Reads the shell's arguments (without the program name); `from_chat` says whether CHAT_MARKER is set. The running shell opens an address only
/// from `OPEN_ARG <address>`. A chat's one argument (marker set) is relayed when it is an address, opened in place when it is another target
/// (OpenHere). An address is one (one pair of quotes around it is dropped) that is http: or https: with a host, at most URL_MAX long, with no space,
/// quote or control character; the shell hands it to ShellExecute as the file to open, never to a command line. Every other start is the app.
#[cfg(any(test, windows))]
pub fn start_kind(args: &[String], from_chat: bool) -> Start<'_> {
    if let [flag, a] = args {
        if flag == OPEN_ARG {
            return match address(a) { Some(Ok(u)) => Start::OpenUrl(u), _ => Start::BadUrl };
        }
    }
    let [a] = args else { return Start::App };
    if !from_chat { return Start::App; }
    match address(a) {
        Some(Ok(u)) => Start::Relay(u),
        Some(Err(())) => Start::BadUrl,
        None => {
            let a = unquote(a);
            if a.is_empty() || a.starts_with('-') { Start::App } else { Start::OpenHere(a) }
        }
    }
}

#[cfg(any(test, windows))]
fn unquote(a: &str) -> &str {
    a.strip_prefix('"').and_then(|s| s.strip_suffix('"')).unwrap_or(a)
}

/// None: not an http(s) argument. Some(Ok): a plain address. Some(Err): http(s), but not plain.
#[cfg(any(test, windows))]
fn address(a: &str) -> Option<Result<&str, ()>> {
    let a = unquote(a);
    let lower = a.get(..8).unwrap_or(a).to_ascii_lowercase();
    let rest = if lower.starts_with("https://") { &a[8..] } else if lower.starts_with("http://") { &a[7..] } else { return None };
    let plain = a.len() <= URL_MAX && a.chars().all(|c| !c.is_whitespace() && !c.is_control() && c != '"');
    let host = rest.split(['/', '?', '#', '\\']).next().unwrap_or("");
    Some(if plain && !host.is_empty() && !host.starts_with('@') { Ok(a) } else { Err(()) })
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

/// How long after the last automatic update check (a failed one counts) the next one may run: 6 hours, in seconds.
pub const UPDATE_CHECK_EVERY: u64 = 6 * 60 * 60;

/// Whether the automatic update check may ask the update channel now (update.rs). on: the Settings switch. last_try / now: wall-clock seconds; None
/// is "not tried since Byx started" (so every start checks once). A try that failed counts like one that worked. A clock set back (now before
/// last_try) is due, so it cannot block the checks until the old time comes round again.
pub fn update_check_due(on: bool, last_try: Option<u64>, now: u64) -> bool {
    if !on { return false; }
    match last_try {
        None => true,
        Some(t) => now < t || now - t >= UPDATE_CHECK_EVERY,
    }
}

/// The most of an update's notes the window is given.
pub const UPDATE_NOTES_MAX: usize = 300;

/// The release notes from the update channel (latest.json "notes"), made safe to show: they are not covered by the download's signature, so they
/// are only ever text. Control characters and line breaks become spaces, the ends are trimmed, and at most UPDATE_NOTES_MAX characters are kept (cut on
/// a character boundary). The old generated text, which holds only the version and a link ("Byx Desktop 2.1.0: https://github.com/..."), says nothing and is empty.
pub fn update_notes(raw: &str) -> String {
    let flat: String = raw.chars().map(|c| if c.is_control() { ' ' } else { c }).collect();
    let flat = flat.trim();
    let words: Vec<&str> = flat.split_whitespace().collect();
    if words.len() == 4 && words[0] == "Byx" && words[1] == "Desktop" && words[3].starts_with("https://") { return String::new(); }
    flat.chars().take(UPDATE_NOTES_MAX).collect::<String>().trim_end().to_string()
}

/// The engine asking its shell for a Sync token (sync-desktop.js createShellTokens): { type: "desktop_sync_token_need", rid, origin, fresh }.
#[derive(Debug, PartialEq)]
pub struct SyncNeed {
    pub rid: String,
    pub origin: String,
    pub fresh: bool,
}

/// A desktop_sync_token_need message from the engine, or None for any other (or a malformed one).
pub fn sync_need(text: &str) -> Option<SyncNeed> {
    if !text.contains("\"desktop_sync_token_need\"") { return None; }
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    if v.get("type")?.as_str()? != "desktop_sync_token_need" { return None; }
    let rid = v.get("rid")?.as_str()?;
    if rid.is_empty() || rid.len() > 80 || !rid.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') { return None; }
    let origin = v.get("origin")?.as_str()?;
    if origin.is_empty() || origin.len() > 300 { return None; }
    Some(SyncNeed { rid: rid.to_string(), origin: origin.to_string(), fresh: v.get("fresh").and_then(|f| f.as_bool()).unwrap_or(false) })
}

/// The shell's answer to it: Ok((token, expiresAt)) or Err((code, words)). Only the token goes to the engine (never the key, never the app's token).
pub fn sync_reply(n: &SyncNeed, r: Result<(String, u64), (String, String)>) -> String {
    match r {
        Ok((token, expires_at)) => serde_json::json!({ "type": "desktop_sync_token", "rid": n.rid, "origin": n.origin, "token": token, "expiresAt": expires_at }),
        Err((code, error)) => serde_json::json!({ "type": "desktop_sync_token", "rid": n.rid, "origin": n.origin, "code": code, "error": error }),
    }
    .to_string()
}

/// How a Linux update is installed (spec 11: .deb and .rpm, updated in-app behind a polkit prompt): the package tool for the format this copy was
/// installed as, run by pkexec as root after the polkit password prompt.
#[cfg(any(test, target_os = "linux"))]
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
#[cfg(any(test, target_os = "linux"))]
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
#[cfg(any(test, target_os = "linux"))]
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

/// The screen size, in physical pixels, that asks for no extra size: 1920x1080.
pub const SCALE_BASE_WIDTH: f64 = 1920.0;
pub const SCALE_BASE_HEIGHT: f64 = 1080.0;
/// The largest fit that counts: a 4K screen, twice the base size. Anything larger gets no bigger total size.
pub const SCALE_FIT_MAX: f64 = 2.0;
/// The share of the fit above 1 that becomes size. All of it would give a larger screen exactly the 1080p layout, which is too big; with 0.75 a
/// 2560x1440 screen gets a total of 1.25, so it still fits a little more than 1080p. The largest total is then 1.75.
pub const SCALE_GROWTH: f64 = 0.75;

/// How much the interface is zoomed on a screen (main.rs fit_scale, Windows): `width` and `height` are the physical size of the monitor the window
/// is on, `factor` that monitor's scale factor (Windows' display scaling). The window's own size plays no part, so Byx is the same size maximized or
/// not. The fit is the smaller of the two ratios of the monitor's size to the base size, kept between 1 and SCALE_FIT_MAX; the total size wanted,
/// Windows' scaling included, is 1 plus SCALE_GROWTH of the fit above 1. The zoom is that total with Windows' scaling taken off, so it is never
/// counted twice, and never below 1, so nothing is smaller than Windows asks for. None for a size or factor that says nothing: the zoom is then
/// left as it is.
pub fn ui_scale(width: u32, height: u32, factor: f64) -> Option<f64> {
    if width == 0 || height == 0 || !factor.is_finite() || factor <= 0.0 { return None; }
    let fit = (f64::from(width) / SCALE_BASE_WIDTH).min(f64::from(height) / SCALE_BASE_HEIGHT).clamp(1.0, SCALE_FIT_MAX);
    let total = 1.0 + (fit - 1.0) * SCALE_GROWTH;
    Some((total / factor).max(1.0))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_interface_grows_with_a_screen_larger_than_1080p() {
        let near = |w: u32, h: u32, factor: f64, want: f64| {
            let got = ui_scale(w, h, factor).expect("a scale");
            assert!((got - want).abs() < 0.001, "{w}x{h} at {factor}: {got}, not {want}");
        };
        near(1920, 1080, 1.0, 1.0);
        near(1920, 1080, 1.25, 1.0);
        near(2560, 1440, 1.0, 1.25);
        near(2560, 1440, 1.25, 1.0); // Windows' 125% is already the whole 1.25: not counted twice
        near(2560, 1440, 1.5, 1.0); // never smaller than Windows asks for
        near(3440, 1440, 1.0, 1.25); // ultrawide: the height decides
        near(3840, 2160, 1.0, 1.75);
        near(3840, 2160, 1.5, 1.1667); // 1.75 in total
        near(3840, 2160, 2.0, 1.0);
        // never below 1: a smaller screen
        near(1366, 768, 1.0, 1.0);
        // a fit above 2 counts as 2: never above 1.75
        near(5120, 2880, 1.0, 1.75);
        near(7680, 4320, 1.0, 1.75);
    }

    #[test]
    fn no_scale_change_for_an_empty_screen_size_or_a_broken_scale_factor() {
        assert_eq!(ui_scale(0, 1080, 1.0), None);
        assert_eq!(ui_scale(1920, 0, 1.0), None);
        assert_eq!(ui_scale(0, 0, 1.0), None);
        for bad in [0.0, -1.0, f64::NAN, f64::INFINITY] {
            assert_eq!(ui_scale(2560, 1440, bad), None, "{bad}");
        }
    }

    #[test]
    fn the_capability_grants_exactly_the_allow_listed_commands() {
        let cap: serde_json::Value = serde_json::from_str(include_str!("../capabilities/default.json")).unwrap();
        let mut granted: Vec<String> = cap["permissions"].as_array().unwrap().iter()
            .map(|p| p.as_str().unwrap().strip_prefix("allow-").expect("only grants of the app's own commands").replace('-', "_"))
            .collect();
        granted.sort();
        let mut commands = COMMANDS.to_vec();
        commands.sort_unstable();
        assert_eq!(granted, commands);
    }

    #[test]
    fn a_failed_file_step_names_the_action_and_the_full_path() {
        let path = std::path::Path::new("/srv/Byx Desktop/data/logs");
        let m = fs_context("could not create the data folder", path, std::io::Error::from(std::io::ErrorKind::PermissionDenied));
        assert!(m.starts_with("could not create the data folder /srv/Byx Desktop/data/logs: "), "{m}");
        assert!(m.len() > "could not create the data folder /srv/Byx Desktop/data/logs: ".len(), "the OS's error follows: {m}");
    }

    #[test]
    fn the_isolation_frame_is_the_only_frame_allowed() {
        let s = "isolation-6f1c0d6e-3b6a-4c55-9a8e-0d2b6f0f4a11";
        assert_eq!(isolation_frame_src(s, true).as_deref(), Some("http://isolation-6f1c0d6e-3b6a-4c55-9a8e-0d2b6f0f4a11.localhost"));
        assert_eq!(isolation_frame_src(s, false).as_deref(), Some("isolation-6f1c0d6e-3b6a-4c55-9a8e-0d2b6f0f4a11:"));
        for bad in ["", "isolation-a b", "isolation-x; script-src *", "tauri", "isolation-a.evil.com", &format!("isolation-{}", "a".repeat(80))] {
            assert_eq!(isolation_frame_src(bad, true), None, "{bad:?}");
        }
        let conf = "default-src 'self'; script-src 'self'; frame-src 'none'; object-src 'none'; frame-ancestors 'none'";
        let out = csp_with_frame_src(conf, "http://isolation-x.localhost");
        assert_eq!(out, "default-src 'self'; script-src 'self'; object-src 'none'; frame-ancestors 'none'; frame-src http://isolation-x.localhost");
        assert_eq!(out.matches("frame-src").count(), 1, "frame-ancestors is a different directive and stays");
        assert_eq!(csp_with_frame_src("default-src 'self'", "a:"), "default-src 'self'; frame-src a:");
        assert_eq!(frame_sources("http://isolation-x.localhost"), "http://isolation-x.localhost https://*.ts.net:*", "a Linked Server's pages, https on the tailnet only");
    }

    #[test]
    fn the_engine_asks_for_a_sync_token_and_gets_one_or_the_reason() {
        let n = sync_need(r#"{"type":"desktop_sync_token_need","rid":"st1-abc","origin":"https://byx.example.ts.net","fresh":true}"#).unwrap();
        assert_eq!(n, SyncNeed { rid: "st1-abc".into(), origin: "https://byx.example.ts.net".into(), fresh: true });
        assert_eq!(sync_need(r#"{"type":"v2_notify","title":"x"}"#), None);
        assert_eq!(sync_need(r#"{"type":"desktop_sync_token_need","rid":"a b","origin":"x"}"#), None, "a rid of letters, digits and dashes only");
        assert_eq!(sync_need(r#"{"type":"desktop_sync_token_need","rid":"r1"}"#), None, "no origin");
        assert_eq!(sync_need(r#"{"note":"desktop_sync_token_need"}"#), None);
        let ok: serde_json::Value = serde_json::from_str(&sync_reply(&n, Ok(("byxs1.t".into(), 9)))).unwrap();
        assert_eq!(ok, serde_json::json!({ "type": "desktop_sync_token", "rid": "st1-abc", "origin": "https://byx.example.ts.net", "token": "byxs1.t", "expiresAt": 9 }));
        let no: serde_json::Value = serde_json::from_str(&sync_reply(&n, Err(("device_removed".into(), "This Server removed this device".into())))).unwrap();
        assert_eq!(no["code"], "device_removed"); assert!(no.get("token").is_none());
    }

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
    fn demo_port_takes_a_loopback_port_number_and_nothing_else() {
        assert_eq!(demo_port("8618"), Some(8618));
        assert_eq!(demo_port("65535"), Some(65535));
        for bad in ["", "0", "70000", "abc", "127.0.0.1:1", "+8618", "-1", "8618x"] { assert_eq!(demo_port(bad), None, "{bad:?}"); }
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
    fn running_request_carries_host_origin_and_secret() {
        let r = running_request(51234, "s3cret", "http://tauri.localhost");
        assert!(r.starts_with("GET /api/local/running HTTP/1.1\r\n"));
        assert!(r.contains("\r\nHost: 127.0.0.1:51234\r\n"));
        assert!(r.contains("\r\nOrigin: http://tauri.localhost\r\n"));
        assert!(r.contains("\r\nX-Byx-Launch: s3cret\r\n"));
        assert!(r.ends_with("\r\n\r\n"));
    }

    #[test]
    fn reads_the_running_count_only_from_a_200() {
        assert_eq!(running_from_response(b"HTTP/1.1 200 OK\r\nContent-Type: application/json\r\n\r\n{\"ok\":true,\"running\":3}"), Some(3));
        assert_eq!(running_from_response(b"HTTP/1.1 200 OK\r\n\r\n{\"ok\":true,\"running\":0}"), Some(0));
        for bad in [&b"HTTP/1.1 403 Forbidden\r\n\r\n"[..], b"HTTP/1.1 404 Not Found\r\n\r\n{\"running\":2}", b"HTTP/1.1 200 OK\r\n\r\n{\"ok\":true}", b"HTTP/1.1 200 OK\r\n\r\n{\"running\":-1}", b"HTTP/1.1 200 OK\r\n\r\n{\"running\":\"2\"}", b"garbage", b""] {
            assert_eq!(running_from_response(bad), None, "{:?}", String::from_utf8_lossy(bad));
        }
    }

    #[test]
    fn quit_asks_only_when_chats_may_be_running() {
        assert_eq!(quit_question(Some(0), true, true), None);
        assert_eq!(quit_question(None, false, true), None, "no engine: no chat runs");
        assert_eq!(quit_question(Some(1), true, true).as_deref(), Some("1 chat is running. Quit stops it."));
        assert_eq!(quit_question(Some(3), true, true).as_deref(), Some("3 chats are running. Quit stops them."));
        assert_eq!(quit_question(Some(3), true, false).as_deref(), Some("3 chats are running. Quit stops them too."), "macOS/Linux: tmux would keep them, Quit does not");
        assert!(quit_question(None, true, true).unwrap().starts_with("Byx could not tell"), "an engine that does not answer: ask anyway");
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
    fn start_kind_opens_plain_addresses_only() {
        let a = |v: &[&str]| v.iter().map(|s| s.to_string()).collect::<Vec<_>>();
        let open = |u: &str| a(&[OPEN_ARG, u]);
        let url = "https://claude.ai/oauth/authorize?code=true&client_id=x&redirect_uri=http%3A%2F%2Flocalhost%3A54545%2Fcallback&state=a~b";
        // a chat's one address is relayed; the relayed form is what the running shell opens
        assert_eq!(start_kind(&a(&[url]), true), Start::Relay(url));
        assert_eq!(start_kind(&open(url), false), Start::OpenUrl(url));
        assert_eq!(start_kind(&open(url), true), Start::OpenUrl(url));
        assert_eq!(start_kind(&open("http://localhost:1455/auth"), false), Start::OpenUrl("http://localhost:1455/auth"));
        assert_eq!(start_kind(&open("HTTPS://Example.com"), false), Start::OpenUrl("HTTPS://Example.com"));
        assert_eq!(start_kind(&a(&["\"https://a.b/x\""]), true), Start::Relay("https://a.b/x"), "one pair of quotes around it is dropped");
        assert_eq!(start_kind(&open("https://b\u{fc}cher.example/\u{e9}"), false), Start::OpenUrl("https://b\u{fc}cher.example/\u{e9}"));
        // no argument, an option or several: the app starts as before
        let apps: [&[&str]; 5] = [&[], &["--tray"], &["https://a.b", "--tray"], &["--x=https://a.b"], &[""]];
        for v in apps {
            assert_eq!(start_kind(&a(v), true), Start::App, "{v:?}");
            assert_eq!(start_kind(&a(v), false), Start::App, "{v:?}");
        }
        // a launch that does not come from a chat (no marker) is the app, whatever its one argument; the running shell never opens a bare address
        for v in [url, "file:///C:/x/index.html", "C:\\x\\report.html", "mailto:a@b.c", "https://a.b/x y"] {
            assert_eq!(start_kind(&a(&[v]), false), Start::App, "{v:?}");
        }
        // a chat's one argument that is not an http(s) address: opened by this copy, as without BROWSER
        for v in ["file:///C:/x/index.html", "C:\\x\\report.html", "mailto:a@b.c", "\"C:\\x y\\r.html\""] {
            assert_eq!(start_kind(&a(&[v]), true), Start::OpenHere(v.trim_matches('"')), "{v:?}");
        }
        // only an address follows OPEN_ARG
        for v in ["file:///C:/x/index.html", "mailto:a@b.c", "calc"] {
            assert_eq!(start_kind(&open(v), false), Start::BadUrl, "{v:?}");
        }
        // an address that is not plain: refused, and never the app
        let long = format!("https://a.b/{}", "x".repeat(URL_MAX));
        for bad in ["https://", "http:///x", "https://\\\\host\\share", "https://a.b/x y", "https://a.b/\"&calc", "https://a.b/\tx", "https://@a.b", "https://a.b/\r\nx", "\"https://a.b/\"x\"", long.as_str()] {
            assert_eq!(start_kind(&a(&[bad]), true), Start::BadUrl, "{bad:?}");
            assert_eq!(start_kind(&open(bad), false), Start::BadUrl, "{bad:?}");
        }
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
    fn navigation_refuses_every_other_scheme_and_host() {
        for (s, h) in [("https", Some("tauri.localhost.example.com")), ("http", Some("localhost")), ("tauri", Some("example.com")), ("ws", Some("127.0.0.1")), ("javascript", None), ("data", None), ("about", None), ("blob", None)] {
            assert!(!is_app_url(s, h), "{s} {h:?}");
        }
    }

    #[test]
    fn external_links_https_to_a_web_site_only() {
        assert_eq!(external_url("https://claude.com/claude-code"), Some("https://claude.com/claude-code".into()));
        assert_eq!(external_url("https://github.com/openai/codex"), Some("https://github.com/openai/codex".into()));
        assert_eq!(external_url("https://GitHub.com/a?b=c#d"), Some("https://github.com/a?b=c#d".into()), "the host is lower-cased");
        let long = format!("https://example.com/{}", "a".repeat(EXTERNAL_MAX));
        for bad in ["", "http://example.com/", "file:///C:/Windows/System32/calc.exe", "javascript:alert(1)", "tauri://localhost/x", "ms-settings:privacy",
            "https://user:pw@example.com/", "https://user@example.com/", "https://127.0.0.1/", "https://[::1]/", "https://10.0.0.1:8601/", "https://0x7f.1/", "https://2130706433/", "https://localhost/",
            "https://tauri.localhost/v2/", "https://intranet/", "https://example.com/a b", "https://example.com/\n", " https://example.com/", "https://example.com./",
            "https://", "not a url", long.as_str()] {
            assert_eq!(external_url(bad), None, "{bad:?}");
        }
    }

    #[test]
    fn notify_settings_pages() {
        assert_eq!(notify_settings_url("macos"), Some("x-apple.systempreferences:com.apple.preference.notifications"));
        assert_eq!(notify_settings_url("windows"), Some("ms-settings:notifications"));
        assert_eq!(notify_settings_url("linux"), None);
    }

    #[test]
    fn the_allow_list() {
        assert_eq!(COMMANDS, ["open_external", "start_at_login", "set_start_at_login", "quit_app", "window_control", "open_notify_settings", "pick_folder", "server_links", "server_link_start", "server_link_status", "server_access_token", "server_reconfirm", "server_unlink", "update_status", "install_update", "set_update_check"]);
        assert_eq!(WINDOW_ACTIONS, ["minimize", "toggle_maximize", "close", "drag"]);
    }

    #[test]
    fn the_automatic_update_check_is_due_on_first_start_and_every_six_hours() {
        const H: u64 = 3600;
        assert!(update_check_due(true, None, 1_000), "first start");
        assert!(!update_check_due(false, None, 1_000), "switched off: never");
        assert!(!update_check_due(false, Some(0), 100 * H), "switched off: never, however long ago");
        assert!(!update_check_due(true, Some(1_000), 1_000), "just tried");
        assert!(!update_check_due(true, Some(1_000), 1_000 + 6 * H - 1), "under 6 hours (a failed try waits as long as a good one)");
        assert!(update_check_due(true, Some(1_000), 1_000 + 6 * H), "at 6 hours");
        assert!(update_check_due(true, Some(1_000), 1_000 + 50 * H), "long after");
        assert!(update_check_due(true, Some(100_000), 99_999), "the clock was set back: due, never blocked for good");
        assert!(update_check_due(true, Some(u64::MAX), 5), "a last try far in the future (clock set back a lot)");
    }

    #[test]
    fn update_notes_are_short_plain_text() {
        assert_eq!(update_notes("A new thing."), "A new thing.");
        assert_eq!(update_notes("  one\r\ntwo\tthree\u{7}  "), "one  two three");
        assert_eq!(update_notes("<img src=x onerror=alert(1)>"), "<img src=x onerror=alert(1)>", "kept as typed characters: the window shows it as text");
        assert_eq!(update_notes(""), "");
        assert_eq!(update_notes("   \n  "), "");
        let long = "x".repeat(500);
        assert_eq!(update_notes(&long).chars().count(), UPDATE_NOTES_MAX);
        let wide = "\u{e9}".repeat(400);
        assert_eq!(update_notes(&wide).chars().count(), UPDATE_NOTES_MAX, "cut on a character boundary, never inside one");
        assert_eq!(update_notes(&format!("{}{}", "a".repeat(299), " b")), "a".repeat(299), "no trailing space left by the cut");
    }

    #[test]
    fn the_old_generated_notes_say_nothing() {
        assert_eq!(update_notes("Byx Desktop 2.1.0: https://github.com/svumo/Byx/releases/tag/v2.1.0"), "");
        assert_eq!(update_notes("Byx Desktop 2.1.0: https://github.com/svumo/Byx/releases/tag/v2.1.0\n"), "");
        assert_ne!(update_notes("Byx Desktop 2.1.0: faster start, see https://github.com/x"), "", "real words are kept");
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
    fn hex_is_two_digits_a_byte() {
        assert_eq!(hex(&[0, 15, 255]), "000fff");
    }
}
