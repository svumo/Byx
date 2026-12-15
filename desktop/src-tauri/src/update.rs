//! Updates (spec 11; desktop/RELEASING.md): Byx Desktop asks its release file on GitHub once when it starts and then at most every 6 hours while it is
//! open (policy::update_check_due; the switch is Settings > Updates, saved in update-check.json), and when the person chooses "Check for updates" in the
//! tray. All from Rust: the window has no updater permission, it only asks this state what it knows (update_status) and asks for the install
//! (install_update, which takes no version or address). The endpoint (the fixed desktop-updates release's latest.json) and the public key come from
//! tauri.conf.json (plugins.updater) and are compiled in. The updater checks the Ed25519 signature of every download and, with requireSignedVersion,
//! that the signature was made for the version latest.json announces; the shell refuses any version that is not newer than the installed one
//! (policy::offer_is_newer) before it downloads. An automatic check only remembers what it found (a newer version is the "offer"); nothing is
//! downloaded or installed until the person asks, from the banner in What's new or from the tray.
//! Installing stops the engine first (on Windows every running chat with it; on Linux the chats keep running in tmux and the new engine re-attaches
//! them); the person is asked before that. Linux (.deb, .rpm): the package is installed by pkexec, behind the polkit password prompt, never by the
//! plugin's own fallbacks (a password typed into a zenity box and handed to sudo); desktop/RELEASING.md, "Linux updates".
use std::path::PathBuf;
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, SystemTime, UNIX_EPOCH};
use tauri::AppHandle;
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

use crate::{engine, policy};

const QUIT_GRACE: Duration = Duration::from_secs(3);
/// The automatic check waits this long after start (the engine and the window come first), then looks once a minute whether it is due.
const FIRST_WAIT: Duration = Duration::from_secs(30);
const TICK: Duration = Duration::from_secs(60);
const SWITCH_FILE: &str = "update-check.json";
/// The updater plugin has no timeout of its own: without these a request that hangs would hold the claim for ever.
const CHECK_TIMEOUT: Duration = Duration::from_secs(60);
const DOWNLOAD_TIMEOUT: Duration = Duration::from_secs(15 * 60);
const BUSY_TEXT: &str = "An update is already in progress.";
const LOOKING_TEXT: &str = "Byx is already looking for a new version.";

/// Where an install was started: the window's banner (errors before anything is stopped go to the banner) or the tray (they go to a dialog, as always).
#[derive(Clone, Copy, PartialEq, Eq)]
enum Origin { Window, Tray }

#[derive(Clone, Copy, PartialEq, Eq, Debug)]
enum Phase { Idle, Checking, Asking, Downloading, Installing, Failed }

impl Phase {
    fn name(self) -> &'static str {
        match self {
            Phase::Idle => "idle",
            Phase::Checking => "checking",
            Phase::Asking => "asking",
            Phase::Downloading => "downloading",
            Phase::Installing => "installing",
            Phase::Failed => "failed",
        }
    }
}

struct Offer { version: String, notes: String }

struct Inner {
    auto: bool,
    offer: Option<Offer>,
    phase: Phase,
    done: u64,
    total: Option<u64>,
    error: Option<String>,
    /// whether the current (or last) claim is the automatic check's
    by_auto: bool,
    /// wall-clock seconds of the last automatic try; in memory only, so each start checks once
    last_try: Option<u64>,
}

/// What the shell knows about updates: the switch, the newer version found (if any) and what an install is doing. One for the app (managed state).
pub struct UpdateState {
    inner: Mutex<Inner>,
    file: PathBuf,
}

/// A check or an install in progress, from UpdateState::claim or claim_auto. Dropping it puts the phase back to idle, so an early return or a panic
/// cannot leave it busy; fail() ends it as failed instead.
struct Claim {
    st: Arc<UpdateState>,
    armed: bool,
}

impl Claim {
    fn fail(mut self, why: &str) {
        let mut g = self.st.lock();
        g.phase = Phase::Failed;
        g.error = Some(why.to_string());
        drop(g);
        // failed is already free to claim again: the drop must not touch the phase, which may be the next claim's by then
        self.armed = false;
    }
}

impl Drop for Claim {
    fn drop(&mut self) {
        if self.armed { self.st.lock().phase = Phase::Idle; }
    }
}

fn unix_now() -> u64 {
    SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_secs()).unwrap_or(0)
}

