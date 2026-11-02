//! The background thread: finds the keyboard, reads the travel stream from its vendor input
//! collections, and keeps the stream switched on, without fighting the app for the keyboard.
//!
//! Reading: the input collections are opened shared (hidapi on Windows opens with
//! FILE_SHARE_READ | FILE_SHARE_WRITE, like node-hid), so every program that has one open gets its
//! own copy of each travel report. The plugin never needs the lock for that, and reads whatever
//! arrives even while the web UI holds the keyboard.
//! Talking (identify, snapshot, stream on / off): only through the settings collection's feature
//! reports, which two programs must never interleave. The plugin does it only while it holds the
//! app's lock (lock.rs), for a few milliseconds, and leaves the keyboard alone while anyone else holds it.

use std::ffi::CString;
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Mutex};
use std::thread::{self, JoinHandle};
use std::time::{Duration, Instant};

use hidapi::{HidApi, HidDevice};

use crate::lock::{self, State};
use crate::proto::{self, REPORT_LEN, SLOTS};
use crate::{log, set_connected, SHARED};

const SCAN_EVERY: Duration = Duration::from_millis(1000); // look for the keyboard
const CONTROL_EVERY: Duration = Duration::from_millis(3000); // check the lock, keep the stream on
const MIN_WRITE_GAP: Duration = Duration::from_millis(12); // src/hid.js: faster stalls the endpoint
const REPLY_TRIES: u64 = 5;

static STOP: AtomicBool = AtomicBool::new(false);
static THREAD: Mutex<Option<JoinHandle<()>>> = Mutex::new(None);

/// starts the thread; returns how many keyboards it found at once (0 or 1)
pub fn start() -> usize {
    STOP.store(false, Ordering::SeqCst);
    let (tx, rx) = mpsc::channel();
    let h = thread::Builder::new().name("max68he-analog".into()).spawn(move || run(tx));
    match h {
        Ok(h) => {
            *THREAD.lock().unwrap() = Some(h);
            rx.recv_timeout(Duration::from_millis(1500)).unwrap_or(0)
        }
        Err(_) => 0,
    }
}

pub fn stop() {
    STOP.store(true, Ordering::SeqCst);
    if let Some(h) = THREAD.lock().unwrap().take() {
        let _ = h.join();
    }
}

struct Board {
    inputs: Vec<HidDevice>,
    settings: Option<CString>,
    /// None until identified (that needs the lock once)
    identity: Option<proto::Identity>,
    /// the stream was switched on by us (switch it off when the game closes)
    streaming: bool,
    /// values may be stale (just found, or someone else held the keyboard): resync when we get the lock
    resync: bool,
    last_write: Instant,
}

fn run(first: mpsc::Sender<usize>) {
    let mut api = match HidApi::new() {
        Ok(a) => a,
        Err(e) => {
            log(&format!("hidapi: {e}"));
            let _ = first.send(0);
            return;
        }
    };
    let mut first = Some(first);
    let mut board: Option<Board> = None;
    let (mut last_scan, mut last_control) = (Instant::now() - SCAN_EVERY, Instant::now() - CONTROL_EVERY);
    let mut held_by = String::new();

    while !STOP.load(Ordering::SeqCst) {
        let Some(b) = board.as_mut() else {
            if last_scan.elapsed() >= SCAN_EVERY {
                last_scan = Instant::now();
                board = find(&mut api);
                if board.is_some() {
                    // found: tell the SDK (not during initialise, which returns the count instead)
                    set_connected(Some(id_of(&api)), first.is_none());
                    last_control = Instant::now() - CONTROL_EVERY;
                }
                if let Some(tx) = first.take() {
                    let _ = tx.send(board.is_some() as usize);
                }
            }
            thread::sleep(Duration::from_millis(20));
            continue;
        };

        // read every travel report waiting on the input collections
        let mut got = false;
        let mut lost = false;
        let mut buf = [0u8; 65];
        for dev in &b.inputs {
            loop {
                match dev.read(&mut buf) {
                    Ok(0) => break,
                    Ok(n) => {
                        got = true;
                        if let Some((slot, counts)) = proto::parse_travel(&buf[..n]) {
                            if slot < SLOTS {
                                SHARED.depth[slot].store(counts, Ordering::Relaxed);
                            }
                        }
                    }
                    Err(e) => {
                        log(&format!("read failed, keyboard gone? {e}"));
                        lost = true;
                        break;
                    }
                }
            }
        }
        if lost {
            board = None;
            set_connected(None, true);
            continue;
        }

        if last_control.elapsed() >= CONTROL_EVERY {
            last_control = Instant::now();
            match lock::try_acquire() {
                State::Free => {
                    if !held_by.is_empty() {
                        log(&format!("{held_by} let go of the keyboard"));
                        held_by.clear();
                    }
                    if let Err(e) = control(&api, b) {
                        log(&format!("settings interface: {e}"));
                    }
                    settle(b);
                    lock::release();
                }
                State::Held(who) => {
                    if held_by != who {
                        log(&format!("{who} has the keyboard: reading only"));
                        held_by = who;
                    }
                    b.resync = true;
                }
            }
        }
        if !got {
            thread::sleep(Duration::from_millis(1));
        }
    }

    // the game is closing: switch the stream off if we switched it on and nobody else has the keyboard
    if let Some(b) = board.as_mut() {
        if b.streaming && lock::try_acquire() == State::Free {
            b.last_write = Instant::now();
            let _ = with_settings(&api, b, |dev, b| send(dev, b, &proto::travel_stream(false)));
            settle(b);
            lock::release();
        }
    }
    set_connected(None, false);
}

