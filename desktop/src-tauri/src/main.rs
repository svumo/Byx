// Byx Desktop's shell (spec section 4): the tray, the window with the bundled Web console, and the supervised engine (engine.rs).
// Closing the window destroys the webview (the app stays in the tray, the engine and chats keep running); Quit stops the engine.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod engine;
mod policy;

use std::sync::Arc;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};

/// How long Quit waits for the engine to stop on stdin EOF before it is killed.
const QUIT_GRACE: Duration = Duration::from_secs(3);

/// Shows the window, building a fresh webview when there is none (closing destroyed the last one). Always from a thread of its own:
/// building a webview inside an event handler can deadlock on Windows (WebView2), as Tauri's docs warn.
fn open_window(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || show_window(&app));
}

fn show_window(app: &AppHandle) {
    if let Some(w) = app.get_webview_window("main") {
        let _ = w.unminimize();
        let _ = w.show();
        let _ = w.set_focus();
        return;
    }
    let _ = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("v2/index.html".into()))
        .title("Byx")
        .inner_size(1200.0, 800.0)
        .on_navigation(|url| policy::is_app_url(url.scheme(), url.host_str()))
        .build();
}

/// TODO(spec 4.4): ask first when chats are running ("Quit stops them"). Needs the engine's chat count, which needs the launch secret
/// on a request (B6/B7); until then Quit never asks.
fn confirm_quit(_app: &AppHandle) -> bool {
    true
}

fn quit(app: &AppHandle) {
    if !confirm_quit(app) { return; }
    let app = app.clone();
    std::thread::spawn(move || {
        if let Some(e) = app.try_state::<Arc<engine::Engine>>() { e.stop(QUIT_GRACE); }
        app.exit(0);
    });
}

fn on_engine_event(app: &AppHandle, ev: engine::Event, tray_only: bool) {
    let tip = |t: &str| {
        if let Some(tray) = app.tray_by_id("main") { let _ = tray.set_tooltip(Some(t)); }
    };
    match ev {
        engine::Event::Ready { first } => {
            tip("Byx");
            if first && !tray_only { open_window(app); }
        }
        engine::Event::Restarted => tip("Byx: the engine stopped and was restarted"),
        engine::Event::GaveUp { why } => {
            tip("Byx: the engine is not running");
            let log = app.try_state::<Arc<engine::Engine>>().map(|e| e.log_path().display().to_string()).unwrap_or_default();
            app.dialog()
                .message(format!("Byx's engine stopped 3 times within a minute, so it was not started again.\n\nLast reason: {why}\nLog: {log}\n\nQuit Byx from the tray and start it again."))
                .title("Byx")
                .kind(MessageDialogKind::Error)
                .show(|_| {});
        }
    }
}

fn main() {
    // --tray: start without the window (what "start at login" will use)
    let tray_only = std::env::args().any(|a| a == "--tray");
    tauri::Builder::default()
        // a second launch shows the running copy's window instead of starting a second engine on the same data folder
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| open_window(app)))
        .plugin(tauri_plugin_dialog::init())
        .setup(move |app| {
            let eng = Arc::new(engine::Engine::new(engine::Layout::new(app.handle())?)?);
            app.manage(Arc::clone(&eng));
            let open = MenuItem::with_id(app, "open", "Open Byx", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit Byx", true, None::<&str>)?;
            // TODO(spec 4.4): a "Start at login" tray setting, off by default (tauri-plugin-autostart launching with --tray).
            let menu = Menu::with_items(app, &[&open, &quit_item])?;
            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().cloned().ok_or("byx desktop: no app icon")?)
                .tooltip("Byx: starting")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, ev| match ev.id().as_ref() {
                    "open" => open_window(app),
                    "quit" => quit(app),
                    _ => {}
                })
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev { open_window(tray.app_handle()); }
                })
                .build(app)?;
            let h = app.handle().clone();
            eng.start(move |ev| on_engine_event(&h, ev, tray_only));
            Ok(())
        })
        // closing destroys the webview (hiding would keep its memory); the app stays in the tray
        .on_window_event(|w, ev| {
            if let WindowEvent::CloseRequested { .. } = ev { let _ = w.destroy(); }
        })
        .build(tauri::generate_context!())
        .expect("byx desktop: could not build the app")
        .run(|app, ev| match ev {
            // the last window closing is not a reason to exit; only Quit (app.exit) is
            RunEvent::ExitRequested { api, code, .. } => {
                if code.is_none() { api.prevent_exit(); }
            }
            RunEvent::Exit => {
                if let Some(e) = app.try_state::<Arc<engine::Engine>>() { e.stop(QUIT_GRACE); }
            }
            _ => {}
        });
}
