// Byx Setup's build: the two fonts copied from the design system (never fetched), the NSIS installer embedded from BYX_SETUP_PAYLOAD with its
// manifest beside it (<installer>.manifest.json, scripts/release/lib.js payload-manifest), and the window's command allow-list.
use std::{env, fs, path::PathBuf};

fn main() {
    let here = PathBuf::from(env::var("CARGO_MANIFEST_DIR").expect("CARGO_MANIFEST_DIR"));
    let out = PathBuf::from(env::var("OUT_DIR").expect("OUT_DIR"));

    let from = here.join("../../../docs/design/byx-design-system/fonts");
    let to = here.join("../ui/fonts");
    fs::create_dir_all(&to).expect("byx setup: cannot make ui/fonts");
    for font in ["Inter-variable.woff2", "JetBrainsMono.woff2"] {
        println!("cargo:rerun-if-changed={}", from.join(font).display());
        fs::copy(from.join(font), to.join(font)).unwrap_or_else(|e| panic!("byx setup: cannot copy {font}: {e}"));
    }

    println!("cargo:rerun-if-env-changed=BYX_SETUP_PAYLOAD");
    let code = match env::var("BYX_SETUP_PAYLOAD") {
        Ok(payload) if !payload.trim().is_empty() => {
            let manifest = format!("{payload}.manifest.json");
            for f in [&payload, &manifest] {
                let p = PathBuf::from(f);
                assert!(p.is_absolute() && p.is_file(), "byx setup: BYX_SETUP_PAYLOAD must be the installer's full path, with its manifest beside it; missing: {f}");
                println!("cargo:rerun-if-changed={f}");
            }
            format!("pub const PAYLOAD: Option<&[u8]> = Some(include_bytes!({payload:?}));\npub const MANIFEST: Option<&str> = Some(include_str!({manifest:?}));\n")
        }
        // a dev build: Setup shows that it holds no payload
        _ => "pub const PAYLOAD: Option<&[u8]> = None;\npub const MANIFEST: Option<&str> = None;\n".to_string(),
    };
    fs::write(out.join("payload.rs"), code).expect("byx setup: cannot write payload.rs");

    let app = tauri_build::AppManifest::new().commands(&["pick_folder", "install", "uninstall", "open_byx", "copy_details", "close"]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(app)).expect("byx setup: the tauri build step failed");
}