impl UpdateState {
    /// The switch is read from <folder>/update-check.json; missing or unreadable means on.
    pub fn open(folder: PathBuf) -> UpdateState {
        let file = folder.join(SWITCH_FILE);
        let auto = std::fs::read_to_string(&file).ok()
            .and_then(|t| serde_json::from_str::<serde_json::Value>(&t).ok())
            .and_then(|v| v.get("auto").and_then(|a| a.as_bool()))
            .unwrap_or(true);
        UpdateState { inner: Mutex::new(Inner { auto, offer: None, phase: Phase::Idle, done: 0, total: None, error: None, by_auto: false, last_try: None }), file }
    }

    fn lock(&self) -> MutexGuard<'_, Inner> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner())
    }

    /// What update_status answers (no network): { auto, version, notes, phase, percent, error }.
    pub fn status(&self) -> serde_json::Value {
        let g = self.lock();
        let percent = match g.total {
            Some(t) if t > 0 && g.phase == Phase::Downloading => Some((g.done.saturating_mul(100) / t).min(100)),
            _ => None,
        };
        serde_json::json!({
            "auto": g.auto,
            "version": g.offer.as_ref().map(|o| o.version.clone()),
            "notes": g.offer.as_ref().map(|o| o.notes.clone()).unwrap_or_default(),
            "phase": g.phase.name(),
            "percent": percent,
            "error": g.error,
        })
    }

    /// Saves the switch (a temporary file, then a rename) and answers the saved value. Turning it off stops automatic requests only: a version already found
    /// stays shown, and the tray still checks.
    pub fn set_auto(&self, on: bool) -> Result<bool, String> {
        let text = serde_json::json!({ "auto": on }).to_string();
        // held across the write and the rename: two saves cannot share the temporary file, and the file always says what memory says
        let mut g = self.lock();
        write_switch(&self.file, &text).map_err(|e| format!("could not save the setting: {e}"))?;
        g.auto = on;
        Ok(on)
    }

    /// The way into a check or an install for the tray and the window: idle or failed becomes checking, under the lock, or nothing changes and the answer is
    /// what to tell the person. The automatic check claims the same phase (claim_auto), so two can never run together.
    fn claim(self: &Arc<Self>) -> Result<Claim, &'static str> {
        let mut g = self.lock();
        if !matches!(g.phase, Phase::Idle | Phase::Failed) {
            return Err(if g.phase == Phase::Checking && g.by_auto { LOOKING_TEXT } else { BUSY_TEXT });
        }
        g.phase = Phase::Checking;
        g.by_auto = false;
        g.error = None;
        g.done = 0;
        g.total = None;
        Ok(Claim { st: Arc::clone(self), armed: true })
    }

    /// The automatic check's claim: due by policy::update_check_due and idle. Not while failed: the banner's error and Try again stay until the person
    /// acts. The try is counted when it starts, so a failed check waits as long as a good one.
    fn claim_auto(self: &Arc<Self>, now: u64) -> Option<Claim> {
        let mut g = self.lock();
        if !policy::update_check_due(g.auto, g.last_try, now) { return None; }
        if g.phase != Phase::Idle { return None; }
        g.phase = Phase::Checking;
        g.by_auto = true;
        g.last_try = Some(now);
        Some(Claim { st: Arc::clone(self), armed: true })
    }

    fn has_offer(&self) -> bool { self.lock().offer.is_some() }
    fn set_phase(&self, p: Phase) { self.lock().phase = p; }
    fn clear_offer(&self) { self.lock().offer = None; }
    fn set_offer(&self, version: &str, notes: &str) { self.lock().offer = Some(Offer { version: version.to_string(), notes: notes.to_string() }); }
    fn start_download(&self) { let mut g = self.lock(); g.phase = Phase::Downloading; g.done = 0; g.total = None; }
    fn progress(&self, chunk: usize, total: Option<u64>) { let mut g = self.lock(); g.done = g.done.saturating_add(chunk as u64); g.total = total; }
}

fn write_switch(p: &std::path::Path, text: &str) -> std::io::Result<()> {
    if let Some(d) = p.parent() { std::fs::create_dir_all(d)?; }
    let tmp = p.with_extension("tmp");
    {
        use std::io::Write;
        let mut f = std::fs::File::create(&tmp)?;
        f.write_all(text.as_bytes())?;
        f.sync_all()?;
    }
    std::fs::rename(&tmp, p)
}

