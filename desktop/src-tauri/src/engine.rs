//! The engine sidecar (spec 4.1, 4.4): the bundled official node runs the Byx engine; the shell reads its ready line, restarts it after a crash
//! (at most 3 times a minute), and stops it on Quit by closing its stdin, then killing it (with its whole process tree on Windows) after a grace period.
//! The supervisor starts the engine through one seam (Spawn, Child): process.rs is the real process, tests.rs a fake one, so the restart budget, the
//! ready timeout, the quit line and the environment rules are unit tests. The pure rules are in rules.rs.
use crate::policy;
use std::ffi::OsString;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

#[cfg(windows)]
mod job;
mod process;
mod rules;
#[cfg(test)]
mod tests;

/// Longest wait for the ready line before the start counts as failed. Generous on purpose: the first start after a login or an update can rebuild
/// the TypeScript cache and wait on a cold disk (about a minute seen on a busy Windows VM), and a start killed too early only starts again slower.
const READY_TIMEOUT: Duration = Duration::from_secs(120);
/// The engine's console output file is rotated (one old copy kept) past this size.
const LOG_MAX: u64 = 5 * 1024 * 1024;

/// Where everything is: the bundled node and engine, and Byx Desktop's own data folder (spec 4.3).
/// The launch secret a demo window (start_demo) hands the console. The console takes only 32 to 512 visible ASCII characters (x-byx-launch); the fake server ignores it.
const DEMO_SECRET: &str = "demo-window-secret-not-a-real-engine-0000";

pub struct Layout {
    node: PathBuf,
    engine: PathBuf,
    root: PathBuf,
}

impl Layout {
    pub fn new(app: &AppHandle) -> tauri::Result<Layout> {
        // plain C:\... paths: node cannot resolve modules (--require) under a \\?\ verbatim path, which is what Windows hands back here
        let res = dunce::simplified(&app.path().resource_dir()?).to_path_buf();
        let node = res.join("node").join(if cfg!(windows) { "node.exe" } else { "node" });
        // %LOCALAPPDATA%\Byx Desktop, ~/Library/Application Support/Byx Desktop, ~/.local/share/byx-desktop (spec 4.3, renamed so it never meets a
        // Server's %LOCALAPPDATA%\byx: Windows names are case-blind); never a Server install's data folder
        #[cfg(windows)]
        let root = app.path().local_data_dir()?.join(policy::DATA_DIR_NAME);
        #[cfg(target_os = "macos")]
        let root = app.path().data_dir()?.join(policy::DATA_DIR_NAME);
        #[cfg(all(unix, not(target_os = "macos")))]
        let root = app.path().data_dir()?.join("byx-desktop");
        Ok(Layout { node, engine: res.join("engine"), root: dunce::simplified(&root).to_path_buf() })
    }

    /// Byx Desktop's own app-data folder (the engine's BYX_DATA is its "data" folder).
    pub fn root(&self) -> &Path {
        &self.root
    }

    pub fn log_file(&self) -> PathBuf {
        self.root.join("data").join("logs").join("engine-console.log")
    }
}

/// The node flags before server.js, written by scripts/assemble.js into engine/desktop-engine.json: the V8 size flags (prestrip.js SIZE_FLAGS) and the
/// pre-strip hook (ts-hook.js, which serves the .ts files from the stripped cache assemble.js built). A missing or unreadable file: rules::node_args' defaults.
fn node_args(engine: &Path) -> Vec<String> {
    let v: serde_json::Value = fs::read_to_string(engine.join("desktop-engine.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    rules::node_args(&v, |f| engine.join(f).is_file()).into_iter().map(|a| match a {
        rules::NodeArg::Flag(s) => s,
        rules::NodeArg::Hook(f) => engine.join(f).display().to_string(),
    }).collect()
}

/// Where the running engine listens and the secret it was started with: what the window's console and the shell's own connection need.
#[derive(Clone)]
pub struct Conn {
    pub port: u16,
    pub secret: String,
    /// Counts engine runs that got ready: a new value is a new engine (new port, new secret).
    pub run: u64,
}

