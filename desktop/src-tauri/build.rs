// The window's commands (linked.rs COMMANDS): only these exist for it, each allowed by name in capabilities/default.json (spec 6: a command allow-list).
const COMMANDS: &[&str] = &["server_links", "server_link_start", "server_link_status", "server_access_token", "server_reconfirm", "server_unlink"];

fn main() {
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(tauri_build::AppManifest::new().commands(COMMANDS)))
        .expect("byx desktop: tauri-build failed");
}
