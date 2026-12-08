//! Byx Setup's own rules: the arguments, the screens, the folders it takes, the progress it shows, why a run failed and what it may delete.
//! No Tauri and no Windows call (win.rs does those), so `cargo test` checks it on any machine. Paths are Windows paths, handled as text.
use serde::{Deserialize, Serialize};

/// Byx Desktop's product name (desktop/src-tauri/tauri.conf.json): its uninstall key, its Start-menu shortcut and its start-at-login value are named after it.
pub const PRODUCT_NAME: &str = "Byx Desktop";
/// The program Byx Desktop's installer puts in the install folder: Tauri keeps the Cargo package's name (test/desktop-setup.test.js).
pub const MAIN_EXE: &str = "byx-desktop.exe";
/// Byx Desktop's data folder under %LOCALAPPDATA% (desktop/src-tauri/src/policy.rs DATA_DIR_NAME; the same test keeps the two equal).
pub const DATA_DIR_NAME: &str = "Byx Desktop";
/// A Byx Server's data folder under %LOCALAPPDATA%. Windows names are case-blind, so every spelling is this folder.
pub const SERVER_DIR_NAME: &str = "byx";
pub const UNINSTALLER: &str = "uninstall.exe";
/// The bar stops here until the installer has exited 0 and every check has passed.
pub const WAITING_CAP: u8 = 95;

pub const STILL_RUNNING: &str = "Byx is still running. Close it from the tray, then try again.";
const NO_PAYLOAD: &str = "This copy of Byx Setup holds no payload, so it can't install anything.";
const UNKNOWN_OPTION: &str = "Byx Setup doesn't know that option. Run it with no options, or with --uninstall.";
const NOT_INSTALLED: &str = "Byx isn't installed on this PC.";

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Mode { Install, Uninstall, Unknown }

/// No argument installs, `--uninstall` removes, anything else is an error. There is no automation flag.
pub fn parse_args(args: &[String]) -> Mode {
    match args {
        [] => Mode::Install,
        [a] if a == "--uninstall" => Mode::Uninstall,
        _ => Mode::Unknown,
    }
}

/// The folders of this user and this PC that the rules name.
#[derive(Debug, Clone, Default)]
pub struct Env {
    pub local_app_data: String,
    pub user_profile: String,
    /// Program Files (each of them) and the Windows folder: they need an administrator.
    pub admin_only: Vec<String>,
}

/// Byx as the HKCU uninstall key has it.
#[derive(Debug, Clone, PartialEq)]
pub struct Existing { pub location: String, pub version: String }

/// What the embedded installer puts in the install folder, counted at build time (scripts/release/lib.js payloadManifest).
#[derive(Debug, Clone, PartialEq, Deserialize)]
pub struct Manifest { pub version: String, pub files: u64, pub bytes: u64 }

// ---- paths ----------------------------------------------------------------------------------------------------------------------------------

/// A full path on a lettered drive as its parts (`C:`, then each folder), with `.` and `..` resolved and the trailing dots and spaces Windows ignores
/// dropped. None for anything else (a relative or network path, a character no file name may hold).
pub fn parts(path: &str) -> Option<Vec<String>> {
    let p = path.trim().replace('/', "\\");
    let mut chars = p.chars();
    let drive = chars.next()?;
    if !drive.is_ascii_alphabetic() || chars.next() != Some(':') { return None; }
    let rest = &p[2..];
    if !rest.is_empty() && !rest.starts_with('\\') { return None; }
    let mut out = vec![format!("{}:", drive.to_ascii_uppercase())];
    for c in rest.split('\\') {
        if c.is_empty() || c == "." { continue; }
        if c == ".." {
            if out.len() > 1 { out.pop(); }
            continue;
        }
        let c = c.trim_end_matches(&['.', ' '][..]);
        if c.is_empty() || c.chars().any(|x| x.is_control() || "<>:\"|?*".contains(x)) { return None; }
        out.push(c.to_string());
    }
    Some(out)
}

fn render(p: &[String]) -> String {
    if p.len() == 1 { format!("{}\\", p[0]) } else { p.join("\\") }
}