/// What the supervisor tells the shell.
pub enum Event {
    /// The engine listens (its port is in the log); `first` is the first start since launch.
    Ready { first: bool },
    /// It stopped on its own and was started again (the reason is in the log).
    Restarted,
    /// It stopped once more than the restart budget allows; it stays down until Byx is started again.
    GaveUp { why: String },
}

/// What one engine run is started with (Engine::launch): the program, its folder and arguments, the inherited variables it must not get, and the ones set
/// for it. Plain data, so the rules are checked without starting anything.
#[derive(Clone)]
struct Launch {
    program: PathBuf,
    dir: PathBuf,
    args: Vec<String>,
    env_remove: Vec<OsString>,
    env: Vec<(OsString, OsString)>,
}

impl Launch {
    fn set(&mut self, k: impl Into<OsString>, v: impl Into<OsString>) {
        self.env.push((k.into(), v.into()));
    }
}

/// What launch() takes from the machine the shell runs on (process::host reads the real one): the names of the shell's own environment variables and
/// what the rules of one OS need. Passed in, so the rules are checked on any OS and a test never starts the person's login shell.
struct Host {
    names: Vec<OsString>,
    /// Some on macOS: the app's own environment and the login shell's PATH (rules::mac_env).
    #[cfg(any(test, target_os = "macos"))]
    mac: Option<MacHost>,
    /// Windows: this program without spaces in its path, to hand the chats as BROWSER; None when the person set a BROWSER, or off Windows.
    #[cfg(any(test, windows))]
    browser: Option<OsString>,
}

#[cfg(any(test, target_os = "macos"))]
struct MacHost {
    home: String,
    login_path: Option<String>,
    path: String,
    lang: Option<String>,
    lc_all: Option<String>,
    lc_ctype: Option<String>,
}

/// The process seam: how the supervisor starts an engine run. Behind a trait so the supervisor is tested without a process (process.rs: the real
/// one; tests.rs: a fake). Err is the reason the run could not start, in words for the log; `note` writes a line to the log on the way.
trait Spawn: Send + Sync {
    fn spawn(&self, launch: &Launch, note: &dyn Fn(&str)) -> Result<Started, String>;
}

/// One started engine run: the process, its three streams, and what must end with it (`tree`: the Windows job object, closed by dropping it).
struct Started {
    child: Arc<dyn Child>,
    stdin: Option<Box<dyn Write + Send>>,
    stdout: Option<Box<dyn Read + Send>>,
    stderr: Option<Box<dyn Read + Send>>,
    tree: Option<Box<dyn Send>>,
}

/// What the supervisor asks of a running engine process.
trait Child: Send + Sync {
    /// Whether it has not ended yet.
    fn running(&self) -> bool;
    fn kill(&self);
    /// Waits for it to end and says how, in words for the log ("exited (...)", "lost (...)").
    fn wait(&self) -> String;
}

#[derive(Default)]
struct State {
    child: Option<Arc<dyn Child>>,
    stdin: Option<Box<dyn Write + Send>>,
    quitting: bool,
    /// Set while the engine is up and has said it is ready.
    conn: Option<Conn>,
    runs: u64,
    /// The run's job object (Windows): closing it ends whatever the engine left behind.
    tree: Option<Box<dyn Send>>,
}

pub struct Engine {
    layout: Layout,
    spawner: Box<dyn Spawn>,
    host: Box<dyn Fn() -> Host + Send + Sync>,
    ready_timeout: Duration,
    state: Mutex<State>,
    /// Signalled when the connection changes (an engine got ready or stopped) and on Quit.
    changed: Condvar,
    log: Arc<Mutex<LogFile>>,
}

impl Engine {
    pub fn new(layout: Layout) -> std::io::Result<Engine> {
        Engine::with(layout, Box::new(process::Process), Box::new(process::host), READY_TIMEOUT)
    }

