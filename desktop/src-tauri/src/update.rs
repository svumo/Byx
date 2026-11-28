//! Updates (spec 11; desktop/RELEASING.md): only when the person asks ("Check for updates" in the tray), from Rust only: the window has no updater
//! permission. The endpoint (the fixed desktop-updates release's latest.json) and the public key come from tauri.conf.json (plugins.updater) and are
//! compiled in. The updater checks the Ed25519 signature of every download and, with requireSignedVersion, that the signature was made for the version
//! latest.json announces; the shell refuses any version that is not newer than the installed one (policy::offer_is_newer) before it downloads.
//! Installing stops the engine (and every running chat) first; the person is asked before that.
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
                app.dialog()
                    .message(format!("Byx Desktop {} is available (this is {installed}).\n\nInstalling it stops Byx's engine and every running chat, then starts Byx again.", update.version))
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
    if let Some(e) = app.try_state::<Arc<engine::Engine>>() { e.stop(QUIT_GRACE); }
    // install() checks the signature again; on Windows it starts the installer (passive) and this process exits
    match update.install(&bytes) {
        Ok(()) => app.restart(),
        Err(e) => {
            note(&app, &format!("update {} failed to install: {e}", update.version));
            let h = app.clone();
            app.dialog()
                .message(format!("The update to {} could not be installed, so Byx starts again as it was.\n\n{e}", update.version))
                .title("Byx update")
                .kind(MessageDialogKind::Error)
                .show(move |_| h.restart());
        }
    }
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
