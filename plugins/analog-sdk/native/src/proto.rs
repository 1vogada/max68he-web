//! The keyboard side, pure (no I/O): which device, the packets, the travel report, depth -> analog,
//! slot <-> HID usage. plugins/analog-sdk/protocol.js is the answer key (test/vectors.txt,
//! test/packets.txt and usage.rs are generated from it and checked against the driver by npm test).

pub use crate::usage::USAGE_2755;

pub const VID: u16 = 0x3151;
pub const PID_2755: u16 = 0x502d;
pub const BOARD_2755: u16 = 2755;
pub const VENDOR_PAGE: u16 = 0xffff;
/// the vendor collection that takes the 64-byte feature reports; the others carry input reports
pub const SETTINGS_USAGE: u16 = 2;
pub const SLOTS: usize = 128;
pub const REPORT_LEN: usize = 64;

pub const THRESHOLD_UM: u32 = 75;
pub const FULL_UM: u32 = 3500;

/// micrometres per travel count, by firmware revision (src/protocol/core.js unitMm)
pub fn unit_um(revision: u16) -> u32 {
    if revision >= 0x500 {
        5
    } else if revision < 0x300 {
        100
    } else {
        10
    }
}

/// travel counts -> 0..1: 0 below 0.075 mm, linear to full travel, 1 beyond it
pub fn analog(counts: u16, unit_um: u32, full_um: u32) -> f64 {
    let um = counts as u32 * unit_um;
    if um < THRESHOLD_UM || full_um == 0 {
        return 0.0;
    }
    (um as f64 / full_um as f64).min(1.0)
}

/// a 64-byte feature report, checksum 0xFF - (sum of bytes 0..6) at byte 7
pub fn frame(bytes: &[u8]) -> [u8; REPORT_LEN] {
    let mut b = [0u8; REPORT_LEN];
    b[..bytes.len()].copy_from_slice(bytes);
    let sum: u32 = b[..7].iter().map(|&x| x as u32).sum();
    b[7] = 0xff - (sum & 0xff) as u8;
    b
}

pub fn identify() -> [u8; REPORT_LEN] {
    frame(&[0x8f])
}
pub fn travel_stream(on: bool) -> [u8; REPORT_LEN] {
    frame(&[0x1b, on as u8])
}
pub fn snapshot(start: u8) -> [u8; REPORT_LEN] {
    frame(&[0xfc, start])
}

#[derive(Debug, Clone, Copy, PartialEq)]
pub struct Identity {
    pub board: u16,
    pub revision: u16,
    /// the open firmware puts its boot stage and a loop counter in [3..6]; stock leaves them 0
    pub open: bool,
}

/// IDENTIFY reply (64 bytes, report id stripped)
pub fn parse_identify(r: &[u8]) -> Option<Identity> {
    if r.len() < 9 || r[0] != 0x8f {
        return None;
    }
    Some(Identity {
        board: r[1] as u16 | (r[2] as u16) << 8,
        revision: r[7] as u16 | (r[8] as u16) << 8,
        open: r[3..7].iter().any(|&b| b != 0),
    })
}

/// SNAPSHOT reply: (start, depths) of up to 28 slots
pub fn parse_snapshot(r: &[u8]) -> Option<(usize, Vec<u16>)> {
    if r.len() < REPORT_LEN || r[0] != 0xfc {
        return None;
    }
    let n = (r[2] as usize).min(28);
    Some((r[1] as usize, (0..n).map(|i| r[8 + 2 * i] as u16 | (r[9 + 2 * i] as u16) << 8).collect()))
}

/// travel input report [5?, 0x1B, lo, hi, slot] -> (slot, counts)
pub fn parse_travel(d: &[u8]) -> Option<(usize, u16)> {
    let r = if d.first() == Some(&5) { &d[1..] } else { d };
    if r.len() < 4 || r[0] != 0x1b {
        return None;
    }
    Some((r[3] as usize, r[1] as u16 | (r[2] as u16) << 8))
}

