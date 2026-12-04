// The window's command allow-list (spec 6): a permission is generated for each app command named in commands.in (allow-<name>), and
// capabilities/default.json grants exactly these. Keep it equal to policy::COMMANDS and to main.rs's generate_handler! (test/desktop-config.test.js,
// `cargo test` and a debug build's start check them).
fn main() {
    const APP_COMMANDS: &[&str] = include!("commands.in");
    let app = tauri_build::AppManifest::new().commands(APP_COMMANDS);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(app)).expect("byx desktop: the tauri build step failed");
}
