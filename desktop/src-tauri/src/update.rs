//! Updates (spec 11; desktop/RELEASING.md): only when the person asks ("Check for updates" in the tray), from Rust only: the window has no updater
//! permission. The endpoint (the fixed desktop-updates release's latest.json) and the public key come from tauri.conf.json (plugins.updater) and are
//! compiled in. The updater checks the Ed25519 signature of every download and, with requireSignedVersion, that the signature was made for the version
//! latest.json announces; the shell refuses any version that is not newer than the installed one (policy::offer_is_newer) before it downloads.
//! Installing stops the engine first (on Windows every running chat with it; on Linux the chats keep running in tmux and the new engine re-attaches
//! them); the person is asked before that. Linux (.deb, .rpm): the package is installed by pkexec, behind the polkit password prompt, never by the
//! plugin's own fallbacks (a password typed into a zenity box and handed to sudo); desktop/RELEASING.md, "Linux updates".
use std::sync::Arc;
use std::time::Duration;
use tauri::AppHandle;
use tauri::Manager;
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
use tauri_plugin_updater::UpdaterExt;

use crate::{engine, policy};

const QUIT_GRACE: Duration = Duration::from_secs(3);

fn tell(app: &AppHandle, kind: MessageDialogKind, text: String) {
    app.dialog().message(text).title("Byx update").kind(kind).show(|_| {});
}

fn note(app: &AppHandle, line: &str) {
    if let Some(e) = app.try_state::<Arc<engine::Engine>>() { e.note_line(line); }
}

/// Checks the update channel once and offers what it finds. Runs on Tauri's async runtime; dialogs never block the event loop.
pub fn check_now(app: &AppHandle) {
    let app = app.clone();
    tauri::async_runtime::spawn(async move {
        let installed = app.package_info().version.to_string();
        let found = match app.updater() {
            Ok(u) => u.check().await,
            Err(e) => Err(e),
        };
        match found {
            Ok(None) => tell(&app, MessageDialogKind::Info, format!("Byx Desktop {installed} is up to date.")),
            Err(e) => {
                note(&app, &format!("update check failed: {e}"));
                tell(&app, MessageDialogKind::Warning, format!("Could not check for updates.\n\n{e}"));
            }
            Ok(Some(update)) => {
                if !policy::offer_is_newer(&installed, &update.version) {
                    note(&app, &format!("update refused: {} is not newer than {installed}", update.version));
                    tell(&app, MessageDialogKind::Error, format!("The update channel offered Byx Desktop {}, which is not newer than this one ({installed}). It was refused.", update.version));
                    return;
                }
                let h = app.clone();
                let what = if cfg!(target_os = "linux") {
                    "Installing it restarts Byx; running chats keep running and come back after the restart. Linux asks for an administrator password to install the package."
                } else {
                    "Installing it stops Byx's engine and every running chat, then starts Byx again."
                };
                app.dialog()
                    .message(format!("Byx Desktop {} is available (this is {installed}).\n\n{what}", update.version))
                    .title("Byx update")
                    .buttons(MessageDialogButtons::OkCancelCustom("Install and restart".into(), "Not now".into()))
                    .show(move |yes| if yes { tauri::async_runtime::spawn(install(h, update)); });
            }
        }
    });
}

async fn install(app: AppHandle, update: tauri_plugin_updater::Update) {
    note(&app, &format!("update {}: downloading", update.version));
    // download() checks the signature (and the signed version) before it returns the bytes: nothing is stopped for an update that fails it
    let bytes = match update.download(|_, _| {}, || {}).await {
        Ok(b) => b,
        Err(e) => {
            note(&app, &format!("update {} refused: {e}", update.version));
            tell(&app, MessageDialogKind::Error, format!("The update to {} was not installed.\n\n{e}", update.version));
            return;
        }
    };
    // Linux: the package format is checked before anything is stopped (an unpackaged build cannot update itself)
    #[cfg(target_os = "linux")]
    let how = match linux_plan(&bytes) {
        Ok(h) => h,
        Err(why) => {
            note(&app, &format!("update {} not installed: {why}", update.version));
            tell(&app, MessageDialogKind::Error, format!("The update to {} was not installed: {why}.\n\nInstall the new version by hand from the Byx releases page.", update.version));
            return;
        }
    };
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
            app.dialog()
                .message(format!("The update to {} could not be installed, so {then}.\n\n{e}", update.version))
                .title("Byx update")
                .kind(MessageDialogKind::Error)
                .show(move |_| h.restart());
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
    /// The committed plugins.updater section, read the way the plugin reads it at start: one https endpoint, the signed version required, no
    /// downgrades, nothing dangerous. (A config the plugin cannot read would stop the app at start.)
    #[test]
    fn the_committed_updater_config_is_strict() {
        let conf: serde_json::Value = serde_json::from_str(include_str!("../tauri.conf.json")).unwrap();
        let c: tauri_plugin_updater::Config = serde_json::from_value(conf["plugins"]["updater"].clone()).unwrap();
        assert_eq!(c.endpoints.iter().map(|u| u.as_str()).collect::<Vec<_>>(), ["https://github.com/svumo/releases-repo/releases/download/desktop-updates/latest.json"]);
        assert!(c.require_signed_version);
        assert!(!c.allow_downgrades);
        assert!(!c.dangerous_insecure_transport_protocol && !c.dangerous_accept_invalid_certs && !c.dangerous_accept_invalid_hostnames);
        assert!(!c.pubkey.is_empty());
    }
}
