//! Opens one Google Chrome profile when the engine asks over the shell's own socket (src/accounts/chrome-open.ts). The app starts Chrome, not the engine:
//! on Windows everything the engine starts is closed with it (engine/job.rs). The request names a profile folder and one of three fixed targets; the program,
//! both web addresses and the arguments are decided here, and nothing goes through a shell.
use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

/// The Claude extension's page in the Chrome Web Store, and claude.ai to sign in. The only addresses this module opens.
pub const EXTENSION_URL: &str = "https://chromewebstore.google.com/detail/claude/fcoeoabgfenejglbffodgkkbkcdhcgfn";
pub const SIGNIN_URL: &str = "https://claude.ai/";

#[derive(Debug, PartialEq, Clone, Copy)]
pub enum Target {
    Open,
    Extension,
    SignIn,
}

#[derive(Debug, PartialEq)]
pub struct Ask {
    pub rid: String,
    /// None: the request had a folder or target that is not allowed.
    pub what: Option<(String, Target)>,
    /// When the engine stops waiting, in milliseconds since 1970 (same computer, same clock). 0 when missing: already expired.
    pub expires: u64,
}

/// The same rule as the engine's (chrome-profiles.ts validFolder).
pub fn valid_folder(f: &str) -> bool {
    let edge = |c: char| c == '.' || c == ' ';
    !f.is_empty()
        && f.len() <= 64
        && f.chars().all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '.' | '_' | '-'))
        && !f.starts_with(|c| edge(c) || c == '-')
        && !f.ends_with(edge)
        && !f.eq_ignore_ascii_case("Guest Profile")
        && !f.eq_ignore_ascii_case("System Profile")
}

/// A desktop_chrome_open message, or None for any other (or one with no usable rid).
pub fn ask(text: &str) -> Option<Ask> {
    if !text.contains("\"desktop_chrome_open\"") { return None; }
    let v: serde_json::Value = serde_json::from_str(text).ok()?;
    if v.get("type")?.as_str()? != "desktop_chrome_open" { return None; }
    let rid = v.get("rid")?.as_str()?;
    if rid.is_empty() || rid.len() > 80 || !rid.chars().all(|c| c.is_ascii_alphanumeric() || c == '-') { return None; }
    let folder = v.get("folder").and_then(|f| f.as_str()).filter(|f| valid_folder(f));
    let target = match v.get("target").and_then(|t| t.as_str()) {
        Some("open") => Some(Target::Open),
        Some("extension") => Some(Target::Extension),
        Some("signin") => Some(Target::SignIn),
        _ => None,
    };
    let expires = v.get("expires").and_then(|e| e.as_u64()).unwrap_or(0);
    Some(Ask { rid: rid.to_string(), what: folder.map(str::to_string).zip(target), expires })
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Os {
    Windows,
    Mac,
    Linux,
}

const OS: Os = if cfg!(windows) { Os::Windows } else if cfg!(target_os = "macos") { Os::Mac } else { Os::Linux };

/// The folder an environment variable names, with `tail` under it.
fn under(var: &impl Fn(&str) -> Option<OsString>, name: &str, tail: &[&str]) -> Option<PathBuf> {
    var(name).filter(|v| !v.is_empty()).map(|v| tail.iter().fold(PathBuf::from(v), |p, t| p.join(t)))
}

/// Google Chrome's user data folder, the same one the engine reads (src/platform chromeUserDataDir).
pub fn user_data_dir(os: Os, var: impl Fn(&str) -> Option<OsString>) -> Option<PathBuf> {
    match os {
        Os::Windows => under(&var, "LOCALAPPDATA", &["Google", "Chrome", "User Data"]),
        Os::Mac => under(&var, "HOME", &["Library", "Application Support", "Google", "Chrome"]),
        Os::Linux => under(&var, "XDG_CONFIG_HOME", &["google-chrome"]).or_else(|| under(&var, "HOME", &[".config", "google-chrome"])),
    }
}

/// A real folder directly inside `base`: there, and not a link or junction (symlink_metadata does not follow one, so it is no folder).
pub fn real_profile(base: &Path, folder: &str) -> bool {
    std::fs::symlink_metadata(base.join(folder)).is_ok_and(|m| m.is_dir())
}

/// Where Google Chrome can be, most likely first. `var` reads the environment.
pub fn install_places(os: Os, var: impl Fn(&str) -> Option<OsString>) -> Vec<PathBuf> {
    match os {
        Os::Windows => ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].iter().filter_map(|n| under(&var, n, &["Google", "Chrome", "Application", "chrome.exe"])).collect(),
        Os::Mac => std::iter::once(PathBuf::from("/Applications/Google Chrome.app")).chain(under(&var, "HOME", &["Applications", "Google Chrome.app"])).collect(),
        Os::Linux => {
            let dirs: Vec<PathBuf> = var("PATH").map(|p| std::env::split_paths(&p).filter(|d| d.is_absolute()).collect()).unwrap_or_default();
            let mut out: Vec<PathBuf> = ["google-chrome-stable", "google-chrome"].iter().flat_map(|n| dirs.iter().map(move |d| d.join(n))).collect();
            out.push(PathBuf::from("/opt/google/chrome/chrome"));
            out
        }
    }
}

