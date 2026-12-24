//! The real side of the supervisor's process seam (engine.rs Spawn, Child): the bundled node as a child process, in its own job object on Windows, and
//! the real machine (host): the shell's own environment, macOS's read of the login shell's PATH, this program as the chats' BROWSER on Windows.
#[cfg(windows)]
use super::job;
#[cfg(target_os = "macos")]
use super::rules;
#[cfg(any(test, target_os = "macos"))]
use super::MacHost;
use super::{Child, Host, Launch, Spawn, Started};
use shared_child::SharedChild;
use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::Arc;

/// Starts the engine as a child process with piped stdin, stdout and stderr.
pub struct Process;

impl Spawn for Process {
    fn spawn(&self, launch: &Launch, note: &dyn Fn(&str)) -> Result<Started, String> {
        let mut cmd = Command::new(&launch.program);
        cmd.current_dir(&launch.dir).args(&launch.args).stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::piped());
        // removed first, then set: PORT is both (an inherited one goes, the engine's own PORT=0 is set)
        for k in &launch.env_remove { cmd.env_remove(k); }
        for (k, v) in &launch.env { cmd.env(k, v); }
        #[cfg(windows)]
        {
            use std::os::windows::process::CommandExt;
            const CREATE_NO_WINDOW: u32 = 0x0800_0000;
            cmd.creation_flags(CREATE_NO_WINDOW);
        }
        let mut child = cmd.spawn().map_err(|e| format!("could not start {} ({e})", launch.program.display()))?;
        // noted at once, so the line is in the log whatever happens next
        #[cfg(windows)]
        let tree: Option<Box<dyn Send>> = match job::Job::for_child(&child) {
            Ok(j) => Some(Box::new(j) as Box<dyn Send>),
            Err(e) => { note(&format!("no job object for the engine ({e}): its PTYs may outlive it")); None }
        };
        #[cfg(not(windows))]
        let tree: Option<Box<dyn Send>> = { let _ = note; None };
        let stdin = child.stdin.take().map(|s| Box::new(s) as Box<dyn Write + Send>);
        let stdout = child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>);
        let stderr = child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>);
        let child = SharedChild::new(child).map_err(|e| format!("could not watch the engine ({e})"))?;
        Ok(Started { child: Arc::new(Running(child)), stdin, stdout, stderr, tree })
    }
}

struct Running(SharedChild);

impl Child for Running {
    fn running(&self) -> bool {
        matches!(self.0.try_wait(), Ok(None))
    }

    fn kill(&self) {
        let _ = self.0.kill();
    }

    fn wait(&self) -> String {
        match self.0.wait() { Ok(st) => format!("exited ({st})"), Err(e) => format!("lost ({e})") }
    }
}

/// The machine the shell runs on, read before every engine start.
pub fn host() -> Host {
    Host {
        names: std::env::vars_os().map(|(k, _)| k).collect(),
        #[cfg(any(test, target_os = "macos"))]
        mac: mac_host(),
        #[cfg(any(test, windows))]
        browser: browser(),
    }
}

#[cfg(target_os = "macos")]
fn mac_host() -> Option<MacHost> {
    let var = |k: &str| std::env::var(k).ok();
    Some(MacHost { home: var("HOME").unwrap_or_default(), login_path: login_shell_path().map(str::to_string), path: var("PATH").unwrap_or_default(), lang: var("LANG"), lc_all: var("LC_ALL"), lc_ctype: var("LC_CTYPE") })
}

#[cfg(all(test, not(target_os = "macos")))]
fn mac_host() -> Option<MacHost> {
    None
}

/// Windows: this program by a path without spaces, unless the person set a BROWSER of their own (engine.rs launch says why).
#[cfg(windows)]
fn browser() -> Option<std::ffi::OsString> {
    if std::env::var_os("BROWSER").is_some() { return None; }
    std::env::current_exe().ok().and_then(|me| job::short_path(dunce::simplified(&me)))
}

#[cfg(all(test, not(windows)))]
fn browser() -> Option<std::ffi::OsString> {
    None
}

/// macOS: the PATH of the person's login shell, read once per app start (owner decision for B17). An app started from Finder or the Dock gets
/// launchd's bare PATH, so CLIs installed under nvm or a custom npm prefix (set up in ~/.zshrc, ~/.bash_profile, ...) would not be found. The shell
/// runs as a login, interactive shell (-l -i, so rc files that set up nvm are read) with no stdin, and is killed after LOGIN_SHELL_WAIT; any failure
/// means no extra PATH (the fixed folders in rules::MAC_EXTRA_PATH still apply).
#[cfg(target_os = "macos")]
fn login_shell_path() -> Option<&'static str> {
    static PATH: std::sync::OnceLock<Option<String>> = std::sync::OnceLock::new();
    PATH.get_or_init(read_login_shell_path).as_deref()
}

