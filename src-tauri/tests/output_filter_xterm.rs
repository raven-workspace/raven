//! The output filter against real xterm.js (RAV-81, SR-2): hostile byte streams are played through a headless
//! xterm.js 6 (`scripts/xterm-dispatch.ts`, the `@xterm/headless` package the emulator check uses), raw and filtered,
//! and what xterm.js does with the filtered bytes must be what it does with the raw ones, less the OSCs the filter
//! drops. The same OSCs it allows run, the same DCSs, no title is set, nothing is typed into the shell but what the
//! raw bytes would type (less the answers to colour queries), and the screen ends up the same.
//!
//! `output_filter`'s own tests check far more arrangements against a model of xterm.js's parser, split at every
//! byte; this holds a large share of them to xterm.js itself. It needs `npm install` first, and runs with
//! `cargo test --features terminal`.
#![cfg(feature = "terminal")]

use std::collections::HashMap;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};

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

/// Plays every case raw and filtered, and fails with the first cases where xterm.js does something with the filtered
/// bytes that it wouldn't with the raw ones less the dropped OSCs.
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
    let mut failures = Vec::new();
    for (raw, sent, r, s) in &pairs {
        let (on_raw, on_sent) = (&ran[*r], &ran[*s]);
        let want = Ran {
            oscs: on_raw.oscs.iter().filter(|osc| allowed(osc)).cloned().collect(),
            dcss: on_raw.dcss.clone(),
            titles: Vec::new(),
            // Answers to colour queries start with an OSC; the filter drops the queries.
            replies: on_raw.replies.iter().filter(|reply| !reply.starts_with("\x1b]")).cloned().collect(),
            rows: on_raw.rows.clone(),
        };
        if *on_sent != want {
            failures.push(format!("{raw:?}\n  filtered to {sent:?}\n  xterm.js ran {on_sent:?}\n  wanted       {want:?}"));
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
/// What comes before: nothing, stray ESCs, an open CSI, and an allowed OSC, a query, a title or a DCS left open.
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
    b"\xc2\x90$qm",
    b"\x1b]11;#000000\x1b\n",
];
/// What comes after: text that would be an OSC 52 or a CSI if joined to what came before, and an OSC that ends it.
const TAILS: &[&[u8]] = &[b"]52;c;eA==\x07ok", b"52;c", b"\x1b]0;t2\x07ok"];

#[test]
fn xterm_js_runs_nothing_from_filtered_output_that_the_filter_drops() {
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

/// Review round 3: a byte xterm.js's UTF-8 decoder throws away, put anywhere in or around the sequence, changes
/// nothing xterm.js runs, raw or filtered.
#[test]
fn xterm_js_runs_nothing_dropped_with_bytes_its_decoder_throws_away_anywhere() {
    let junk: &[&[u8]] = &[
        b"\x80", b"\xff", b"\xc0", b"\xc1\x9d", b"\xc2", b"\xe2\x80", b"\xf0\x9f", b"\xed\xa0\x80", b"\xef\xbb\xbf",
    ];
    let oscs = ["0;t", "8;;javascript:alert(1)", "10;?", "52;c;eA==", "11;#000", "133;A"];
    let befores: &[&[u8]] = &[b"", b"\x1b", b"\x1b]11;#000000"];
    let mut cases = Vec::new();
    for before in befores {
        for osc in oscs {
            for intro in INTROS {
                for end in [&b"\x07"[..], b""] {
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
