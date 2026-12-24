//! The supervisor through its process seam, with a fake engine process: what the window is handed when the engine is ready, the restart budget, the
//! ready timeout, Quit against the other stops, and the environment the engine is started with.
use super::*;
use std::sync::atomic::{AtomicBool, Ordering};

/// A fake engine process: the test says what it prints and when it ends, and reads back what the supervisor did to it.
struct FakeChild {
    ended: Mutex<Option<String>>,
    ended_cv: Condvar,
    /// Its stdout, open until it ends.
    out: Mutex<Option<mpsc::Sender<Vec<u8>>>>,
    /// Whether it ends when its stdin is closed, as the real engine does.
    heeds_eof: bool,
    killed: AtomicBool,
    stdin: Mutex<Vec<u8>>,
    stdin_closed: AtomicBool,
    tree_closed: AtomicBool,
}

impl FakeChild {
    fn say(&self, line: &str) {
        if let Some(tx) = self.out.lock().unwrap().as_ref() { let _ = tx.send(format!("{line}\n").into_bytes()); }
    }

    fn exit(&self, how: &str) {
        *self.out.lock().unwrap() = None;
        let mut e = self.ended.lock().unwrap();
        if e.is_none() { *e = Some(how.to_string()); }
        self.ended_cv.notify_all();
    }

    fn written(&self) -> String {
        String::from_utf8_lossy(&self.stdin.lock().unwrap()).into_owned()
    }
}

impl Child for FakeChild {
    fn running(&self) -> bool {
        self.ended.lock().unwrap().is_none()
    }

    fn kill(&self) {
        if self.running() { self.killed.store(true, Ordering::SeqCst); }
        self.exit("exited (killed)");
    }

    fn wait(&self) -> String {
        let mut e = self.ended.lock().unwrap();
        loop {
            if let Some(how) = e.as_ref() { return how.clone(); }
            e = self.ended_cv.wait(e).unwrap();
        }
    }
}

/// The fake's stdout as the supervisor reads it: what the test said, then the end when the process ends.
struct Pipe {
    rx: mpsc::Receiver<Vec<u8>>,
    buf: Vec<u8>,
}

impl Read for Pipe {
    fn read(&mut self, out: &mut [u8]) -> std::io::Result<usize> {
        if self.buf.is_empty() {
            match self.rx.recv() { Ok(b) => self.buf = b, Err(_) => return Ok(0) }
        }
        let n = out.len().min(self.buf.len());
        out[..n].copy_from_slice(&self.buf[..n]);
        self.buf.drain(..n);
        Ok(n)
    }
}

struct Stdin(Arc<FakeChild>);

impl Write for Stdin {
    fn write(&mut self, buf: &[u8]) -> std::io::Result<usize> {
        self.0.stdin.lock().unwrap().extend_from_slice(buf);
        Ok(buf.len())
    }

    fn flush(&mut self) -> std::io::Result<()> {
        Ok(())
    }
}

impl Drop for Stdin {
    fn drop(&mut self) {
        self.0.stdin_closed.store(true, Ordering::SeqCst);
        if self.0.heeds_eof { self.0.exit("exited (exit status: 0)"); }
    }
}

/// Stands in for the Windows job object: dropped when the run's process tree is to end.
struct Tree(Arc<FakeChild>);

impl Drop for Tree {
    fn drop(&mut self) {
        self.0.tree_closed.store(true, Ordering::SeqCst);
    }
}

/// What each start does, by its number from 0: Err is a start that fails, Ok may make the new process print lines and end.
type Plan = Box<dyn Fn(usize, &FakeChild) -> Result<(), String> + Send + Sync>;

/// The fake side of the seam: it records every launch and hands out FakeChild processes.
struct Fake {
    plan: Plan,
    heeds_eof: bool,
    launches: Mutex<Vec<Launch>>,
    children: Mutex<Vec<Arc<FakeChild>>>,
}

impl Spawn for Arc<Fake> {
    fn spawn(&self, launch: &Launch, _note: &dyn Fn(&str)) -> Result<Started, String> {
        let n = {
            let mut l = self.launches.lock().unwrap();
            l.push(launch.clone());
            l.len() - 1
        };
        let (tx, rx) = mpsc::channel();
        let child = Arc::new(FakeChild {
            ended: Mutex::new(None),
            ended_cv: Condvar::new(),
            out: Mutex::new(Some(tx)),
            heeds_eof: self.heeds_eof,
            killed: AtomicBool::new(false),
            stdin: Mutex::new(Vec::new()),
            stdin_closed: AtomicBool::new(false),
            tree_closed: AtomicBool::new(false),
        });
        (self.plan)(n, &child)?;
        self.children.lock().unwrap().push(Arc::clone(&child));
        Ok(Started {
            child: Arc::clone(&child) as Arc<dyn Child>,
            stdin: Some(Box::new(Stdin(Arc::clone(&child)))),
            stdout: Some(Box::new(Pipe { rx, buf: Vec::new() })),
            stderr: None,
            tree: Some(Box::new(Tree(child))),
        })
    }
}