    /// An engine started through `spawner`, on the machine `host` describes (asked before every start), with `ready_timeout` as the longest wait for the ready line.
    fn with(layout: Layout, spawner: Box<dyn Spawn>, host: Box<dyn Fn() -> Host + Send + Sync>, ready_timeout: Duration) -> std::io::Result<Engine> {
        // main.rs ends the start with this error, so each step says what it tried and where (policy::fs_context)
        let at = |action: &str, path: &Path, e: std::io::Error| std::io::Error::new(e.kind(), policy::fs_context(action, path, e));
        let logs = layout.root.join("data").join("logs");
        fs::create_dir_all(&logs).map_err(|e| at("could not create the data folder", &logs, e))?;
        let log_file = layout.log_file();
        let log = LogFile::open(log_file.clone()).map_err(|e| at("could not open the log file", &log_file, e))?;
        Ok(Engine { layout, spawner, host, ready_timeout, state: Mutex::new(State::default()), changed: Condvar::new(), log: Arc::new(Mutex::new(log)) })
    }

    /// The running engine's port and secret, when it is up.
    pub fn connection(&self) -> Option<Conn> {
        self.state.lock().unwrap().conn.clone()
    }

    /// Waits until an engine run newer than `after` is ready (Some), or Quit (None). `after` 0 takes any.
    pub fn wait_connection(&self, after: u64) -> Option<Conn> {
        let mut s = self.state.lock().unwrap();
        loop {
            if s.quitting { return None; }
            if let Some(c) = s.conn.as_ref().filter(|c| c.run > after) { return Some(c.clone()); }
            s = self.changed.wait(s).unwrap();
        }
    }

    /// Writes one line from the shell into the engine console log.
    pub fn note_line(&self, s: &str) {
        self.note(s);
    }

    pub fn log_path(&self) -> PathBuf {
        self.layout.log_file()
    }

    /// Starts the supervisor thread: run the engine, and start it again when it stops, until Quit or the restart budget is spent.
    pub fn start(self: &Arc<Self>, on_event: impl Fn(Event) + Send + 'static) {
        let me = Arc::clone(self);
        std::thread::Builder::new()
            .name("engine-supervisor".into())
            .spawn(move || {
                let mut budget = rules::RestartBudget::new(3, Duration::from_secs(60));
                // a start that never gets ready takes READY_TIMEOUT, so the per-minute budget alone would never run out: 3 in a row also give up
                let mut failed_starts = 0;
                let mut first = true;
                loop {
                    let (why, was_ready) = me.run_once(first, &on_event);
                    if me.quitting() { return; }
                    me.note(&format!("engine stopped: {why}"));
                    if was_ready { first = false; failed_starts = 0; } else { failed_starts += 1; }
                    if failed_starts >= 3 || !budget.try_restart(Instant::now()) {
                        me.note("engine stopped 3 times within a minute, or failed to start 3 times in a row: not restarted");
                        on_event(Event::GaveUp { why });
                        return;
                    }
                    on_event(Event::Restarted);
                }
            })
            .expect("byx desktop: could not start the engine supervisor");
    }

    /// Debug builds only (BYX_DESKTOP_DEMO_PORT, policy::demo_port): no engine is started. The window is handed `port` on 127.0.0.1 (a fake server: the README pictures) and the
    /// secret "demo", as if an engine there had just got ready. Not compiled into a release build.
    #[cfg(debug_assertions)]
    pub fn start_demo(self: &Arc<Self>, port: u16, on_event: impl Fn(Event)) {
        {
            let mut s = self.state.lock().unwrap();
            s.runs += 1;
            let run = s.runs;
            s.conn = Some(Conn { port, secret: DEMO_SECRET.into(), run });
        }
        self.changed.notify_all();
        self.note(&format!("demo: the window talks to 127.0.0.1:{port}, no engine started"));
        on_event(Event::Ready { first: true });
    }