#[cfg(target_os = "macos")]
const LOGIN_SHELL_WAIT: std::time::Duration = std::time::Duration::from_secs(5);

#[cfg(target_os = "macos")]
fn read_login_shell_path() -> Option<String> {
    let shell = std::env::var("SHELL").ok().filter(|s| s.starts_with('/')).unwrap_or_else(|| "/bin/zsh".to_string());
    let mut child = Command::new(&shell)
        .args(["-l", "-i", "-c", rules::LOGIN_PATH_SCRIPT])
        .stdin(Stdio::null())
        .stdout(Stdio::piped())
        .stderr(Stdio::null())
        .spawn()
        .ok()?;
    let mut out = match child.stdout.take() { Some(o) => o, None => { let _ = child.kill(); let _ = child.wait(); return None; } };
    let (tx, rx) = std::sync::mpsc::channel();
    // a reader thread, so a shell that never ends (or leaves a background job holding stdout) cannot hold up the engine start past the wait
    let _ = std::thread::Builder::new().name("login-shell-path".into()).spawn(move || {
        let mut s = String::new();
        let _ = out.read_to_string(&mut s);
        let _ = tx.send(s);
    });
    let got = rx.recv_timeout(LOGIN_SHELL_WAIT).ok();
    let _ = child.kill();
    let _ = child.wait();
    rules::login_path_from_output(&got?)
}

