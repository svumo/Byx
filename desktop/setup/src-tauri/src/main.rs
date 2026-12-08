// Byx Setup: the branded front of Byx Desktop's NSIS installer on Windows (docs/adr/0001-byx-setup-wraps-nsis.md). One small window draws what
// model.rs says; win.rs runs the embedded installer silently or the installed uninstaller. Updates never come through here.
// Hardening as in Byx Desktop: the isolation app (desktop/setup/isolation), a self-only CSP, a navigation lock, and only the six commands below
// (build.rs names them, capabilities/default.json grants them; the folder dialog is used from Rust, the window gets no plugin API).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod model;
mod win;

use model::{FolderKind, Screen, Setup, View};
use std::sync::{Mutex, MutexGuard};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::DialogExt;

// PAYLOAD and MANIFEST: the NSIS installer and what it writes, embedded by build.rs from BYX_SETUP_PAYLOAD (None in a dev build without it)
include!(concat!(env!("OUT_DIR"), "/payload.rs"));

struct Shared(Mutex<Setup>);

fn lock(app: &AppHandle) -> MutexGuard<'_, Setup> { app.state::<Shared>().inner().0.lock().unwrap_or_else(|e| e.into_inner()) }

/// Draws the current state while a command is still running.
fn push(app: &AppHandle) {
    let view = lock(app).view();
    if let (Some(w), Ok(json)) = (app.get_webview_window("main"), serde_json::to_string(&view)) {
        let _ = w.eval(&format!("window.byxSetup && window.byxSetup.show({json})"));
    }
}

/// Anything that waits (a dialog, an installer) runs off the main thread, so the window keeps drawing.
async fn blocking<T: Send + 'static>(app: AppHandle, f: impl FnOnce(&AppHandle) -> T + Send + 'static) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || f(&app)).await.map_err(|e| e.to_string())
}

#[tauri::command]
async fn pick_folder(app: AppHandle) -> Result<View, String> {
    blocking(app, |app| {
        let (open, at) = { let s = lock(app); (s.screen == Screen::Welcome && s.existing.is_none(), s.folder.clone()) };
        if open {
            let start = std::path::Path::new(&at).ancestors().find(|p| p.is_dir()).map(|p| p.to_path_buf());
            let mut dialog = app.dialog().file();
            if let Some(d) = start { dialog = dialog.set_directory(d); }
            if let Some(picked) = dialog.blocking_pick_folder().and_then(|p| p.into_path().ok()) {
                let mut folder = picked.to_string_lossy().into_owned();
                // a drive or a folder with other things in it: Byx gets a folder of its own inside
                if model::parts(&folder).is_some_and(|p| p.len() < 2) || win::folder_kind(&folder) == FolderKind::Occupied { folder = model::join(&folder, "Byx"); }
                let kind = win::folder_kind(&folder);
                lock(app).set_folder(&folder, kind);
            }
        }
        lock(app).view()
    }).await
}

/// Install, Reinstall and the install's Try again.
#[tauri::command]
async fn install(app: AppHandle, folder: String) -> Result<View, String> {
    blocking(app, move |app| {
        let env = lock(app).env.clone();
        let kind = win::folder_kind(&folder);
        // a folder the rules take as typed is checked once more with its links and short names followed
        let target = if model::check_folder(&folder, kind, &env).is_ok() { win::resolve(&folder) } else { folder };
        let need = lock(app).payload.as_ref().map_or(0, |m| m.bytes);
        let started = lock(app).start_install(&target, kind);
        if let (Some(folder), Some(payload)) = (started, PAYLOAD) {
            push(app);
            let report = win::install(payload, &folder, need, |seen| { lock(app).observe(seen); push(app); });
            lock(app).finish_install(&report);
        }
        lock(app).view()
    }).await
}

#[derive(serde::Deserialize)]
#[serde(rename_all = "lowercase")]
enum Action { Show, Cancel, Remove }

/// The "Remove Byx" link (show), the Remove screen's Cancel, and Remove with its Try again.
#[tauri::command]
async fn uninstall(app: AppHandle, action: Action, remove_data: bool) -> Result<View, String> {
    blocking(app, move |app| {
        match action {
            Action::Show => lock(app).show_uninstall(),
            Action::Cancel => {
                let leave = lock(app).cancel_uninstall();
                if leave { app.exit(0); }
            }
            Action::Remove => {
                let started = lock(app).start_uninstall(remove_data);
                if let Some(folder) = started {
                    push(app);
                    let report = win::uninstall(&folder);
                    let mut kept = None;
                    if report.passed() {
                        // the uninstaller takes the Run value away too; this makes sure
                        let _ = win::set_login(false, &folder);
                        let env = lock(app).env.clone();
                        if remove_data { kept = win::remove_data(&env).err(); }
                    }
                    lock(app).finish_uninstall(&report, kept);
                }
            }
        }
        lock(app).view()
    }).await
}

/// The Done screen's Open Byx: the sign-in box as it stands, then Byx Desktop on its own, and Setup closes.
#[tauri::command]
fn open_byx(app: AppHandle, start_at_login: bool) -> Result<(), String> {
    let (done, folder) = { let s = lock(&app); (s.screen == Screen::Done, s.folder.clone()) };
    if !done { return Err("Byx isn't installed yet".into()); }
    let login = win::set_login(start_at_login, &folder);
    win::open_byx(&folder)?;
    login?;
    app.exit(0);
    Ok(())
}

#[tauri::command]
fn copy_details(app: AppHandle) -> String {
    let details = lock(&app).details();
    details
}

/// The close dot and the Close buttons. Refused while installing or removing. `start_at_login`: the Done screen's box.
#[tauri::command]
fn close(app: AppHandle, start_at_login: Option<bool>) -> Result<(), String> {
    let (can, done, folder) = { let s = lock(&app); (s.can_close(), s.screen == Screen::Done, s.folder.clone()) };
    if !can { return Err("Setup is still working".into()); }
    if let (true, Some(on)) = (done, start_at_login) { let _ = win::set_login(on, &folder); }
    app.exit(0);
    Ok(())
}

fn main() {
    let args: Vec<String> = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
    let manifest: Option<model::Manifest> = MANIFEST.and_then(|m| serde_json::from_str(m).ok());
    let setup = Setup::new(model::parse_args(&args), win::env(), win::existing(), manifest.filter(|_| PAYLOAD.is_some()), win::login_on());
    tauri::Builder::default()
        // the folder dialog, from Rust only (no permission in the capability)
        .plugin(tauri_plugin_dialog::init())
        .manage(Shared(Mutex::new(setup)))
        .invoke_handler(tauri::generate_handler![pick_folder, install, uninstall, open_byx, copy_details, close])
        .setup(|app| {
            let config = app.config().app.windows.first().cloned().ok_or("byx setup: no window in the config")?;
            let first = serde_json::to_string(&lock(app.handle()).view())?;
            WebviewWindowBuilder::from_config(app.handle(), &config)?
                .initialization_script(&format!("window.__BYX_SETUP__ = {first};"))
                .on_navigation(|url| matches!((url.scheme(), url.host_str()), ("tauri", Some("localhost")) | ("http" | "https", Some("tauri.localhost"))))
                .on_new_window(|_, _| NewWindowResponse::Deny)
                .build()?;
            Ok(())
        })
        // Alt+F4 and the taskbar's Close wait too
        .on_window_event(|w, event| {
            if let WindowEvent::CloseRequested { api, .. } = event {
                if !lock(w.app_handle()).can_close() { api.prevent_close(); }
            }
        })
        .run(tauri::generate_context!())
        .expect("byx setup: the window could not start");
}
