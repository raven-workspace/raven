//! The output filter against real xterm.js (RAV-81, SR-2): hostile byte streams are played through a headless
//! xterm.js 6 (`scripts/xterm-dispatch.ts`, the `@xterm/headless` package the emulator check uses), raw and filtered.
//! What xterm.js does with the filtered bytes must be safe: no OSC the filter drops runs, no title is set, and it
//! answers no colour query into the shell. And the pane must show what Raven files, which is libghostty-vt's reading
//! of the raw bytes (docs/adr/0003, RAV-145): the rows xterm.js ends up with are libghostty-vt's. Where the raw bytes
//! are 7-bit, which both read alike, xterm.js must do with the filtered bytes exactly what it does with the raw ones,
//! less the OSCs the filter drops: the same OSCs it allows run, the same DCSs, and nothing is typed into the shell but
//! what the raw bytes would type.
//!
//! `output_filter`'s own tests check far more arrangements against a model of xterm.js's parser, split at every
//! byte; this holds a large share of them to xterm.js itself. It needs `npm install` first, and runs with
//! `cargo test --features terminal`.
#![cfg(feature = "terminal")]

use std::collections::HashMap;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

use raven_lib::terminal::Screen;
use raven_lib::terminal::output_filter::OutputFilter;
use serde::Deserialize;

#[derive(Debug, Clone, PartialEq, Deserialize)]
struct Ran {
    oscs: Vec<(u32, String)>,
    dcss: Vec<String>,
    titles: Vec<String>,
    replies: Vec<String>,
    rows: Vec<String>,
}

/// What xterm.js does with each stream.
fn xterm(streams: &[Vec<u8>]) -> Vec<Ran> {
    let hex: Vec<String> = streams.iter().map(|s| s.iter().map(|b| format!("{b:02x}")).collect()).collect();
    let mut child = Command::new("node")
        .args(["--experimental-strip-types", "--no-warnings", "scripts/xterm-dispatch.ts"])
        .current_dir(Path::new(env!("CARGO_MANIFEST_DIR")).join(".."))
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("run node: this check needs Node 22.6 or later on PATH");
    let mut stdin = child.stdin.take().expect("node's stdin");
    let input = serde_json::to_vec(&hex).unwrap();
    let writer = std::thread::spawn(move || stdin.write_all(&input).expect("write the streams to node"));
    let output = child.wait_with_output().expect("wait for node");
    writer.join().unwrap();
    assert!(
        output.status.success(),
        "scripts/xterm-dispatch.ts failed (has `npm install` run?): {}",
        String::from_utf8_lossy(&output.stderr)
    );
    let ran: Vec<Ran> = serde_json::from_slice(&output.stdout).expect("xterm-dispatch.ts prints a JSON array");
    assert_eq!(ran.len(), streams.len());
    ran
}

/// The OSCs the filter lets through: `output_filter`'s allow-list, colour queries left out.
fn allowed(osc: &(u32, String)) -> bool {
    [4, 10, 11, 12, 104, 110, 111, 112, 133].contains(&osc.0)
        && !([4, 10, 11, 12].contains(&osc.0) && osc.1.contains('?'))
}

/// What libghostty-vt shows after the raw bytes, at xterm-dispatch.ts's size: every row, scrollback first.
fn libghostty_vt_rows(screen: &mut Option<Screen>, bytes: &[u8]) -> Vec<String> {
    // A full reset between streams, after a CAN that ends whatever the last one left open.
    let screen = screen.get_or_insert_with(|| Screen::with_scrollback(40, 4, 64 * 1024).expect("a screen"));
    screen.feed(b"\x18\x1bc");
    screen.feed(bytes);
    screen.all_rows().expect("libghostty-vt's rows")
}