fn state(app: &AppHandle) -> Option<Arc<UpdateState>> {
    app.try_state::<Arc<UpdateState>>().map(|s| Arc::clone(&s))
}

fn tell(app: &AppHandle, kind: MessageDialogKind, text: String) {
    app.dialog().message(text).title("Byx update").kind(kind).show(|_| {});
}

fn note(app: &AppHandle, line: &str) {
    if let Some(e) = app.try_state::<Arc<engine::Engine>>() { e.note_line(line); }
}

/// One look at the update channel.
async fn look(app: &AppHandle) -> Result<Option<tauri_plugin_updater::Update>, tauri_plugin_updater::Error> {
    app.updater_builder().timeout(CHECK_TIMEOUT).build()?.check().await
}

/// The tray's "Check for updates": checks the update channel and offers what it finds. Runs on Tauri's async runtime; dialogs never block the event loop.
pub fn check_now(app: &AppHandle) {
    let Some(st) = state(app) else { return };
    match st.claim() {
        Ok(claim) => { tauri::async_runtime::spawn(flow(app.clone(), claim, Origin::Tray)); }
        Err(busy) => tell(app, MessageDialogKind::Info, busy.into()),
    }
}

/// The window's "Download and install" (install_update): nothing is passed in; the feed is read again and decides. Answers at once; the rest runs on its own.
pub fn install_from_window(app: &AppHandle) -> Result<(), String> {
    let st = state(app).ok_or("Updates are not available.")?;
    if !st.has_offer() { return Err("There is no update to install.".into()); }
    let claim = st.claim().map_err(|_| BUSY_TEXT.to_string())?;
    tauri::async_runtime::spawn(flow(app.clone(), claim, Origin::Window));
    Ok(())
}

/// Starts the automatic check's thread: it waits, then wakes about once a minute and asks policy::update_check_due; only a due check makes a request.
/// Not in a debug build (a developer's run never asks GitHub by itself).
pub fn start_auto(app: &AppHandle) {
    if cfg!(debug_assertions) { return; }
    let app = app.clone();
    std::thread::spawn(move || {
        std::thread::sleep(FIRST_WAIT);
        loop {
            if let Some(st) = state(&app) {
                if let Some(claim) = st.claim_auto(unix_now()) { tauri::async_runtime::spawn(auto_check(app.clone(), claim)); }
            }
            std::thread::sleep(TICK);
        }
    });
}

/// The automatic check: a newer version becomes the offer, no newer version clears it, a failure goes to the log (never a dialog) and keeps an earlier offer.
async fn auto_check(app: AppHandle, claim: Claim) {
    let st = Arc::clone(&claim.st);
    let installed = app.package_info().version.to_string();
    match look(&app).await {
        Ok(Some(update)) if policy::offer_is_newer(&installed, &update.version) => {
            note(&app, &format!("update check: {} is available", update.version));
            st.set_offer(&update.version, &policy::update_notes(update.body.as_deref().unwrap_or("")));
        }
        Ok(Some(update)) => {
            note(&app, &format!("update check: {} offered, not newer than {installed}, ignored", update.version));
            st.clear_offer();
        }
        Ok(None) => st.clear_offer(),
        Err(e) => note(&app, &format!("update check failed: {e}")),
    }
    drop(claim);
}

/// An install that stopped before anything was stopped: from the window the banner says it in a plain sentence, from the tray it is today's dialog.
fn stopped_early(app: &AppHandle, claim: Claim, from: Origin, sentence: String, dialog: String) {
    match from {
        Origin::Window => claim.fail(&sentence),
        Origin::Tray => { drop(claim); tell(app, MessageDialogKind::Error, dialog); }
    }
}