/// True when `child` is `parent` or lies inside it (case-blind, as Windows names are).
pub fn within(child: &str, parent: &str) -> bool {
    match (parts(child), parts(parent)) {
        (Some(c), Some(p)) => c.len() >= p.len() && c.iter().zip(&p).all(|(a, b)| a.to_lowercase() == b.to_lowercase()),
        _ => false,
    }
}

pub fn same_path(a: &str, b: &str) -> bool { within(a, b) && within(b, a) }

pub fn join(base: &str, name: &str) -> String { format!("{}\\{}", base.trim_end_matches('\\'), name) }

/// %LOCALAPPDATA%\Programs\Byx.
pub fn default_folder(env: &Env) -> String { join(&join(&env.local_app_data, "Programs"), "Byx") }

/// The uninstall key's InstallLocation as a plain path (Tauri's installer writes it in quotes).
pub fn install_location(raw: &str) -> Option<String> {
    let p = parts(raw.trim().trim_matches('"'))?;
    if p.len() < 2 { return None; }
    Some(render(&p))
}

/// What a folder holds now.
#[derive(Debug, Clone, Copy, PartialEq)]
pub enum FolderKind { Missing, Empty, ByxInstall, Occupied }

#[derive(Debug, Clone, Copy, PartialEq)]
pub enum Refusal { NotLocal, DriveRoot, ServerData, DesktopData, AdminOnly, NotEmpty }

impl Refusal {
    pub fn message(self) -> &'static str {
        match self {
            Refusal::NotLocal => "Type a full folder path on a local drive.",
            Refusal::DriveRoot => "Byx can't go straight into a drive. Choose a folder.",
            Refusal::ServerData => "That is the Byx Server's data folder. Choose another one.",
            Refusal::DesktopData => "That is Byx Desktop's data folder. Choose another one.",
            Refusal::AdminOnly => "That folder needs an administrator. Choose one of your own.",
            Refusal::NotEmpty => "That folder isn't empty. Choose an empty or new one.",
        }
    }
}

/// The folder as Setup would use it, or why it won't.
pub fn check_folder(folder: &str, kind: FolderKind, env: &Env) -> Result<String, Refusal> {
    let p = parts(folder).ok_or(Refusal::NotLocal)?;
    if p.len() < 2 { return Err(Refusal::DriveRoot); }
    let f = render(&p);
    if within(&f, &join(&env.local_app_data, SERVER_DIR_NAME)) { return Err(Refusal::ServerData); }
    if within(&f, &join(&env.local_app_data, DATA_DIR_NAME)) { return Err(Refusal::DesktopData); }
    if env.admin_only.iter().any(|a| within(&f, a)) { return Err(Refusal::AdminOnly); }
    if kind == FolderKind::Occupied { return Err(Refusal::NotEmpty); }
    Ok(f)
}

// ---- running, progress, checks and causes -------------------------------------------------------------------------------------------------

/// True when one of these running programs is Byx Desktop. Any folder counts: the installer's silent mode closes it by name, and Setup never lets
/// a running Byx be closed that way.
pub fn byx_running(images: &[String]) -> bool {
    images.iter().any(|i| i.rsplit(|c: char| c == '\\' || c == '/').next().is_some_and(|n| n.eq_ignore_ascii_case(MAIN_EXE)))
}

/// What a poll of a running install sees: only what THIS run has written.
#[derive(Debug, Clone, Default)]
pub struct Observed { pub files: u64, pub bytes: u64, pub exe: bool, pub shortcut: bool, pub registered: bool, pub last_file: String }

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Tag { Done, Run, Wait }

#[derive(Debug, Clone, PartialEq)]
pub struct Progress { pub percent: u8, pub steps: [Tag; 4], pub detail: String }

impl Default for Progress {
    fn default() -> Self { Progress { percent: 0, steps: [Tag::Run, Tag::Wait, Tag::Wait, Tag::Wait], detail: String::new() } }
}

