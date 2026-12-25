// Byx Desktop's shell (spec section 4): the tray, the window with the bundled Web console, the supervised engine (engine.rs), the shell's own
// engine connection for native notifications (notify.rs), updates (update.rs: an automatic look for a newer version, the banner's install and the tray's Check for updates) and the Linked Servers: device keys
// in the OS keychain and access tokens (linked.rs). On Windows it is also the chats' BROWSER: a copy started with one address hands it to the
// running shell, which opens it outside the engine's job object (policy::start_kind, on_second_launch).
// Closing the window destroys the webview (the app stays in the tray, the engine and chats keep running); Quit stops the engine.
// Hardening (spec 6): the window shows only the bundled console (navigation lock, no new windows), every IPC message passes the isolation app (desktop/isolation),
// and it may call only the commands in policy::COMMANDS: open_external (a checked https link in the system browser), pick_folder (the OS's folder dialog)
// and Settings' start at login and Quit, and the three update commands (update_status, install_update, set_update_check: no argument can name a version or an address).
#![cfg_attr(not(debug_assertions), windows_subsystem = "windows")]
mod chrome;
mod device;
mod engine;
mod linked;
mod notify;
mod policy;
mod update;

use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::Duration;
use tauri::menu::{CheckMenuItem, Menu, MenuItem};
use tauri::tray::{MouseButton, MouseButtonState, TrayIconBuilder, TrayIconEvent};
use tauri::webview::NewWindowResponse;
use tauri::utils::config::BackgroundThrottlingPolicy;
use tauri::{AppHandle, Manager, RunEvent, WebviewUrl, WebviewWindowBuilder, WindowEvent};
use tauri_plugin_autostart::{MacosLauncher, ManagerExt};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons, MessageDialogKind};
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
    let (w, h) = first_size(app);
    let window = WebviewWindowBuilder::new(app, "main", WebviewUrl::App("v2/index.html".into()))
        .title("Byx")
        // no OS frame: the console draws its own title bar (web/src/ui/titleBar.js) with the three window buttons, which call window_control
        .decorations(false)
        .inner_size(w, h)
        .center()
        .focused(focused)
        .initialization_script(&policy::init_script(c.port, &c.secret))
        // a debug build keeps the devtools keys (F12, Ctrl+Shift+I); a release build has no devtools and the console turns those keys off (web/src/lib/desktopGuard.js)
        .initialization_script(if cfg!(debug_assertions) { "window.__BYX_DEVTOOLS__=true;" } else { "" })
        .on_navigation(|url| policy::is_app_url(url.scheme(), url.host_str()))
        // no second window, ever (window.open, target=_blank): the console sends external links to open_external instead (web/src/lib/firstRun.js)
        .on_new_window(|_, _| NewWindowResponse::Deny)
        // the page handles drag and drop itself (a chat row dragged into the split view, files dragged from Explorer / Finder onto the composer). Tauri's own drop handler
        // would take those drags from the page on Windows; the console never asks for Tauri's drop events.
        .disable_drag_drop_handler()
        // WKWebView on macOS 14 and later suspends a minimised or hidden view after a few minutes, which would stop the page and so the done sound (web/src/lib/doneSound.js) exactly
        // when it is wanted. Disabled keeps the page running. It changes nothing on Windows and Linux, where Tauri documents the option as unsupported.
        .background_throttling(BackgroundThrottlingPolicy::Disabled)
        .build()
        .ok()?;
    // a new webview starts at zoom 1, whatever the last one had
    *applied_scale() = None;
    fit_scale(&window);
    Some(window)
}

/// The zoom the current webview was last given (None: still at 1, as every new one is).
static APPLIED_SCALE: Mutex<Option<f64>> = Mutex::new(None);

fn applied_scale() -> MutexGuard<'static, Option<f64>> {
    APPLIED_SCALE.lock().unwrap_or_else(|e| e.into_inner())
}

/// On Windows the whole interface, the console's own title bar and a Linked Server's page included, is bigger on a screen larger than 1920x1080
/// pixels, by what Windows' display scaling does not already give (policy::ui_scale): the webview's own zoom, set from here, so the window needs no
/// command or permission for it. It follows the monitor the window is on, never the window's size. The zoom is set only when it changes; with no
/// monitor found it is left as it is.
fn fit_scale(w: &tauri::WebviewWindow) {
    if !cfg!(windows) { return; }
    // read before the lock is taken: off the main thread this waits for it, and it may be waiting for the lock
    let Ok(Some(m)) = w.current_monitor() else { return };
    let Some(scale) = policy::ui_scale(m.size().width, m.size().height, m.scale_factor()) else { return };
    let mut applied = applied_scale();
    if *applied == Some(scale) { return; }
    if w.set_zoom(scale).is_ok() { *applied = Some(scale); }
}