/// An engine over a fake process, in a data folder of its own.
struct Rig {
    eng: Arc<Engine>,
    fake: Arc<Fake>,
    root: PathBuf,
}

impl Rig {
    fn new(name: &str, heeds_eof: bool, ready_timeout: Duration, plan: impl Fn(usize, &FakeChild) -> Result<(), String> + Send + Sync + 'static) -> Rig {
        let root = std::env::temp_dir().join(format!("byx-desktop-engine-test-{}-{name}", std::process::id()));
        let _ = fs::remove_dir_all(&root);
        let fake = Arc::new(Fake { plan: Box::new(plan), heeds_eof, launches: Mutex::new(Vec::new()), children: Mutex::new(Vec::new()) });
        let layout = Layout { node: root.join("node").join("node"), engine: root.join("engine"), root: root.clone() };
        let eng = Arc::new(Engine::with(layout, Box::new(Arc::clone(&fake)), Box::new(bare), ready_timeout).unwrap());
        Rig { eng, fake, root }
    }

    /// Starts the supervisor; its events arrive as short words.
    fn start(&self) -> mpsc::Receiver<String> {
        let (tx, rx) = mpsc::channel();
        self.eng.start(move |ev| {
            let _ = tx.send(match ev {
                Event::Ready { first: true } => "ready first".to_string(),
                Event::Ready { first: false } => "ready again".to_string(),
                Event::Restarted => "restarted".to_string(),
                Event::GaveUp { why } => format!("gave up: {why}"),
            });
        });
        rx
    }

    fn child(&self, n: usize) -> Arc<FakeChild> {
        Arc::clone(&self.fake.children.lock().unwrap()[n])
    }

    fn launches(&self) -> usize {
        self.fake.launches.lock().unwrap().len()
    }

    fn launch_var(&self, n: usize, name: &str) -> Option<String> {
        var(&self.fake.launches.lock().unwrap()[n], name)
    }

    fn log(&self) -> String {
        fs::read_to_string(self.eng.log_path()).unwrap_or_default()
    }
}

impl Drop for Rig {
    fn drop(&mut self) {
        self.eng.stop(Duration::ZERO);
        let _ = fs::remove_dir_all(&self.root);
    }
}

fn var(l: &Launch, name: &str) -> Option<String> {
    l.env.iter().rev().find(|(k, _)| k.to_string_lossy() == name).map(|(_, v)| v.to_string_lossy().into_owned())
}

fn next(events: &mpsc::Receiver<String>) -> String {
    events.recv_timeout(Duration::from_secs(20)).expect("an event from the supervisor")
}

/// Waits (up to 10 s) for something another thread does.
fn until(what: &str, done: impl Fn() -> bool) {
    let t0 = Instant::now();
    while !done() {
        assert!(t0.elapsed() < Duration::from_secs(10), "waited 10 s for: {what}");
        std::thread::sleep(Duration::from_millis(10));
    }
}

const LONG: Duration = Duration::from_secs(60);

#[test]
fn a_ready_line_hands_over_the_port_and_the_launch_secret() {
    let rig = Rig::new("ready", true, LONG, |_, c| {
        c.say("byx starting");
        c.say("SETUP REQUIRED: open http://127.0.0.1:1/setup?key=secret");
        c.say("BYX_READY 51234");
        Ok(())
    });
    assert!(rig.eng.connection().is_none());
    let events = rig.start();
    assert_eq!(next(&events), "ready first");
    let c = rig.eng.connection().expect("a connection once ready");
    assert_eq!((c.port, c.run), (51234, 1));
    assert_eq!(c.secret.len(), 64, "32 random bytes as hex");
    assert!(c.secret.bytes().all(|b| b.is_ascii_hexdigit()));
    assert_eq!(rig.launch_var(0, "BYX_LAUNCH_SECRET").as_deref(), Some(c.secret.as_str()), "the engine was started with the secret the window gets");
    assert_eq!(rig.launch_var(0, "PORT").as_deref(), Some("0"));
    assert!(rig.eng.is_running());
    assert_eq!(rig.eng.wait_connection(0).map(|c| c.run), Some(1));
    until("the ready note in the log", || rig.log().contains("[shell] engine ready on 127.0.0.1:51234"));
    let log = rig.log();
    assert!(log.contains("byx starting"), "the engine's output is kept: {log}");
    assert!(!log.contains("SETUP REQUIRED") && !log.contains("key=secret"), "a setup address never reaches the log: {log}");
}