    /// Whether an engine process runs now (it may not be ready yet, as during a restart).
    pub fn is_running(&self) -> bool {
        self.state.lock().unwrap().child.is_some()
    }

    /// Quit (only the shell's confirmed Quit, main.rs quit()): the line "quit", so the engine stops its chats too, tmux ones included (server.js), then
    /// as stop(). Safe to call twice; a call after stop() or quit() sends nothing.
    pub fn quit(&self, grace: Duration) {
        self.end(grace, true);
    }

    /// Stops the engine for good without the quit line: stdin is closed (a bare EOF, the engine's signal to stop; tmux chats live on, as when the shell
    /// dies), then after `grace` it is killed. Every app exit that did not come through Quit (RunEvent::Exit) uses this. Safe to call twice.
    pub fn stop(&self, grace: Duration) {
        self.end(grace, false);
    }

    /// Stops the engine for an in-app update: ONLY closes stdin (then kills after `grace`), and never sends the "quit" line, so chats running in
    /// tmux keep running and the new engine re-attaches them after the restart (owner decision Q9). On Windows (no tmux) the chats still end with
    /// the engine's job. engine/tests.rs checks that this path never writes "quit".
    pub fn stop_for_update(&self, grace: Duration) {
        self.shut(grace);
    }

    /// Quit's and stop's way down: the quit line first when it is Quit (the only place it is written), then the common stop.
    fn end(&self, grace: Duration, quit_line: bool) {
        if let Some(mut s) = self.take_stdin() {
            if quit_line { let _ = s.write_all(rules::QUIT_LINE).and_then(|_| s.flush()); }
        }      // dropped here: EOF
        self.wait_or_kill(grace);
    }

    /// The common stop: mark quitting, close stdin, wait up to `grace`, then kill. Writes nothing to the engine.
    fn shut(&self, grace: Duration) {
        drop(self.take_stdin());      // EOF
        self.wait_or_kill(grace);
    }

    /// Marks the engine as stopping for good and takes its stdin (closed when the caller drops it). Writes nothing.
    fn take_stdin(&self) -> Option<Box<dyn Write + Send>> {
        let mut s = self.state.lock().unwrap();
        s.quitting = true;
        s.conn = None;
        self.changed.notify_all();
        s.stdin.take()
    }

    /// After stdin is closed: waits up to `grace` for the engine to stop, then kills it, then closes the job (Windows). Writes nothing.
    fn wait_or_kill(&self, grace: Duration) {
        let child = self.state.lock().unwrap().child.clone();
        if let Some(c) = child {
            let deadline = Instant::now() + grace;
            while Instant::now() < deadline && c.running() { std::thread::sleep(Duration::from_millis(50)); }
            if c.running() {
                c.kill();
                self.note("engine did not stop on stdin EOF in time: killed");
            }
            c.wait();
        }
        drop(self.state.lock().unwrap().tree.take());      // closing the job ends whatever the engine left behind (PTYs, conhost)
    }

    fn quitting(&self) -> bool {
        self.state.lock().unwrap().quitting
    }

    fn note(&self, s: &str) {
        self.log.lock().unwrap().line(&format!("[shell] {s}"));
    }