impl Progress {
    /// The files and bytes written against the manifest, never past WAITING_CAP and never backwards. A step is ticked only after the ones before it.
    pub fn observe(&mut self, o: &Observed, m: &Manifest) {
        let share = |n: u64, of: u64| if of == 0 { 0.0 } else { (n as f64 / of as f64).min(1.0) };
        let done = (share(o.files, m.files) + share(o.bytes, m.bytes)) / 2.0;
        self.percent = self.percent.max(((done * f64::from(WAITING_CAP)) as u8).min(WAITING_CAP));
        let evidence = [o.exe, m.files > 0 && (o.files >= m.files || o.bytes >= m.bytes), o.shortcut, o.registered];
        let ticked = evidence.iter().take_while(|e| **e).count();
        let ticked = ticked.max(self.steps.iter().take_while(|s| **s == Tag::Done).count());
        for (i, s) in self.steps.iter_mut().enumerate() {
            *s = if i < ticked { Tag::Done } else if i == ticked { Tag::Run } else { Tag::Wait };
        }
        if !o.last_file.is_empty() { self.detail = o.last_file.clone(); }
    }
}

/// How an install or a removal ended.
#[derive(Debug, Clone, Default)]
pub struct Report {
    /// Byx was running, so nothing was started.
    pub running: bool,
    /// The installer's or uninstaller's exit code; None when it never ran.
    pub exit: Option<i32>,
    /// The folder refused a write.
    pub denied: bool,
    /// The drive has less free space than the install needs.
    pub no_space: bool,
    /// The checks that did not pass, and any other raw error, as lines for the detail box.
    pub failed: Vec<String>,
}

impl Report {
    pub fn passed(&self) -> bool { !self.running && !self.denied && !self.no_space && self.exit == Some(0) && self.failed.is_empty() }
}

/// The checks after an install: the program, the Start-menu shortcut, and the uninstall key naming this folder.
pub fn failed_checks(exe: bool, shortcut: bool, key_location: Option<&str>, folder: &str) -> Vec<String> {
    let mut out = Vec::new();
    if !exe { out.push(format!("missing: {MAIN_EXE}")); }
    if !shortcut { out.push("missing: Start menu shortcut".to_string()); }
    match key_location.and_then(install_location) {
        None => out.push("missing: uninstall key".to_string()),
        Some(l) if !same_path(&l, folder) => out.push(format!("uninstall key names another folder: {l}")),
        Some(_) => {}
    }
    out
}

/// One plain cause, and the raw detail under it. `tool` is "installer" or "uninstaller".
pub fn classify(r: &Report, folder: &str, tool: &str) -> (String, String) {
    let exit = r.exit.map_or_else(|| "unknown".to_string(), |c| c.to_string());
    let cause = if r.running {
        STILL_RUNNING.to_string()
    } else if r.denied {
        format!("Setup has no permission to write to {folder}.")
    } else if r.no_space {
        "There isn't enough disk space.".to_string()
    } else {
        format!("The {tool} stopped (exit {exit}).")
    };
    let mut raw = vec![match r.exit { Some(c) => format!("nsis exit {c}"), None => "nsis did not run".to_string() }];
    if r.running { raw.push(format!("running: {MAIN_EXE}")); }
    raw.extend(r.failed.iter().cloned());
    (cause, raw.join(" · "))
}

// ---- data removal ----------------------------------------------------------------------------------------------------------------------------

/// The folder Setup was asked to delete, as the disk has it.
#[derive(Debug, Clone)]
pub struct DataFolder {
    pub path: String,
    /// Where it really is, and where %LOCALAPPDATA% really is (links followed).
    pub resolved: String,
    pub base_resolved: String,
    /// The folder itself is a junction or a symlink.
    pub is_link: bool,
}

/// The one folder Setup may delete is %LOCALAPPDATA%\Byx Desktop: a real folder inside %LOCALAPPDATA% that neither is nor contains a Server's data,
/// a coding CLI's folder or a project folder.
pub fn may_remove_data(env: &Env, d: &DataFolder, projects: &[String]) -> Result<(), String> {
    if !same_path(&d.path, &join(&env.local_app_data, DATA_DIR_NAME)) { return Err("it is not Byx Desktop's data folder".into()); }
    if d.is_link { return Err("it is a junction or a symlink".into()); }
    if !same_path(&d.resolved, &join(&d.base_resolved, DATA_DIR_NAME)) { return Err("it leads somewhere else".into()); }
    let mut keep = vec![join(&env.local_app_data, SERVER_DIR_NAME)];
    keep.extend([".claude", ".codex", ".copilot"].iter().map(|n| join(&env.user_profile, n)));
    keep.extend(projects.iter().cloned());
    for k in &keep {
        if within(k, &d.path) || within(k, &d.resolved) { return Err(format!("it holds {k}")); }
    }
    Ok(())
}

