// The window's command allow-list (spec 6): a permission is generated for each app command named here (allow-<name>), and capabilities/default.json grants
// exactly these. Keep it equal to policy::COMMANDS and to main.rs's generate_handler! (test/desktop-config.test.js checks all three).
fn main() {
    // The window's commands are an allow-list (spec 6, policy::COMMANDS): each one named here needs its allow-<name> permission in capabilities/default.json.
    // The six server_* commands are the Linked Servers' (linked.rs).
    let app = tauri_build::AppManifest::new().commands(&["open_external", "start_at_login", "set_start_at_login", "quit_app", "window_control", "open_notify_settings", "server_links", "server_link_start", "server_link_status", "server_access_token", "server_reconfirm", "server_unlink"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(app)).expect("byx desktop: the tauri build step failed");
}
