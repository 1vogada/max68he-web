//! Loads the built DLL the way the Wooting Analog SDK does (LoadLibrary, then symbols by name): the
//! ABI version symbol it dereferences, no `_plugin_create` (so the SDK takes the C plugin path), and the
//! functions it calls. Does not call initialise (that would open the keyboard).
#![cfg(windows)]

use std::ffi::{c_char, CStr};
use std::os::windows::ffi::OsStrExt;
use windows_sys::Win32::Foundation::FreeLibrary;
use windows_sys::Win32::System::LibraryLoader::{GetProcAddress, LoadLibraryW};

#[test]
fn the_sdk_sees_a_c_plugin() {
    // MAX68HE_ANALOG_DLL (build.sh sets it to the release build), else target/<profile>/ next to this test
    let dll = std::env::var_os("MAX68HE_ANALOG_DLL").map(std::path::PathBuf::from).unwrap_or_else(|| {
        std::env::current_exe().unwrap().parent().unwrap().parent().unwrap().join("max68he_analog_plugin.dll")
    });
    assert!(dll.exists(), "{} not built (cargo build first, or run build.sh)", dll.display());
    let wide: Vec<u16> = dll.as_os_str().encode_wide().chain(Some(0)).collect();
    unsafe {
        let lib = LoadLibraryW(wide.as_ptr());
        assert!(!lib.is_null(), "LoadLibrary failed");
        let sym = |n: &[u8]| GetProcAddress(lib, n.as_ptr());
        let ver = sym(b"ANALOG_SDK_PLUGIN_ABI_VERSION\0").expect("ABI version exported") as *const u32;
        assert_eq!(*ver, if cfg!(feature = "abi2") { 2 } else { 1 });
        assert!(sym(b"_plugin_create\0").is_none(), "must not look like a Rust plugin");
        for f in ["name", "initialise", "is_initialised", "unload", "read_analog", "read_full_buffer", "device_info"] {
            assert!(sym(format!("{f}\0").as_bytes()).is_some(), "{f} exported");
        }
        let name: extern "C" fn() -> *const c_char = std::mem::transmute(sym(b"name\0").unwrap());
        assert_eq!(CStr::from_ptr(name()).to_str().unwrap(), "MAX68HE analog (x68max)");
        let inited: extern "C" fn() -> bool = std::mem::transmute(sym(b"is_initialised\0").unwrap());
        assert!(!inited());
        let read: extern "C" fn(u16, u64) -> f32 = std::mem::transmute(sym(b"read_analog\0").unwrap());
        assert_eq!(read(0x1a, 0), -1999.0, "no device before initialise: NoDevices");
        let info: extern "C" fn(*mut *const u8, u32) -> i32 = std::mem::transmute(sym(b"device_info\0").unwrap());
        let mut p = std::ptr::null();
        assert_eq!(info(&mut p, 1), 0);
        FreeLibrary(lib);
    }
}