// ---- the screens -----------------------------------------------------------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Screen { Welcome, Installing, Done, Uninstall, Removing, Removed, Error }

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum Work { Install, Uninstall }

#[derive(Debug, Clone)]
pub struct Failure { pub title: &'static str, pub cause: String, pub raw: String, pub retry: Option<Work> }

/// Everything the window draws.
#[derive(Debug, Clone, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct View {
    pub screen: Screen,
    pub version: String,
    pub folder: String,
    pub installed: bool,
    pub can_install: bool,
    pub note: String,
    pub start_at_login: bool,
    pub percent: u8,
    pub steps: [Tag; 4],
    pub detail: String,
    pub remove_data: bool,
    pub error_title: String,
    pub cause: String,
    pub raw: String,
    pub retry: Option<Work>,
}

#[derive(Debug)]
pub struct Setup {
    pub mode: Mode,
    pub env: Env,
    pub existing: Option<Existing>,
    pub payload: Option<Manifest>,
    pub screen: Screen,
    pub folder: String,
    /// The Done screen's box: ticked on a first install, and as the PC has it on a reinstall.
    pub start_at_login: bool,
    pub remove_data: bool,
    pub progress: Progress,
    pub note: String,
    pub failure: Option<Failure>,
}

impl Setup {
    pub fn new(mode: Mode, env: Env, existing: Option<Existing>, payload: Option<Manifest>, login_on: bool) -> Setup {
        let folder = existing.as_ref().map_or_else(|| default_folder(&env), |e| e.location.clone());
        let start_at_login = existing.is_none() || login_on;
        let mut s = Setup { mode, env, existing, payload, screen: Screen::Welcome, folder, start_at_login, remove_data: false, progress: Progress::default(), note: String::new(), failure: None };
        match mode {
            Mode::Unknown => s.fail("Byx wasn't installed", UNKNOWN_OPTION.into(), "unknown option".into(), None),
            Mode::Uninstall if s.existing.is_none() => s.fail("Byx wasn't removed", NOT_INSTALLED.into(), "no uninstall key".into(), None),
            Mode::Uninstall => s.screen = Screen::Uninstall,
            Mode::Install if s.payload.is_none() => s.fail("Byx wasn't installed", NO_PAYLOAD.into(), "no payload: BYX_SETUP_PAYLOAD was not set at build time".into(), None),
            Mode::Install => s.note = s.newer_installed().unwrap_or_default(),
        }
        s
    }

    fn fail(&mut self, title: &'static str, cause: String, raw: String, retry: Option<Work>) {
        self.screen = Screen::Error;
        self.failure = Some(Failure { title, cause, raw, retry });
    }

    /// The message that blocks an install over a newer Byx.
    pub fn newer_installed(&self) -> Option<String> {
        let (e, p) = (self.existing.as_ref()?, self.payload.as_ref()?);
        let parse = |v: &str| semver::Version::parse(v.trim().trim_start_matches('v')).ok();
        if parse(&e.version)? <= parse(&p.version)? { return None; }
        Some(format!("A newer Byx ({}) is already installed. This Setup holds {}, so it won't replace it.", e.version, p.version))
    }

    fn retrying(&self, w: Work) -> bool { self.screen == Screen::Error && self.failure.as_ref().is_some_and(|f| f.retry == Some(w)) }

    /// A folder the person chose. An existing install's folder can't be changed.
    pub fn set_folder(&mut self, folder: &str, kind: FolderKind) {
        if self.screen != Screen::Welcome || self.existing.is_some() { return; }
        self.folder = folder.trim().to_string();
        self.note = check_folder(folder, kind, &self.env).err().map(|r| r.message().to_string()).unwrap_or_default();
    }