/// The check, the question and the install, one after the other, for the tray and the window alike (the phase was claimed by the caller).
async fn flow(app: AppHandle, claim: Claim, from: Origin) {
    let st = Arc::clone(&claim.st);
    let installed = app.package_info().version.to_string();
    match look(&app).await {
        Ok(None) => {
            st.clear_offer();
            drop(claim);
            if from == Origin::Tray { tell(&app, MessageDialogKind::Info, format!("Byx Desktop {installed} is up to date.")); }
        }
        Err(e) => {
            note(&app, &format!("update check failed: {e}"));
            stopped_early(&app, claim, from, "Byx could not look for the update. Check your connection and try again.".into(), format!("Could not check for updates.\n\n{e}"));
        }
        Ok(Some(update)) => {
            if !policy::offer_is_newer(&installed, &update.version) {
                note(&app, &format!("update refused: {} is not newer than {installed}", update.version));
                st.clear_offer();
                drop(claim);
                if from == Origin::Tray { tell(&app, MessageDialogKind::Error, format!("The update channel offered Byx Desktop {}, which is not newer than this one ({installed}). It was refused.", update.version)); }
                return;
            }
            st.set_offer(&update.version, &policy::update_notes(update.body.as_deref().unwrap_or("")));
            st.set_phase(Phase::Asking);
            let what = if cfg!(target_os = "linux") {
                "Installing it restarts Byx; running chats keep running and come back after the restart. Linux asks for an administrator password to install the package."
            } else {
                "Installing it stops Byx's engine and every running chat, then starts Byx again."
            };
            let text = format!("Byx Desktop {} is available (this is {installed}).\n\n{what}", update.version);
            let h = app.clone();
            let yes = tauri::async_runtime::spawn_blocking(move || {
                h.dialog().message(text).title("Byx update").buttons(MessageDialogButtons::OkCancelCustom("Install and restart".into(), "Not now".into())).blocking_show()
            }).await.unwrap_or(false);
            if !yes { return; }
            install(app, claim, update, from).await;
        }
    }
}

async fn install(app: AppHandle, claim: Claim, mut update: tauri_plugin_updater::Update, from: Origin) {
    let st = Arc::clone(&claim.st);
    note(&app, &format!("update {}: downloading", update.version));
    st.start_download();
    // the check's short limit came with the update; a whole installer on a slow line needs longer
    update.timeout = Some(DOWNLOAD_TIMEOUT);
    // download() checks the signature (and the signed version) before it returns the bytes: nothing is stopped for an update that fails it
    let counter = Arc::clone(&st);
    let bytes = match update.download(move |chunk, total| counter.progress(chunk, total), || {}).await {
        Ok(b) => b,
        Err(e) => {
            note(&app, &format!("update {} refused: {e}", update.version));
            stopped_early(&app, claim, from, format!("The update to {} was not installed, and nothing was stopped. It could not be downloaded or did not pass the signature check.", update.version), format!("The update to {} was not installed.\n\n{e}", update.version));
            return;
        }
    };
    // Linux: the package format is checked before anything is stopped (an unpackaged build cannot update itself)
    #[cfg(target_os = "linux")]
    let how = match linux_plan(&bytes) {
        Ok(h) => h,
        Err(why) => {
            note(&app, &format!("update {} not installed: {why}", update.version));
            stopped_early(&app, claim, from, format!("The update to {} was not installed: {why}. Install the new version by hand from the Byx releases page.", update.version), format!("The update to {} was not installed: {why}.\n\nInstall the new version by hand from the Byx releases page.", update.version));
            return;
        }
    };
    st.set_phase(Phase::Installing);
    // stop_for_update() only closes stdin (never Quit's "quit" line: tmux chats keep running) and waits up to QUIT_GRACE: off the async runtime's threads
    if let Some(e) = app.try_state::<Arc<engine::Engine>>().map(|e| Arc::clone(&e)) {
        let _ = tauri::async_runtime::spawn_blocking(move || e.stop_for_update(QUIT_GRACE)).await;
    }
    // install() checks the signature again; on Windows it starts the installer (passive) and this process exits. Linux: download() checked it, and
    // pkexec installs exactly those bytes
    #[cfg(target_os = "linux")]
    let done = tauri::async_runtime::spawn_blocking(move || install_package(&how, &bytes)).await.unwrap_or_else(|e| Err(format!("the install stopped ({e})")));
    #[cfg(not(target_os = "linux"))]
    let done = update.install(&bytes).map_err(|e| e.to_string());
    match done {
        Ok(()) => app.restart(),
        Err(e) => {
            note(&app, &format!("update {} failed to install: {e}", update.version));
            let h = app.clone();
            // Linux: a failed dpkg -i can leave the new version unpacked but not configured, so "as it was" is not certain there
            let then = if cfg!(target_os = "linux") { "Byx starts again" } else { "Byx starts again as it was" };
            // the engine is stopped: Byx restarts, which would wipe a message in the banner, so this is a dialog from both places
            app.dialog()
                .message(format!("The update to {} could not be installed, so {then}.\n\n{e}", update.version))
                .title("Byx update")
                .kind(MessageDialogKind::Error)
                // the claim goes with the dialog: nothing else may start while the engine is stopped and Byx waits to restart
                .show(move |_| { let _held = claim; h.restart() });
        }
    }
}