#[test]
fn an_engine_that_stops_is_started_again_three_times_a_minute_then_no_more() {
    let rig = Rig::new("budget", true, LONG, |n, c| {
        c.say(&format!("BYX_READY {}", 5000 + n));
        c.exit("exited (exit status: 1)");
        Ok(())
    });
    let events = rig.start();
    let got: Vec<String> = (0..8).map(|_| next(&events)).collect();
    assert_eq!(got, ["ready first", "restarted", "ready again", "restarted", "ready again", "restarted", "ready again", "gave up: exited (exit status: 1)"]);
    assert_eq!(rig.launches(), 4, "the first start and three restarts");
    assert!(events.recv_timeout(Duration::from_secs(10)).is_err(), "nothing after giving up");
    assert!(!rig.eng.is_running());
    assert!(rig.eng.connection().is_none(), "no connection to an engine that is down");
    let mut secrets: Vec<String> = (0..4).map(|n| rig.launch_var(n, "BYX_LAUNCH_SECRET").unwrap()).collect();
    secrets.sort();
    secrets.dedup();
    assert_eq!(secrets.len(), 4, "a new secret for every run");
    assert!(rig.log().contains("not restarted"));
}

#[test]
fn three_starts_in_a_row_that_never_get_ready_give_up() {
    let rig = Rig::new("never-ready", true, LONG, |_, c| {
        c.say("Error: cannot find module");
        c.exit("exited (exit status: 9)");
        Ok(())
    });
    let events = rig.start();
    let got: Vec<String> = (0..3).map(|_| next(&events)).collect();
    assert_eq!(got, ["restarted", "restarted", "gave up: exited (exit status: 9)"]);
    assert_eq!(rig.launches(), 3);
    assert!(rig.eng.connection().is_none());
}

#[test]
fn a_start_with_no_ready_line_in_time_is_killed_and_counts_as_failed() {
    let rig = Rig::new("timeout", true, Duration::from_millis(50), |_, c| {
        c.say("still loading");
        Ok(())
    });
    let events = rig.start();
    let got: Vec<String> = (0..3).map(|_| next(&events)).collect();
    assert_eq!(got, ["restarted", "restarted", "gave up: no ready line within 0 s"]);
    assert_eq!(rig.launches(), 3);
    for n in 0..3 {
        let c = rig.child(n);
        assert!(c.killed.load(Ordering::SeqCst), "run {n} was killed");
        assert!(c.tree_closed.load(Ordering::SeqCst), "run {n}: its process tree was ended");
    }
    assert!(!rig.eng.is_running());
}

#[test]
fn a_node_that_cannot_be_started_gives_up_after_three_tries() {
    let rig = Rig::new("no-node", true, LONG, |_, _| Err("could not start node (not found)".to_string()));
    let events = rig.start();
    let got: Vec<String> = (0..3).map(|_| next(&events)).collect();
    assert_eq!(got, ["restarted", "restarted", "gave up: could not start node (not found)"]);
    assert_eq!(rig.launches(), 3);
    assert!(!rig.eng.is_running());
    assert!(rig.log().contains("[shell] engine stopped: could not start node (not found)"));
}

#[test]
fn only_quit_writes_the_quit_line_and_the_engine_is_not_started_again() {
    let rig = Rig::new("quit", true, LONG, |_, c| {
        c.say("BYX_READY 5000");
        Ok(())
    });
    let events = rig.start();
    assert_eq!(next(&events), "ready first");
    rig.eng.quit(Duration::from_secs(10));
    let c = rig.child(0);
    assert_eq!(c.written(), "quit\n", "the quit line, then EOF");
    assert_eq!(c.stdin.lock().unwrap().as_slice(), rules::QUIT_LINE);
    assert!(c.stdin_closed.load(Ordering::SeqCst));
    assert!(!c.killed.load(Ordering::SeqCst), "it stopped by itself within the grace");
    assert!(c.tree_closed.load(Ordering::SeqCst), "the process tree is ended");
    assert!(rig.eng.connection().is_none());
    assert!(rig.eng.wait_connection(0).is_none(), "a waiter is told it is Quit");
    assert!(events.recv_timeout(Duration::from_secs(10)).is_err(), "no restart and no give-up after Quit");
    assert_eq!(rig.launches(), 1);
    assert!(!rig.eng.is_running());
    // a second Quit, or a stop after it (the app's exit), sends nothing more
    rig.eng.quit(Duration::ZERO);
    rig.eng.stop(Duration::ZERO);
    assert_eq!(c.written(), "quit\n");
}