    /// Install, Reinstall or Try again: the folder to install into, or None when nothing may start (the view says why).
    pub fn start_install(&mut self, typed: &str, kind: FolderKind) -> Option<String> {
        if !(self.screen == Screen::Welcome || self.retrying(Work::Install)) || self.payload.is_none() { return None; }
        if let Some(n) = self.newer_installed() { self.note = n; return None; }
        // Try again into the same folder: what is in it now is what the failed run left there
        let kind = if kind == FolderKind::Occupied && self.retrying(Work::Install) && same_path(typed, &self.folder) { FolderKind::ByxInstall } else { kind };
        let folder = match &self.existing {
            Some(e) => e.location.clone(),
            None => match check_folder(typed, kind, &self.env) {
                Ok(f) => f,
                Err(r) => {
                    self.screen = Screen::Welcome;
                    self.folder = typed.trim().to_string();
                    self.note = r.message().to_string();
                    return None;
                }
            },
        };
        self.folder = folder.clone();
        self.note.clear();
        self.failure = None;
        self.progress = Progress::default();
        self.screen = Screen::Installing;
        Some(folder)
    }

    pub fn observe(&mut self, o: &Observed) {
        if self.screen != Screen::Installing { return; }
        if let Some(m) = &self.payload { self.progress.observe(o, m); }
    }

    pub fn finish_install(&mut self, r: &Report) {
        if self.screen != Screen::Installing { return; }
        if r.passed() {
            self.progress.percent = 100;
            self.progress.steps = [Tag::Done; 4];
            self.screen = Screen::Done;
        } else {
            let (cause, raw) = classify(r, &self.folder, "installer");
            self.fail("Byx wasn't installed", cause, raw, Some(Work::Install));
        }
    }

    /// The "Remove Byx" link.
    pub fn show_uninstall(&mut self) {
        if self.screen == Screen::Welcome && self.existing.is_some() { self.screen = Screen::Uninstall; }
    }

    /// Cancel on the Remove screen: back to Welcome, or true (close Setup) when it was started to remove Byx.
    pub fn cancel_uninstall(&mut self) -> bool {
        if self.screen != Screen::Uninstall { return false; }
        if self.mode == Mode::Uninstall { return true; }
        self.screen = Screen::Welcome;
        false
    }

    pub fn start_uninstall(&mut self, remove_data: bool) -> Option<String> {
        if !(self.screen == Screen::Uninstall || self.retrying(Work::Uninstall)) { return None; }
        let folder = self.existing.as_ref()?.location.clone();
        self.remove_data = remove_data;
        self.failure = None;
        self.note.clear();
        self.screen = Screen::Removing;
        Some(folder)
    }

    /// `kept`: why the data folder is still there although the box was ticked.
    pub fn finish_uninstall(&mut self, r: &Report, kept: Option<String>) {
        if self.screen != Screen::Removing { return; }
        if r.passed() {
            self.note = match kept {
                Some(why) => format!("Your chats, memory and settings were kept: {why}."),
                None if self.remove_data => "Byx's chats, memory and settings are gone too.".into(),
                None => "Your chats, memory and settings are still on this PC.".into(),
            };
            self.screen = Screen::Removed;
        } else {
            let (cause, raw) = classify(r, &self.folder, "uninstaller");
            self.fail("Byx wasn't removed", cause, raw, Some(Work::Uninstall));
        }
    }

    pub fn can_close(&self) -> bool { !matches!(self.screen, Screen::Installing | Screen::Removing) }

    /// What "Copy details" puts on the clipboard.
    pub fn details(&self) -> String {
        match &self.failure {
            Some(f) => format!("Byx Setup {}\n{}\n{}\nfolder: {}", self.version(), f.cause, f.raw, self.folder),
            None => String::new(),
        }
    }

    fn version(&self) -> String { self.payload.as_ref().map_or_else(|| env!("CARGO_PKG_VERSION").to_string(), |m| m.version.clone()) }

