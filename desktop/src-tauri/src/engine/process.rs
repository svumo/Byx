//! The real side of the supervisor's process seam (engine.rs Spawn, Child): the bundled node as a child process, in its own job object on Windows, and
//! macOS's read of the login shell's PATH.
#[cfg(windows)]
use super::job;
#[cfg(target_os = "macos")]
use super::rules;
use super::{Child, Launch, Spawn, Started};
use shared_child::SharedChild;
use std::io::{Read, Write};
use std::process::{Command, Stdio};
use std::sync::Arc;

/// Starts the engine as a child process with piped stdin, stdout and stderr.
pub struct Process;

impl Spawn for Process {
    fn spawn(&self, launch: &Launch) -> Result<Started, String> {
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
        #[cfg(windows)]
        let (tree, warning): (Option<Box<dyn Send>>, Option<String>) = match job::Job::for_child(&child) {
            Ok(j) => (Some(Box::new(j) as Box<dyn Send>), None),
            Err(e) => (None, Some(format!("no job object for the engine ({e}): its PTYs may outlive it"))),
        };
        #[cfg(not(windows))]
        let (tree, warning): (Option<Box<dyn Send>>, Option<String>) = (None, None);
        let stdin = child.stdin.take().map(|s| Box::new(s) as Box<dyn Write + Send>);
        let stdout = child.stdout.take().map(|s| Box::new(s) as Box<dyn Read + Send>);
        let stderr = child.stderr.take().map(|s| Box::new(s) as Box<dyn Read + Send>);
        let child = SharedChild::new(child).map_err(|e| format!("could not watch the engine ({e})"))?;
        Ok(Started { child: Arc::new(Running(child)), stdin, stdout, stderr, tree, warning })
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

/// macOS: the PATH of the person's login shell, read once per app start (owner decision for B17). An app started from Finder or the Dock gets
/// launchd's bare PATH, so CLIs installed under nvm or a custom npm prefix (set up in ~/.zshrc, ~/.bash_profile, ...) would not be found. The shell
/// runs as a login, interactive shell (-l -i, so rc files that set up nvm are read) with no stdin, and is killed after LOGIN_SHELL_WAIT; any failure
/// means no extra PATH (the fixed folders in rules::MAC_EXTRA_PATH still apply).
#[cfg(target_os = "macos")]
pub fn login_shell_path() -> Option<&'static str> {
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