/// The install for this copy's package format (the bundler marks the binary as deb or rpm) and the downloaded bytes.
#[cfg(target_os = "linux")]
fn linux_plan(bytes: &[u8]) -> Result<policy::LinuxInstall, String> {
    use tauri::utils::{config::BundleType, platform::bundle_type};
    let kind = match bundle_type() {
        Some(BundleType::Deb) => Some("deb"),
        Some(BundleType::Rpm) => Some("rpm"),
        _ => None,
    };
    policy::linux_install(kind, bytes)
}

/// Saves the package in a new owner-only folder and installs it with `pkexec <tool> <arg> <file>` (the polkit password prompt). No fallback: when
/// pkexec is missing, cancelled or refused, the update is not installed.
#[cfg(target_os = "linux")]
fn install_package(how: &policy::LinuxInstall, bytes: &[u8]) -> Result<(), String> {
    use std::os::unix::fs::DirBuilderExt;
    let mut r = [0u8; 8];
    getrandom::getrandom(&mut r).map_err(|e| format!("no randomness for a temporary folder ({e})"))?;
    let dir = std::env::temp_dir().join(format!("byx-update-{}", policy::hex(&r)));
    std::fs::DirBuilder::new().mode(0o700).create(&dir).map_err(|e| format!("could not make {} ({e})", dir.display()))?;
    let file = dir.join(format!("byx-desktop-update.{}", how.ext));
    let run = std::fs::write(&file, bytes).map_err(|e| format!("could not save the package ({e})")).and_then(|_| {
        match std::process::Command::new("/usr/bin/pkexec").arg(how.tool).arg(how.arg).arg(&file).status() {
            Ok(s) if s.success() => Ok(()),
            Ok(s) => Err(policy::pkexec_failure(s.code())),
            Err(e) if e.kind() == std::io::ErrorKind::NotFound => Err("pkexec (polkit) is not installed, so the package cannot be installed from Byx".into()),
            Err(e) => Err(format!("could not start pkexec ({e})")),
        }
    });
    let _ = std::fs::remove_dir_all(&dir);
    run
}

#[cfg(test)]
mod tests {
    use super::*;

    fn fresh(name: &str) -> Arc<UpdateState> {
        Arc::new(UpdateState::open(std::env::temp_dir().join(format!("byx-update-test-{name}-{}", std::process::id()))))
    }

    #[test]
    fn a_second_claim_is_refused_until_the_first_is_released() {
        let st = fresh("claim");
        let first = st.claim().ok().expect("idle can be claimed");
        assert_eq!(st.claim().err(), Some(BUSY_TEXT), "the tray, the window and the automatic check never run together");
        assert!(st.claim_auto(1_000_000).is_none());
        first.fail("it did not work");
        assert_eq!(st.status()["phase"], "failed");
        let again = st.claim().ok().expect("a failed one can be tried again");
        drop(again);
        assert!(st.claim().is_ok());
    }

    #[test]
    fn a_claim_dropped_without_finishing_returns_to_idle() {
        let st = fresh("drop");
        let claim = st.claim().ok().expect("idle can be claimed");
        st.start_download();
        drop(claim);
        assert_eq!(st.status()["phase"], "idle", "an early return");
        let other = Arc::clone(&st);
        let ended = std::panic::catch_unwind(move || {
            let _claim = other.claim().ok();
            other.set_phase(Phase::Installing);
            panic!("the update code panicked");
        });
        assert!(ended.is_err());
        assert_eq!(st.status()["phase"], "idle", "a panic");
    }

    #[test]
    fn a_busy_answer_says_when_it_is_only_the_automatic_check() {
        let st = fresh("looking");
        let auto = st.claim_auto(1_000).expect("first start");
        assert_eq!(st.claim().err(), Some(LOOKING_TEXT));
        drop(auto);
        let person = st.claim().ok().expect("idle again");
        assert_eq!(st.claim().err(), Some(BUSY_TEXT), "a check the person started is an update in progress");
        drop(person);
    }