#[test]
fn stop_and_the_update_stop_close_stdin_and_write_nothing() {
    for (name, update) in [("stop", false), ("stop-for-update", true)] {
        let rig = Rig::new(name, true, LONG, |_, c| {
            c.say("BYX_READY 5000");
            Ok(())
        });
        let events = rig.start();
        assert_eq!(next(&events), "ready first");
        if update { rig.eng.stop_for_update(Duration::from_secs(10)); } else { rig.eng.stop(Duration::from_secs(10)); }
        let c = rig.child(0);
        assert_eq!(c.written(), "", "{name}: a bare EOF, never the quit line (tmux chats live on)");
        assert!(c.stdin_closed.load(Ordering::SeqCst), "{name}");
        assert!(!c.killed.load(Ordering::SeqCst), "{name}");
        assert!(c.tree_closed.load(Ordering::SeqCst), "{name}");
        assert!(rig.eng.wait_connection(0).is_none(), "{name}");
        assert!(events.recv_timeout(Duration::from_secs(10)).is_err(), "{name}: not started again");
        assert_eq!(rig.launches(), 1, "{name}");
        // Quit after it has nothing to write to
        rig.eng.quit(Duration::ZERO);
        assert_eq!(c.written(), "", "{name}");
    }
}

#[test]
fn an_engine_that_does_not_stop_on_eof_is_killed_after_the_grace() {
    let rig = Rig::new("kill", false, LONG, |_, c| {
        c.say("BYX_READY 5000");
        Ok(())
    });
    let events = rig.start();
    assert_eq!(next(&events), "ready first");
    rig.eng.stop(Duration::from_millis(120));
    let c = rig.child(0);
    assert!(c.stdin_closed.load(Ordering::SeqCst));
    assert!(c.killed.load(Ordering::SeqCst));
    assert!(c.tree_closed.load(Ordering::SeqCst));
    assert!(rig.log().contains("[shell] engine did not stop on stdin EOF in time: killed"));
    assert!(events.recv_timeout(Duration::from_secs(10)).is_err(), "not started again");
    assert_eq!(rig.launches(), 1);
}

#[test]
fn nothing_is_started_after_quit() {
    let rig = Rig::new("quit-first", true, LONG, |_, _| Ok(()));
    rig.eng.quit(Duration::ZERO);
    let events = rig.start();
    assert!(events.recv_timeout(Duration::from_secs(10)).is_err());
    assert_eq!(rig.launches(), 0);
}

/// A machine with nothing of its own: no inherited variable, not macOS, no BROWSER to hand on.
fn bare() -> Host {
    Host { names: Vec::new(), mac: None, browser: None }
}

fn set_names(l: &Launch) -> Vec<String> {
    l.env.iter().map(|(k, _)| k.to_string_lossy().into_owned()).collect()
}

