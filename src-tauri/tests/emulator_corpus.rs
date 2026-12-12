//! The emulator check (RAV-72, docs/adr/0003): libghostty-vt and xterm.js parse the same bytes, and evidence follows
//! libghostty-vt, so the screen must show what Raven files. Each recording in `tests/emulator-corpus/` is played
//! through both, and any row that differs, scrollback included, fails the test. The corpus and how to add to it are
//! in that folder's README.
//!
//! xterm.js runs headless in Node (`scripts/xterm-screen.ts`), so this needs `npm install` first. Runs with
//! `cargo test --features terminal`.
#![cfg(feature = "terminal")]

use std::io::Write;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};

use raven_lib::terminal::Screen;
use raven_lib::terminal::output_filter::OutputFilter;
use serde::Deserialize;

#[derive(Deserialize)]
struct Recording {
    file: String,
    tool: String,
    cols: u16,
    rows: u16,
}

fn repo() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("..")
}

fn corpus() -> PathBuf {
    Path::new(env!("CARGO_MANIFEST_DIR")).join("tests/emulator-corpus")
}

/// What libghostty-vt holds after the recording: every row, scrollback first.
fn libghostty_vt_rows(bytes: &[u8], recording: &Recording) -> Vec<String> {
    let mut screen = Screen::new(recording.cols, recording.rows).expect("a screen");
    screen.feed(bytes);
    screen.all_rows().expect("libghostty-vt's rows")
}

/// What xterm.js holds after the same bytes, from `scripts/xterm-screen.ts`.
fn xterm_rows(bytes: &[u8], recording: &Recording) -> Vec<String> {
    let mut child = Command::new("node")
        .args(["--experimental-strip-types", "--no-warnings", "scripts/xterm-screen.ts"])
        .args([recording.cols.to_string(), recording.rows.to_string()])
        .current_dir(repo())
        .stdin(Stdio::piped())
        .stdout(Stdio::piped())
        .stderr(Stdio::piped())
        .spawn()
        .expect("run node: the emulator check needs Node 22.6 or later on PATH");
    child.stdin.take().expect("node's stdin").write_all(bytes).expect("write the recording to node");
    let output = child.wait_with_output().expect("wait for node");
    assert!(
        output.status.success(),
        "scripts/xterm-screen.ts failed on {} (has `npm install` run?): {}",
        recording.file,
        String::from_utf8_lossy(&output.stderr)
    );
    serde_json::from_slice(&output.stdout).expect("xterm-screen.ts prints a JSON array of rows")
}

/// The characters the two are accepted to read differently (RAV-372, docs/specs/terminal.md §6, SR-3): libghostty-vt
/// prints DEL (0x7F) in plain output and U+FEFF, so captured text keeps them, and xterm.js drops both. The check
/// compares rows without them, and nothing else is ignored.
const ACCEPTED: [char; 2] = ['\u{7f}', '\u{feff}'];

/// A row as the check compares it: without the accepted characters.
fn compared(row: Option<&String>) -> Option<String> {
    row.map(|row| row.chars().filter(|c| !ACCEPTED.contains(c)).collect())
}

/// The rows the two read differently, one line each, or nothing when they agree.
fn differences(libghostty_vt: &[String], xterm: &[String]) -> Vec<String> {
    let mut out = Vec::new();
    if libghostty_vt.len() != xterm.len() {
        out.push(format!("  libghostty-vt has {} rows, xterm.js {}", libghostty_vt.len(), xterm.len()));
    }
    for row in 0..libghostty_vt.len().max(xterm.len()) {
        let (a, b) = (libghostty_vt.get(row), xterm.get(row));
        if compared(a) != compared(b) {
            out.push(format!("  row {row}:\n    libghostty-vt {a:?}\n    xterm.js      {b:?}"));
        }
    }
    out
}