    pub fn view(&self) -> View {
        let f = self.failure.as_ref();
        View {
            screen: self.screen,
            version: self.version(),
            folder: self.folder.clone(),
            installed: self.existing.is_some(),
            can_install: self.payload.is_some() && self.newer_installed().is_none(),
            note: self.note.clone(),
            start_at_login: self.start_at_login,
            percent: self.progress.percent,
            steps: self.progress.steps,
            detail: self.progress.detail.clone(),
            remove_data: self.remove_data,
            error_title: f.map(|f| f.title.to_string()).unwrap_or_default(),
            cause: f.map(|f| f.cause.clone()).unwrap_or_default(),
            raw: f.map(|f| f.raw.clone()).unwrap_or_default(),
            retry: f.and_then(|f| f.retry),
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    const LOCAL: &str = r"C:\Users\you\AppData\Local";

    fn env() -> Env {
        Env { local_app_data: LOCAL.into(), user_profile: r"C:\Users\you".into(), admin_only: vec![r"C:\Program Files".into(), r"C:\Program Files (x86)".into(), r"C:\Windows".into()] }
    }
    fn manifest() -> Manifest { Manifest { version: "2.0.0".into(), files: 100, bytes: 1000 } }
    fn fresh() -> Setup { Setup::new(Mode::Install, env(), None, Some(manifest()), false) }
    fn installed(version: &str) -> Setup {
        Setup::new(Mode::Install, env(), Some(Existing { location: r"D:\Apps\Byx".into(), version: version.into() }), Some(manifest()), false)
    }
    fn good() -> Report { Report { exit: Some(0), ..Report::default() } }
    fn everything() -> Observed { Observed { files: 500, bytes: 5000, exe: true, shortcut: true, registered: true, last_file: "node\\node.exe".into() } }

    #[test]
    fn progress_never_reaches_100_before_checks_pass() {
        let mut s = fresh();
        s.start_install(&default_folder(&env()), FolderKind::Missing).unwrap();
        s.observe(&Observed { files: 50, bytes: 500, exe: true, ..Observed::default() });
        assert_eq!(s.view().percent, 47);
        assert_eq!(s.view().steps, [Tag::Done, Tag::Run, Tag::Wait, Tag::Wait]);
        s.observe(&everything());
        assert_eq!(s.view().percent, WAITING_CAP);
        s.observe(&Observed::default());
        assert_eq!(s.view().percent, WAITING_CAP, "never backwards");
        s.finish_install(&Report { exit: Some(0), failed: vec!["missing: uninstall key".into()], ..Report::default() });
        assert_eq!(s.screen, Screen::Error);
        assert!(s.view().percent <= WAITING_CAP);
        assert!(s.start_install(&default_folder(&env()), FolderKind::Empty).is_some());
        s.finish_install(&good());
        assert_eq!((s.screen, s.view().percent), (Screen::Done, 100));
    }

    #[test]
    fn close_refused_while_installing() {
        let mut s = fresh();
        assert!(s.can_close());
        s.start_install(&default_folder(&env()), FolderKind::Missing).unwrap();
        assert!(!s.can_close());
        s.finish_install(&good());
        assert!(s.can_close());
        let mut r = installed("2.0.0");
        r.show_uninstall();
        r.start_uninstall(false).unwrap();
        assert!(!r.can_close());
        r.finish_uninstall(&good(), None);
        assert_eq!(r.screen, Screen::Removed);
        assert!(r.can_close());
    }

    #[test]
    fn unknown_flag_goes_to_error() {
        let a = |v: &[&str]| parse_args(&v.iter().map(|s| s.to_string()).collect::<Vec<_>>());
        assert_eq!(a(&[]), Mode::Install);
        assert_eq!(a(&["--uninstall"]), Mode::Uninstall);
        for bad in [&["--silent"][..], &["/S"], &["--update"], &["--uninstall", "--yes"]] { assert_eq!(a(bad), Mode::Unknown); }
        let s = Setup::new(Mode::Unknown, env(), None, Some(manifest()), false);
        assert_eq!(s.screen, Screen::Error);
        assert_eq!(s.view().retry, None);
    }

    #[test]
    fn a_build_without_a_payload_says_so_and_uninstall_needs_an_install() {
        let s = Setup::new(Mode::Install, env(), None, None, false);
        assert_eq!(s.screen, Screen::Error);
        assert!(s.view().cause.contains("no payload"));
        assert_eq!(Setup::new(Mode::Uninstall, env(), None, None, false).screen, Screen::Error);
    }

    #[test]
    fn default_folder_is_programs_byx() {
        assert_eq!(default_folder(&env()), r"C:\Users\you\AppData\Local\Programs\Byx");
        assert_eq!(fresh().view().folder, default_folder(&env()));
        assert_eq!(check_folder(&default_folder(&env()), FolderKind::Missing, &env()), Ok(default_folder(&env())));
    }

    #[test]
    fn refuses_server_data_folder_any_case() {
        for f in [r"C:\Users\you\AppData\Local\byx", r"c:\users\you\appdata\local\BYX\", r"C:/Users/you/AppData/Local/Byx", r"C:\Users\you\AppData\Local\Programs\..\byx", r"C:\Users\you\AppData\Local\byx. ", r"C:\Users\you\AppData\Local\byx\app"] {
            assert_eq!(check_folder(f, FolderKind::Empty, &env()), Err(Refusal::ServerData), "{f}");
        }
        assert_eq!(check_folder(r"C:\Users\you\AppData\Local\Byx Desktop", FolderKind::Missing, &env()), Err(Refusal::DesktopData));
    }

    #[test]
    fn refuses_drive_roots_admin_folders_occupied_folders_and_odd_paths() {
        for (f, kind, why) in [
            (r"C:\", FolderKind::Occupied, Refusal::DriveRoot), ("D:", FolderKind::Empty, Refusal::DriveRoot),
            (r"C:\Program Files\Byx", FolderKind::Missing, Refusal::AdminOnly), (r"c:\program files (x86)", FolderKind::Occupied, Refusal::AdminOnly), (r"C:\Windows\Byx", FolderKind::Missing, Refusal::AdminOnly),
            (r"D:\Stuff", FolderKind::Occupied, Refusal::NotEmpty),
            (r"Byx", FolderKind::Missing, Refusal::NotLocal), (r"\\device-a\share\Byx", FolderKind::Missing, Refusal::NotLocal), ("C:\\a\"b", FolderKind::Missing, Refusal::NotLocal),
        ] {
            assert_eq!(check_folder(f, kind, &env()), Err(why), "{f}");
        }
        assert!(check_folder(r"D:\My Apps\Byx", FolderKind::ByxInstall, &env()).is_ok());
        let mut s = fresh();
        assert_eq!(s.start_install(r"C:\Windows", FolderKind::Occupied), None);
        assert_eq!(s.screen, Screen::Welcome);
        assert_eq!(s.view().note, Refusal::AdminOnly.message());
    }

    #[test]
    fn existing_install_location_wins_and_newer_blocks() {
        let mut same = installed("2.0.0");
        assert!(same.view().installed && same.view().can_install);
        same.set_folder(r"D:\Elsewhere", FolderKind::Empty);
        assert_eq!(same.start_install(r"D:\Elsewhere", FolderKind::Empty), Some(r"D:\Apps\Byx".to_string()));
        assert!(installed("1.9.0").view().can_install);
        let mut newer = installed("2.1.0");
        assert!(!newer.view().can_install);
        assert!(newer.view().note.contains("is already installed"));
        assert_eq!(newer.start_install(r"D:\Apps\Byx", FolderKind::ByxInstall), None);
        assert_eq!(newer.screen, Screen::Welcome);
        assert_eq!(install_location("\"D:\\Apps\\Byx\""), Some(r"D:\Apps\Byx".to_string()));
        assert_eq!(install_location(""), None);
    }

    #[test]
    fn remove_byx_link_opens_uninstall_and_cancel_goes_back() {
        let mut s = installed("2.0.0");
        s.show_uninstall();
        assert_eq!(s.screen, Screen::Uninstall);
        assert!(!s.cancel_uninstall());
        assert_eq!(s.screen, Screen::Welcome);
        let mut u = Setup::new(Mode::Uninstall, env(), s.existing.clone(), None, false);
        assert!(u.cancel_uninstall(), "started with --uninstall: Cancel closes");
        let mut f = fresh();
        f.show_uninstall();
        assert_eq!(f.screen, Screen::Welcome);
    }

    #[test]
    fn a_running_byx_gets_the_plain_message_and_try_again() {
        assert!(byx_running(&[r"D:\Apps\Byx\BYX-DESKTOP.EXE".to_string()]));
        assert!(!byx_running(&[r"C:\Windows\explorer.exe".to_string()]));
        let mut s = installed("2.0.0");
        s.start_install("", FolderKind::ByxInstall).unwrap();
        s.finish_install(&Report { running: true, ..Report::default() });
        assert_eq!(s.view().cause, STILL_RUNNING);
        assert_eq!(s.view().retry, Some(Work::Install));
        assert!(s.start_install("", FolderKind::ByxInstall).is_some(), "Try again runs the step that failed");
        let mut u = installed("2.0.0");
        u.show_uninstall();
        u.start_uninstall(true).unwrap();
        u.finish_uninstall(&Report { running: true, ..Report::default() }, None);
        assert_eq!((u.view().cause.as_str(), u.view().retry), (STILL_RUNNING, Some(Work::Uninstall)));
        assert!(u.start_uninstall(true).is_some());
    }

    #[test]
    fn try_again_takes_the_folder_the_failed_run_half_filled() {
        let mut s = fresh();
        let f = default_folder(&env());
        s.start_install(&f, FolderKind::Missing).unwrap();
        s.finish_install(&Report { exit: Some(2), ..Report::default() });
        assert_eq!(s.start_install(&f, FolderKind::Occupied), Some(f.clone()));
        s.finish_install(&Report { exit: Some(2), ..Report::default() });
        assert_eq!(s.start_install(r"D:\Stuff", FolderKind::Occupied), None, "another folder is judged afresh");
    }

    #[test]
    fn causes_are_plain_and_keep_the_raw_detail() {
        let f = r"D:\Apps\Byx";
        assert_eq!(classify(&Report { denied: true, ..Report::default() }, f, "installer").0, r"Setup has no permission to write to D:\Apps\Byx.");
        assert_eq!(classify(&Report { no_space: true, ..Report::default() }, f, "installer").0, "There isn't enough disk space.");
        let (cause, raw) = classify(&Report { exit: Some(2), failed: failed_checks(false, true, None, f), ..Report::default() }, f, "installer");
        assert_eq!(cause, "The installer stopped (exit 2).");
        assert_eq!(raw, "nsis exit 2 · missing: byx-desktop.exe · missing: uninstall key");
        assert!(failed_checks(true, true, Some("\"d:\\apps\\byx\""), f).is_empty());
        assert_eq!(failed_checks(true, true, Some(r"C:\Other"), f).len(), 1);
    }

    #[test]
    fn data_removal_only_byx_desktop_not_junction() {
        let at = |name: &str| format!(r"{LOCAL}\{name}");
        let folder = |p: String| DataFolder { path: p.clone(), resolved: p, base_resolved: LOCAL.into(), is_link: false };
        let ok = folder(at(DATA_DIR_NAME));
        assert_eq!(may_remove_data(&env(), &ok, &[r"C:\Users\you\projects".into()]), Ok(()));
        for p in [at("byx"), at("BYX"), at("Programs"), LOCAL.to_string(), r"C:\Users\you\.claude".into(), r"C:\Users\you\.codex".into(), r"C:\Users\you\.copilot".into()] {
            assert!(may_remove_data(&env(), &folder(p.clone()), &[]).is_err(), "{p}");
        }
        assert!(may_remove_data(&env(), &DataFolder { is_link: true, ..ok.clone() }, &[]).is_err(), "a junction");
        for to in [r"C:\Users\you\.claude".to_string(), at("byx"), r"D:\data".into()] {
            assert!(may_remove_data(&env(), &DataFolder { resolved: to.clone(), ..ok.clone() }, &[]).is_err(), "leads to {to}");
        }
        for project in [at(r"Byx Desktop\work\app"), at(DATA_DIR_NAME)] {
            assert!(may_remove_data(&env(), &ok, &[project.clone()]).is_err(), "{project}");
        }
        let mut odd = env();
        odd.user_profile = at(DATA_DIR_NAME);
        assert!(may_remove_data(&odd, &ok, &[]).is_err(), "it would hold .claude");
    }
}
