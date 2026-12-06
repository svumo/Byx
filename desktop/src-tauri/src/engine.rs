//! The engine sidecar (spec 4.1, 4.4): the bundled official node runs the Byx engine; the shell reads its ready line, restarts it after a crash
//! (at most 3 times a minute), and stops it on Quit by closing its stdin, then killing it (with its whole process tree on Windows) after a grace period.
use crate::policy::{self, RestartBudget};
use shared_child::SharedChild;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::{mpsc, Arc, Condvar, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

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
/// pre-strip hook (ts-hook.js, which serves the .ts files from the stripped cache assemble.js built). A missing or unreadable file: policy::node_args' defaults.
fn node_args(engine: &Path) -> Vec<String> {
    let v: serde_json::Value = fs::read_to_string(engine.join("desktop-engine.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    policy::node_args(&v, |f| engine.join(f).is_file()).into_iter().map(|a| match a {
        policy::NodeArg::Flag(s) => s,
        policy::NodeArg::Hook(f) => engine.join(f).display().to_string(),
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

#[derive(Default)]
struct State {
    child: Option<Arc<SharedChild>>,
    stdin: Option<ChildStdin>,
    quitting: bool,
    /// Set while the engine is up and has said it is ready.
    conn: Option<Conn>,
    runs: u64,
    #[cfg(windows)]
    job: Option<job::Job>,
}

pub struct Engine {
    layout: Layout,
    state: Mutex<State>,
    /// Signalled when the connection changes (an engine got ready or stopped) and on Quit.
    changed: Condvar,
    log: Arc<Mutex<LogFile>>,
}

impl Engine {
    pub fn new(layout: Layout) -> std::io::Result<Engine> {
        // main.rs ends the start with this error, so each step says what it tried and where (policy::fs_context)
        let at = |action: &str, path: &Path, e: std::io::Error| std::io::Error::new(e.kind(), policy::fs_context(action, path, e));
        let logs = layout.root.join("data").join("logs");
        fs::create_dir_all(&logs).map_err(|e| at("could not create the data folder", &logs, e))?;
        let log_file = layout.log_file();
        let log = LogFile::open(log_file.clone()).map_err(|e| at("could not open the log file", &log_file, e))?;
        Ok(Engine { layout, state: Mutex::new(State::default()), changed: Condvar::new(), log: Arc::new(Mutex::new(log)) })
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
                let mut budget = RestartBudget::new(3, Duration::from_secs(60));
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
    /// the engine's job. test/desktop-config.test.js checks that this path never writes "quit".
    pub fn stop_for_update(&self, grace: Duration) {
        self.shut(grace);
    }

    /// Quit's and stop's way down: the quit line first when it is Quit (the only place it is written), then the common stop.
    fn end(&self, grace: Duration, quit_line: bool) {
        if let Some(mut s) = self.take_stdin() {
            if quit_line { let _ = s.write_all(policy::QUIT_LINE).and_then(|_| s.flush()); }
        }      // dropped here: EOF
        self.wait_or_kill(grace);
    }

    /// The common stop: mark quitting, close stdin, wait up to `grace`, then kill. Writes nothing to the engine.
    fn shut(&self, grace: Duration) {
        drop(self.take_stdin());      // EOF
        self.wait_or_kill(grace);
    }

    /// Marks the engine as stopping for good and takes its stdin (closed when the caller drops it). Writes nothing.
    fn take_stdin(&self) -> Option<ChildStdin> {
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
            while Instant::now() < deadline && matches!(c.try_wait(), Ok(None)) { std::thread::sleep(Duration::from_millis(50)); }
            if matches!(c.try_wait(), Ok(None)) {
                let _ = c.kill();
                self.note("engine did not stop on stdin EOF in time: killed");
            }
            let _ = c.wait();
        }
        #[cfg(windows)]
        drop(self.state.lock().unwrap().job.take());      // closing the job ends whatever the engine left behind (PTYs, conhost)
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
        let mut cmd = self.command(&secret);
        let mut child = match cmd.spawn() {
            Ok(c) => c,
            Err(e) => return fail(format!("could not start {} ({e})", self.layout.node.display())),
        };
        #[cfg(windows)]
        let job = match job::Job::for_child(&child) {
            Ok(j) => Some(j),
            Err(e) => { self.note(&format!("no job object for the engine ({e}): its PTYs may outlive it")); None }
        };
        let (stdin, stdout, stderr) = (child.stdin.take(), child.stdout.take(), child.stderr.take());
        let child = match SharedChild::new(child) {
            Ok(c) => Arc::new(c),
            Err(e) => return fail(format!("could not watch the engine ({e})")),
        };
        {
            let mut s = self.state.lock().unwrap();
            if s.quitting {
                drop(s);
                let _ = child.kill();
                let _ = child.wait();
                return fail("quitting".into());
            }
            s.child = Some(Arc::clone(&child));
            s.stdin = stdin;
            #[cfg(windows)]
            { s.job = job; }
        }
        let (tx, rx) = mpsc::channel::<u16>();
        let pumped = stdout.map(|o| self.pump(o, Some(tx))).transpose().and_then(|_| stderr.map(|e| self.pump(e, None)).transpose());
        let mut was_ready = false;
        let ended = if let Err(e) = pumped {
            let _ = child.kill();      // an undrained pipe would block the engine sooner or later
            Some(format!("could not read the engine's output ({e})"))
        } else {
            match rx.recv_timeout(READY_TIMEOUT) {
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
                Err(mpsc::RecvTimeoutError::Timeout) => { let _ = child.kill(); Some(format!("no ready line within {} s", READY_TIMEOUT.as_secs())) }
                Err(mpsc::RecvTimeoutError::Disconnected) => None,
            }
        };
        let status = child.wait();
        let mut s = self.state.lock().unwrap();
        s.child = None;
        s.stdin = None;
        s.conn = None;
        self.changed.notify_all();
        #[cfg(windows)]
        { s.job = None; }
        (ended.unwrap_or_else(|| match status { Ok(st) => format!("exited ({st})"), Err(e) => format!("lost ({e})") }), was_ready)
    }

    /// The engine command: full path to the bundled node, a clean environment and the startup contract (spec 4.2, 4.4): the desktop profile, its own
    /// data folder, the per-launch secret and PORT=0. HOME and USERPROFILE are the person's own: the CLIs' logins, the library and memory live there
    /// (the desktop profile keeps Byx's own state in BYX_DATA and never reads a Server's 2FA files from HOME).
    fn command(&self, secret: &str) -> Command {
        let l = &self.layout;
        let mut cmd = Command::new(&l.node);
        cmd.current_dir(&l.engine).args(node_args(&l.engine));
        cmd.arg("server.js").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        // No inherited node flags or Byx settings: a Server's BYX_* on the same account must not reach Desktop's engine.
        // CLAUDE_CONFIG_DIR, COPILOT_HOME and CODEX_HOME are kept on purpose: each names the folder of the login the CLI itself would use when the
        // person runs it, so removing them would quietly move someone who set one to a different login (docs/accounts.md). The engine never opens the
        // credential files in those folders.
        for (k, _) in std::env::vars_os() {
            let u = k.to_string_lossy().to_ascii_uppercase();
            if u == "PORT" || u.starts_with("BYX_") || (u.starts_with("NODE_") && u != "NODE_EXTRA_CA_CERTS") { cmd.env_remove(&k); }
        }
        cmd.env("BYX_PROFILE", "desktop")
            .env("BYX_DATA", l.root.join("data"))
            .env("BYX_LAUNCH_SECRET", secret)
            .env("PORT", "0");
        // macOS: an app started from Finder, the Dock or `open` gets launchd's bare PATH and no locale (policy::mac_path, policy::mac_needs_lang)
        #[cfg(target_os = "macos")]
        {
            let var = |k: &str| std::env::var(k).ok();
            let home = var("HOME").unwrap_or_default();
            let node_dir = l.node.parent().map(|d| d.display().to_string()).unwrap_or_default();
            // the login shell's PATH first (nvm, a custom npm prefix: read once per app start), then what launchd or the terminal gave the app
            let inherited = match login_shell_path() { Some(p) => format!("{p}:{}", var("PATH").unwrap_or_default()), None => var("PATH").unwrap_or_default() };
            cmd.env("PATH", policy::mac_path(&home, &inherited, &node_dir));
            if policy::mac_needs_lang(var("LANG").as_deref(), var("LC_ALL").as_deref(), var("LC_CTYPE").as_deref()) { cmd.env("LANG", "en_US.UTF-8"); }
        }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
            // A page a chat's CLI opens (a sign-in) goes through this program, which hands it to the running shell to open (main.rs,
            // policy::start_kind), so the browser is not started inside the job and does not end with it. The chats inherit it (child-env.js keeps
            // BROWSER and the marker). CHAT_MARKER tells this program that a one-argument start comes from a chat, so a plain launch with one
            // argument is never taken as a browser open. A BROWSER the person set is theirs and stays (its browser is then in the job, as before).
            // Only CLIs that honour BROWSER benefit: Claude Code and gh do. Codex ignores BROWSER and opens pages with ShellExecute in its own
            // process, so a page Codex opens is still in the job and closes with Byx. How Copilot CLI opens pages is not known.
            if std::env::var_os("BROWSER").is_none() {
                if let Some(b) = std::env::current_exe().ok().and_then(|me| job::short_path(dunce::simplified(&me))) {
                    cmd.env("BROWSER", b).env(policy::CHAT_MARKER, "1");
                }
            }
        }
        cmd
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
                    if let Some(p) = policy::ready_port(line) { let _ = tx.send(p); ready = None; }
                }
                if policy::keep_in_log(line) { log.lock().unwrap().line(line); }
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

/// macOS: the PATH of the person's login shell, read once per app start (owner decision for B17). An app started from Finder or the Dock gets
/// launchd's bare PATH, so CLIs installed under nvm or a custom npm prefix (set up in ~/.zshrc, ~/.bash_profile, ...) would not be found. The shell
/// runs as a login, interactive shell (-l -i, so rc files that set up nvm are read) with no stdin, and is killed after LOGIN_SHELL_WAIT; any failure
/// means no extra PATH (the fixed folders in policy::MAC_EXTRA_PATH still apply).
#[cfg(target_os = "macos")]
fn login_shell_path() -> Option<&'static str> {
    static PATH: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    PATH.get_or_init(read_login_shell_path).as_deref()
}

#[cfg(target_os = "macos")]
const LOGIN_SHELL_WAIT: Duration = Duration::from_secs(5);

#[cfg(target_os = "macos")]
fn read_login_shell_path() -> Option<String> {
    let shell = std::env::var("SHELL").ok().filter(|s| s.starts_with('/')).unwrap_or_else(|| "/bin/zsh".to_string());
    let mut child = Command::new(&shell)
        .args(["-l", "-i", "-c", policy::LOGIN_PATH_SCRIPT])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut out = match child.stdout.take() { Some(o) => o, None => { let _ = child.kill(); let _ = child.wait(); return None; } };
    let (tx, rx) = mpsc::channel();
    // a reader thread, so a shell that never ends (or leaves a background job holding stdout) cannot hold up the engine start past the wait
    let _ = std::thread::Builder::new().name("login-shell-path".into()).spawn(move || {
        let mut s = String::new();
        let _ = out.read_to_string(&mut s);
        let _ = tx.send(s);
    });
    let got = rx.recv_timeout(LOGIN_SHELL_WAIT).ok();
    let _ = child.kill();
    let _ = child.wait();
    policy::login_path_from_output(&got?)
}

/// A Windows job object that kills every process in it when it is closed: the engine, its PTYs and their conhost/OpenConsole. One per engine
/// run, so a crashed engine's leftovers end with it, and the shell dying (even killed) takes the engine with it. Nothing breaks away from it (no
/// BREAKAWAY_OK): a page a chat opens is opened by the shell, which is outside it.
#[cfg(windows)]
mod job {
    use std::ffi::OsString;
    use std::os::windows::ffi::{OsStrExt, OsStringExt};
    use std::os::windows::io::AsRawHandle;
    use std::path::Path;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
    use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;
    use windows_sys::Win32::System::JobObjects::{
        AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
        JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
    };

    pub struct Job(HANDLE);
    // The handle is only closed (in Drop) and never shared.
    unsafe impl Send for Job {}

    impl Job {
        pub fn for_child(child: &std::process::Child) -> std::io::Result<Job> {
            unsafe {
                let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
                if h.is_null() { return Err(std::io::Error::last_os_error()); }
                let job = Job(h);
                let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
                info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
                let size = std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
                if SetInformationJobObject(h, JobObjectExtendedLimitInformation, &info as *const _ as *const core::ffi::c_void, size) == 0 {
                    return Err(std::io::Error::last_os_error());
                }
                if AssignProcessToJobObject(h, child.as_raw_handle() as HANDLE) == 0 { return Err(std::io::Error::last_os_error()); }
                Ok(job)
            }
        }
    }

    impl Drop for Job {
        fn drop(&mut self) {
            unsafe { CloseHandle(self.0); }
        }
    }

    /// The path without spaces (its 8.3 name when it has some): tools that split BROWSER on spaces (gh, a shell's `$BROWSER url`) would cut
    /// "Byx Desktop" in two. None on a volume that keeps no 8.3 names: then BROWSER is not set and the chats open pages as before (in the job).
    pub fn short_path(p: &Path) -> Option<OsString> {
        if !p.as_os_str().to_string_lossy().contains(' ') { return Some(p.as_os_str().to_os_string()); }
        let wide: Vec<u16> = p.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut buf = vec![0u16; 1024];
        let n = unsafe { GetShortPathNameW(wide.as_ptr(), buf.as_mut_ptr(), buf.len() as u32) } as usize;
        if n == 0 || n >= buf.len() { return None; }
        let s = OsString::from_wide(&buf[..n]);
        (!s.to_string_lossy().contains(' ')).then_some(s)
    }

    #[cfg(test)]
    mod tests {
        use super::*;
        use std::io::{BufRead, BufReader, Write};
        use std::os::windows::process::CommandExt;
        use std::process::{Command, Stdio};
        use std::time::{Duration, Instant};
        use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, TerminateProcess, CREATE_BREAKAWAY_FROM_JOB, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE};

        /// Set for the copy of this test program that the job test puts in its job.
        const INNER: &str = "BYX_JOB_TEST_INNER";
        const STILL_ACTIVE: u32 = 259;

        /// A process that runs for a minute and needs nothing (it stands in for a chat's program).
        fn sleeper() -> Command {
            let mut c = Command::new("ping");
            c.args(["-n", "60", "127.0.0.1"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
            c
        }

        fn alive(pid: u32) -> bool {
            unsafe {
                let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
                if h.is_null() { return false; }
                let mut code = 0u32;
                let ok = GetExitCodeProcess(h, &mut code);
                CloseHandle(h);
                ok != 0 && code == STILL_ACTIVE
            }
        }

        fn kill(pid: u32) {
            unsafe {
                let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
                if !h.is_null() { TerminateProcess(h, 1); CloseHandle(h); }
            }
        }

        /// The process the job test puts in its job (a stand-in for the engine): once it is in (a line on stdin), it starts a sleeper as usual (a
        /// chat) and tries one more with CREATE_BREAKAWAY_FROM_JOB, prints what happened and waits. Run on its own (no INNER), it does nothing.
        #[test]
        fn inner_process() {
            if std::env::var_os(INNER).is_none() { return; }
            let mut line = String::new();
            std::io::stdin().read_line(&mut line).unwrap();
            let chat = sleeper().spawn().unwrap();
            let away = match sleeper().creation_flags(CREATE_BREAKAWAY_FROM_JOB).spawn() { Ok(c) => c.id().to_string(), Err(_) => "refused".into() };
            println!("PIDS {} {}", chat.id(), away);
            std::io::stdout().flush().unwrap();
            std::thread::sleep(Duration::from_secs(60));
        }

        #[test]
        fn closing_the_job_ends_its_tree_and_nothing_breaks_away() {
            let mut engine = Command::new(std::env::current_exe().unwrap())
                .args(["--exact", "engine::job::tests::inner_process", "--nocapture", "--test-threads=1"])
                .env(INNER, "1")
                .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
                .spawn().unwrap();
            let job = Job::for_child(&engine).unwrap();
            writeln!(engine.stdin.as_mut().unwrap(), "go").unwrap();
            // libtest prints "test ... " before the test runs, on the same line
            let line = BufReader::new(engine.stdout.take().unwrap()).lines().map_while(Result::ok).find_map(|l| l.split_once("PIDS ").map(|(_, r)| r.to_string())).expect("no pids from the inner process");
            let mut it = line.split(' ');
            let chat: u32 = it.next().unwrap().trim().parse().unwrap();
            let away = it.next().unwrap().trim().to_string();
            drop(job);
            let t0 = Instant::now();
            while (alive(chat) || alive(engine.id())) && t0.elapsed() < Duration::from_secs(10) { std::thread::sleep(Duration::from_millis(100)); }
            let after = (alive(engine.id()), alive(chat));
            kill(chat);
            if let Ok(p) = away.parse() { kill(p); }
            let _ = engine.kill();
            let _ = engine.wait();
            assert_eq!(away, "refused", "a process in the job could start one outside it");
            assert_eq!(after, (false, false), "alive after the job closed: (engine, chat)");
        }

        #[test]
        fn short_path_has_no_space() {
            let dir = std::env::temp_dir().join(format!("byx desktop test {}", std::process::id()));
            std::fs::create_dir_all(&dir).unwrap();
            let s = short_path(&dir);
            let _ = std::fs::remove_dir_all(&dir);
            // the 8.3 name, or none on a volume that keeps none
            if let Some(s) = s { assert!(!s.to_string_lossy().contains(' '), "{s:?}"); }
            assert_eq!(short_path(Path::new(r"C:\Windows\System32")), Some(OsString::from(r"C:\Windows\System32")));
        }
    }
}

#[cfg(all(test, windows))]
mod tests {
    use super::*;

    #[test]
    fn the_engine_hands_its_chats_this_program_as_browser() {
        let root = std::env::temp_dir().join(format!("byx-desktop-test-{}", std::process::id()));
        let eng = Engine::new(Layout { node: root.join("node.exe"), engine: root.join("engine"), root: root.clone() }).unwrap();
        let cmd = eng.command("00");
        let var = |name: &str| cmd.get_envs().find(|(k, _)| k.to_string_lossy().eq_ignore_ascii_case(name)).and_then(|(_, v)| v.map(|v| v.to_os_string()));
        let (browser, marker) = (var("BROWSER"), var(policy::CHAT_MARKER));
        drop(eng);
        let _ = fs::remove_dir_all(&root);
        match std::env::var_os("BROWSER") {
            None => {
                assert_eq!(browser, job::short_path(dunce::simplified(&std::env::current_exe().unwrap())));
                assert_eq!(marker.is_some(), browser.is_some(), "the chat marker goes with BROWSER");
            }
            Some(_) => assert_eq!((browser, marker), (None, None), "a BROWSER the person set is left as it is"),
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