    #[test]
    fn the_automatic_check_leaves_a_failed_install_on_screen() {
        let st = fresh("failed");
        st.claim().ok().expect("idle can be claimed").fail("it did not work");
        assert!(st.claim_auto(1_000).is_none());
        assert_eq!(st.status()["phase"], "failed");
        assert_eq!(st.status()["error"], "it did not work");
        drop(st.claim().ok().expect("Try again"));
        assert!(st.claim_auto(1_000).is_some(), "the skipped check was not counted as a try");
    }

    #[test]
    fn saves_of_the_switch_from_several_threads_leave_the_file_and_memory_agreeing() {
        let dir = std::env::temp_dir().join(format!("byx-update-test-race-{}", std::process::id()));
        let st = Arc::new(UpdateState::open(dir.clone()));
        let threads: Vec<_> = (0..4).map(|n| {
            let st = Arc::clone(&st);
            std::thread::spawn(move || {
                for i in 0..25 { st.set_auto((n + i) % 2 == 0).expect("saved"); }
            })
        }).collect();
        for t in threads { t.join().unwrap(); }
        assert_eq!(UpdateState::open(dir.clone()).status()["auto"], st.status()["auto"]);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_automatic_claim_follows_the_switch_and_the_six_hours() {
        let dir = std::env::temp_dir().join(format!("byx-update-test-auto-{}", std::process::id()));
        let st = Arc::new(UpdateState::open(dir.clone()));
        assert!(st.claim_auto(1_000).is_some(), "first start");
        assert!(st.claim_auto(1_000 + 3600).is_none(), "a failed or good try both wait");
        assert!(st.claim_auto(1_000 + 6 * 3600).is_some());
        assert_eq!(st.set_auto(false), Ok(false));
        assert!(st.claim_auto(1_000 + 100 * 3600).is_none(), "switched off");
        assert_eq!(st.status()["auto"], false);
        assert_eq!(UpdateState::open(dir.clone()).status()["auto"], false, "kept after a restart");
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn a_missing_or_unreadable_switch_file_means_on() {
        let dir = std::env::temp_dir().join(format!("byx-update-test-file-{}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        assert_eq!(UpdateState::open(dir.clone()).status()["auto"], true);
        std::fs::write(dir.join(SWITCH_FILE), "not json").unwrap();
        assert_eq!(UpdateState::open(dir.clone()).status()["auto"], true);
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn the_status_has_the_offer_and_a_percent_only_while_downloading() {
        let st = fresh("status");
        assert_eq!(st.status()["version"], serde_json::Value::Null);
        st.set_offer("9.9.9", "Something new.");
        assert_eq!(st.status()["version"], "9.9.9");
        assert_eq!(st.status()["notes"], "Something new.");
        let _claim = st.claim().ok().expect("idle can be claimed");
        st.start_download();
        st.progress(40, Some(100));
        assert_eq!(st.status()["percent"], 40);
        assert_eq!(st.status()["phase"], "downloading");
        st.progress(10, None);
        assert_eq!(st.status()["percent"], serde_json::Value::Null, "no total: no percent");
        st.set_phase(Phase::Installing);
        assert_eq!(st.status()["percent"], serde_json::Value::Null);
        st.clear_offer();
        assert_eq!(st.status()["version"], serde_json::Value::Null);
    }

    /// The committed plugins.updater section, read the way the plugin reads it at start: one https endpoint, the signed version required, no
    /// downgrades, nothing dangerous. (A config the plugin cannot read would stop the app at start.)
    #[test]
    fn the_committed_updater_config_is_strict() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let c: tauri_plugin_updater::Config = serde_json::from_value(conf["plugins"]["updater"].clone()).unwrap();
        assert_eq!(c.endpoints.iter().map(|u| u.as_str()).collect::<Vec<_>>(), ["https://github.com/svumo/Byx/releases/download/desktop-updates/latest.json"]);
        assert!(c.require_signed_version);
        assert!(!c.allow_downgrades);
        assert!(!c.dangerous_insecure_transport_protocol && !c.dangerous_accept_invalid_certs && !c.dangerous_accept_invalid_hostnames);
        assert!(!c.pubkey.is_empty());
    }
}