#[test]
fn xterm_js_and_libghostty_vt_agree_on_every_recording() {
    let manifest = std::fs::read(corpus().join("corpus.json")).expect("read corpus.json");
    let recordings: Vec<Recording> = serde_json::from_slice(&manifest).expect("parse corpus.json");
    assert!(!recordings.is_empty(), "the corpus is empty");

    let mut failures = Vec::new();
    for recording in &recordings {
        let bytes = std::fs::read(corpus().join(&recording.file))
            .unwrap_or_else(|e| panic!("read {}: {e}", recording.file));
        // libghostty-vt is fed the PTY's bytes as they are, and the renderer is sent them filtered (session.rs, `run`,
        // RAV-81): the check compares what each emulator is given.
        let libghostty_vt = libghostty_vt_rows(&bytes, recording);
        let xterm = xterm_rows(&OutputFilter::new().filter(&bytes), recording);
        let found = differences(&libghostty_vt, &xterm);
        if !found.is_empty() {
            failures.push(format!(
                "{} ({}, {}x{}): {} rows differ\n{}",
                recording.file,
                recording.tool,
                recording.cols,
                recording.rows,
                found.len(),
                found.join("\n")
            ));
        }
    }
    assert!(failures.is_empty(), "xterm.js and libghostty-vt disagree:\n\n{}", failures.join("\n\n"));
}

/// The check can fail: given bytes that leave the two screens with a different row, it reports that row. Each
/// emulator is played different bytes, so this holds whatever either of them gets right or wrong.
#[test]
fn the_check_reports_a_row_the_two_hold_differently() {
    let recording = Recording { file: "(inline)".into(), tool: "printf".into(), cols: 10, rows: 3 };
    let found = differences(&libghostty_vt_rows(b"same\r\nleft", &recording), &xterm_rows(b"same\r\nright", &recording));
    assert_eq!(found, ["  row 1:\n    libghostty-vt Some(\"left\")\n    xterm.js      Some(\"right\")"]);
}

/// Plays the same bytes through both, as the corpus does: libghostty-vt raw, xterm.js filtered.
fn played(bytes: &[u8]) -> (Vec<String>, Vec<String>) {
    let recording = Recording { file: "(inline)".into(), tool: "printf".into(), cols: 10, rows: 3 };
    (libghostty_vt_rows(bytes, &recording), xterm_rows(&OutputFilter::new().filter(bytes), &recording))
}

/// RAV-372: libghostty-vt keeps DEL and U+FEFF and xterm.js drops them, an accepted difference, so a recording that
/// holds them passes. The rows really do differ, so this fails if either emulator changes how it reads them.
#[test]
fn rav_372_del_and_u_feff_are_an_accepted_difference() {
    for bytes in [&b"x\x7fy"[..], &b"x\xef\xbb\xbfy"[..], &b"a\x7fb\r\n\xef\xbb\xbfc\x7f"[..]] {
        let (libghostty_vt, xterm) = played(bytes);
        assert_ne!(libghostty_vt, xterm, "the two now read {bytes:?} alike: RAV-372's rule can go");
        assert_eq!(differences(&libghostty_vt, &xterm), Vec::<String>::new(), "{bytes:?}");
    }
}

/// The rule ignores only those two characters: any other difference in the same row still fails.
#[test]
fn rav_372_any_other_difference_still_fails() {
    let recording = Recording { file: "(inline)".into(), tool: "printf".into(), cols: 10, rows: 3 };
    let found = differences(
        &libghostty_vt_rows(b"x\x7fy\xef\xbb\xbfz", &recording),
        &xterm_rows(b"x\x7fy\xef\xbb\xbfq", &recording),
    );
    assert_eq!(found, ["  row 0:\n    libghostty-vt Some(\"x\\u{7f}y\\u{feff}z\")\n    xterm.js      Some(\"xyq\")"]);
}

/// RAV-146: Erase in Line with a wrap pending (a row printed to its last column, then `CSI K`) erases that last cell
/// in libghostty-vt, as a VT100 does, and nothing in xterm.js, whose cursor sits past the row's end. The corpus avoids
/// the case (synthetic.mjs, htop). When this fails, the two have come to agree: RAV-146 can close, and this test goes.
#[test]
fn rav_146_erase_in_line_with_a_wrap_pending_still_differs() {
    let recording = Recording { file: "(inline)".into(), tool: "printf".into(), cols: 10, rows: 3 };
    let bytes = b"0123456789\x1b[K";
    let found = differences(&libghostty_vt_rows(bytes, &recording), &xterm_rows(bytes, &recording));
    assert!(!found.is_empty(), "the two now agree on Erase in Line with a wrap pending: close RAV-146");
}
