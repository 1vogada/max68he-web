//! Wooting Analog SDK plugin for the Attack Shark MAX68HE (X68MAX, board 2755): games and apps that
//! read analog keys through the Wooting Analog SDK get this keyboard's per-key depth.
//!
//! It speaks the SDK's C plugin ABI (includes/plugin.h in github.com/WootingKb/wooting-analog-sdk):
//! exported `ANALOG_SDK_PLUGIN_ABI_VERSION`, `name`, `initialise`, `is_initialised`, `unload`,
//! `read_analog`, `read_full_buffer`, `device_info`. The structs below are written from that public
//! header (no SDK code is copied). The C ABI is used rather than the Rust `_plugin_create` one because
//! a Rust trait object only works when plugin and SDK were built by the same compiler and crate version.
//!
//! A background thread (link.rs) reads the keyboard's travel stream; the SDK's calls only read atomics.

mod link;
pub mod lock;
pub mod proto;
mod usage;

use std::ffi::{c_char, c_void};
use std::panic::catch_unwind;
use std::sync::atomic::{AtomicBool, AtomicU16, AtomicU32, AtomicU64, Ordering};
use std::sync::Mutex;

use proto::{analog, SLOTS};

#[cfg(not(feature = "abi2"))]
#[no_mangle]
pub static ANALOG_SDK_PLUGIN_ABI_VERSION: u32 = 1;
#[cfg(feature = "abi2")]
#[no_mangle]
pub static ANALOG_SDK_PLUGIN_ABI_VERSION: u32 = 2;

// WootingAnalogResult codes the SDK understands as errors (negative)
const NO_DEVICES: i32 = -1999;

/// WootingAnalog_DeviceInfo_FFI (+ ABI 2's support_level, which sits in ABI 1's tail padding)
#[repr(C)]
pub struct DeviceInfoFfi {
    pub vendor_id: u16,
    pub product_id: u16,
    pub manufacturer_name: *const c_char,
    pub device_name: *const c_char,
    pub device_id: u64,
    /// DeviceType: 1 = keyboard
    pub device_type: i32,
    /// DeviceSupportLevel (ABI 2): 0 = limited (keycodes and values, no metadata)
    pub support_level: i32,
}
unsafe impl Send for DeviceInfoFfi {}

pub type DeviceEvent = extern "C" fn(*mut c_void, i32, *const DeviceInfoFfi);
const EVENT_CONNECTED: i32 = 1;
const EVENT_DISCONNECTED: i32 = 2;

/// what the link thread knows; the SDK's read calls only look here
pub struct Shared {
    pub depth: [AtomicU16; SLOTS],
    /// a value > 0 went out in read_full_buffer and its 0 has not yet
    reported: [AtomicBool; SLOTS],
    pub unit_um: AtomicU32,
    pub full_um: AtomicU32,
    pub device_id: AtomicU64, // 0 = not connected
}

pub static SHARED: Shared = Shared {
    depth: [const { AtomicU16::new(0) }; SLOTS],
    reported: [const { AtomicBool::new(false) }; SLOTS],
    unit_um: AtomicU32::new(5),
    full_um: AtomicU32::new(proto::FULL_UM),
    device_id: AtomicU64::new(0),
};

struct Callback {
    data: usize,
    f: DeviceEvent,
}
static CALLBACK: Mutex<Option<Callback>> = Mutex::new(None);
/// device infos handed to the SDK stay valid until unload (the header asks for that)
static INFOS: Mutex<Vec<Box<DeviceInfoFfi>>> = Mutex::new(Vec::new());
static INITIALISED: AtomicBool = AtomicBool::new(false);

const MANUFACTURER: &[u8] = b"Attack Shark\0";
const DEVICE_NAME: &[u8] = b"MAX68HE (X68MAX)\0";

