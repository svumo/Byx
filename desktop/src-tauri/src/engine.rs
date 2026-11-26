//! The engine sidecar (spec 4.1, 4.4): the bundled official node runs the Byx engine; the shell reads its ready line, restarts it after a crash
//! (at most 3 times a minute), and stops it on Quit by closing its stdin, then killing it (with its whole process tree on Windows) after a grace period.
use crate::policy::{self, RestartBudget};
use shared_child::SharedChild;
use std::fs::{self, File, OpenOptions};
use std::io::{BufRead, BufReader, Read, Write};
use std::path::{Path, PathBuf};
use std::process::{ChildStdin, Command, Stdio};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};
use tauri::{AppHandle, Manager};

/// Longest wait for the ready line before the start counts as failed.
const READY_TIMEOUT: Duration = Duration::from_secs(20);
/// The engine's console output file is rotated (one old copy kept) past this size.
const LOG_MAX: u64 = 5 * 1024 * 1024;

/// Where everything is: the bundled node and engine, and Byx Desktop's own data folder (spec 4.3).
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
        // spec 4.3: %LOCALAPPDATA%\Byx, ~/Library/Application Support/Byx, ~/.local/share/byx-desktop; never a Server install's data folder
        #[cfg(windows)]
        let root = app.path().local_data_dir()?.join("Byx");
        #[cfg(target_os = "macos")]
        let root = app.path().data_dir()?.join("Byx");
        #[cfg(all(unix, not(target_os = "macos")))]
        let root = app.path().data_dir()?.join("byx-desktop");
        Ok(Layout { node, engine: res.join("engine"), root: dunce::simplified(&root).to_path_buf() })
    }

    pub fn log_file(&self) -> PathBuf {
        self.root.join("data").join("logs").join("engine-console.log")
    }
}

/// How this engine build says it is ready, written by scripts/assemble.js into engine/desktop-engine.json. An engine with the B5 startup
/// contract takes PORT=0 and prints the ready line; an older one gets a fixed fallback port and only prints "byx on 127.0.0.1:<port>".
struct ReadyMode {
    ready_line: bool,
    fallback_port: u16,
}

fn ready_mode(engine: &Path) -> ReadyMode {
    // no file (a partial assemble): assume the older engine, whose fixed port and "byx on" line work for both kinds
    let v: serde_json::Value = fs::read_to_string(engine.join("desktop-engine.json")).ok().and_then(|s| serde_json::from_str(&s).ok()).unwrap_or_default();
    ReadyMode {
        ready_line: v.get("readyLine").and_then(|b| b.as_bool()).unwrap_or(false),
        fallback_port: v.get("fallbackPort").and_then(|p| p.as_u64()).and_then(|p| u16::try_from(p).ok()).filter(|p| *p != 0).unwrap_or(47123),
    }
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
    /// The running engine stops on stdin EOF (it has the startup contract that prints the ready line, B5); an older one is killed at once.
    stops_on_eof: bool,
    #[cfg(windows)]
    job: Option<job::Job>,
}

pub struct Engine {
    layout: Layout,
    state: Mutex<State>,
    log: Arc<Mutex<LogFile>>,
}

