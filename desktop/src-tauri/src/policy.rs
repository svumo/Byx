//! The shell's pure rules: the restart budget, reading the engine's ready line, the navigation lock and which log lines are kept.
//! Kept apart from the window and the engine so `cargo test` checks them on any machine.
use std::collections::VecDeque;
use std::time::{Duration, Instant};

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

/// An engine from before the ready line (B5) only says `byx on 127.0.0.1:<port>` once it listens; it counts only on the port it was given.
pub fn legacy_ready(line: &str, expected: u16) -> bool {
    line.trim().strip_prefix("byx on 127.0.0.1:").and_then(|p| p.parse::<u16>().ok()) == Some(expected)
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
    fn legacy_line_only_on_the_given_port() {
        assert!(legacy_ready("byx on 127.0.0.1:47123", 47123));
        assert!(!legacy_ready("byx on 127.0.0.1:8601", 47123));
        assert!(!legacy_ready("byx on 0.0.0.0:47123", 47123));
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
        assert!(keep_in_log("byx on 127.0.0.1:47123"));
    }

    #[test]
    fn hex_is_two_digits_a_byte() {
        assert_eq!(hex(&[0, 15, 255]), "000fff");
    }
}
