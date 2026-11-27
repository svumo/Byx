// The window's command allow-list (spec 6): a permission is generated for each app command named here (allow-<name>), and capabilities/default.json grants
// exactly these. Keep it equal to policy::COMMANDS and to main.rs's generate_handler! (test/desktop-config.test.js checks all three).
fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(&["open_external"])))
        .expect("byx desktop: the tauri build step failed");
}