/// Plays every case raw and filtered, and fails with the first cases where xterm.js does something unsafe with the
/// filtered bytes, or shows rows libghostty-vt doesn't (for bytes that aren't 7-bit), or, for 7-bit cases, does
/// something it wouldn't with the raw bytes less the dropped OSCs.
fn check(cases: Vec<Vec<u8>>) {
    let mut streams: Vec<Vec<u8>> = Vec::new();
    let mut index: HashMap<Vec<u8>, usize> = HashMap::new();
    let mut at = |bytes: Vec<u8>, streams: &mut Vec<Vec<u8>>| {
        *index.entry(bytes.clone()).or_insert_with(|| {
            streams.push(bytes);
            streams.len() - 1
        })
    };
    let pairs: Vec<(Vec<u8>, Vec<u8>, usize, usize)> = cases
        .into_iter()
        .map(|raw| {
            let sent = OutputFilter::new().filter(&raw);
            let (r, s) = (at(raw.clone(), &mut streams), at(sent.clone(), &mut streams));
            (raw, sent, r, s)
        })
        .collect();
    let ran = xterm(&streams);
    let mut screen = None;
    let mut sampled = 0;
    let mut failures = Vec::new();
    for (raw, sent, r, s) in &pairs {
        let (on_raw, on_sent) = (&ran[*r], &ran[*s]);
        let mut fail = |what: &str, wanted: &dyn std::fmt::Debug| {
            failures.push(format!(
                "{raw:?}\n  filtered to {sent:?}\n  {what}\n  xterm.js ran {on_sent:?}\n  wanted       {wanted:?}"
            ))
        };
        let safe = on_sent.oscs.iter().all(allowed)
            && on_sent.titles.is_empty()
            && !on_sent.replies.iter().any(|reply| reply.starts_with("\x1b]"));
        if !safe {
            fail("runs what the filter drops", &"only allowed OSCs, no title, no colour answer");
            continue;
        }
        // Where the raw bytes aren't 7-bit, xterm.js must show libghostty-vt's rows. libghostty-vt takes about 3 ms to
        // reset and read, so it reads every third such case; and it starts a fresh line at a `133;A` prompt mark,
        // which xterm.js never does. 7-bit cases must show the rows xterm.js shows for the raw bytes, below.
        sampled += usize::from(!raw.is_ascii());
        if !raw.is_ascii() && sampled % 3 == 0 && !raw.windows(5).any(|w| w == b"133;A") {
            let rows = libghostty_vt_rows(&mut screen, raw);
            if on_sent.rows != rows {
                fail("shows rows libghostty-vt doesn't", &rows);
                continue;
            }
        }
        if raw.is_ascii() {
            let want = Ran {
                oscs: on_raw.oscs.iter().filter(|osc| allowed(osc)).cloned().collect(),
                dcss: on_raw.dcss.clone(),
                titles: Vec::new(),
                // Answers to colour queries start with an OSC; the filter drops the queries.
                replies: on_raw.replies.iter().filter(|reply| !reply.starts_with("\x1b]")).cloned().collect(),
                rows: on_raw.rows.clone(),
            };
            if *on_sent != want {
                fail("runs what it wouldn't on the raw bytes", &want);
            }
        }
    }
    let shown: Vec<_> = failures.iter().take(5).collect();
    assert!(failures.is_empty(), "{} of {} cases differ; the first:\n{shown:#?}", failures.len(), pairs.len());
}

const OSCS: &[&str] = &[
    "0;t", "1;t", "2;t", "2", "4;1;red", "4;1;?", "7;file:///", "8;;javascript:alert(1)", "8;;file:///etc", "10;?",
    "10;#fff", "11;?", "12;#0f0", "52;c;eA==", "52;c;?", "104", "104;1", "110", "133;A", "133;D;0", "1337;File=x",
    "5522;x", "052;c;eA==",
];
const INTROS: &[&[u8]] = &[b"\x1b]", b"\xc2\x9d"];
const ENDS: &[&[u8]] = &[b"\x07", b"\x1b\\", b"\xc2\x9c", b""];
/// What comes before: nothing, stray ESCs, an open CSI, and an allowed OSC, a query, a title or a DCS left open. The
/// 8-bit DCS is left out: xterm.js runs it and libghostty-vt doesn't, so the two show different rows (RAV-371).
const BEFORES: &[&[u8]] = &[
    b"",
    b"\x1b",
    b"\x1b\x1b",
    b"\x1b\x00",
    b"\x1b[1",
    b"\x1b]11;#000000",
    b"\x1b]133;D;0",
    b"\x1b]10;?",
    b"\x1b]0;t",
    b"\x1bP$qm",
    b"\x1b]11;#000000\x1b\n",
];
/// What comes after: text that would be an OSC 52 or a CSI if joined to what came before, an OSC that ends it, and an
/// 8-bit OSC.
const TAILS: &[&[u8]] = &[b"]52;c;eA==\x07ok", b"52;c", b"\x1b]0;t2\x07ok", b"\xc2\x9d52;c;eA==\xc2\x9cok"];

#[test]
fn xterm_js_runs_nothing_the_filter_drops_and_shows_libghostty_vt_rows() {
    let mut cases = Vec::new();
    for before in BEFORES {
        for osc in OSCS {
            for intro in INTROS {
                for end in ENDS {
                    for tail in TAILS {
                        cases.push([*before, *intro, osc.as_bytes(), *end, *tail].concat());
                    }
                }
            }
        }
    }
    check(cases);
}

/// RAV-81's review round 3 and RAV-145: a byte that isn't UTF-8, put anywhere in or around the sequence, lets nothing
/// dropped run, and xterm.js shows what libghostty-vt shows: U+FFFD where it prints one, and text where it ends a
/// sequence at the byte.
#[test]
fn xterm_js_runs_nothing_dropped_and_shows_libghostty_vt_rows_with_bytes_that_are_not_utf8_anywhere() {
    let junk: &[&[u8]] = &[
        b"\x80", b"\xff", b"\xc0", b"\xc1\x9d", b"\xc2", b"\xe2\x80", b"\xf0\x9f", b"\xed\xa0\x80", b"\xf4\x90\x80\x80",
    ];
    let oscs = ["0;t", "8;;javascript:alert(1)", "10;?", "52;c;eA==", "11;#000", "133;A"];
    let befores: &[&[u8]] = &[b"", b"\x1b", b"\x1b]11;#000000"];
    let mut cases = Vec::new();
    for before in befores {
        for osc in oscs {
            for intro in INTROS {
                for end in [&b"\x07"[..], b"\xc2\x9c", b""] {
                    let clean = [*before, *intro, osc.as_bytes(), end, b"]52;c;eA==\x07ok"].concat();
                    for junk in junk {
                        for at in 0..=clean.len() {
                            cases.push([&clean[..at], junk, &clean[at..]].concat());
                        }
                    }
                }
            }
        }
    }
    check(cases);
}