/// The real adapter against a real child: this test program started again, as the job object's test does (job.rs).
#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader};
    use std::path::{Path, PathBuf};
    use std::sync::Mutex;
    use std::time::{Duration, Instant};

    /// Set (by the Launch) for the copy of this test program that stands in for the engine: "print" or "sleep".
    const MODE: &str = "BYX_PROCESS_TEST_CHILD";
    /// The variables the "print" child reports, separated by commas.
    const NAMES: &str = "BYX_PROCESS_TEST_NAMES";
    const NEW: &str = "BYX_PROCESS_TEST_NEW";

    /// The child. Run on its own (no MODE), it does nothing. "print": waits for a line on stdin, then says what it was started with. "sleep": runs for a minute.
    #[test]
    fn child_process() {
        let Ok(mode) = std::env::var(MODE) else { return };
        // libtest prints "test ... " before the test runs, on the same line: every line of the child's starts on a new one
        if mode == "sleep" {
            println!("\nPT sleeping");
            std::io::stdout().flush().unwrap();
            std::thread::sleep(Duration::from_secs(60));
            return;
        }
        let mut line = String::new();
        std::io::stdin().read_line(&mut line).unwrap();
        println!("\nPT stdin={}", line.trim());
        println!("PT cwd={}", std::env::current_dir().unwrap().display());
        println!("PT args={}", std::env::args().skip(1).collect::<Vec<_>>().join("|"));
        for name in std::env::var(NAMES).unwrap_or_default().split(',') {
            match std::env::var(name) { Ok(v) => println!("PT var {name}={v}"), Err(_) => println!("PT novar {name}") }
        }
        eprintln!("\nPT-ERR on stderr");
    }

    /// Two variables this test program inherited that a child can do without, so the test changes nothing in its own environment.
    fn two_inherited() -> (String, String) {
        let needed = |u: &str| ["PATH", "SYSTEMROOT", "WINDIR", "SYSTEMDRIVE", "TEMP", "TMP", "TMPDIR", "PATHEXT", "COMSPEC", "HOME", "USERPROFILE"].contains(&u) || ["LD_", "DYLD_", "RUST", "BYX_PROCESS_TEST"].iter().any(|p| u.starts_with(p));
        let mut names: Vec<String> = std::env::vars_os()
            .filter_map(|(k, v)| {
                let k = k.into_string().ok()?;
                (!v.is_empty() && !k.is_empty() && k.bytes().all(|b| b.is_ascii_alphanumeric() || b == b'_') && !needed(&k.to_ascii_uppercase())).then_some(k)
            })
            .collect();
        names.sort();
        names.dedup_by(|a, b| a.eq_ignore_ascii_case(b));
        assert!(names.len() >= 2, "this test needs two inherited environment variables: {names:?}");
        (names[0].clone(), names[1].clone())
    }

    fn folder(name: &str) -> PathBuf {
        let dir = std::env::temp_dir().join(format!("byx-desktop-process-test-{}-{name}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        dir
    }

    fn launch(mode: &str, dir: &Path) -> Launch {
        Launch {
            program: std::env::current_exe().unwrap(),
            dir: dir.to_path_buf(),
            args: ["--exact", "engine::process::tests::child_process", "--nocapture", "--test-threads=1", "an argument with spaces"].iter().map(|s| s.to_string()).collect(),
            env_remove: Vec::new(),
            env: vec![(MODE.into(), mode.into())],
        }
    }

    /// Starts a "sleep" child and waits until it says it runs.
    fn sleeper(dir: &Path) -> Started {
        let mut s = Process.spawn(&launch("sleep", dir), &|_| {}).unwrap();
        let out = BufReader::new(s.stdout.take().expect("stdout is piped"));
        assert!(out.lines().map_while(Result::ok).any(|l| l == "PT sleeping"), "the child did not start");
        s
    }

    #[test]
    fn the_child_gets_the_launch_as_it_is_and_its_three_streams_are_piped() {
        let dir = folder("print");
        let (gone, both) = two_inherited();
        let mut l = launch("print", &dir);
        l.env_remove = vec![gone.clone().into(), both.clone().into()];
        l.env.push((both.clone().into(), "0".into()));
        l.env.push((NEW.into(), "a new value".into()));
        l.env.push((NAMES.into(), format!("{gone},{both},{NEW}").into()));
        let notes = Mutex::new(Vec::new());
        let mut s = Process.spawn(&l, &|n| notes.lock().unwrap().push(n.to_string())).unwrap();
        assert!(s.child.running(), "it waits for its stdin");
        let mut stdin = s.stdin.take().expect("stdin is piped");
        stdin.write_all(b"hello\n").unwrap();
        drop(stdin);
        let (mut out, mut err) = (String::new(), String::new());
        s.stdout.take().expect("stdout is piped").read_to_string(&mut out).unwrap();
        s.stderr.take().expect("stderr is piped").read_to_string(&mut err).unwrap();
        let how = s.child.wait();
        assert!(how.starts_with("exited (") && how.ends_with(": 0)"), "{how}");
        assert!(!s.child.running());
        let lines: Vec<&str> = out.lines().filter_map(|l| l.strip_prefix("PT ")).collect();
        let has = |want: &str| lines.iter().any(|l| *l == want);
        assert!(has("stdin=hello"), "{out}");
        assert!(has(&format!("novar {gone}")), "an inherited variable the launch removes is gone: {lines:?}");
        assert!(has(&format!("var {both}=0")), "removed first, then set: a variable that is both ends with the launch's value: {lines:?}");
        assert!(has(&format!("var {NEW}=a new value")), "{lines:?}");
        let args = lines.iter().find_map(|l| l.strip_prefix("args=")).expect("args");
        assert_eq!(args, "--exact|engine::process::tests::child_process|--nocapture|--test-threads=1|an argument with spaces");
        let cwd = lines.iter().find_map(|l| l.strip_prefix("cwd=")).expect("cwd");
        assert_eq!(std::fs::canonicalize(cwd).unwrap(), std::fs::canonicalize(&dir).unwrap());
        assert!(err.contains("PT-ERR on stderr"), "{err}");
        assert_eq!(*notes.lock().unwrap(), Vec::<String>::new(), "nothing was missing");
        // the job object is the run's tree on Windows; there is none elsewhere
        assert_eq!(s.tree.is_some(), cfg!(windows));
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn kill_ends_a_child_that_would_run_on() {
        let dir = folder("kill");
        let s = sleeper(&dir);
        assert!(s.child.running());
        let t0 = Instant::now();
        s.child.kill();
        let how = s.child.wait();
        assert!(how.starts_with("exited ("), "{how}");
        assert!(!how.ends_with(": 0)"), "it did not end by itself: {how}");
        assert!(!s.child.running());
        assert!(t0.elapsed() < Duration::from_secs(30), "killed, not waited for");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_program_that_is_not_there_says_which() {
        let dir = folder("missing");
        let mut l = launch("print", &dir);
        l.program = dir.join("no-such-node");
        let why = Process.spawn(&l, &|_| {}).err().expect("no such program");
        assert!(why.starts_with(&format!("could not start {} (", l.program.display())), "{why}");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn the_child_is_in_the_job_closing_it_ends_the_child() {
        let dir = folder("job");
        let mut s = sleeper(&dir);
        assert!(s.child.running());
        drop(s.tree.take().expect("a job object"));
        let t0 = Instant::now();
        while s.child.running() && t0.elapsed() < Duration::from_secs(10) { std::thread::sleep(Duration::from_millis(50)); }
        let ended = !s.child.running();
        s.child.kill();
        s.child.wait();
        assert!(ended, "the child outlived its job");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(windows)]
    #[test]
    fn the_chats_browser_is_this_program_unless_the_person_set_one() {
        let h = host();
        match std::env::var_os("BROWSER") {
            None => assert_eq!(h.browser, job::short_path(dunce::simplified(&std::env::current_exe().unwrap()))),
            Some(_) => assert_eq!(h.browser, None, "a BROWSER the person set is left as it is"),
        }
        assert!(h.mac.is_none());
    }
}