/// MAX68HE_ANALOG_LOG=<file>: a few lines about what the plugin does (off by default)
pub(crate) fn log(msg: &str) {
    if let Some(p) = std::env::var_os("MAX68HE_ANALOG_LOG") {
        if let Ok(mut f) = std::fs::OpenOptions::new().create(true).append(true).open(p) {
            use std::io::Write;
            let _ = writeln!(f, "[max68he-analog {}] {msg}", std::process::id());
        }
    }
}

/// link thread: the keyboard came or went
pub(crate) fn set_connected(id: Option<u64>, fire: bool) {
    for d in SHARED.depth.iter() {
        d.store(0, Ordering::Relaxed);
    }
    let ptr = match id {
        Some(id) => {
            let info = Box::new(DeviceInfoFfi {
                vendor_id: proto::VID,
                product_id: proto::PID_2755,
                manufacturer_name: MANUFACTURER.as_ptr() as *const c_char,
                device_name: DEVICE_NAME.as_ptr() as *const c_char,
                device_id: id,
                device_type: 1,
                support_level: 0,
            });
            let p = &*info as *const DeviceInfoFfi;
            INFOS.lock().unwrap().push(info);
            SHARED.device_id.store(id, Ordering::SeqCst);
            p
        }
        None => {
            let p = current_info();
            SHARED.device_id.store(0, Ordering::SeqCst);
            p
        }
    };
    if fire && !ptr.is_null() {
        if let Some(cb) = CALLBACK.lock().unwrap().as_ref() {
            (cb.f)(cb.data as *mut c_void, if id.is_some() { EVENT_CONNECTED } else { EVENT_DISCONNECTED }, ptr);
        }
    }
}

fn current_info() -> *const DeviceInfoFfi {
    let id = SHARED.device_id.load(Ordering::SeqCst);
    INFOS.lock().unwrap().iter().rev().find(|i| i.device_id == id && id != 0).map_or(std::ptr::null(), |b| &**b as *const _)
}

/// is `device` ours (0 = any device) and connected?
fn ours(device: u64) -> bool {
    let id = SHARED.device_id.load(Ordering::Relaxed);
    id != 0 && (device == 0 || device == id)
}

fn value(slot: usize) -> f32 {
    analog(
        SHARED.depth[slot].load(Ordering::Relaxed),
        SHARED.unit_um.load(Ordering::Relaxed),
        SHARED.full_um.load(Ordering::Relaxed),
    ) as f32
}

#[no_mangle]
pub extern "C" fn name() -> *const c_char {
    b"MAX68HE analog (x68max)\0".as_ptr() as *const c_char
}

#[no_mangle]
pub extern "C" fn initialise(callback_data: *const c_void, callback: Option<DeviceEvent>) -> i32 {
    catch_unwind(|| {
        if INITIALISED.swap(true, Ordering::SeqCst) {
            return ours(0) as i32;
        }
        *CALLBACK.lock().unwrap() = callback.map(|f| Callback { data: callback_data as usize, f });
        if let Some(mm) = std::env::var("MAX68HE_ANALOG_FULL_MM").ok().and_then(|v| v.parse::<f64>().ok()) {
            SHARED.full_um.store((mm.clamp(0.5, 4.0) * 1000.0) as u32, Ordering::Relaxed);
        }
        log(&format!("initialise (lock file {})", lock::lock_path().display()));
        link::start() as i32
    })
    .unwrap_or(-1997)
}

#[no_mangle]
pub extern "C" fn is_initialised() -> bool {
    INITIALISED.load(Ordering::SeqCst)
}

#[no_mangle]
pub extern "C" fn unload() {
    let _ = catch_unwind(|| {
        if INITIALISED.swap(false, Ordering::SeqCst) {
            *CALLBACK.lock().unwrap() = None; // first: the callback is invalid once unload returns
            link::stop();
            SHARED.device_id.store(0, Ordering::SeqCst);
            INFOS.lock().unwrap().clear();
            log("unloaded");
        }
    });
}

#[no_mangle]
pub extern "C" fn read_analog(code: u16, device: u64) -> f32 {
    if !ours(device) {
        return NO_DEVICES as f32;
    }
    let by_usage = proto::slot_of_usage();
    match by_usage.get(code as usize) {
        Some(&s) if s != 0xff => value(s as usize),
        _ => 0.0,
    }
}