    /// One engine run, from spawn to exit. Returns why it ended, and whether it got ready on the way.
    fn run_once(&self, first: bool, on_event: &impl Fn(Event)) -> (String, bool) {
        let fail = |why: String| (why, false);
        if self.quitting() { return fail("quitting".into()); }
        let t0 = Instant::now();
        let mut secret = [0u8; 32];
        if let Err(e) = getrandom::getrandom(&mut secret) { return fail(format!("no randomness for the launch secret ({e})")); }
        let secret = policy::hex(&secret);
        let Started { child, stdin, stdout, stderr, tree } = match self.spawner.spawn(&self.launch(&secret, &(self.host)()), &|s| self.note(s)) {
            Ok(s) => s,
            Err(why) => return fail(why),
        };
        {
            let mut s = self.state.lock().unwrap();
            if s.quitting {
                drop(s);
                child.kill();
                child.wait();
                return fail("quitting".into());
            }
            s.child = Some(Arc::clone(&child));
            s.stdin = stdin;
            s.tree = tree;
        }
        let (tx, rx) = mpsc::channel::<u16>();
        let pumped = stdout.map(|o| self.pump(o, Some(tx))).transpose().and_then(|_| stderr.map(|e| self.pump(e, None)).transpose());
        let mut was_ready = false;
        let ended = if let Err(e) = pumped {
            child.kill();      // an undrained pipe would block the engine sooner or later
            Some(format!("could not read the engine's output ({e})"))
        } else {
            match rx.recv_timeout(self.ready_timeout) {
                Ok(port) => {
                    self.note(&format!("engine ready on 127.0.0.1:{port} after {} ms", t0.elapsed().as_millis()));
                    {
                        let mut s = self.state.lock().unwrap();
                        s.runs += 1;
                        s.conn = Some(Conn { port, secret: secret.clone(), run: s.runs });
                        self.changed.notify_all();
                    }
                    on_event(Event::Ready { first });
                    was_ready = true;
                    None
                }
                Err(mpsc::RecvTimeoutError::Timeout) => { child.kill(); Some(format!("no ready line within {} s", self.ready_timeout.as_secs())) }
                Err(mpsc::RecvTimeoutError::Disconnected) => None,
            }
        };
        let how = child.wait();
        let mut s = self.state.lock().unwrap();
        s.child = None;
        s.stdin = None;
        s.conn = None;
        s.tree = None;
        self.changed.notify_all();
        (ended.unwrap_or(how), was_ready)
    }

    /// What the engine is started with: full path to the bundled node, a clean environment and the startup contract (spec 4.2, 4.4): the desktop
    /// profile, its own data folder, the per-launch secret and PORT=0. HOME and USERPROFILE are the person's own: the CLIs' logins, the library and
    /// memory live there (the desktop profile keeps Byx's own state in BYX_DATA and never reads a Server's 2FA files from HOME).
    fn launch(&self, secret: &str, host: &Host) -> Launch {
        let l = &self.layout;
        let mut args = node_args(&l.engine);
        args.push("server.js".into());
        let mut launch = Launch { program: l.node.clone(), dir: l.engine.clone(), args, env_remove: Vec::new(), env: Vec::new() };
        // No inherited node flags or Byx settings: a Server's BYX_* on the same account must not reach Desktop's engine.
        // CLAUDE_CONFIG_DIR, COPILOT_HOME and CODEX_HOME are kept on purpose: each names the folder of the login the CLI itself would use when the
        // person runs it, so removing them would quietly move someone who set one to a different login (docs/accounts.md). The engine never opens the
        // credential files in those folders.
        for k in &host.names {
            let u = k.to_string_lossy().to_ascii_uppercase();
            if u == "PORT" || u.starts_with("BYX_") || (u.starts_with("NODE_") && u != "NODE_EXTRA_CA_CERTS") { launch.env_remove.push(k.clone()); }
        }
        launch.set("BYX_PROFILE", "desktop");
        launch.set("BYX_DATA", l.root.join("data"));
        launch.set("BYX_LAUNCH_SECRET", secret);
        launch.set("PORT", "0");
        // macOS: an app started from Finder, the Dock or `open` gets launchd's bare PATH and no locale (rules::mac_env). The login shell's PATH comes
        // first (nvm, a custom npm prefix: read once per app start), then what launchd or the terminal gave the app.
        #[cfg(any(test, target_os = "macos"))]
        {
            if let Some(m) = &host.mac {
                let node_dir = l.node.parent().map(|d| d.display().to_string()).unwrap_or_default();
                for (k, v) in rules::mac_env(&m.home, m.login_path.as_deref(), &m.path, &node_dir, m.lang.as_deref(), m.lc_all.as_deref(), m.lc_ctype.as_deref()) { launch.set(k, v); }
            }
        }
        // Windows (host.browser is this program there, unless the person set a BROWSER of their own):
        // A page a chat's CLI opens (a sign-in) goes through this program, which hands it to the running shell to open (main.rs,
        // policy::start_kind), so the browser is not started inside the job and does not end with it. The chats inherit it (child-env.js keeps
        // BROWSER and the marker). CHAT_MARKER tells this program that a one-argument start comes from a chat, so a plain launch with one
        // argument is never taken as a browser open. A BROWSER the person set is theirs and stays (its browser is then in the job, as before).
        // Only CLIs that honour BROWSER benefit: Claude Code and gh do. Codex ignores BROWSER and opens pages with ShellExecute in its own
        // process, so a page Codex opens is still in the job and closes with Byx. How Copilot CLI opens pages is not known.
        #[cfg(any(test, windows))]
        {
            if let Some(b) = &host.browser {
                launch.set("BROWSER", b.clone());
                launch.set(policy::CHAT_MARKER, "1");
            }
        }
        launch
    }