/// The window's first size: 1200x800, made smaller to fit the primary screen's work area (taskbar and title bar left out), so the whole console,
/// Settings gear included, is on screen on a 1280x800 or a scaled laptop screen. Never below 640x480.
fn first_size(app: &AppHandle) -> (f64, f64) {
    let (mut w, mut h) = (1200.0_f64, 800.0_f64);
    if let Ok(Some(m)) = app.primary_monitor() {
        let area = m.work_area().size.to_logical::<f64>(m.scale_factor());
        // room for the title bar and the frame: the inner size leaves them out
        w = w.min(area.width - 32.0).max(640.0);
        h = h.min(area.height - 64.0).max(480.0);
    }
    (w, h)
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
        // the new webview was fitted to the screen it was first built on; fit it to the one it is back on
        fit_scale(&n);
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

/// Browse… next to a folder path (policy::COMMANDS): the OS's own folder dialog, one folder, over the window. Answers the chosen path, None when it was
/// cancelled; the window passes nothing in, and the engine checks the path like a typed one. Off the main thread: the dialog blocks until it is closed.
/// The dialog plugin is used from Rust only, so the window gets no dialog:* permission.
#[tauri::command]
async fn pick_folder(window: tauri::WebviewWindow) -> Result<Option<String>, String> {
    tauri::async_runtime::spawn_blocking(move || {
        window.dialog().file().set_parent(&window).blocking_pick_folder().and_then(|p| p.into_path().ok()).map(|p| p.to_string_lossy().into_owned())
    })
    .await
    .map_err(|e| e.to_string())
}

/// What the shell knows about updates, for What's new and Settings > Updates (update.rs): the switch, the newer version found, the notes and what an install
/// is doing. Local: it makes no network request.
#[tauri::command]
fn update_status(app: AppHandle) -> Result<serde_json::Value, String> {
    app.try_state::<Arc<update::UpdateState>>().map(|s| s.status()).ok_or_else(|| "Updates are not available.".to_string())
}

/// The banner's "Download and install": takes no version or address (the shell reads the fixed update channel again and decides), answers at once, and refuses
/// when there is nothing to install or an update is already in progress.
#[tauri::command]
fn install_update(app: AppHandle) -> Result<(), String> {
    update::install_from_window(&app)
}

/// Settings > Updates' switch for the automatic check: saves it and answers the saved value.
#[tauri::command]
fn set_update_check(app: AppHandle, on: bool) -> Result<bool, String> {
    let st = app.try_state::<Arc<update::UpdateState>>().ok_or_else(|| "Updates are not available.".to_string())?;
    st.set_auto(on)
}

/// Opens a link in the system browser, after policy::external_url's check (https to a web site only). One of the window's commands (policy::COMMANDS).
#[tauri::command]
fn open_external(url: String) -> Result<(), String> {
    let Some(u) = policy::external_url(&url) else { return Err("Byx opens only https links to a web site in your browser.".into()) };
    std::thread::spawn(move || open_in_browser(&u));
    Ok(())
}

/// Settings › Notifications' "Open notification settings" (policy::COMMANDS): the OS's own page where Byx's notifications are allowed or not (policy::notify_settings_url,
/// a fixed address per OS; the window passes nothing). The app cannot read that permission itself, so the console says where it is and this opens it.
#[tauri::command]
fn open_notify_settings() -> Result<(), String> {
    let Some(page) = policy::notify_settings_url(std::env::consts::OS) else { return Err("Open your system's notification settings yourself: Byx has no page to open here.".into()) };
    std::thread::spawn(move || open_in_browser(page));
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

/// Set while Quit asks or stops, so a second Quit (the tray and the window) does not ask twice.
static QUITTING: AtomicBool = AtomicBool::new(false);

/// Spec 4.4: Quit asks first when chats are running ("N chats are running. Quit stops them.", Quit / Cancel). Runs on Quit's own thread: the dialog blocks.
fn confirm_quit(app: &AppHandle) -> bool {
    let eng = app.try_state::<Arc<engine::Engine>>();
    let conn = eng.as_ref().and_then(|e| e.connection());
    let running = conn.as_ref().and_then(|c| match notify::running_chats(c) {
        Ok(n) => Some(n),
        Err(err) => { if let Some(e) = &eng { e.note_line(&format!("quit: no chat count from the engine ({err})")); } None }
    });
    // engine_up: a process runs, ready or not (during a restart there is no connection yet, but tmux chats may have outlived the crash)
    let up = conn.is_some() || eng.as_ref().is_some_and(|e| e.is_running());
    let Some(q) = policy::quit_question(running, up, cfg!(windows)) else { return true };
    app.dialog()
        .message(q)
        .title("Quit Byx")
        .kind(MessageDialogKind::Warning)
        .buttons(MessageDialogButtons::OkCancelCustom("Quit".into(), "Cancel".into()))
        .blocking_show()
}

/// Quit from the tray menu or the window (the quit command): ask, then stop the engine (and its chats, server.js) and exit.
fn quit(app: &AppHandle) {
    if QUITTING.swap(true, Ordering::SeqCst) { return; }
    let app = app.clone();
    std::thread::spawn(move || {
        if !confirm_quit(&app) { QUITTING.store(false, Ordering::SeqCst); return; }
        if let Some(e) = app.try_state::<Arc<engine::Engine>>() { e.quit(QUIT_GRACE); }
        app.exit(0);
    });
}

/// The tray's "Start at login, in the tray" item, kept in step when the console's Settings changes the same setting.
struct LoginItem(CheckMenuItem<tauri::Wry>);

/// Turns start at login on or off (the autostart plugin: the HKCU Run key on Windows, a LaunchAgent on macOS, an XDG autostart entry on Linux; each
/// starts Byx with --tray). Answers what the OS now has, and shows it in the tray.
fn set_login_start(app: &AppHandle, on: bool) -> Result<bool, String> {
    let a = app.autolaunch();
    let done = if on { a.enable() } else { a.disable() };
    // what the OS has now; a failed read after a change it took counts as the change
    let now = a.is_enabled().unwrap_or(on == done.is_ok());
    if let Some(item) = app.try_state::<LoginItem>() { let _ = item.0.set_checked(now); }
    if let Some(e) = app.try_state::<Arc<engine::Engine>>() { e.note_line(&format!("start at login {}", if now { "on" } else { "off" })); }
    done.map(|_| now).map_err(|e| format!("could not change start at login: {e}"))
}

// The window's commands (an allow-list: build.rs names them, capabilities/default.json grants them; spec 6). The console's Settings calls them (web/src/lib/shell.js).

/// Whether Byx starts at login (in the tray).
#[tauri::command]
fn start_at_login(app: AppHandle) -> Result<bool, String> {
    app.autolaunch().is_enabled().map_err(|e| e.to_string())
}

/// Turns start at login on or off; answers the setting the OS now has.
#[tauri::command]
fn set_start_at_login(app: AppHandle, on: bool) -> Result<bool, String> {
    set_login_start(&app, on)
}

/// Quit, as the tray's: it asks first when chats are running.
#[tauri::command]
fn quit_app(app: AppHandle) {
    quit(&app);
}

/// The console's own title bar (the window has no OS frame): minimise, maximise or restore, close (to the tray, as the frame's close did) and dragging the
/// window by the bar. Only policy::WINDOW_ACTIONS; a sync command, so it runs on the main thread, where moving and sizing windows has to happen.
#[tauri::command]
fn window_control(window: tauri::WebviewWindow, action: String) -> Result<(), String> {
    if !policy::WINDOW_ACTIONS.contains(&action.as_str()) { return Err("not a window action".into()); }
    let done = match action.as_str() {
        "minimize" => window.minimize(),
        "toggle_maximize" => if window.is_maximized().unwrap_or(false) { window.unmaximize() } else { window.maximize() },
        "close" => window.close(),
        "drag" => window.start_dragging(),
        _ => return Err("not a window action".into()),
    };
    done.map_err(|e| e.to_string())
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

/// The app's context with the window CSP's frame-src narrowed to the isolation frame's own origin and the Linked Servers' pages (policy::frame_sources,
/// policy::csp_with_frame_src). tauri.conf.json says frame-src 'none'; the frame's schema is made at build time and is known only here, so this swaps in exactly
/// that origin and https://*.ts.net:* and nothing else. If the schema cannot be read, frame-src stays 'none' (the isolation frame, and so every command, then fails closed).
fn context() -> tauri::Context<tauri::Wry> {
    let mut ctx = tauri::generate_context!();
    let src = match ctx.pattern() {
        tauri::Pattern::Isolation { schema, .. } => policy::isolation_frame_src(schema, cfg!(windows)),
        _ => None,
    };
    if let Some(src) = src {
        let sec = &mut ctx.config_mut().app.security;
        if let Some(tauri::utils::config::Csp::Policy(p)) = sec.csp.as_mut() { *p = policy::csp_with_frame_src(p, &policy::frame_sources(&src)); }
    }
    ctx
}

/// Debug and test builds: the allow-list's copies agree. policy::COMMANDS is what the window may call, commands.in is what build.rs makes a
/// permission for, and linked::COMMANDS are the Linked Servers' share. A drift stops a debug build at start and fails `cargo test`.
#[cfg(any(debug_assertions, test))]
fn check_command_list() {
    fn sorted(list: &[&'static str]) -> Vec<&'static str> {
        let mut v = list.to_vec();
        v.sort_unstable();
        v
    }
    const REGISTERED: &[&str] = include!("../commands.in");
    assert_eq!(sorted(&policy::COMMANDS), sorted(REGISTERED), "policy::COMMANDS and the build.rs manifest (commands.in) differ");
    for c in linked::COMMANDS {
        assert!(policy::COMMANDS.contains(&c), "linked::COMMANDS has {c}, which policy::COMMANDS does not allow");
    }
}

#[cfg(test)]
mod tests {
    #[test]
    fn the_allow_list_is_the_registered_one() {
        super::check_command_list();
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
    // --tray: start without the window (what start at login uses)
    let tray_only = std::env::args_os().any(|a| a == "--tray");
    tauri::Builder::default()
        // a second launch shows the running copy's window instead of starting a second engine on the same data folder (or opens a chat's page)
        .plugin(tauri_plugin_single_instance::init(|app, args, _cwd| on_second_launch(app, &args)))
        .plugin(tauri_plugin_dialog::init())
        .plugin(tauri_plugin_notification::init())
        // start at login, off by default: an OS login item that starts Byx with --tray (set from the tray or Settings, never on its own)
        .plugin(tauri_plugin_autostart::init(MacosLauncher::LaunchAgent, Some(vec!["--tray"])))
        // endpoint and public key from tauri.conf.json (plugins.updater); used from Rust only (update.rs), the window has no updater permission
        .plugin(tauri_plugin_updater::Builder::new().build())
        // the allow-list: exactly policy::COMMANDS (commands.in and capabilities/default.json grant the same set; the server_* ones live in linked.rs)
        .invoke_handler(tauri::generate_handler![
            open_external,
            start_at_login,
            set_start_at_login,
            quit_app,
            window_control,
            open_notify_settings,
            pick_folder,
            linked::server_links,
            linked::server_link_start,
            linked::server_link_status,
            linked::server_access_token,
            linked::server_reconfirm,
            linked::server_unlink,
            update_status,
            install_update,
            set_update_check
        ])
        .setup(move |app| {
            // started with an address and no running copy to hand it to (the hand-off above did not exit): open it and stop before anything else
            // (no engine, no tray), so this copy is primary for as short a time as possible and never becomes a second Byx
            #[cfg(windows)]
            if let Some(u) = open_url.as_deref() { std::process::exit(if shell_open(u) { 0 } else { 1 }); }
            #[cfg(any(debug_assertions, test))]
            check_command_list();
            let layout = engine::Layout::new(app.handle())?;
            // the Linked Servers' list sits beside the engine's data folder, not in it: the engine never reads it
            let service = policy::keychain_service(&app.config().identifier);
            let links = Arc::new(linked::Linked::open(layout.root().to_path_buf(), service));
            app.manage(Arc::clone(&links));
            // the update switch is saved beside it (update-check.json): the shell reads it before any window exists
            app.manage(Arc::new(update::UpdateState::open(layout.root().to_path_buf())));
            let eng = Arc::new(engine::Engine::new(layout)?);
            app.manage(Arc::clone(&eng));
            let open = MenuItem::with_id(app, "open", "Open Byx", true, None::<&str>)?;
            let version = MenuItem::with_id(app, "version", format!("Byx Desktop {}", app.package_info().version), false, None::<&str>)?;
            let check = MenuItem::with_id(app, "update", "Check for updates", true, None::<&str>)?;
            let quit_item = MenuItem::with_id(app, "quit", "Quit Byx", true, None::<&str>)?;
            let login = CheckMenuItem::with_id(app, "login", "Start at login, in the tray", true, app.autolaunch().is_enabled().unwrap_or(false), None::<&str>)?;
            app.manage(LoginItem(login.clone()));
            let menu = Menu::with_items(app, &[&open, &version, &check, &login, &quit_item])?;
            TrayIconBuilder::with_id("main")
                .icon(app.default_window_icon().cloned().ok_or("byx desktop: no app icon")?)
                .tooltip("Byx: starting")
                .menu(&menu)
                .show_menu_on_left_click(false)
                .on_menu_event(|app, ev| match ev.id().as_ref() {
                    "open" => open_window(app),
                    "update" => update::check_now(app),
                    "quit" => quit(app),
                    // the opposite of what the OS has (the click's own flip of the check mark is put right by set_login_start)
                    "login" => {
                        let want = !app.autolaunch().is_enabled().unwrap_or(false);
                        if let Err(e) = set_login_start(app, want) { app.dialog().message(e).title("Byx").kind(MessageDialogKind::Error).show(|_| {}); }
                    }
                    _ => {}
                })
                .on_tray_icon_event(|tray, ev| {
                    if let TrayIconEvent::Click { button: MouseButton::Left, button_state: MouseButtonState::Up, .. } = ev { open_window(tray.app_handle()); }
                })
                .build(app)?;
            // the automatic look for a newer version (not in a debug build): a first one 30 seconds after start, then when it is due (every 6 hours at most)
            update::start_auto(app.handle());
            let h = app.handle().clone();
            // a debug build only: BYX_DESKTOP_DEMO_PORT shows the console over a fake server, with no engine of its own (README pictures; policy::demo_port). A release build has no such line.
            #[cfg(debug_assertions)]
            match std::env::var("BYX_DESKTOP_DEMO_PORT").ok().and_then(|v| policy::demo_port(&v)) {
                Some(port) => eng.start_demo(port, move |ev| on_engine_event(&h, ev, tray_only)),
                None => eng.start(move |ev| on_engine_event(&h, ev, tray_only)),
            }
            #[cfg(not(debug_assertions))]
            eng.start(move |ev| on_engine_event(&h, ev, tray_only));
            let h = app.handle().clone();
            notify::start(Arc::clone(&eng), links, move |n| on_notice(&h, n));
            Ok(())
        })
        // closing destroys the webview (hiding would keep its memory); the app stays in the tray. The interface is re-fitted to the window's screen after a
        // move (between two screens of different size at one display scaling nothing else says so), a new display scaling, or a resize (a screen whose
        // resolution changes under a maximized window); on the same screen that changes nothing.
        .on_window_event(|w, ev| match ev {
            WindowEvent::CloseRequested { .. } => { let _ = w.destroy(); }
            WindowEvent::Moved(_) | WindowEvent::ScaleFactorChanged { .. } | WindowEvent::Resized(_) => {
                if let Some(v) = w.app_handle().get_webview_window(w.label()) { fit_scale(&v); }
            }
            _ => {}
        })
        .build(context())
        .expect("byx desktop: could not build the app")
        .run(|app, ev| match ev {
            // the last window closing is not a reason to exit; only Quit (app.exit) is
            RunEvent::ExitRequested { api, code, .. } => {
                if code.is_none() { api.prevent_exit(); }
            }
            // any exit: a bare EOF (after Quit the engine has already had its quit line and stopped; this then sends nothing). An exit that did not
            // come through Quit asked nobody, so it must not stop tmux chats.
            RunEvent::Exit => {
                if let Some(e) = app.try_state::<Arc<engine::Engine>>() { e.stop(QUIT_GRACE); }
            }
            // macOS: a click on the Dock icon (or opening the app again) with no window open builds one, as the tray icon does
            #[cfg(target_os = "macos")]
            RunEvent::Reopen { has_visible_windows: false, .. } => open_window(app),
            _ => {}
        });
}