/// The program and its arguments: the profile, and at most one fixed address.
pub fn command_line(os: Os, chrome: &Path, folder: &str, target: Target) -> (PathBuf, Vec<OsString>) {
    let mut args = vec![OsString::from(format!("--profile-directory={folder}"))];
    match target {
        Target::Open => {}
        Target::Extension => args.push(EXTENSION_URL.into()),
        Target::SignIn => args.push(SIGNIN_URL.into()),
    }
    if os == Os::Mac {
        let mut all: Vec<OsString> = vec!["-n".into(), "-a".into(), chrome.into(), "--args".into()];
        all.append(&mut args);
        return (PathBuf::from("/usr/bin/open"), all);
    }
    (chrome.to_path_buf(), args)
}

/// What to start, or why not. The profile folder is looked at here, right before the start: Chrome would make a missing one, and follow a link out of its folder.
fn prepare(os: Os, var: impl Fn(&str) -> Option<OsString>, folder: &str, target: Target) -> Result<(PathBuf, Vec<OsString>), &'static str> {
    let chrome = install_places(os, &var).into_iter().find(|p| p.exists()).ok_or("no_chrome")?;
    if !user_data_dir(os, &var).is_some_and(|base| real_profile(&base, folder)) { return Err("profile_gone"); }
    Ok(command_line(os, &chrome, folder, target))
}

/// How long macOS's open gets to say that it could not launch. Short: the engine waits 10 s for the answer, and a request is up to 8 s old when it is read.
const OPEN_WAIT: Duration = Duration::from_millis(1500);

/// Whether the program ended within `wait` with a status that is not 0. Still running, or not known, is no failure.
fn failed_soon(child: &mut Child, wait: Duration) -> bool {
    let end = Instant::now() + wait;
    loop {
        match child.try_wait() {
            Ok(Some(status)) => return !status.success(),
            Ok(None) if Instant::now() < end => std::thread::sleep(Duration::from_millis(20)),
            _ => return false,
        }
    }
}

fn start(folder: &str, target: Target) -> Result<(), &'static str> {
    let (program, args) = prepare(OS, |n| std::env::var_os(n), folder, target)?;
    let mut c = Command::new(program);
    c.args(args).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
    #[cfg(unix)]
    std::os::unix::process::CommandExt::process_group(&mut c, 0);
    let mut child = c.spawn().map_err(|_| "failed")?;
    // on macOS the child is open, not Chrome: it ends at once, and its status says whether Chrome was launched
    if OS == Os::Mac && failed_soon(&mut child, OPEN_WAIT) { return Err("failed"); }
    // collected on a thread of its own: Chrome can run for days
    let _ = std::thread::Builder::new().name("chrome-wait".into()).spawn(move || { let _ = child.wait(); });
    Ok(())
}

/// The answer to send for one message from the engine, or None when it is not a Chrome request.
pub fn answer(text: &str) -> Option<String> {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).map_or(u64::MAX, |d| d.as_millis() as u64);
    answer_at(text, now, start)
}

