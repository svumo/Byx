//! A Windows job object that kills every process in it when it is closed: the engine, its PTYs and their conhost/OpenConsole. One per engine
//! run, so a crashed engine's leftovers end with it, and the shell dying (even killed) takes the engine with it. Nothing breaks away from it (no
//! BREAKAWAY_OK): a page a chat opens is opened by the shell, which is outside it.
use std::ffi::OsString;
use std::os::windows::ffi::{OsStrExt, OsStringExt};
use std::os::windows::io::AsRawHandle;
use std::path::Path;
use windows_sys::Win32::Foundation::{CloseHandle, HANDLE};
use windows_sys::Win32::Storage::FileSystem::GetShortPathNameW;
use windows_sys::Win32::System::JobObjects::{
    AssignProcessToJobObject, CreateJobObjectW, JobObjectExtendedLimitInformation, SetInformationJobObject, JOBOBJECT_EXTENDED_LIMIT_INFORMATION,
    JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE,
};

pub struct Job(HANDLE);
// The handle is only closed (in Drop) and never shared.
unsafe impl Send for Job {}

impl Job {
    pub fn for_child(child: &std::process::Child) -> std::io::Result<Job> {
        unsafe {
            let h = CreateJobObjectW(std::ptr::null(), std::ptr::null());
            if h.is_null() { return Err(std::io::Error::last_os_error()); }
            let job = Job(h);
            let mut info: JOBOBJECT_EXTENDED_LIMIT_INFORMATION = std::mem::zeroed();
            info.BasicLimitInformation.LimitFlags = JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE;
            let size = std::mem::size_of::<JOBOBJECT_EXTENDED_LIMIT_INFORMATION>() as u32;
            if SetInformationJobObject(h, JobObjectExtendedLimitInformation, &info as *const _ as *const core::ffi::c_void, size) == 0 {
                return Err(std::io::Error::last_os_error());
            }
            if AssignProcessToJobObject(h, child.as_raw_handle() as HANDLE) == 0 { return Err(std::io::Error::last_os_error()); }
            Ok(job)
        }
    }
}

impl Drop for Job {
    fn drop(&mut self) {
        unsafe { CloseHandle(self.0); }
    }
}

/// The path without spaces (its 8.3 name when it has some): tools that split BROWSER on spaces (gh, a shell's `$BROWSER url`) would cut
/// "Byx Desktop" in two. None on a volume that keeps no 8.3 names: then BROWSER is not set and the chats open pages as before (in the job).
pub fn short_path(p: &Path) -> Option<OsString> {
    if !p.as_os_str().to_string_lossy().contains(' ') { return Some(p.as_os_str().to_os_string()); }
    let wide: Vec<u16> = p.as_os_str().encode_wide().chain(Some(0)).collect();
    let mut buf = vec![0u16; 1024];
    let n = unsafe { GetShortPathNameW(wide.as_ptr(), buf.as_mut_ptr(), buf.len() as u32) } as usize;
    if n == 0 || n >= buf.len() { return None; }
    let s = OsString::from_wide(&buf[..n]);
    (!s.to_string_lossy().contains(' ')).then_some(s)
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::io::{BufRead, BufReader, Write};
    use std::os::windows::process::CommandExt;
    use std::process::{Command, Stdio};
    use std::time::{Duration, Instant};
    use windows_sys::Win32::System::Threading::{GetExitCodeProcess, OpenProcess, TerminateProcess, CREATE_BREAKAWAY_FROM_JOB, PROCESS_QUERY_LIMITED_INFORMATION, PROCESS_TERMINATE};

    /// Set for the copy of this test program that the job test puts in its job.
    const INNER: &str = "BYX_JOB_TEST_INNER";
    const STILL_ACTIVE: u32 = 259;

    /// A process that runs for a minute and needs nothing (it stands in for a chat's program).
    fn sleeper() -> Command {
        let mut c = Command::new("ping");
        c.args(["-n", "60", "127.0.0.1"]).stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null());
        c
    }

    fn alive(pid: u32) -> bool {
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() { return false; }
            let mut code = 0u32;
            let ok = GetExitCodeProcess(h, &mut code);
            CloseHandle(h);
            ok != 0 && code == STILL_ACTIVE
        }
    }

    fn kill(pid: u32) {
        unsafe {
            let h = OpenProcess(PROCESS_TERMINATE, 0, pid);
            if !h.is_null() { TerminateProcess(h, 1); CloseHandle(h); }
        }
    }

    /// The process the job test puts in its job (a stand-in for the engine): once it is in (a line on stdin), it starts a sleeper as usual (a
    /// chat) and tries one more with CREATE_BREAKAWAY_FROM_JOB, prints what happened and waits. Run on its own (no INNER), it does nothing.
    #[test]
    fn inner_process() {
        if std::env::var_os(INNER).is_none() { return; }
        let mut line = String::new();
        std::io::stdin().read_line(&mut line).unwrap();
        let chat = sleeper().spawn().unwrap();
        let away = match sleeper().creation_flags(CREATE_BREAKAWAY_FROM_JOB).spawn() { Ok(c) => c.id().to_string(), Err(_) => "refused".into() };
        println!("PIDS {} {}", chat.id(), away);
        std::io::stdout().flush().unwrap();
        std::thread::sleep(Duration::from_secs(60));
    }

    #[test]
    fn closing_the_job_ends_its_tree_and_nothing_breaks_away() {
        let mut engine = Command::new(std::env::current_exe().unwrap())
            .args(["--exact", "engine::job::tests::inner_process", "--nocapture", "--test-threads=1"])
            .env(INNER, "1")
            .stdin(Stdio::piped()).stdout(Stdio::piped()).stderr(Stdio::null())
            .spawn().unwrap();
        let job = Job::for_child(&engine).unwrap();
        writeln!(engine.stdin.as_mut().unwrap(), "go").unwrap();
        // libtest prints "test ... " before the test runs, on the same line
        let line = BufReader::new(engine.stdout.take().unwrap()).lines().map_while(Result::ok).find_map(|l| l.split_once("PIDS ").map(|(_, r)| r.to_string())).expect("no pids from the inner process");
        let mut it = line.split(' ');
        let chat: u32 = it.next().unwrap().trim().parse().unwrap();
        let away = it.next().unwrap().trim().to_string();
        drop(job);
        let t0 = Instant::now();
        while (alive(chat) || alive(engine.id())) && t0.elapsed() < Duration::from_secs(10) { std::thread::sleep(Duration::from_millis(100)); }
        let after = (alive(engine.id()), alive(chat));
        kill(chat);
        if let Ok(p) = away.parse() { kill(p); }
        let _ = engine.kill();
        let _ = engine.wait();
        assert_eq!(away, "refused", "a process in the job could start one outside it");
        assert_eq!(after, (false, false), "alive after the job closed: (engine, chat)");
    }

    #[test]
    fn short_path_has_no_space() {
        let dir = std::env::temp_dir().join(format!("byx desktop test {}", std::process::id()));
        std::fs::create_dir_all(&dir).unwrap();
        let s = short_path(&dir);
        let _ = std::fs::remove_dir_all(&dir);
        // the 8.3 name, or none on a volume that keeps none
        if let Some(s) = s { assert!(!s.to_string_lossy().contains(' '), "{s:?}"); }
        assert_eq!(short_path(Path::new(r"C:\Windows\System32")), Some(OsString::from(r"C:\Windows\System32")));
    }
}