fn id_of(api: &HidApi) -> u64 {
    let serial = api
        .device_list()
        .find(|d| d.vendor_id() == proto::VID && d.product_id() == proto::PID_2755)
        .and_then(|d| d.serial_number().map(str::to_string))
        .unwrap_or_default();
    proto::device_id(proto::VID, proto::PID_2755, &serial)
}

fn find(api: &mut HidApi) -> Option<Board> {
    api.refresh_devices().ok()?;
    let mine: Vec<_> = api
        .device_list()
        .filter(|d| d.vendor_id() == proto::VID && d.product_id() == proto::PID_2755 && d.usage_page() == proto::VENDOR_PAGE)
        .collect();
    let settings = mine.iter().find(|d| d.usage() == proto::SETTINGS_USAGE).map(|d| d.path().to_owned());
    let inputs: Vec<HidDevice> = mine
        .iter()
        .filter(|d| d.usage() != proto::SETTINGS_USAGE)
        .filter_map(|d| api.open_path(d.path()).ok())
        .filter(|dev| dev.set_blocking_mode(false).is_ok())
        .collect();
    if inputs.is_empty() {
        return None;
    }
    log(&format!("keyboard found: {} input collection(s)", inputs.len()));
    Some(Board { inputs, settings, identity: None, streaming: false, resync: true, last_write: Instant::now() - MIN_WRITE_GAP })
}

/// Pacing is per process (src/hid.js): the program that had the lock before us may have sent just
/// before it let go, and the next one may send as soon as we do. So the first send waits the gap
/// (control starts the clock) and the lock is kept until the gap after our last send has passed.
fn settle(b: &Board) {
    thread::sleep(MIN_WRITE_GAP.saturating_sub(b.last_write.elapsed()));
}

/// with the lock held: identify once, resync the values, switch the stream on
fn control(api: &HidApi, b: &mut Board) -> Result<(), String> {
    b.last_write = Instant::now();
    with_settings(api, b, |dev, b| {
        if b.identity.is_none() {
            let r = query(dev, b, &proto::identify())?;
            let id = proto::parse_identify(&r).ok_or("bad identify reply")?;
            log(&format!("board {} firmware {:x} ({})", id.board, id.revision, if id.open { "open" } else { "stock" }));
            SHARED.unit_um.store(proto::unit_um(id.revision), Ordering::Relaxed);
            b.identity = Some(id);
        }
        let id = b.identity.unwrap();
        if id.board != proto::BOARD_2755 {
            return Err(format!("board id {} is not the MAX68HE: leaving it alone", id.board));
        }
        if b.resync {
            if id.open {
                // every key's depth now (open firmware SNAPSHOT), so held keys are right at once
                for start in (0..SLOTS).step_by(28) {
                    let r = query(dev, b, &proto::snapshot(start as u8))?;
                    if let Some((at, depths)) = proto::parse_snapshot(&r) {
                        for (i, d) in depths.into_iter().enumerate() {
                            if at + i < SLOTS {
                                // the stream reports 0 below its threshold too
                                SHARED.depth[at + i].store(d, Ordering::Relaxed);
                            }
                        }
                    }
                }
            } else {
                // stock firmware has no snapshot: a key that moved while we could not read reads 0
                // until it moves again (better than a key stuck down)
                for d in SHARED.depth.iter() {
                    d.store(0, Ordering::Relaxed);
                }
            }
            b.resync = false;
        }
        send(dev, b, &proto::travel_stream(true))?;
        b.streaming = true;
        Ok(())
    })
}

fn with_settings<T>(api: &HidApi, b: &mut Board, f: impl FnOnce(&HidDevice, &mut Board) -> Result<T, String>) -> Result<T, String> {
    let path = b.settings.clone().ok_or("no settings interface")?;
    let dev = api.open_path(&path).map_err(|e| e.to_string())?;
    f(&dev, b)
}

fn send(dev: &HidDevice, b: &mut Board, pkt: &[u8; REPORT_LEN]) -> Result<(), String> {
    let wait = MIN_WRITE_GAP.saturating_sub(b.last_write.elapsed());
    if !wait.is_zero() {
        thread::sleep(wait);
    }
    let mut out = [0u8; REPORT_LEN + 1]; // report id 0
    out[1..].copy_from_slice(pkt);
    dev.send_feature_report(&out).map_err(|e| e.to_string())?;
    b.last_write = Instant::now();
    Ok(())
}

/// a GET whose reply echoes the opcode
fn query(dev: &HidDevice, b: &mut Board, pkt: &[u8; REPORT_LEN]) -> Result<Vec<u8>, String> {
    send(dev, b, pkt)?;
    for i in 1..=REPLY_TRIES {
        thread::sleep(Duration::from_millis(10 * i));
        let mut r = [0u8; REPORT_LEN + 1];
        // hidapi puts the report id (0) in r[0] on every platform; the reply follows
        dev.get_feature_report(&mut r).map_err(|e| e.to_string())?;
        let reply = &r[1..];
        if reply.first() == Some(&pkt[0]) {
            return Ok(reply.to_vec());
        }
    }
    Err(format!("no reply to {:#04x}", pkt[0]))
}