/// # Safety
/// `code_buffer` and `analog_buffer` hold `len` entries (the SDK's own buffers).
#[no_mangle]
pub unsafe extern "C" fn read_full_buffer(code_buffer: *mut u16, analog_buffer: *mut f32, len: u32, device: u64) -> i32 {
    if !ours(device) {
        return NO_DEVICES;
    }
    if code_buffer.is_null() || analog_buffer.is_null() {
        return 0;
    }
    let mut n = 0usize;
    for &(slot, usage) in proto::USAGE_2755.iter() {
        if n >= len as usize {
            break;
        }
        let s = slot as usize;
        let v = value(s);
        // pressed keys, and once more at 0 the first read after one is let go
        if v > 0.0 || SHARED.reported[s].load(Ordering::Relaxed) {
            *code_buffer.add(n) = usage;
            *analog_buffer.add(n) = v;
            SHARED.reported[s].store(v > 0.0, Ordering::Relaxed);
            n += 1;
        }
    }
    n as i32
}

/// # Safety
/// `buffer` holds `len` pointers.
#[no_mangle]
pub unsafe extern "C" fn device_info(buffer: *mut *const DeviceInfoFfi, len: u32) -> i32 {
    let p = current_info();
    if p.is_null() || buffer.is_null() || len == 0 {
        return 0;
    }
    *buffer = p;
    1
}

#[cfg(test)]
mod tests {
    use super::*;
    // the tests share SHARED: one at a time
    static ONE: Mutex<()> = Mutex::new(());

    #[test]
    fn layout_matches_the_header() {
        // vendor u16, product u16, 2 pointers, u64 id, enum DeviceType (+ ABI 2's enum in the padding)
        assert_eq!(std::mem::size_of::<DeviceInfoFfi>(), 8 + 2 * std::mem::size_of::<usize>() + 8 + 8);
        assert_eq!(std::mem::offset_of!(DeviceInfoFfi, device_id), 8 + 2 * std::mem::size_of::<usize>());
    }

    #[test]
    fn reads_without_a_keyboard_say_no_devices() {
        let _one = ONE.lock().unwrap();
        assert_eq!(read_analog(0x1a, 0), NO_DEVICES as f32);
        let (mut c, mut a) = ([0u16; 4], [0f32; 4]);
        assert_eq!(unsafe { read_full_buffer(c.as_mut_ptr(), a.as_mut_ptr(), 4, 0) }, NO_DEVICES);
    }

    #[test]
    fn values_and_the_release_report() {
        let _one = ONE.lock().unwrap();
        // pretend a keyboard: W at 1.75 mm, A just released
        SHARED.device_id.store(42, Ordering::SeqCst);
        SHARED.depth[14].store(350, Ordering::Relaxed);
        SHARED.reported[9].store(true, Ordering::Relaxed);
        assert_eq!(read_analog(0x1a, 0), 0.5);
        assert_eq!(read_analog(0x1a, 42), 0.5);
        assert_eq!(read_analog(0x1a, 7), NO_DEVICES as f32);
        assert_eq!(read_analog(0x04, 0), 0.0);
        assert_eq!(read_analog(0x68, 0), 0.0); // F13: not on this board
        let (mut c, mut a) = ([0u16; 8], [0f32; 8]);
        let n = unsafe { read_full_buffer(c.as_mut_ptr(), a.as_mut_ptr(), 8, 0) };
        assert_eq!((n, &c[..2], &a[..2]), (2, &[0x04u16, 0x1a][..], &[0.0f32, 0.5][..]));
        let n = unsafe { read_full_buffer(c.as_mut_ptr(), a.as_mut_ptr(), 8, 0) };
        assert_eq!((n, c[0], a[0]), (1, 0x1a, 0.5)); // the release went out once
        SHARED.depth[14].store(0, Ordering::Relaxed);
        SHARED.device_id.store(0, Ordering::SeqCst);
    }
}
