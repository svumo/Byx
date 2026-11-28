// Byx Desktop's shell (spec section 4): the tray, the window with the bundled Web console, the supervised engine (engine.rs) and the shell's own
// engine connection for native notifications (notify.rs).
// Closing the window destroys the webview (the app stays in the tray, the engine and chats keep running); Quit stops the engine.
// Hardening (spec 6): the window shows only the bundled console (navigation lock, no new windows), every IPC message passes the isolation app (desktop/isolation),
// and the one command it may call is open_external (policy::COMMANDS), which opens a checked https link in the system browser.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod engine;
mod notify;
mod policy;

use std::sync::Arc;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_dialog::{DialogExt, MessageDialogKind};
use tauri_plugin_notification::NotificationExt;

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
    build_window(app, true);
}

/// Builds the window on the running engine (`focused`: it takes the focus). None when no engine is up.
fn build_window(app: &AppHandle, focused: bool) -> Option<tauri::WebviewWindow> {
    // The console reaches its engine through the hand-off in the initialization script (policy::init_script, web/src/lib/transport.js), so a window
    // only opens while an engine is up; the next Ready opens it otherwise (first start) or the dialog of a give-up has said why.
    let Some(c) = app.try_state::<Arc<engine::Engine>>().and_then(|e| e.connection()) else {
        app.dialog().message("Byx's engine is not running yet. The window opens once it is.").title("Byx").kind(MessageDialogKind::Info).show(|_| {});
        return None;
    };
    WebviewWindowBuilder::new(app, "main", WebviewUrl::App("v2/index.html".into()))
        .title("Byx")
        .inner_size(1200.0, 800.0)
        .focused(focused)
        .initialization_script(&policy::init_script(c.port, &c.secret))
        .on_navigation(|url| policy::is_app_url(url.scheme(), url.host_str()))
        // no second window, ever (window.open, target=_blank): the console sends external links to open_external instead (web/src/lib/firstRun.js)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .build()
        .ok()
}

/// After an engine restart the open window's hand-off (port and secret) is stale, and an initialization script is fixed when its webview is built:
/// the window is built again on the new engine, in the state it was in (a minimized or background window stays so; a draft not yet sent is lost,
/// as it would be with the old engine gone). Nothing happens when no window is open.
fn renew_window(app: &AppHandle) {
    let app = app.clone();
    std::thread::spawn(move || {
        let Some(w) = app.get_webview_window("main") else { return };
        let (focused, minimized) = (w.is_focused().unwrap_or(false), w.is_minimized().unwrap_or(false));
        let (pos, size) = (w.outer_position().ok(), w.inner_size().ok());
        let _ = w.destroy();
        // destroy() returns before the window is gone: wait for it (briefly) so a new one can take the "main" label
        for _ in 0..40 {
            if app.get_webview_window("main").is_none() { break; }
            std::thread::sleep(Duration::from_millis(50));
        }
        let Some(n) = build_window(&app, focused) else { return };
        if let Some(s) = size { let _ = n.set_size(s); }
        if let Some(p) = pos { let _ = n.set_position(p); }
        if minimized { let _ = n.minimize(); }
    });
}

/// A v2_notify from the engine (notify.rs): a native notification, unless the window is open and focused, where the console already shows the chat's
/// state (the person is looking at it; one notice, not two).
fn on_notice(app: &AppHandle, n: policy::Notice) {
    let focused = app.get_webview_window("main").and_then(|w| w.is_focused().ok()).unwrap_or(false);
    let eng = app.try_state::<Arc<engine::Engine>>();
    if focused {
        if let Some(e) = eng { e.note_line(&format!("notification ({}) not shown: the window has the focus", n.kind)); }
        return;
    }
    let shown = app.notification().builder().title(&n.title).body(&n.body).show();
    if let Some(e) = eng {
        e.note_line(&match shown { Ok(()) => format!("notification ({}) shown", n.kind), Err(err) => format!("notification ({}) could not be shown: {err}", n.kind) });
    }
}

/// Opens a link in the system browser, after policy::external_url's check (https to a web site only). The window's one command (policy::COMMANDS).
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let Some(u) = policy::external_url(&url) else { return Err("Byx opens only https links to a web site in your browser.".into()) };
    std::thread::spawn(move || open_in_browser(&u));
    Ok(())
}

/// The OS's own way to open a link in the default browser; the URL is one argument (never a shell line).
#[cfg(windows)]
fn open_in_browser(url: &str) {
    use windows_sys::Win32::UI::Shell::ShellExecuteW;
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let wide = |s: &str| s.encode_utf16().chain(std::iter::once(0)).collect::<Vec<u16>>();
    let (op, file) = (wide("open"), wide(url));
    // SAFETY: both strings are NUL-terminated UTF-16 that outlive the call; the other pointers may be null.
    unsafe { ShellExecuteW(std::ptr::null_mut(), op.as_ptr(), file.as_ptr(), std::ptr::null(), std::ptr::null(), SW_SHOWNORMAL) };
}
#[cfg(target_os = "macos")]
fn open_in_browser(url: &str) {
    let _ = std::process::Command::new("/usr/bin/open").arg(url).spawn();
}
#[cfg(all(unix, not(target_os = "macos")))]
fn open_in_browser(url: &str) {
    let _ = std::process::Command::new("xdg-open").arg(url).spawn();
}

/// TODO(spec 4.4): ask first when chats are running ("Quit stops them"). Needs the engine's chat count over the shell's own connection
/// (notify.rs); until then Quit never asks.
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
            if first && !tray_only { open_window(app); } else if !first { renew_window(app); }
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

/// The app's context with the window CSP's frame-src narrowed to the isolation frame's own origin (policy::csp_with_frame_src). tauri.conf.json says
/// frame-src 'none'; the frame's schema is made at build time and is known only here, so this swaps in exactly that origin and nothing else. If the
/// schema cannot be read, frame-src stays 'none' (the isolation frame, and so every command, then fails closed).
fn context() -> tauri::Context<tauri::Wry> {
    let mut ctx = tauri::generate_context!();
    let src = match ctx.pattern() {
        tauri::Pattern::Isolation { schema, .. } => policy::isolation_frame_src(schema, cfg!(windows)),
        _ => None,
    };
    if let Some(src) = src {
        let sec = &mut ctx.config_mut().app.security;
        if let Some(tauri::utils::config::Csp::Policy(p)) = sec.csp.as_mut() { *p = policy::csp_with_frame_src(p, &src); }
    }
    ctx
}

fn main() {
    // --tray: start without the window (what "start at login" will use)
    let tray_only = std::env::args().any(|a| a == "--tray");
    tauri::Builder::default()
        // a second launch shows the running copy's window instead of starting a second engine on the same data folder
        .plugin(tauri_plugin_single_instance::init(|app, _args, _cwd| open_window(app)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // the allow-list: exactly policy::COMMANDS (build.rs and capabilities/default.json grant the same set)
        .invoke_handler(tauri::generate_handler![open_external])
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
            let h = app.handle().clone();
            notify::start(Arc::clone(&eng), move |n| on_notice(&h, n));
            Ok(())
        })
        // closing destroys the webview (hiding would keep its memory); the app stays in the tray
        .on_window_event(|w, ev| {
            if let WindowEvent::CloseRequested { .. } = ev { let _ = w.destroy(); }
        })
        .build(context())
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