#[test]
fn the_engine_gets_a_clean_environment_and_the_startup_contract() {
    let rig = Rig::new("env", true, LONG, |_, _| Ok(()));
    let inherited = ["PATH", "HOME", "USERPROFILE", "PORT", "port", "BYX_DATA", "BYX_PROFILE", "byx_Secret", "NODE_OPTIONS", "NODE_PATH", "node_env", "NODE_EXTRA_CA_CERTS", "CLAUDE_CONFIG_DIR", "COPILOT_HOME", "CODEX_HOME", "BYXDESKTOP_CHAT_BROWSER", "BROWSER"];
    let l = rig.eng.launch("s3cret", &Host { names: inherited.iter().map(|k| OsString::from(*k)).collect(), ..bare() });
    // a Server's settings and node flags on the same account do not reach Desktop's engine; the CLIs' own login folders and the CA file do
    let removed: Vec<String> = l.env_remove.iter().map(|k| k.to_string_lossy().into_owned()).collect();
    assert_eq!(removed, ["PORT", "port", "BYX_DATA", "BYX_PROFILE", "byx_Secret", "NODE_OPTIONS", "NODE_PATH", "node_env"]);
    assert_eq!(var(&l, "BYX_PROFILE").as_deref(), Some("desktop"));
    assert_eq!(var(&l, "PORT").as_deref(), Some("0"), "never a fixed port");
    assert_eq!(var(&l, "BYX_LAUNCH_SECRET").as_deref(), Some("s3cret"));
    assert_eq!(var(&l, "BYX_DATA"), Some(rig.root.join("data").to_string_lossy().into_owned()));
    // on every OS: HOME, USERPROFILE and the CLIs' login folders stay the person's own, no placeholder, no private home
    assert_eq!(set_names(&l), ["BYX_PROFILE", "BYX_DATA", "BYX_LAUNCH_SECRET", "PORT"], "nothing else is set");
    assert_eq!(l.program, rig.root.join("node").join("node"), "the bundled node by its full path");
    assert_eq!(l.dir, rig.root.join("engine"));
    // no desktop-engine.json and no hook file: the size flags alone
    assert_eq!(l.args, [rules::SIZE_FLAGS[0], rules::SIZE_FLAGS[1], "server.js"]);
    // with the hook there, it is required by its full path, before server.js
    let engine = rig.root.join("engine");
    fs::create_dir_all(&engine).unwrap();
    fs::write(engine.join(rules::HOOK), "").unwrap();
    let l = rig.eng.launch("s3cret", &bare());
    assert_eq!(l.args, [rules::SIZE_FLAGS[0].to_string(), rules::SIZE_FLAGS[1].to_string(), "--require".to_string(), engine.join(rules::HOOK).display().to_string(), "server.js".to_string()]);
    assert!(l.env_remove.is_empty());
}

#[test]
fn on_macos_the_engine_gets_the_login_shells_path_and_a_locale() {
    let rig = Rig::new("mac-env", true, LONG, |_, _| Ok(()));
    let node_dir = rig.root.join("node").display().to_string();
    let mac = |login_path: Option<&str>, lang: Option<&str>| Host {
        mac: Some(MacHost { home: "/Users/you".into(), login_path: login_path.map(str::to_string), path: "/usr/bin:/bin".into(), lang: lang.map(str::to_string), lc_all: None, lc_ctype: None }),
        ..bare()
    };
    // started from the Dock: the login shell's PATH first (nvm), then launchd's, the fixed folders, the bundled node last; and a UTF-8 locale
    let l = rig.eng.launch("s", &mac(Some("/Users/you/.nvm/bin"), None));
    assert_eq!(set_names(&l), ["BYX_PROFILE", "BYX_DATA", "BYX_LAUNCH_SECRET", "PORT", "PATH", "LANG"], "nothing else is set");
    let path = var(&l, "PATH").unwrap();
    assert_eq!(path, rules::mac_path("/Users/you", "/Users/you/.nvm/bin:/usr/bin:/bin", &node_dir));
    assert!(path.starts_with("/Users/you/.nvm/bin:") && path.ends_with(&format!(":{node_dir}")), "{path}");
    assert_eq!(var(&l, "LANG").as_deref(), Some("en_US.UTF-8"));
    // no login shell PATH could be read, and the person named a locale: the inherited PATH alone, no LANG
    let l = rig.eng.launch("s", &mac(None, Some("de_DE.UTF-8")));
    assert_eq!(set_names(&l), ["BYX_PROFILE", "BYX_DATA", "BYX_LAUNCH_SECRET", "PORT", "PATH"]);
    assert_eq!(var(&l, "PATH").unwrap(), rules::mac_path("/Users/you", "/usr/bin:/bin", &node_dir));
}

#[test]
fn on_windows_the_engine_hands_its_chats_this_program_as_browser_with_the_marker() {
    let rig = Rig::new("browser", true, LONG, |_, _| Ok(()));
    let l = rig.eng.launch("s", &Host { browser: Some(OsString::from(r"C:\PROGRA~1\BYXDES~1\byx.exe")), ..bare() });
    assert_eq!(set_names(&l), ["BYX_PROFILE", "BYX_DATA", "BYX_LAUNCH_SECRET", "PORT", "BROWSER", policy::CHAT_MARKER], "nothing else is set");
    assert_eq!(var(&l, "BROWSER").as_deref(), Some(r"C:\PROGRA~1\BYXDES~1\byx.exe"));
    assert_eq!(var(&l, policy::CHAT_MARKER).as_deref(), Some("1"), "the marker goes with BROWSER, and its value is 1");
    // a BROWSER the person set (process::host then hands none on): neither is set
    let l = rig.eng.launch("s", &bare());
    assert_eq!((var(&l, "BROWSER"), var(&l, policy::CHAT_MARKER)), (None, None));
}
