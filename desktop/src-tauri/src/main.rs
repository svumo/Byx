// Byx Desktop's shell (spec section 4): the tray, the window with the bundled Web console, the supervised engine (engine.rs) and the shell's own
// engine connection for native notifications (notify.rs). On Windows it is also the chats' BROWSER: a copy started with one address hands it to the
// running shell, which opens it outside the engine's job object (policy::start_kind, on_second_launch).
// Closing the window destroys the webview (the app stays in the tray, the engine and chats keep running); Quit stops the engine.
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod engine;
mod notify;
mod policy;

use std::sync::Arc;
use std::time::Duration;
use tauri::menu::{Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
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

/// Opens an address or a file with its default program (ShellExecuteEx, "open"; the target is given as the file to open, never a command line), and
/// says whether it worked. Waits for the open to be handed over (SEE_MASK_NOASYNC: the calling thread may end right after) and shows no error box.
#[cfg(windows)]
fn shell_open(target: &str) -> bool {
    use windows_sys::Win32::System::Com::{CoInitializeEx, CoUninitialize, COINIT_APARTMENTTHREADED, COINIT_DISABLE_OLE1DDE};
    use windows_sys::Win32::UI::Shell::{ShellExecuteExW, SEE_MASK_FLAG_NO_UI, SEE_MASK_NOASYNC, SHELLEXECUTEINFOW};
    use windows_sys::Win32::UI::WindowsAndMessaging::SW_SHOWNORMAL;
    let wide = |s: &str| s.encode_utf16().chain(Some(0)).collect::<Vec<u16>>();
    let (verb, file) = (wide("open"), wide(target));
    unsafe {
        // COM as ShellExecute asks; a thread that already has it keeps its own
        let com = CoInitializeEx(std::ptr::null(), (COINIT_APARTMENTTHREADED | COINIT_DISABLE_OLE1DDE) as _);
        let mut info: SHELLEXECUTEINFOW = std::mem::zeroed();
        info.cbSize = std::mem::size_of::<SHELLEXECUTEINFOW>() as u32;
        info.fMask = SEE_MASK_NOASYNC | SEE_MASK_FLAG_NO_UI;
        info.lpVerb = verb.as_ptr();
        info.lpFile = file.as_ptr();
        info.nShow = SW_SHOWNORMAL;
        let ok = ShellExecuteExW(&mut info) != 0;
        if com >= 0 { CoUninitialize(); }
        ok
    }
}

/// A second launch (the single-instance hand-off): a chat's browser open (the relayed `OPEN_ARG <address>` form, policy::start_kind) is opened by this
/// shell, which is not in the engine's job object, so the browser outlives the engine and the chats (a sign-in page must not close when Byx does). A
/// plain launch with one argument is never opened here. Anything else shows the window.
fn on_second_launch(app: &AppHandle, args: &[String]) {
    #[cfg(windows)]
    if let policy::Start::OpenUrl(url) = policy::start_kind(args.get(1..).unwrap_or(&[]), false) {
        let (app, url) = (app.clone(), url.to_string());
        // off the event loop: the open waits until it has been handed over
        std::thread::spawn(move || {
            let ok = shell_open(&url);
            if let Some(e) = app.try_state::<Arc<engine::Engine>>() {
                e.note_line(if ok { "a chat opened a page in the browser" } else { "a chat asked to open a page, but it could not be opened (no default browser?)" });
            }
        });
        return;
    }
    let _ = args;
    open_window(app);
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

fn main() {
    // A chat's CLI opening a page (BROWSER and CHAT_MARKER, set for the engine's chats on Windows) starts this program with the address. A malformed
    // one is refused here. A good one is relayed: this program starts again as `OPEN_ARG <address>`, and that copy's single-instance hand-off below
    // gives it to the running shell and exits (a plain launch never carries that form, so a one-argument launch from elsewhere stays the app).
    // Another single target from a chat (a file) is opened here, in the job, as the tool's own fallback did before.
    #[cfg(windows)]
    let open_url = {
        let args: Vec<String> = std::env::args_os().skip(1).map(|a| a.to_string_lossy().into_owned()).collect();
        let from_chat = std::env::var_os(policy::CHAT_MARKER).is_some();
        match policy::start_kind(&args, from_chat) {
            policy::Start::BadUrl => std::process::exit(1),
            policy::Start::OpenHere(t) => std::process::exit(if shell_open(t) { 0 } else { 1 }),
            policy::Start::Relay(url) => {
                // waits for the relayed copy, so a CLI that waits for its browser command sees the open's own result
                let code = std::env::current_exe()
                    .and_then(|me| std::process::Command::new(me).args([policy::OPEN_ARG, url]).env_remove(policy::CHAT_MARKER).status())
                    .ok().and_then(|s| s.code()).unwrap_or(1);
                std::process::exit(code)
            }
            policy::Start::OpenUrl(url) => Some(url.to_string()),
            policy::Start::App => None,
        }
    };
    // --tray: start without the window (what "start at login" will use)
    let tray_only = std::env::args_os().any(|a| a == "--tray");
    tauri::Builder::default()
        // a second launch shows the running copy's window instead of starting a second engine on the same data folder (or opens a chat's page)
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| on_second_launch(app, &args)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        .setup(move |app| {
            // started with an address and no running copy to hand it to (the hand-off above did not exit): open it and stop before anything else
            // (no engine, no tray), so this copy is primary for as short a time as possible and never becomes a second Byx
            #[cfg(windows)]
            if let Some(u) = open_url.as_deref() { std::process::exit(if shell_open(u) { 0 } else { 1 }); }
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
