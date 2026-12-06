//! What Byx Setup asks of Windows: the HKCU keys, the running programs, the folders on disk, and running the embedded NSIS installer and the
//! installed uninstaller. The rules are model.rs's. Setup runs as the person, never elevates, and never ends another program.
//! On other systems this is a stub, so `cargo test` builds there (Byx Setup is Windows only).

#[cfg(windows)]
pub use windows::*;

#[cfg(windows)]
mod windows {
    use crate::model::{self, DataFolder, Env, Existing, FolderKind, Observed, Report, DATA_DIR_NAME, MAIN_EXE, PRODUCT_NAME, UNINSTALLER};
    use std::collections::HashSet;
    use std::fs::{self, OpenOptions};
    use std::io::{self, Write};
    use std::os::windows::ffi::OsStrExt;
    use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
    use std::os::windows::io::AsRawHandle;
    use std::os::windows::process::CommandExt;
    use std::path::{Path, PathBuf};
    use std::process::Command;
    use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};
    use windows_sys::Win32::Foundation::{CloseHandle, INVALID_HANDLE_VALUE};
    use windows_sys::Win32::Storage::FileSystem::{FileBasicInfo, GetDiskFreeSpaceExW, GetFileInformationByHandleEx, FILE_BASIC_INFO};
    use windows_sys::Win32::System::Diagnostics::ToolHelp::{CreateToolhelp32Snapshot, Process32FirstW, Process32NextW, PROCESSENTRY32W, TH32CS_SNAPPROCESS};
    use windows_sys::Win32::System::Threading::{OpenProcess, QueryFullProcessImageNameW, PROCESS_NAME_WIN32, PROCESS_QUERY_LIMITED_INFORMATION};
    use winreg::enums::{RegType, HKEY_CURRENT_USER, KEY_READ, KEY_SET_VALUE};
    use winreg::{RegKey, RegValue};

    const UNINSTALL_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Uninstall";
    const RUN_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Run";
    const APPROVED_KEY: &str = r"Software\Microsoft\Windows\CurrentVersion\Explorer\StartupApproved\Run";
    const POLL: Duration = Duration::from_millis(500);
    /// How long the uninstaller (which carries on in a copy of itself) has to take its key away.
    const REMOVE_WAIT: Duration = Duration::from_secs(120);

    fn var(name: &str) -> String { std::env::var(name).unwrap_or_default() }

    pub fn env() -> Env {
        let admin_only = ["ProgramFiles", "ProgramFiles(x86)", "ProgramW6432", "SystemRoot"].iter().map(|n| var(n)).filter(|v| !v.is_empty()).collect();
        Env { local_app_data: var("LOCALAPPDATA"), user_profile: var("USERPROFILE"), admin_only }
    }

    fn uninstall_value(name: &str) -> Option<String> {
        RegKey::predef(HKEY_CURRENT_USER).open_subkey(format!(r"{UNINSTALL_KEY}\{PRODUCT_NAME}")).ok()?.get_value::<String, _>(name).ok()
    }

    fn key_present() -> bool { RegKey::predef(HKEY_CURRENT_USER).open_subkey(format!(r"{UNINSTALL_KEY}\{PRODUCT_NAME}")).is_ok() }

    pub fn existing() -> Option<Existing> {
        let location = model::install_location(&uninstall_value("InstallLocation")?)?;
        Some(Existing { location, version: uninstall_value("DisplayVersion").unwrap_or_default() })
    }

    fn key_names(folder: &str) -> bool { existing().is_some_and(|e| model::same_path(&e.location, folder)) }

    /// Whether Byx starts at sign-in, as Byx Desktop's autostart plugin reads it: the Run value is there and Task Manager has not switched it off.
    pub fn login_on() -> bool {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let there = user.open_subkey(RUN_KEY).and_then(|k| k.get_value::<String, _>(PRODUCT_NAME)).is_ok();
        let off = user.open_subkey(APPROVED_KEY).and_then(|k| k.get_raw_value(PRODUCT_NAME)).is_ok_and(|v| v.bytes.first().is_some_and(|b| b % 2 == 1));
        there && !off
    }

    /// The same HKCU Run value tauri-plugin-autostart writes for Byx Desktop (its name, the program, --tray), so Settings and the tray show it.
    pub fn set_login(on: bool, folder: &str) -> Result<(), String> {
        let user = RegKey::predef(HKEY_CURRENT_USER);
        let failed = |e: io::Error| format!("could not change start at sign-in: {e}");
        if !on {
            return match user.open_subkey_with_flags(RUN_KEY, KEY_SET_VALUE).and_then(|k| k.delete_value(PRODUCT_NAME)) {
                Err(e) if e.kind() != io::ErrorKind::NotFound => Err(failed(e)),
                _ => Ok(()),
            };
        }
        let value = format!("\"{}\" --tray", model::join(folder, MAIN_EXE));
        user.create_subkey(RUN_KEY).and_then(|(k, _)| k.set_value(PRODUCT_NAME, &value)).map_err(failed)?;
        // a switch-off left by Task Manager would still win: set it back to on, as the plugin does
        if let Ok(k) = user.open_subkey_with_flags(APPROVED_KEY, KEY_READ | KEY_SET_VALUE) {
            let mut bytes = vec![0u8; 12];
            bytes[0] = 2;
            k.set_raw_value(PRODUCT_NAME, &RegValue { bytes: bytes.into(), vtype: RegType::REG_BINARY }).map_err(failed)?;
        }
        Ok(())
    }

    pub fn folder_kind(folder: &str) -> FolderKind {
        if model::parts(folder).is_none() { return FolderKind::Missing; }
        let p = Path::new(folder);
        match fs::read_dir(p) {
            Ok(mut it) => {
                if it.next().is_none() { FolderKind::Empty }
                else if p.join(MAIN_EXE).is_file() && p.join(UNINSTALLER).is_file() { FolderKind::ByxInstall }
                else { FolderKind::Occupied }
            }
            Err(e) if e.kind() == io::ErrorKind::NotFound => FolderKind::Missing,
            // the write probe says "no permission" in its own words
            Err(e) if e.kind() == io::ErrorKind::PermissionDenied => FolderKind::Empty,
            Err(_) => FolderKind::Occupied,
        }
    }

    /// The folder with the links and short names of its existing part followed.
    pub fn resolve(folder: &str) -> String {
        if model::parts(folder).is_none() { return folder.to_string(); }
        let mut base = PathBuf::from(folder.trim());
        let mut rest: Vec<std::ffi::OsString> = Vec::new();
        loop {
            if let Ok(real) = dunce::canonicalize(&base) {
                return rest.iter().rev().fold(real, |p: PathBuf, n| p.join(n)).to_string_lossy().into_owned();
            }
            match (base.file_name().map(|n| n.to_os_string()), base.parent().map(Path::to_path_buf)) {
                (Some(n), Some(up)) => { rest.push(n); base = up; }
                _ => return folder.to_string(),
            }
        }
    }

    /// The full paths of this person's running programs named like Byx Desktop's (another person's can't be opened, and is not ours).
    fn running_images() -> Vec<String> {
        let mut out = Vec::new();
        unsafe {
            let snap = CreateToolhelp32Snapshot(TH32CS_SNAPPROCESS, 0);
            if snap == INVALID_HANDLE_VALUE { return out; }
            let mut entry: PROCESSENTRY32W = std::mem::zeroed();
            entry.dwSize = std::mem::size_of::<PROCESSENTRY32W>() as u32;
            let mut more = Process32FirstW(snap, &mut entry) != 0;
            while more {
                let len = entry.szExeFile.iter().position(|c| *c == 0).unwrap_or(entry.szExeFile.len());
                if String::from_utf16_lossy(&entry.szExeFile[..len]).eq_ignore_ascii_case(MAIN_EXE) {
                    let process = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, entry.th32ProcessID);
                    if !process.is_null() {
                        let mut buf = [0u16; 1024];
                        let mut size = buf.len() as u32;
                        if QueryFullProcessImageNameW(process, PROCESS_NAME_WIN32, buf.as_mut_ptr(), &mut size) != 0 {
                            out.push(String::from_utf16_lossy(&buf[..size as usize]));
                        }
                        CloseHandle(process);
                    }
                }
                more = Process32NextW(snap, &mut entry) != 0;
            }
            CloseHandle(snap);
        }
        out
    }

    fn free_space(folder: &str) -> Option<u64> {
        let existing = Path::new(folder).ancestors().find(|p| p.is_dir())?;
        let wide: Vec<u16> = existing.as_os_str().encode_wide().chain(Some(0)).collect();
        let mut free = 0u64;
        let ok = unsafe { GetDiskFreeSpaceExW(wide.as_ptr(), &mut free, std::ptr::null_mut(), std::ptr::null_mut()) };
        (ok != 0).then_some(free)
    }

    fn io_failure(r: &mut Report, what: &str, e: &io::Error) {
        r.denied |= e.kind() == io::ErrorKind::PermissionDenied;
        // ERROR_HANDLE_DISK_FULL, ERROR_DISK_FULL
        r.no_space |= matches!(e.raw_os_error(), Some(39) | Some(112));
        r.failed.push(format!("{what}: {e}"));
    }

    fn probe_write(folder: &str) -> io::Result<()> {
        fs::create_dir_all(folder)?;
        let probe = Path::new(folder).join(format!(".byx-setup-{}.tmp", std::process::id()));
        OpenOptions::new().write(true).create_new(true).open(&probe)?;
        fs::remove_file(probe)
    }

    /// The embedded installer in a new folder of its own under %TEMP% (nothing planted can sit beside it), removed again when this is dropped.
    struct TempInstaller { dir: PathBuf, exe: PathBuf }

    impl TempInstaller {
        fn write(payload: &[u8]) -> io::Result<TempInstaller> {
            let nanos = SystemTime::now().duration_since(UNIX_EPOCH).map(|d| d.as_nanos()).unwrap_or(0);
            let dir = std::env::temp_dir().join(format!("byx-setup-{}-{nanos}", std::process::id()));
            fs::create_dir(&dir)?;
            let t = TempInstaller { exe: dir.join("byx-desktop-installer.exe"), dir };
            OpenOptions::new().write(true).create_new(true).open(&t.exe)?.write_all(payload)?;
            Ok(t)
        }
    }

    impl Drop for TempInstaller {
        fn drop(&mut self) {
            // a virus scanner may hold the file for a moment after it ran
            for _ in 0..20 {
                if fs::remove_file(&self.exe).is_ok() || !self.exe.exists() { break; }
                std::thread::sleep(Duration::from_millis(100));
            }
            let _ = fs::remove_dir(&self.dir);
        }
    }

    /// Now as a FILETIME (100 ns since 1601).
    fn filetime_now() -> i64 {
        let since = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default();
        116_444_736_000_000_000 + (since.as_nanos() / 100) as i64
    }

    /// When NTFS last changed the file. The installer gives each file its build date back, but this time it cannot set, so a reinstall over the same
    /// files still shows what has been written.
    fn changed(path: &Path) -> Option<i64> {
        // FILE_READ_ATTRIBUTES, sharing everything: never in the installer's way
        let f = OpenOptions::new().access_mode(0x80).share_mode(7).open(path).ok()?;
        let mut info: FILE_BASIC_INFO = unsafe { std::mem::zeroed() };
        let ok = unsafe { GetFileInformationByHandleEx(f.as_raw_handle() as _, FileBasicInfo, std::ptr::addr_of_mut!(info).cast(), std::mem::size_of::<FILE_BASIC_INFO>() as u32) };
        (ok != 0).then_some(info.ChangeTime)
    }

    fn shortcuts() -> [PathBuf; 2] {
        let programs = PathBuf::from(var("APPDATA")).join(r"Microsoft\Windows\Start Menu\Programs");
        let name = format!("{PRODUCT_NAME}.lnk");
        [programs.join(&name), programs.join(PRODUCT_NAME).join(name)]
    }

    struct Watch { since: i64, was_registered: bool, written: HashSet<PathBuf> }

    impl Watch {
        fn look(&mut self, folder: &str) -> Observed {
            let mut o = Observed::default();
            let mut dirs = vec![PathBuf::from(folder)];
            let mut newest = 0;
            while let Some(d) = dirs.pop() {
                let Ok(entries) = fs::read_dir(&d) else { continue };
                for e in entries.flatten() {
                    let (Ok(kind), path) = (e.file_type(), e.path()) else { continue };
                    if kind.is_dir() { dirs.push(path); continue; }
                    if !kind.is_file() { continue; }
                    if !self.written.contains(&path) {
                        let Some(t) = changed(&path).filter(|t| *t >= self.since) else { continue };
                        if t >= newest {
                            newest = t;
                            o.last_file = path.strip_prefix(folder).unwrap_or(&path).to_string_lossy().into_owned();
                        }
                        self.written.insert(path.clone());
                    }
                    o.files += 1;
                    o.bytes += e.metadata().map(|m| m.len()).unwrap_or(0);
                }
            }
            o.exe = self.written.contains(&Path::new(folder).join(MAIN_EXE));
            o.shortcut = shortcuts().iter().any(|s| changed(s).is_some_and(|t| t >= self.since));
            o.registered = !self.was_registered && key_names(folder);
            o
        }
    }

    /// Runs the embedded installer silently into `folder` and checks what it left. `need`: the bytes it writes there.
    pub fn install(payload: &[u8], folder: &str, need: u64, mut seen: impl FnMut(&Observed)) -> Report {
        let mut r = Report::default();
        if model::byx_running(&running_images()) { r.running = true; return r; }
        if let Err(e) = probe_write(folder) { io_failure(&mut r, "cannot write", &e); return r; }
        if free_space(folder).is_some_and(|f| f < need) { r.no_space = true; r.failed.push(format!("needs {need} bytes free")); return r; }
        let temp = match TempInstaller::write(payload) {
            Ok(t) => t,
            Err(e) => { io_failure(&mut r, "cannot unpack the installer to the temp folder", &e); r.denied = false; return r; }
        };
        let mut watch = Watch { since: filetime_now() - 10_000_000, was_registered: key_names(folder), written: HashSet::new() };
        // NSIS takes /D= last, as the rest of the command line, never quoted (spaces and all)
        match Command::new(&temp.exe).raw_arg("/S").raw_arg(format!("/D={folder}")).spawn() {
            Err(e) => io_failure(&mut r, "could not start the installer", &e),
            Ok(mut child) => loop {
                match child.try_wait() {
                    Ok(Some(status)) => { r.exit = status.code(); break; }
                    Ok(None) => {}
                    Err(e) => { io_failure(&mut r, "lost the installer", &e); break; }
                }
                seen(&watch.look(folder));
                std::thread::sleep(POLL);
            },
        }
        if r.exit.is_some() {
            let location = uninstall_value("InstallLocation");
            r.failed.extend(model::failed_checks(Path::new(folder).join(MAIN_EXE).is_file(), shortcuts().iter().any(|s| s.is_file()), location.as_deref(), folder));
        }
        if !r.passed() && free_space(folder).is_some_and(|f| f < need) { r.no_space = true; }
        r
    }

    /// Runs the installed uninstaller silently and waits for the uninstall key to go.
    pub fn uninstall(folder: &str) -> Report {
        let mut r = Report::default();
        if model::byx_running(&running_images()) { r.running = true; return r; }
        let un = Path::new(folder).join(UNINSTALLER);
        if !un.is_file() { r.failed.push(format!("missing: {}", un.display())); return r; }
        match Command::new(&un).raw_arg("/S").status() {
            Err(e) => io_failure(&mut r, "could not start the uninstaller", &e),
            Ok(status) => r.exit = status.code(),
        }
        if r.exit == Some(0) {
            let start = Instant::now();
            let left = || key_present() || Path::new(folder).join(MAIN_EXE).exists();
            while left() && start.elapsed() < REMOVE_WAIT { std::thread::sleep(POLL); }
            if key_present() { r.failed.push("the uninstall key is still there".into()); }
        }
        r
    }

    /// The project folders Byx Desktop's own list names (project-folders.js). A list that can't be read keeps the data.
    fn project_folders(data: &Path) -> Result<Vec<String>, String> {
        let unreadable = || "the list of project folders could not be read".to_string();
        let text = match fs::read_to_string(data.join("data").join("project-folders.json")) {
            Ok(t) => t,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(Vec::new()),
            Err(_) => return Err(unreadable()),
        };
        let list: serde_json::Value = serde_json::from_str(&text).map_err(|_| unreadable())?;
        let mut out = Vec::new();
        for key in ["roots", "extras"] {
            for p in list.get(key).and_then(|v| v.as_array()).into_iter().flatten().filter_map(|v| v.as_str()) {
                out.push(p.to_string());
                out.push(resolve(p));
            }
        }
        Ok(out)
    }

    /// Deletes %LOCALAPPDATA%\Byx Desktop, and only it, when the model's rule allows. Links inside it are removed, never followed.
    pub fn remove_data(env: &Env) -> Result<(), String> {
        let path = model::join(&env.local_app_data, DATA_DIR_NAME);
        let meta = match fs::symlink_metadata(&path) {
            Ok(m) => m,
            Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
            Err(e) => return Err(e.to_string()),
        };
        let real = |p: &str| dunce::canonicalize(p).map(|p| p.to_string_lossy().into_owned()).map_err(|e| e.to_string());
        // 0x400: FILE_ATTRIBUTE_REPARSE_POINT (a junction or a symlink)
        let folder = DataFolder { resolved: real(&path)?, base_resolved: real(&env.local_app_data)?, is_link: meta.file_attributes() & 0x400 != 0, path };
        model::may_remove_data(env, &folder, &project_folders(Path::new(&folder.path))?)?;
        fs::remove_dir_all(&folder.path).map_err(|e| format!("they could not all be deleted ({e})"))
    }

    /// Starts the installed Byx Desktop on its own: it stays when Setup closes.
    pub fn open_byx(folder: &str) -> Result<(), String> {
        const DETACHED_PROCESS: u32 = 0x0000_0008;
        const CREATE_NEW_PROCESS_GROUP: u32 = 0x0000_0200;
        Command::new(Path::new(folder).join(MAIN_EXE)).current_dir(folder).creation_flags(DETACHED_PROCESS | CREATE_NEW_PROCESS_GROUP)
            .spawn().map(drop).map_err(|e| format!("could not open Byx: {e}"))
    }
}

#[cfg(not(windows))]
pub use other::*;

#[cfg(not(windows))]
mod other {
    use crate::model::{Env, Existing, FolderKind, Observed, Report};

    const ONLY: &str = "Byx Setup runs on Windows only";

    pub fn env() -> Env { Env::default() }
    pub fn existing() -> Option<Existing> { None }
    pub fn login_on() -> bool { false }
    pub fn set_login(_on: bool, _folder: &str) -> Result<(), String> { Err(ONLY.into()) }
    pub fn folder_kind(_folder: &str) -> FolderKind { FolderKind::Missing }
    pub fn resolve(folder: &str) -> String { folder.to_string() }
    pub fn install(_payload: &[u8], _folder: &str, _need: u64, _seen: impl FnMut(&Observed)) -> Report { Report { failed: vec![ONLY.into()], ..Report::default() } }
    pub fn uninstall(_folder: &str) -> Report { Report { failed: vec![ONLY.into()], ..Report::default() } }
    pub fn remove_data(_env: &Env) -> Result<(), String> { Err(ONLY.into()) }
    pub fn open_byx(_folder: &str) -> Result<(), String> { Err(ONLY.into()) }
}
