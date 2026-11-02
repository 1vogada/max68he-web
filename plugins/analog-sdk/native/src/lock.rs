//! The app's cross-process keyboard lock (max68he src/lock.js), read and taken the same way: a JSON
//! file `{ pid, started, owner, since }` in the temp folder, created exclusively. A holder whose pid
//! is gone, or whose pid now belongs to a process that started at another time, no longer counts.
//! The plugin takes it only for the few milliseconds it talks to the keyboard's settings interface.

use std::fs::{self, OpenOptions};
use std::io::Write;
use std::path::PathBuf;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

const HALF_WRITTEN_MS: u128 = 3000;
const SAME_START_MS: i64 = 3000;

/// %TEMP%\max68he-keyboard.lock like Node's os.tmpdir() (TEMP, then TMP), or MAX68HE_LOCK_FILE
pub fn lock_path() -> PathBuf {
    if let Some(f) = std::env::var_os("MAX68HE_LOCK_FILE") {
        return PathBuf::from(f);
    }
    let dir = std::env::var_os("TEMP").or_else(|| std::env::var_os("TMP")).map(PathBuf::from).unwrap_or_else(std::env::temp_dir);
    dir.join("max68he-keyboard.lock")
}

#[derive(Debug, PartialEq)]
pub enum State {
    Free,
    /// someone else has the keyboard (their owner text)
    Held(String),
}

/// `"key": 123` or `"key": "text"` from the lock's one-line JSON (lock.js writes nothing nested)
fn field<'a>(json: &'a str, key: &str) -> Option<&'a str> {
    let at = json.find(&format!("\"{key}\""))? + key.len() + 2;
    let rest = json[at..].trim_start().strip_prefix(':')?.trim_start();
    if let Some(s) = rest.strip_prefix('"') {
        return s.find('"').map(|e| &s[..e]);
    }
    let end = rest.find(|c: char| !(c.is_ascii_digit() || c == '-' || c == '.')).unwrap_or(rest.len());
    Some(&rest[..end])
}

/// the holder in a lock file's text: (pid, started ms) when readable
pub fn parse(json: &str) -> Option<(u32, Option<i64>, String)> {
    let pid = field(json, "pid")?.parse().ok()?;
    let started = field(json, "started").and_then(|s| s.parse::<f64>().ok()).map(|v| v as i64);
    let owner = field(json, "owner").unwrap_or("another program").to_string();
    Some((pid, started, owner))
}

/// does that holder still run (its pid is alive and started then)? Unknown counts as running.
fn holder_runs(pid: u32, started: Option<i64>) -> bool {
    match sys::process(pid) {
        sys::Proc::Gone => false,
        sys::Proc::Running(None) => true,
        sys::Proc::Running(Some(s)) => started.map_or(true, |st| (s - st).abs() <= SAME_START_MS),
    }
}

fn now_ms() -> u128 {
    SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_millis()
}

fn exe_name() -> String {
    std::env::current_exe().ok().and_then(|p| p.file_name().map(|n| n.to_string_lossy().into_owned())).unwrap_or_else(|| "a game".into())
}

/// Takes the lock (Free) or says who has it. Never removes a live holder's file.
pub fn try_acquire() -> State {
    let file = lock_path();
    let me = std::process::id();
    for _ in 0..2 {
        let body = format!(
            "{{\"pid\":{me},\"started\":{},\"owner\":\"the Wooting analog plugin in {}\",\"since\":{}}}",
            sys::own_start_ms().unwrap_or(0),
            exe_name().replace(['"', '\\'], ""),
            now_ms()
        );
        match OpenOptions::new().write(true).create_new(true).open(&file) {
            Ok(mut f) => {
                let _ = f.write_all(body.as_bytes());
                return State::Free;
            }
            Err(e) if e.kind() != std::io::ErrorKind::AlreadyExists => return State::Held(format!("lock file error: {e}")),
            Err(_) => {}
        }
        let raw = fs::read_to_string(&file).ok();
        match raw.as_deref().and_then(parse) {
            Some((pid, _, _)) if pid == me => return State::Free,
            Some((pid, started, owner)) if holder_runs(pid, started) => return State::Held(owner),
            None if raw.is_some() => {
                let age = fs::metadata(&file).and_then(|m| m.modified()).ok().and_then(|t| t.elapsed().ok()).unwrap_or(Duration::MAX);
                if age.as_millis() < HALF_WRITTEN_MS {
                    return State::Held("another program".into());
                }
            }
            _ => {}
        }
        // stale: remove it unless someone replaced it meanwhile, then try once more
        if raw.is_some() && fs::read_to_string(&file).ok() == raw {
            let _ = fs::remove_file(&file);
        }
    }
    State::Held("another program".into())
}