/// A request read after its expiry starts nothing: the engine has given up on it, and its account checks are out of date.
fn answer_at(text: &str, now: u64, start: impl FnOnce(&str, Target) -> Result<(), &'static str>) -> Option<String> {
    let a = ask(text)?;
    let r = match &a.what {
        Some(_) if now >= a.expires => Err("expired"),
        Some((folder, target)) => start(folder, *target),
        None => Err("bad_request"),
    };
    Some(serde_json::json!({ "type": "desktop_chrome_opened", "rid": a.rid, "ok": r.is_ok(), "code": r.err().unwrap_or("") }).to_string())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn msg(folder: &str, target: &str) -> String {
        serde_json::json!({ "type": "desktop_chrome_open", "rid": "c1-a", "folder": folder, "target": target }).to_string()
    }

    #[test]
    fn requests_are_parsed_strictly() {
        assert_eq!(ask(&msg("Profile 1", "open")).unwrap().what, Some(("Profile 1".to_string(), Target::Open)));
        assert_eq!(ask(&msg("Default", "https://example.com")).unwrap().what, None);
        for bad in ["..", "a/b", "a\\b", "C:", "a\"b", "-x", " x", "x.", "x ", "Guest Profile", "System Profile", ""] {
            assert!(!valid_folder(bad), "{bad:?}");
            assert_eq!(ask(&msg(bad, "open")).unwrap().what, None, "{bad:?}");
        }
        assert!(ask(r#"{"type":"v2_notify"}"#).is_none());
        assert!(ask(r#"{"type":"desktop_chrome_open","rid":"a b"}"#).is_none());
    }

    #[test]
    fn an_expired_request_never_starts_chrome() {
        let at = |expires: Option<u64>| serde_json::json!({ "type": "desktop_chrome_open", "rid": "c1-a", "folder": "Default", "target": "open", "expires": expires }).to_string();
        for expires in [Some(999), Some(1000), None] {
            let reply = answer_at(&at(expires), 1000, |_, _| panic!("Chrome was started")).unwrap();
            assert!(reply.contains("\"code\":\"expired\""), "{reply}");
        }
        let mut started = false;
        let reply = answer_at(&at(Some(1001)), 1000, |_, _| { started = true; Ok(()) }).unwrap();
        assert!(started && reply.contains("\"ok\":true"), "{reply}");
    }

    #[cfg(unix)]
    #[test]
    fn only_a_quick_bad_exit_is_a_failure() {
        let run = |script: &str, ms: u64| {
            let mut child = Command::new("/bin/sh").args(["-c", script]).spawn().unwrap();
            let failed = failed_soon(&mut child, Duration::from_millis(ms));
            let _ = child.kill();
            let _ = child.wait();
            failed
        };
        assert!(run("exit 1", 10000));
        assert!(!run("exit 0", 10000));
        assert!(!run("exec sleep 30", 50));
    }

    #[test]
    fn a_missing_or_linked_profile_folder_starts_nothing() {
        let root = std::env::temp_dir().join(format!("byx-chrome-rs-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let var = |_: &str| Some(root.clone().into_os_string());
        let exe = install_places(Os::Windows, var)[0].clone();
        let base = user_data_dir(Os::Windows, var).unwrap();
        std::fs::create_dir_all(exe.parent().unwrap()).unwrap();
        std::fs::write(&exe, "").unwrap();
        std::fs::create_dir_all(base.join("Default")).unwrap();
        std::fs::create_dir_all(root.join("outside")).unwrap();
        std::fs::write(base.join("File"), "").unwrap();
        #[cfg(unix)]
        std::os::unix::fs::symlink(root.join("outside"), base.join("Linked")).unwrap();
        #[cfg(windows)]
        assert!(Command::new("cmd").args(["/c", "mklink", "/J"]).arg(base.join("Linked")).arg(root.join("outside")).status().unwrap().success());
        assert!(prepare(Os::Windows, var, "Default", Target::Open).is_ok());
        for folder in ["Profile 9", "File", "Linked"] {
            assert_eq!(prepare(Os::Windows, var, folder, Target::Open).unwrap_err(), "profile_gone", "{folder}");
        }
        std::fs::remove_dir_all(&root).unwrap();
    }

    #[test]
    fn places_and_arguments() {
        let var = |n: &str| Some(OsString::from(match n { "PATH" => "/usr/bin", "HOME" => "/home/u", _ => "root" }));
        assert_eq!(install_places(Os::Windows, var).len(), 3);
        assert_eq!(install_places(Os::Mac, var)[0], PathBuf::from("/Applications/Google Chrome.app"));
        assert_eq!(install_places(Os::Linux, var).last().unwrap(), &PathBuf::from("/opt/google/chrome/chrome"));
        let chrome = PathBuf::from("chrome");
        assert_eq!(command_line(Os::Windows, &chrome, "Profile 1", Target::Open).1, vec![OsString::from("--profile-directory=Profile 1")]);
        assert_eq!(command_line(Os::Linux, &chrome, "Default", Target::SignIn).1[1], OsString::from(SIGNIN_URL));
        let (program, args) = command_line(Os::Mac, &chrome, "Default", Target::Extension);
        assert_eq!(program, PathBuf::from("/usr/bin/open"));
        assert_eq!(args, ["-n", "-a", "chrome", "--args", "--profile-directory=Default", EXTENSION_URL].map(OsString::from).to_vec());
    }
}