    /// Copies one output stream of the engine into the log file, line by line; on stdout it also looks for the ready line.
    fn pump(&self, stream: impl Read + Send + 'static, ready: Option<mpsc::Sender<u16>>) -> std::io::Result<()> {
        let log = Arc::clone(&self.log);
        std::thread::Builder::new().name("engine-output".into()).spawn(move || {
            let mut ready = ready;
            let mut r = BufReader::new(stream);
            let mut buf = Vec::new();
            loop {
                buf.clear();
                match r.read_until(b'\n', &mut buf) { Ok(0) | Err(_) => return, Ok(_) => {} }
                let line = String::from_utf8_lossy(&buf);
                let line = line.trim_end();
                if let Some(tx) = &ready {
                    if let Some(p) = rules::ready_port(line) { let _ = tx.send(p); ready = None; }
                }
                if rules::keep_in_log(line) { log.lock().unwrap().line(line); }
            }
        })?;
        Ok(())
    }
}

/// The engine's console output, in the person's app-data folder (owner-only mode on Linux and macOS); one old copy kept.
struct LogFile {
    path: PathBuf,
    file: Option<File>,
    size: u64,
}

impl LogFile {
    fn open(path: PathBuf) -> std::io::Result<LogFile> {
        let mut l = LogFile { path, file: None, size: 0 };
        l.reopen(fs::metadata(&l.path).map(|m| m.len()).unwrap_or(0) > LOG_MAX)?;
        Ok(l)
    }

    fn reopen(&mut self, rotate: bool) -> std::io::Result<()> {
        self.file = None;
        // a rename that fails (the old copy open in a viewer on Windows) empties the file instead, so it cannot grow or reopen every line
        let truncate = rotate && fs::rename(&self.path, self.path.with_extension("log.1")).is_err();
        let mut o = OpenOptions::new();
        o.create(true);
        if truncate { o.write(true).truncate(true); } else { o.append(true); }
        #[cfg(unix)]
        std::os::unix::fs::OpenOptionsExt::mode(&mut o, 0o600);
        let f = o.open(&self.path)?;
        self.size = f.metadata().map(|m| m.len()).unwrap_or(0);
        self.file = Some(f);
        Ok(())
    }

    fn line(&mut self, s: &str) {
        if self.size > LOG_MAX { let _ = self.reopen(true); }
        if let Some(f) = self.file.as_mut() {
            if writeln!(f, "{s}").is_ok() { self.size += s.len() as u64 + 1; }
        }
    }
}

#[cfg(test)]
mod demo_secret_tests {
    #[test]
    fn demo_secret_passes_the_console_launch_check() {
        let s = super::DEMO_SECRET;
        assert!((32..=512).contains(&s.len()));
        assert!(s.bytes().all(|b| (0x21..=0x7e).contains(&b)));
    }
}