impl Engine {
    pub fn new(layout: Layout) -> std::io::Result<Engine> {
        fs::create_dir_all(layout.root.join("data").join("logs"))?;
        let log = LogFile::open(layout.log_file())?;
        Ok(Engine { layout, state: Mutex::new(State::default()), log: Arc::new(Mutex::new(log)) })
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

    /// Stops the engine for good: stdin is closed (EOF is the engine's signal to stop), then after `grace` it is killed. Safe to call twice.
    pub fn stop(&self, grace: Duration) {
        let (child, stdin, grace) = {
            let mut s = self.state.lock().unwrap();
            s.quitting = true;
            (s.child.clone(), s.stdin.take(), if s.stops_on_eof { grace } else { Duration::ZERO })
        };
        drop(stdin);
        if let Some(c) = child {
            let deadline = Instant::now() + grace;
            while Instant::now() < deadline && matches!(c.try_wait(), Ok(None)) { std::thread::sleep(Duration::from_millis(50)); }
            if matches!(c.try_wait(), Ok(None)) {
                let _ = c.kill();
                self.note(if grace.is_zero() { "engine killed (it predates the stdin EOF stop)" } else { "engine did not stop on stdin EOF in time: killed" });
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
        let mode = ready_mode(&self.layout.engine);
        let mut secret = [0u8; 32];
        if let Err(e) = getrandom::getrandom(&mut secret) { return fail(format!("no randomness for the launch secret ({e})")); }
        let mut cmd = self.command(&mode, &policy::hex(&secret));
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
            s.stops_on_eof = mode.ready_line;
            #[cfg(windows)]
            { s.job = job; }
        }
        let (tx, rx) = mpsc::channel::<u16>();
        let legacy = (!mode.ready_line).then_some(mode.fallback_port);
        let pumped = stdout.map(|o| self.pump(o, Some((tx, legacy)))).transpose().and_then(|_| stderr.map(|e| self.pump(e, None)).transpose());
        let mut was_ready = false;
        let ended = if let Err(e) = pumped {
            let _ = child.kill();      // an undrained pipe would block the engine sooner or later
            Some(format!("could not read the engine's output ({e})"))
        } else {
            match rx.recv_timeout(READY_TIMEOUT) {
                Ok(port) => {
                    self.note(&format!("engine ready on 127.0.0.1:{port} after {} ms", t0.elapsed().as_millis()));
                    on_event(Event::Ready { first });
                    was_ready = true;
                    None
                }
                Err(mpsc::RecvTimeoutError::Timeout) => { let _ = child.kill(); Some("no ready line within 20 s".to_string()) }
                Err(mpsc::RecvTimeoutError::Disconnected) => None,
            }
        };
        let status = child.wait();
        let mut s = self.state.lock().unwrap();
        s.child = None;
        s.stdin = None;
        #[cfg(windows)]
        { s.job = None; }
        (ended.unwrap_or_else(|| match status { Ok(st) => format!("exited ({st})"), Err(e) => format!("lost ({e})") }), was_ready)
    }

    /// The engine command: full path to the bundled node, a clean environment and the startup contract (spec 4.2, 4.4).
    fn command(&self, mode: &ReadyMode, secret: &str) -> Command {
        let l = &self.layout;
        let mut cmd = Command::new(&l.node);
        cmd.current_dir(&l.engine).args(["--optimize-for-size", "--max-semi-space-size=1"]);
        // .ts pre-stripped at build time (spec 13.1); the hook serves the stripped copies from engine/tscache
        let hook = l.engine.join("tshook.js");
        if hook.is_file() { cmd.arg("--require").arg(hook); }
        cmd.arg("server.js").stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        // No inherited node flags or Byx settings: a Server's BYX_* on the same account must not reach Desktop's engine.
        for (k, _) in std::env::vars_os() {
            let u = k.to_string_lossy().to_ascii_uppercase();
            if u == "PORT" || u.starts_with("BYX_") || (u.starts_with("NODE_") && u != "NODE_EXTRA_CA_CERTS") { cmd.env_remove(&k); }
        }
        let data = l.root.join("data");
        cmd.env("BYX_LAUNCH_SECRET", secret)
            .env("PORT", if mode.ready_line { "0".to_string() } else { mode.fallback_port.to_string() })
            .env("BYX_DATA", &data)
            .env("BYX_TERMINALS_DIR", data.join("terminals"))
            .env("BYX_WT_ROOT", data.join("worktrees"))
            .env("BYX_CHROME_DIR", data.join("chrome-profiles"));
        // ---- TEMPORARY, until the engine's desktop profile lands (B2, B5, B6); B10 removes this block and sets BYX_PROFILE=desktop instead.
        // Today's engine refuses to start without BYX_ALLOWED (and then serves 403 behind its Tailscale/2FA gate), and reads its accounts,
        // 2FA and passkey files from HOME. A placeholder login gets it running, and a private HOME inside Desktop's data keeps the real
        // person's accounts and 2FA files out of reach (the CLIs' own logins are hidden from it too, for now).
        let home = l.root.join("temp-home");
        let _ = fs::create_dir_all(&home);
        cmd.env("BYX_ALLOWED", "desktop-temp@localhost.invalid").env("HOME", &home).env("USERPROFILE", &home);
        // ---- end TEMPORARY
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        cmd
    }

    /// Copies one output stream of the engine into the log file, line by line; on stdout it also looks for the ready line.
    fn pump(&self, stream: impl Read + Send + 'static, ready: Option<(mpsc::Sender<u16>, Option<u16>)>) -> std::io::Result<()> {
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
                if let Some((tx, legacy)) = &ready {
                    let port = policy::ready_port(line).or_else(|| legacy.filter(|p| policy::legacy_ready(line, *p)));
                    if let Some(p) = port { let _ = tx.send(p); ready = None; }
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

/// A Windows job object that kills every process in it when it is closed: the engine, its PTYs and their conhost/OpenConsole. One per engine
/// run, so a crashed engine's leftovers end with it, and the shell dying (even killed) takes the engine with it.
#[cfg(windows)]
mod job {
    use std::os::windows::io::AsRawHandle;
    use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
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
}
