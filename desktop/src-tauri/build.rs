fn main() {
    // The window's commands are an allow-list (spec 6): each one named here needs its allow-<name> permission in capabilities/default.json.
    let app = tauri_build::AppManifest::new().commands(&["start_at_login", "set_start_at_login", "quit_app"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(app)).expect("failed to run tauri-build");
}