/// Gives the lock back if this process holds it.
pub fn release() {
    let file = lock_path();
    if let Some((pid, _, _)) = fs::read_to_string(&file).ok().as_deref().and_then(parse) {
        if pid == std::process::id() {
            let _ = fs::remove_file(&file);
        }
    }
}

#[cfg(windows)]
mod sys {
    use windows_sys::Win32::Foundation::{CloseHandle, GetLastError, ERROR_ACCESS_DENIED, FILETIME, STILL_ACTIVE};
    use windows_sys::Win32::System::Threading::{
        GetCurrentProcess, GetExitCodeProcess, GetProcessTimes, OpenProcess, PROCESS_QUERY_LIMITED_INFORMATION,
    };

    pub enum Proc {
        Gone,
        Running(Option<i64>),
    }

    fn start_ms(h: windows_sys::Win32::Foundation::HANDLE) -> Option<i64> {
        let z = FILETIME { dwLowDateTime: 0, dwHighDateTime: 0 };
        let (mut c, mut e, mut k, mut u) = (z, z, z, z);
        if unsafe { GetProcessTimes(h, &mut c, &mut e, &mut k, &mut u) } == 0 {
            return None;
        }
        let t = ((c.dwHighDateTime as u64) << 32 | c.dwLowDateTime as u64) as i64;
        Some(t / 10_000 - 11_644_473_600_000) // 100 ns since 1601 -> ms since 1970
    }

    pub fn own_start_ms() -> Option<i64> {
        start_ms(unsafe { GetCurrentProcess() })
    }

    pub fn process(pid: u32) -> Proc {
        unsafe {
            let h = OpenProcess(PROCESS_QUERY_LIMITED_INFORMATION, 0, pid);
            if h.is_null() {
                // like Node's process.kill(pid, 0): no permission means it exists
                return if GetLastError() == ERROR_ACCESS_DENIED { Proc::Running(None) } else { Proc::Gone };
            }
            let mut code = 0u32;
            let alive = GetExitCodeProcess(h, &mut code) != 0 && code == STILL_ACTIVE as u32;
            let s = start_ms(h);
            CloseHandle(h);
            if alive {
                Proc::Running(s)
            } else {
                Proc::Gone
            }
        }
    }
}

#[cfg(unix)]
mod sys {
    pub enum Proc {
        Gone,
        Running(Option<i64>),
    }
    pub fn own_start_ms() -> Option<i64> {
        None
    }
    pub fn process(pid: u32) -> Proc {
        let r = unsafe { libc::kill(pid as i32, 0) };
        if r == 0 || std::io::Error::last_os_error().raw_os_error() == Some(libc::EPERM) {
            Proc::Running(None)
        } else {
            Proc::Gone
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn reads_lock_js_files() {
        let j = r#"{"pid":1234,"started":1761740000123,"owner":"the web UI","since":"2026-10-29T10:00:00.000Z"}"#;
        assert_eq!(parse(j), Some((1234, Some(1761740000123), "the web UI".into())));
        assert_eq!(parse(r#"{"pid":7}"#), Some((7, None, "another program".into())));
        assert_eq!(parse("{\"pid\":"), None);
    }

    #[test]
    fn takes_and_gives_back_and_respects_a_live_holder() {
        let f = std::env::temp_dir().join(format!("max68he-analog-test-{}.lock", std::process::id()));
        std::env::set_var("MAX68HE_LOCK_FILE", &f);
        let _ = fs::remove_file(&f);
        assert_eq!(try_acquire(), State::Free);
        assert!(parse(&fs::read_to_string(&f).unwrap()).unwrap().0 == std::process::id());
        release();
        assert!(!f.exists());
        // a dead holder is stale and gets replaced
        fs::write(&f, r#"{"pid":4000000000,"started":1,"owner":"gone"}"#).unwrap();
        assert_eq!(try_acquire(), State::Free);
        release();
        // a live holder: a child process that runs for the test
        #[cfg(windows)]
        let mut child = std::process::Command::new("cmd").args(["/c", "ping -n 30 127.0.0.1 >nul"]).spawn().unwrap();
        #[cfg(unix)]
        let mut child = std::process::Command::new("sleep").arg("30").spawn().unwrap();
        fs::write(&f, format!(r#"{{"pid":{},"owner":"the web UI"}}"#, child.id())).unwrap();
        assert_eq!(try_acquire(), State::Held("the web UI".into()));
        let _ = child.kill();
        let _ = child.wait();
        assert_eq!(try_acquire(), State::Free, "its process ended: stale");
        release();
        assert!(!f.exists());
        std::env::remove_var("MAX68HE_LOCK_FILE");
    }
}