/// HID usage -> slot (256 entries, 0xFF = no key)
pub fn slot_of_usage() -> [u8; 256] {
    let mut t = [0xffu8; 256];
    for &(slot, usage) in USAGE_2755.iter() {
        t[usage as usize] = slot;
    }
    t
}

/// slot -> HID usage (0 = no key)
pub fn usage_of_slot() -> [u16; SLOTS] {
    let mut t = [0u16; SLOTS];
    for &(slot, usage) in USAGE_2755.iter() {
        t[slot as usize] = usage;
    }
    t
}

/// stable non-zero device id from vid / pid / serial (FNV-1a 64)
pub fn device_id(vid: u16, pid: u16, serial: &str) -> u64 {
    let mut h: u64 = 0xcbf2_9ce4_8422_2325;
    for b in format!("{vid:04x}:{pid:04x}:{serial}").bytes() {
        h ^= b as u64;
        h = h.wrapping_mul(0x0100_0000_01b3);
    }
    if h == 0 {
        1
    } else {
        h
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(b: &[u8]) -> String {
        b.iter().map(|x| format!("{x:02x}")).collect()
    }

    #[test]
    fn analog_matches_the_js_answer_key() {
        let mut n = 0;
        for line in include_str!("../../test/vectors.txt").lines().filter(|l| !l.starts_with('#') && !l.is_empty()) {
            let v: Vec<u64> = line.split(' ').map(|x| x.parse().unwrap()).collect();
            let got = (analog(v[0] as u16, v[1] as u32, v[2] as u32) * 1e6).round() as u64;
            assert_eq!(got, v[3], "{line}");
            n += 1;
        }
        assert!(n >= 90);
    }

    #[test]
    fn packets_match_the_js_answer_key() {
        for line in include_str!("../../test/packets.txt").lines().filter(|l| !l.starts_with('#') && !l.is_empty()) {
            let (name, want) = line.split_once(' ').unwrap();
            let got = match name {
                "identify" => identify(),
                "travelOn" => travel_stream(true),
                "travelOff" => travel_stream(false),
                s => snapshot(s.trim_start_matches("snapshot").parse().unwrap()),
            };
            assert_eq!(hex(&got), want, "{name}");
        }
    }

    #[test]
    fn usage_table_round_trips() {
        let (by_usage, by_slot) = (slot_of_usage(), usage_of_slot());
        assert_eq!(USAGE_2755.len(), 67);
        for &(slot, usage) in USAGE_2755.iter() {
            assert_eq!(by_usage[usage as usize], slot);
            assert_eq!(by_slot[slot as usize], usage);
        }
        assert_eq!(by_usage[0x1a], 14); // W
        assert_eq!(by_slot[60], 0); // Fn: no usage
    }

    #[test]
    fn reports() {
        assert_eq!(parse_travel(&[5, 0x1b, 0x2c, 0x01, 14]), Some((14, 300)));
        assert_eq!(parse_travel(&[0x1b, 0x2c, 0x01, 14]), Some((14, 300)));
        assert_eq!(parse_travel(&[5, 0xa1, 14, 1]), None);
        let mut id = [0u8; 64];
        id[..9].copy_from_slice(&[0x8f, 0xc3, 0x0a, 1, 0, 0, 0, 0x04, 0x05]);
        assert_eq!(parse_identify(&id), Some(Identity { board: 2755, revision: 0x504, open: true }));
        let mut s = [0u8; 64];
        s[..4].copy_from_slice(&[0xfc, 28, 2, 0]);
        s[8..12].copy_from_slice(&[0x10, 0x00, 0xbc, 0x02]);
        assert_eq!(parse_snapshot(&s), Some((28, vec![16, 700])));
        assert_ne!(device_id(VID, PID_2755, ""), 0);
        assert_eq!(unit_um(0x504), 5);
        assert_eq!(unit_um(0x310), 10);
        assert_eq!(unit_um(0x200), 100);
    }
}
