//! What of a session's output the webview may see (SR-2, terminal spec §6, RAV-81). Target output is hostile, and
//! xterm.js acts on some OSC sequences by itself: OSC 0, 1 and 2 set the window title, OSC 8 makes a link its default
//! handler opens, OSC 52 writes the clipboard once a handler is registered, and a colour query (`OSC 10;?`) makes it
//! type its answer into the shell. So Rust drops every OSC xterm.js would act on that the pane doesn't need, before
//! the bytes cross into the webview. libghostty-vt still gets the raw bytes: the session thread feeds it first and
//! filters only what goes to the renderer (docs/adr/0003).
//!
//! It keeps an allow-list, not a block-list, so an OSC a later xterm.js learns is dropped until someone decides it is
//! safe. It keeps OSC 133, the command marks the pane reads (RAV-107, RAV-123, RAV-130), byte for byte, so the offsets
//! Rust gives for signed marks still point at them; and the colour OSCs that set or reset a colour, which only paint
//! the pane, and which a redraw from libghostty-vt sends to restore its palette: Raven's theme, with any colour a
//! program set (RAV-149). A colour OSC that asks for a colour instead (a `?` in its text) is dropped, so the webview
//! never answers a query (RAV-69). Everything else between the OSC's start and its end goes, the text a link wrapped
//! staying as plain text: the pane still copies an http(s) URL it shows on a click (RAV-125).
//!
//! Evidence follows libghostty-vt (docs/adr/0003), so the pane does too where the two read bytes differently
//! (RAV-145): the filter reads the stream as libghostty-vt's parser does (Ghostty's stream.zig and parse_table.zig)
//! and sends xterm.js only what reads the same to both.
//!
//! - In plain output libghostty-vt decodes UTF-8, and prints U+FFFD for each maximal invalid subpart (`Utf8` below),
//!   where xterm.js would drop the bytes: the filter sends that U+FFFD, so `a 0x80 b` reads `a�b` in both. It ignores
//!   every C1 control decoded from UTF-8, U+0080 to U+009F, as xterm and Ghostty do, where xterm.js would run it: an
//!   8-bit OSC, U+009D … U+009C, is text to it (RAV-145), `U+009B 2J` prints `2J`, the text after U+0090, U+0098,
//!   U+009E or U+009F shows, and U+0084, U+0085 and U+0088 move nothing. The filter drops them all (RAV-371), so
//!   xterm.js shows the same text and runs none of it. Nothing it drops there is open in xterm.js: in plain output
//!   both parsers are in plain output.
//! - Inside a sequence libghostty-vt reads raw bytes, not UTF-8. A byte from 0xA0 does nothing there, and is dropped.
//!   A byte from 0x80 to 0x9F is a C1 control: most end the sequence, and a CAN goes out in their place, so what
//!   follows reaches xterm.js as text, as libghostty-vt prints it: `ESC 0x80 ]52;…` is text to both. (libghostty-vt
//!   runs the control as its ESC form, so 0x85 is a NEL there; the pane only ends the sequence.) 0x90, 0x98,
//!   0x9B, 0x9D, 0x9E and 0x9F start a sequence of their own; nothing of it is sent, a CAN ending what was open, so
//!   nothing in the 8-bit form runs in the pane. The filter only ever turns a sequence into text or nothing, never
//!   text into a sequence.
//! - In an OSC or a DCS's data, bytes from 0x80 are data to libghostty-vt, so U+009C doesn't end them. The filter
//!   drops those bytes, keeping xterm.js in the sequence until BEL (an OSC), ESC, CAN or SUB ends it for both. An
//!   allowed OSC or a DCS whose text has one is aborted for xterm.js, by a CAN: the filter sends only 7-bit inside a
//!   sequence, so it can't give xterm.js the text libghostty-vt reads, and xterm.js runs neither part of it nor more
//!   than the raw bytes would make it run. libghostty-vt may still run it: an OSC 133 keeps its options unchecked.
//!
//! So everything the filter sends is 7-bit inside a sequence and valid UTF-8 outside one, and the two parsers read it
//! alike, but for two cases where the pane still differs from libghostty-vt: a C1 byte inside a sequence that
//! libghostty-vt runs as its ESC form, such as 0x85 as NEL, where the pane only ends the sequence (RAV-373); and an
//! allowed OSC or DCS with a byte from 0x80 in its text, which the pane drops. An OSC starts at `ESC ]`, with any C0
//! controls between them; its number is the digits before its first `;`, C0 controls ignored, leading zeros allowed,
//! as xterm.js reads it; and it ends at BEL, ESC, CAN or SUB.
//!
//! What goes to the webview must leave the pane in the parser state libghostty-vt reaches, so dropping bytes never
//! joins what came before them to what comes after into a sequence the target never sent (`ESC ESC ]0;t BEL ]52;…`
//! is a title and then text, but without the title, read naively, `ESC ]52;…`). So an ESC goes out the moment it
//! arrives, as on the raw stream: it ends whatever was open there the way the raw ESC did (an OSC or a DCS
//! successfully, a CSI aborted), and the C0 controls after it run after it. Only the rest of a dropped OSC is held
//! back, its `]`, number and text, and one CAN goes out in its place. xterm.js runs CAN as nothing, but it cancels the
//! escape the ESC left open, so `ESC CAN ]52;…` is text.
//!
//! What it holds back is bounded: at most an OSC's start and number (4 bytes), the text of a colour OSC up to
//! `MAX_COLOUR_BYTES`, and a character not yet finished. C0 controls inside an OSC's number or a colour OSC's text are
//! dropped, since xterm.js ignores them there. A colour OSC longer than the cap is dropped.

/// The OSCs that reach the webview: indexed colours (4, 104), foreground, background and cursor colour (10–12,
/// 110–112), and the command marks (133). Each paints the pane or marks rows, nothing more.
const ALLOWED: &[u32] = &[4, 10, 11, 12, 104, 110, 111, 112, 133];

/// The allowed OSCs that can be a query: held to their end, and dropped if their text asks for a colour.
const QUERIES: &[u32] = &[4, 10, 11, 12];

/// A colour OSC whose text grows past this is dropped. libghostty-vt's redraw sets each of the 256 colours of Raven's
/// palette in an OSC of its own, about 25 bytes; a program setting the whole palette in one takes about 5 KiB.
pub const MAX_COLOUR_BYTES: usize = 16 * 1024;

/// An OSC number this many digits long is none of `ALLOWED`: it is dropped without reading further.
const MAX_ID_DIGITS: usize = 3;

const ESC: u8 = 0x1b;
const BEL: u8 = 0x07;
const CAN: u8 = 0x18;
const SUB: u8 = 0x1a;
/// The C1 controls, by code point: decoded from UTF-8 in plain output, libghostty-vt ignores them.
const C1: std::ops::RangeInclusive<u32> = 0x80..=0x9f;
/// U+FFFD in UTF-8: what libghostty-vt prints for a byte that isn't valid UTF-8.
const REPLACEMENT: &[u8] = "\u{fffd}".as_bytes();

/// A UTF-8 decoder that reads plain output as libghostty-vt's does (UTF8Decoder.zig, and simd/vt.cpp's
/// `DecodeUTF8`): "U+FFFD substitution of maximal subparts". A byte that can't start a character (a continuation,
/// 0xC0, 0xC1, 0xF5–0xFF) is one invalid unit; a lead whose next byte is out of its range (Unicode table 3-7, which
/// rules out overlong forms, surrogates and code points past U+10FFFF) is one invalid unit with the bytes it had, and
/// that byte is read again. A character split across reads is kept and finished by the next read, so where the PTY's
/// reads split makes no difference.
#[derive(Default)]
struct Utf8 {
    bytes: [u8; 4],
    len: usize,
    need: usize,
    /// The range the next continuation byte must fall in.
    lo: u8,
    hi: u8,
}

/// What `Utf8` makes of a byte: up to two units, an invalid one for the bytes before it, then its own.
type Decoded = [Option<Unit>; 2];

impl Utf8 {
    fn push(&mut self, b: u8) -> Decoded {
        if self.len > 0 {
            if !(self.lo..=self.hi).contains(&b) {
                // The bytes so far are one invalid unit, and `b` is read again.
                self.len = 0;
                return [Some(Unit::Invalid), self.push(b)[1]];
            }
            self.bytes[self.len] = b;
            self.len += 1;
            (self.lo, self.hi) = (0x80, 0xbf);
            if self.len < self.need {
                return [None, None];
            }
            let n = std::mem::take(&mut self.len);
            let cont = |i: usize| u32::from(self.bytes[i] & 0x3f);
            let cp = match n {
                2 => u32::from(self.bytes[0] & 0x1f) << 6 | cont(1),
                3 => u32::from(self.bytes[0] & 0x0f) << 12 | cont(1) << 6 | cont(2),
                _ => u32::from(self.bytes[0] & 0x07) << 18 | cont(1) << 12 | cont(2) << 6 | cont(3),
            };
            return [None, Some(Unit::Char(cp, self.bytes, n as u8))];
        }
        let (need, lo, hi) = match b {
            0x00..=0x7f => return [None, Some(Unit::Char(u32::from(b), [b, 0, 0, 0], 1))],
            0xc2..=0xdf => (2, 0x80, 0xbf),
            0xe0 => (3, 0xa0, 0xbf),
            0xed => (3, 0x80, 0x9f),
            0xe1..=0xef => (3, 0x80, 0xbf),
            0xf0 => (4, 0x90, 0xbf),
            0xf4 => (4, 0x80, 0x8f),
            0xf1..=0xf3 => (4, 0x80, 0xbf),
            _ => return [None, Some(Unit::Invalid)],
        };
        (self.need, self.lo, self.hi) = (need, lo, hi);
        self.bytes[0] = b;
        self.len = 1;
        [None, None]
    }

    /// The bytes of a character not yet finished.
    #[cfg(test)]
    fn pending(&self) -> usize {
        self.len
    }
}

/// One unit of plain output, as libghostty-vt decodes it.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Unit {
    /// A character, by its code point, UTF-8 bytes and their count.
    Char(u32, [u8; 4], u8),
    /// Bytes that aren't valid UTF-8: libghostty-vt prints one U+FFFD for them.
    Invalid,
}

/// A C0 control that xterm.js runs, or ignores, without leaving the sequence it is in: all of them but CAN, SUB and
/// ESC. Inside an OSC it is ignored, so `ESC ] 5 \x01 2 ;` is OSC 52.
fn is_quiet_c0(b: u8) -> bool {
    b < 0x20 && !matches!(b, CAN | SUB | ESC)
}

/// Where libghostty-vt's parser is, as far as the filter needs to know (parse_table.zig).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    /// Plain output: decoded as UTF-8, and sent.
    Ground,
    /// After an ESC, which has gone out, with only C0 controls or DEL since: a `]` here starts an OSC.
    Escape,
    /// After an ESC and an intermediate (0x20–0x2F).
    EscapeIntermediate,
    /// In a CSI, up to its final byte.
    Csi,
    /// In a DCS before its final byte: after its start, its parameters or its intermediates.
    DcsEntry,
    DcsParam,
    DcsIntermediate,
    /// In a DCS's data, passed through or ignored: only ESC, CAN and SUB end it.
    DcsData,
    /// In an SOS, PM or APC string.
    String,
    /// In an OSC, reading its number; its start (`]` after a sent ESC) and number so far are held. `None` until a
    /// digit.
    Id(Option<u32>, usize),
    /// In an allowed OSC that is never a query: it goes through to its end.
    Pass,
    /// In an allowed OSC that may be a query: held to its end, then sent or dropped.
    Hold,
    /// In any other OSC: dropped to its end. The CAN that stands for it has gone out.
    Drop,
}

/// Filters one session's output for the webview. It keeps its place between calls, so a sequence split across reads
/// is still read whole. Bytes that might start a dropped OSC wait inside it until the next call decides them.
pub struct OutputFilter {
    state: State,
    /// Whether the CSI, DCS or string libghostty-vt is in is kept from xterm.js: one an 8-bit control started inside
    /// another sequence. A CAN went out at its start, and nothing of it follows.
    hidden: bool,
    /// The bytes of an OSC not yet decided: its start and number so far, or a colour OSC.
    held: Vec<u8>,
    /// The character being decoded.
    utf8: Utf8,
}

impl Default for OutputFilter {
    fn default() -> Self {
        OutputFilter::new()
    }
}

impl OutputFilter {
    pub fn new() -> OutputFilter {
        OutputFilter { state: State::Ground, hidden: false, held: Vec::new(), utf8: Utf8::default() }
    }

    /// Filter a whole stream on its own, such as a redraw. Whatever is still held at its end is dropped, a character
    /// cut short among it, and a CAN ends it, so nothing it leaves open joins the next bytes sent into a sequence.
    pub fn filter_all(bytes: &[u8]) -> Vec<u8> {
        let mut out = OutputFilter::new().filter(bytes);
        out.push(CAN);
        out
    }

    /// The next bytes of output, as the webview may see them.
    pub fn filter(&mut self, bytes: &[u8]) -> Vec<u8> {
        let mut out = Vec::with_capacity(bytes.len());
        self.filter_into(bytes, &mut out);
        out
    }

    /// `filter`, appending to `out`.
    pub fn filter_into(&mut self, bytes: &[u8], out: &mut Vec<u8>) {
        for &b in bytes {
            if self.state == State::Ground {
                for unit in self.utf8.push(b).into_iter().flatten() {
                    self.ground(unit, out);
                }
            } else {
                self.step(b, out);
            }
        }
    }

    /// Plain output, decoded. An ESC is the only unit that leaves it, and the last `Utf8` gives for its byte.
    fn ground(&mut self, unit: Unit, out: &mut Vec<u8>) {
        match unit {
            Unit::Invalid => out.extend_from_slice(REPLACEMENT),
            Unit::Char(cp, ..) if cp == u32::from(ESC) => {
                out.push(ESC);
                self.state = State::Escape;
            }
            // libghostty-vt ignores a decoded C1 control, as xterm and Ghostty do; xterm.js would run it, starting
            // a CSI, an OSC, a DCS or a string, or moving the cursor. Dropped, so the text around it reads alike.
            Unit::Char(cp, ..) if C1.contains(&cp) => {}
            Unit::Char(_, bytes, n) => out.extend_from_slice(&bytes[..usize::from(n)]),
        }
    }

    /// A raw byte inside a sequence, as libghostty-vt's parser reads it.
    fn step(&mut self, b: u8, out: &mut Vec<u8>) {
        match (self.state, b) {
            // From any state, ESC starts over and CAN and SUB go back to plain output, ending what they cut off.
            (_, ESC) => {
                self.end(out);
                out.push(ESC);
                self.enter(State::Escape);
            }
            (_, CAN | SUB) => {
                self.end(out);
                out.push(b);
                self.enter(State::Ground);
            }

            (State::Id(id, digits), b'0'..=b'9') => {
                if digits + 1 > MAX_ID_DIGITS {
                    self.drop_osc(out);
                } else {
                    self.held.push(b);
                    self.state = State::Id(Some(id.unwrap_or(0) * 10 + u32::from(b - b'0')), digits + 1);
                }
            }
            (State::Id(id, _), b';') => match id {
                Some(id) if QUERIES.contains(&id) => {
                    self.held.push(b';');
                    self.state = State::Hold;
                }
                Some(id) if ALLOWED.contains(&id) => {
                    out.append(&mut self.held);
                    out.push(b';');
                    self.state = State::Pass;
                }
                _ => self.drop_osc(out),
            },
            (State::Id(..) | State::Hold, BEL) => {
                // Ended, with or without text.
                if !self.end(out) {
                    out.push(BEL);
                }
            }
            (State::Id(..) | State::Hold, b) if is_quiet_c0(b) => {}
            // Anything else before the `;` makes xterm.js give the OSC up; so does this, dropping it. To libghostty-vt
            // a byte from 0x80 is more of the OSC's text, which makes it no OSC it knows.
            (State::Id(..), _) => self.drop_osc(out),

            (State::Pass, BEL) => {
                out.push(BEL);
                self.state = State::Ground;
            }
            // libghostty-vt reads a byte from 0x80 as more of the OSC's or DCS's text. The filter sends only 7-bit
            // inside a sequence, so it can't give xterm.js that text: a CAN aborts the part xterm.js was sent, and it
            // runs none of it. libghostty-vt may still run it (an OSC 133 keeps its options unchecked).
            (State::Pass | State::Hold, 0x80..) => self.drop_osc(out),
            (State::DcsData, 0x80..) => self.hide(out),
            (State::Drop, 0x80..) => {}
            (State::Pass, _) => out.push(b),
            (State::Hold, _) => {
                if self.held.len() >= MAX_COLOUR_BYTES {
                    self.drop_osc(out);
                } else {
                    self.held.push(b);
                }
            }
            (State::Drop, BEL) => self.state = State::Ground,
            (State::Drop, _) => {}

            // A C1 control inside a CSI, a DCS before its data, an escape or a string.
            (_, 0xa0..) => {}
            (_, 0x9d) => {
                self.hide(out);
                self.state = State::Drop;
            }
            (_, 0x90) => self.hide_as(State::DcsEntry, out),
            (_, 0x9b) => self.hide_as(State::Csi, out),
            (_, 0x98 | 0x9e | 0x9f) => self.hide_as(State::String, out),
            (_, 0x80..) => {
                self.hide(out);
                self.enter(State::Ground);
            }

            (state, b) => {
                let next = next_state(state, b);
                if self.hidden {
                    // xterm.js is in plain output: only the C0 controls libghostty-vt runs inside a CSI go to it.
                    if state == State::Csi && b < 0x20 {
                        out.push(b);
                    }
                } else if next == State::Id(None, 0) {
                    self.held.push(b);
                } else {
                    out.push(b);
                }
                if next == State::Ground {
                    self.hidden = false;
                }
                self.state = next;
            }
        }
    }

    /// Enter a state xterm.js is in too.
    fn enter(&mut self, state: State) {
        self.state = state;
        self.hidden = false;
    }

    /// Keep what follows from xterm.js: a CAN ends what it has open, unless that is hidden already.
    fn hide(&mut self, out: &mut Vec<u8>) {
        if !self.hidden {
            out.push(CAN);
        }
        self.hidden = true;
    }

    fn hide_as(&mut self, state: State, out: &mut Vec<u8>) {
        self.hide(out);
        self.state = state;
    }

    /// Drop the OSC being read: a CAN goes out in its place, and the rest of it is dropped to its end.
    fn drop_osc(&mut self, out: &mut Vec<u8>) {
        self.held.clear();
        out.push(CAN);
        self.state = State::Drop;
    }

    /// The sequence being read ends here, without a terminator; back to ground. An OSC still reading its number goes
    /// through only if the number is allowed, as xterm.js runs an OSC that ends early with no text; a held colour OSC
    /// only if it asks for nothing. Says whether an OSC was dropped (its CAN is out).
    fn end(&mut self, out: &mut Vec<u8>) -> bool {
        let dropped = match self.state {
            State::Id(Some(id), _) if ALLOWED.contains(&id) => {
                out.append(&mut self.held);
                false
            }
            State::Hold if !self.held.contains(&b'?') => {
                out.append(&mut self.held);
                false
            }
            State::Id(..) | State::Hold => {
                self.drop_osc(out);
                true
            }
            State::Drop => true,
            _ => false,
        };
        self.enter(State::Ground);
        dropped
    }
}

/// What libghostty-vt shows after `bytes`, for the filter's checks here and in `tests/output_filter_xterm.rs`: every
/// row, scrollback first, of a 40x4 screen, xterm-dispatch.ts's size. A full reset comes first, after a CAN that ends
/// whatever the last stream left open: a new screen for each costs too much for the generated cases.
#[doc(hidden)]
pub fn libghostty_vt_rows(screen: &mut Option<super::Screen>, bytes: &[u8]) -> Vec<String> {
    let screen = screen.get_or_insert_with(|| super::Screen::with_scrollback(40, 4, 64 * 1024).expect("a screen"));
    screen.feed(b"\x18\x1bc");
    screen.feed(bytes);
    screen.all_rows().expect("libghostty-vt's rows")
}

/// Where a 7-bit byte other than ESC, CAN and SUB takes libghostty-vt's parser from a sequence that isn't an OSC
/// (parse_table.zig). Only where each sequence ends matters here, and which bytes from 0x80 it reads as C1 controls:
/// xterm.js reads the 7-bit bytes alike.
fn next_state(state: State, b: u8) -> State {
    match (state, b) {
        (State::Escape, 0x00..=0x1f | 0x7f) => State::Escape,
        (State::Escape, b']') => State::Id(None, 0),
        (State::Escape, b'[') => State::Csi,
        (State::Escape, b'P') => State::DcsEntry,
        (State::Escape, b'X' | b'^' | b'_') => State::String,
        (State::Escape | State::EscapeIntermediate, 0x20..=0x2f) => State::EscapeIntermediate,
        (State::Escape | State::EscapeIntermediate, 0x30..=0x7e) => State::Ground,
        (State::EscapeIntermediate, _) => State::EscapeIntermediate,

        (State::Csi, 0x40..=0x7e) => State::Ground,
        (State::Csi, _) => State::Csi,

        (State::DcsEntry | State::DcsParam | State::DcsIntermediate, 0x40..=0x7e) => State::DcsData,
        (State::DcsEntry | State::DcsParam, 0x20..=0x2f) => State::DcsIntermediate,
        (State::DcsEntry | State::DcsParam, b':') => State::DcsData,
        (State::DcsEntry | State::DcsParam, 0x30..=0x3b) => State::DcsParam,
        (State::DcsEntry, 0x3c..=0x3f) => State::DcsParam,
        (State::DcsParam, 0x3c..=0x3f) => State::DcsData,
        (State::DcsIntermediate, 0x30..=0x3f) => State::DcsData,

        (state, _) => state,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal::Screen;

    fn filtered(bytes: &[u8]) -> Vec<u8> {
        OutputFilter::new().filter(bytes)
    }

    /// The same bytes, fed one at a time: where reads split must not matter.
    fn filtered_bytewise(bytes: &[u8]) -> Vec<u8> {
        let mut filter = OutputFilter::new();
        bytes.iter().flat_map(|b| filter.filter(std::slice::from_ref(b))).collect()
    }

    fn assert_filters(input: &[u8], want: &[u8]) {
        assert_eq!(String::from_utf8_lossy(&filtered(input)), String::from_utf8_lossy(want), "whole: {input:?}");
        assert_eq!(
            String::from_utf8_lossy(&filtered_bytewise(input)),
            String::from_utf8_lossy(want),
            "byte by byte: {input:?}"
        );
    }

    /// libghostty-vt shows the same rows for the filtered bytes as for the raw ones: the filter changed nothing it
    /// prints. What it sends is read alike by xterm.js and libghostty-vt (valid UTF-8, 7-bit in sequences), and
    /// `src-tauri/tests/output_filter_xterm.rs` holds xterm.js's rows to the same. Not for a `133;A`: libghostty-vt
    /// starts a fresh line at a prompt mark, which xterm.js never does, so the pane differs there whatever the filter
    /// sends; and one libghostty-vt runs from an 8-bit start the filter hides.
    fn assert_libghostty_vt_reads_alike(screen: &mut Option<Screen>, raw: &[u8], sent: &[u8]) {
        if raw.windows(5).any(|w| w == b"133;A") {
            return;
        }
        let want = libghostty_vt_rows(screen, raw);
        assert_eq!(libghostty_vt_rows(screen, sent), want, "{raw:?} filtered to {sent:?}");
    }

    #[test]
    fn plain_output_and_other_sequences_pass_unchanged() {
        let colourful = "ls\r\n\x1b[1;31mred\x1b[0m \x1b(B\x1b7\x1b8 caf\u{e9} \u{a0}\u{2603} \x1bP$q m\x1b\\done\x07";
        assert_filters(colourful.as_bytes(), colourful.as_bytes());
    }

    #[test]
    fn osc_52_clipboard_writes_never_pass() {
        // The ESC goes out, as it ends whatever was open; a CAN stands for the rest.
        assert_filters(b"a\x1b]52;c;aGVsbG8=\x07b", b"a\x1b\x18b");
        assert_filters(b"a\x1b]52;c;aGVsbG8=\x1b\\b", b"a\x1b\x18\x1b\\b");
        // A read of the clipboard, too.
        assert_filters(b"\x1b]52;c;?\x07", b"\x1b\x18");
        // Written as xterm.js still reads it: leading zeros, C0 controls in the number or before the `]`.
        assert_filters(b"\x1b]052;c;eA==\x07", b"\x1b\x18");
        assert_filters(b"\x1b]5\x002;c;eA==\x07", b"\x1b\x18");
        assert_filters(b"\x1b\x00\x08]52;c;eA==\x07", b"\x1b\x00\x08\x18");
    }

    #[test]
    fn osc_8_links_lose_their_target_and_keep_their_text() {
        assert_filters(b"\x1b]8;;javascript:alert(1)\x07click\x1b]8;;\x07", b"\x1b\x18click\x1b\x18");
        assert_filters(b"\x1b]8;id=x;file:///etc/passwd\x1b\\open me\x1b]8;;\x1b\\", b"\x1b\x18\x1b\\open me\x1b\x18\x1b\\");
        // An ESC that ends one and starts something else keeps what it starts.
        assert_filters(b"\x1b]8;;file:///\x1b[1mbold", b"\x1b\x18\x1b[1mbold");
        // The text of an http(s) link stays, so the pane still copies it on a click (RAV-125).
        assert_filters(b"\x1b]8;;https://evil.example/\x07https://192.0.2.5/\x1b]8;;\x07", b"\x1b\x18https://192.0.2.5/\x1b\x18");
    }

    #[test]
    fn title_changes_never_pass() {
        assert_filters(b"\x1b]0;<img src=x onerror=alert(1)>\x07$ ", b"\x1b\x18$ ");
        assert_filters(b"\x1b]1;icon\x07\x1b]2;Raven \xe2\x80\x94 pwned\x07ok", b"\x1b\x18\x1b\x18ok");
        assert_filters(b"\x1b]2\x07ok", b"\x1b\x18ok");
    }

    #[test]
    fn osc_133_marks_pass_byte_for_byte() {
        let marks = b"\x1b]133;A;raven_secret=00\x07$ \x1b]133;B;raven_secret=00\x07\x1b]133;C;cmdline_url=id;raven_secret=00\x07out\r\n\x1b]133;D;0;raven_secret=00\x1b\\";
        assert_filters(marks, marks);
        // Forged ones too: the pane tells them apart by the secret, and the offsets Rust gives count them.
        assert_filters(b"\x1b]133;D;0\x07", b"\x1b]133;D;0\x07");
    }

    #[test]
    fn colour_changes_pass_and_colour_queries_do_not() {
        let colours = b"\x1b]4;1;rgb:ff/00/00\x07\x1b]11;#000000\x1b\\\x1b]104\x07\x1b]112\x07\x1b]10;#fff\x07";
        assert_filters(colours, colours);
        // xterm.js would type the answer into the shell.
        assert_filters(b"\x1b]10;?\x07\x1b]11;?\x1b\\\x1b]4;1;red;2;?\x07ok", b"\x1b\x18\x1b\x18\x1b\\\x1b\x18ok");
    }

    #[test]
    fn anything_not_allowed_is_dropped() {
        assert_filters(b"\x1b]7;file://forge/etc\x07\x1b]1337;File=x\x07\x1b]9;note\x07\x1b]5522;x\x07ok", b"\x1b\x18\x1b\x18\x1b\x18\x1b\x18ok");
        // An OSC whose number xterm.js gives up on, or that has none.
        assert_filters(b"\x1b]x52;c;eA==\x07\x1b];c\x07\x1b]\x07ok", b"\x1b\x18\x1b\x18\x1b\x18ok");
        // A number too long to be allowed, or one that only starts like one.
        assert_filters(b"\x1b]1330;x\x07\x1b]00000133;x\x07\x1b]13;x\x07ok", b"\x1b\x18\x1b\x18\x1b\x18ok");
    }

    #[test]
    fn an_unterminated_osc_is_cut_off_by_the_next_sequence() {
        // An OSC 52 left open can't swallow, or smuggle, what follows; ESC ends it as xterm.js ends it.
        assert_filters(b"\x1b]52;c;eA==\x1b]133;A;raven_secret=00\x07$ ", b"\x1b\x18\x1b]133;A;raven_secret=00\x07$ ");
        assert_filters(b"\x1b]52;c;eA==\x1b[31mred", b"\x1b\x18\x1b[31mred");
        // CAN and SUB cancel it.
        assert_filters(b"\x1b]52;c;eA==\x18ok", b"\x1b\x18\x18ok");
    }

    /// RAV-145: to libghostty-vt a C1 control inside an OSC is more of its text, U+009C and U+009D among them, so it
    /// neither ends the OSC nor starts another; the filter sends none of it, so xterm.js reads the OSC to the same end.
    /// An allowed OSC with such a byte in its text is no longer one libghostty-vt runs, and is dropped.
    #[test]
    fn a_c1_control_inside_an_osc_is_its_text() {
        assert_filters("\x1b]52;c;eA==\u{9b}31mred".as_bytes(), b"\x1b\x18");
        assert_filters("\x1b]52;c;eA==\u{9c}hidden\x07shown".as_bytes(), b"\x1b\x18shown");
        assert_filters("\x1b]133;A\u{9d}0;title\x07ok".as_bytes(), b"\x1b]133;A\x18ok");
        assert_filters("\x1b]11;#000\u{9c}\x07ok".as_bytes(), b"\x1b\x18ok");
        assert_filters("\x1b]4;1;r\u{e9}d\x07".as_bytes(), b"\x1b\x18");
        // A DCS's data too, and xterm.js runs no DCS with text the raw bytes wouldn't give it.
        assert_filters("\x1bP$qm\u{9c}after\x1b\\ok".as_bytes(), b"\x1bP$qm\x18\x1b\\ok");
    }

    /// Review round 1 of RAV-145: libghostty-vt still runs an OSC 133 with a byte from 0x80 in its options, which it
    /// keeps unchecked. The filter can't send xterm.js that text, 7-bit as it sends inside a sequence, so it drops the
    /// mark. Raven's own marks are ASCII (the command line is URL-encoded), so a signed mark is never one.
    #[test]
    fn an_osc_133_with_a_byte_from_0x80_runs_in_libghostty_vt_and_is_dropped_from_the_pane() {
        let raw = "\x1b]133;A;k=\u{e9}\x07$ ".as_bytes();
        let mut screen = Screen::new(40, 4).unwrap();
        screen.feed(raw);
        assert_eq!(screen.marks().len(), 1, "libghostty-vt runs the mark");
        assert_filters(raw, b"\x1b]133;A;k=\x18$ ");
    }

    /// Review round 2 of RAV-81: the ESC that starts a dropped OSC ends an allowed OSC, or a DCS, that came before it,
    /// successfully, as it does on the raw stream; a bare CAN would abort it.
    #[test]
    fn a_dropped_osc_ends_what_was_open_as_its_start_did() {
        assert_filters(b"\x1b]11;#000000\x1b]0;t\x07ok", b"\x1b]11;#000000\x1b\x18ok");
        assert_filters(b"\x1b]133;D;0;raven_secret=00\x1b]0;t\x07ok", b"\x1b]133;D;0;raven_secret=00\x1b\x18ok");
        assert_filters(b"\x1bP$qm\x1b]0;t\x07ok", b"\x1bP$qm\x1b\x18ok");
        // A C0 control between the ESC and the `]` runs after the ESC, as it does on the raw stream.
        assert_filters(b"\x1b]133;A\x1b\n]0;t\x07ok", b"\x1b]133;A\x1b\n\x18ok");
    }

    #[test]
    fn an_allowed_osc_ended_early_passes_and_a_forbidden_one_does_not() {
        assert_filters(b"\x1b]104\x1b[0m", b"\x1b]104\x1b[0m");
        assert_filters(b"\x1b]2\x1b[0m", b"\x1b\x18\x1b[0m");
        assert_filters(b"\x1b]8\x18ok", b"\x1b\x18\x18ok");
    }

    /// Review round 1 of RAV-81: an ESC another sequence cut off joined what followed the dropped OSC into one
    /// xterm.js would run.
    #[test]
    fn a_cut_off_esc_never_joins_what_follows_a_dropped_osc() {
        assert_filters(b"\x1b\x1b]0;t\x07]52;c;cm0gLXJm\x07", b"\x1b\x1b\x18]52;c;cm0gLXJm\x07");
        assert_filters(b"\x1b\x00\x1b]0;t\x07]52;c;cm0gLXJm\x07", b"\x1b\x00\x1b\x18]52;c;cm0gLXJm\x07");
        assert_filters(b"\x1b\x1b]2;x\x07]8;;javascript:alert(1)\x07click", b"\x1b\x1b\x18]8;;javascript:alert(1)\x07click");
        // An 8-bit OSC inside an escape or a CSI is hidden whole, and a CSI it cut off can't take what follows as its
        // parameters either.
        assert_filters(b"\x1b\xc2\x9d0;t\x07]52;c;cm0gLXJm\x07", b"\x1b\x18]52;c;cm0gLXJm\x07");
        assert_filters("\x1b[1\u{9d}0;t\x0752;c".as_bytes(), b"\x1b[1\x1852;c");
    }

    /// RAV-145, the owner's decision: an 8-bit OSC, U+009D … U+009C, is text to libghostty-vt, which ignores the two
    /// C1 controls, and Capture files that text; the pane shows the same text, and nothing of it runs.
    #[test]
    fn an_8_bit_osc_shows_as_the_text_libghostty_vt_prints() {
        let mut screen = None;
        for (raw, want) in [
            ("\u{9d}52;c;cGFzdGU=\u{9c}", "52;c;cGFzdGU="),
            ("a\u{9d}52;c;eA==\u{9c}after", "a52;c;eA==after"),
            ("\u{9d}52;c;eA==\x07z", "52;c;eA==\x07z"),
            ("\u{9d}0;title\u{9c}$ ", "0;title$ "),
            ("\u{9d}8;;javascript:alert(1)\u{9c}click", "8;;javascript:alert(1)click"),
            // Allowed or not, it is text: nothing in the 8-bit form runs in the pane.
            ("\u{9d}133;A\u{9c}", "133;A"),
            ("\u{9d}10;?\u{9c}ok", "10;?ok"),
            ("\u{9d}11;#000\u{9c}", "11;#000"),
            // In plain output after an OSC, as anywhere in it.
            ("\x1b]133;A\x07\u{9d}0;t\x07", "\x1b]133;A\x070;t\x07"),
            // An 8-bit DCS is text too (RAV-371).
            ("\u{90}$qm\u{9d}0;t\u{9c}visible", "$qm0;tvisible"),
            ("\u{90}$qm\u{9c}visible", "$qmvisible"),
        ] {
            assert_filters(raw.as_bytes(), want.as_bytes());
            assert_libghostty_vt_reads_alike(&mut screen, raw.as_bytes(), want.as_bytes());
        }
        assert_eq!(libghostty_vt_rows(&mut screen, "\u{9d}52;c;cGFzdGU=\u{9c}".as_bytes())[0], "52;c;cGFzdGU=");
    }

    /// RAV-371, the owner's decision: libghostty-vt ignores every C1 control decoded from UTF-8 in plain output, as
    /// xterm and Ghostty do, where xterm.js would run it. The filter drops them all, so the pane shows the text Capture
    /// files: a CSI doesn't clear it, a DCS asks nothing, a string hides nothing, and the cursor doesn't move.
    #[test]
    fn a_c1_control_in_plain_output_is_dropped_as_libghostty_vt_ignores_it() {
        let mut screen = None;
        for (raw, want, row) in [
            ("ab\r\n\u{9b}2Jcd", "ab\r\n2Jcd", "2Jcd"),
            ("\u{9b}31mred", "31mred", "31mred"),
            ("\u{90}$qm\u{9c}ok", "$qmok", "$qmok"),
            ("\u{98}sos \u{9e}pm \u{9f}apc", "sos pm apc", "sos pm apc"),
            ("a\u{84}b\u{85}c\u{88}d", "abcd", "abcd"),
        ] {
            assert_filters(raw.as_bytes(), want.as_bytes());
            assert_libghostty_vt_reads_alike(&mut screen, raw.as_bytes(), want.as_bytes());
            let rows = libghostty_vt_rows(&mut screen, raw.as_bytes());
            assert!(rows.iter().any(|r| r == row), "{raw:?}: {rows:?}");
        }
        assert_eq!(libghostty_vt_rows(&mut screen, "ab\r\n\u{9b}2Jcd".as_bytes())[0], "ab");
        // Every one of them, alone and among text and sequences.
        for c in (0x80..=0x9f).filter_map(char::from_u32) {
            for (raw, want) in [
                (format!("a{c}b"), "ab".to_owned()),
                (format!("{c}{c}x"), "x".to_owned()),
                (format!("\x1b[1m{c}bold\x1b[0m"), "\x1b[1mbold\x1b[0m".to_owned()),
                (format!("\x1b]133;D;0\x07{c}ok"), "\x1b]133;D;0\x07ok".to_owned()),
            ] {
                assert_filters(raw.as_bytes(), want.as_bytes());
                assert_libghostty_vt_reads_alike(&mut screen, raw.as_bytes(), want.as_bytes());
            }
        }
    }

    /// RAV-145, from RAV-152: libghostty-vt prints U+FFFD for each maximal invalid subpart of plain output, where
    /// xterm.js would drop it; the filter sends that U+FFFD.
    #[test]
    fn invalid_utf8_reads_as_libghostty_vt_prints_it() {
        assert_filters(b"a\x80b", "a\u{fffd}b".as_bytes());
        let mut screen = None;
        assert_eq!(libghostty_vt_rows(&mut screen, b"a\x80b")[0], "a\u{fffd}b");
        // Kept: ASCII, two, three and four byte characters.
        assert_filters("a\u{e9}\u{2026}\u{1f600}".as_bytes(), "a\u{e9}\u{2026}\u{1f600}".as_bytes());
        // Stray continuations, 0xC0, 0xC1 and 0xF5–0xFF are one each; overlong forms, surrogates and code points past
        // U+10FFFF one for each byte, since their second byte is out of range; a lead cut short by a byte that doesn't
        // continue it one for what it had, and that byte is read again.
        let cases: &[&[u8]] = &[
            b"a\x80\xbfb\xf8\xffc\xc0\x80\xc1\xbfd\xe0\x80\x80\xed\xa0\x80\xf4\x90\x80\x80e",
            b"\xc2a\xe2\x82b\xf0\x9f\x98c\xe2\xe2\x82\xac",
            b"\xe2\x80\r\n\xf0\x9f\x98\x80\xf0\x9f",
            b"\xe2\x80\x1b[1mbold",
        ];
        for raw in cases {
            // Rust's lossy decoding substitutes maximal subparts too.
            let want = String::from_utf8_lossy(raw);
            // A character cut short at the end waits for the next read.
            let want =
                if raw.ends_with(b"\xf0\x9f") { want.trim_end_matches('\u{fffd}').to_owned() } else { want.into() };
            assert_filters(raw, want.as_bytes());
            assert_libghostty_vt_reads_alike(&mut screen, raw, &filtered(raw));
        }
        // A character split across reads is finished by the next.
        let mut filter = OutputFilter::new();
        assert_eq!(filter.filter(b"\xe2\x80"), b"");
        assert_eq!(filter.utf8.pending(), 2);
        assert_eq!(filter.filter(b"\xa6!"), "\u{2026}!".as_bytes());
    }

    /// RAV-145, from RAV-152: inside a sequence libghostty-vt reads raw bytes, and one from 0x80 to 0x9F is a C1
    /// control that ends the sequence, so what follows is text to it; the filter ends the sequence there too.
    #[test]
    fn a_byte_that_ends_a_sequence_in_libghostty_vt_ends_it_in_the_pane() {
        assert_filters(b"\x1b\x80]52;c;eA==\x07z", b"\x1b\x18]52;c;eA==\x07z");
        let mut screen = None;
        assert_eq!(libghostty_vt_rows(&mut screen, b"\x1b\x80]52;c;eA==\x07z")[0], "]52;c;eA==z");
        assert_filters(b"\x1b[1\xe2\x80\xa6mq", "\x1b[1\x18\u{fffd}mq".as_bytes());
        assert_filters(b"\x1b(\x8b0x", b"\x1b(\x180x");
        // A byte from 0xA0 does nothing inside a sequence, and is dropped.
        assert_filters(b"\x1b[1\xe9;31mred", b"\x1b[1;31mred");
        assert_filters(b"\x1b\xff]52;c;eA==\x07z", b"\x1b\x18z");
        // A C1 control that starts a sequence hides it whole: nothing in the 8-bit form runs in the pane.
        assert_filters(b"\x1b\xf0\x9f]52;c;eA==\x07ok\x1b\\after", b"\x1b\x18\x1b\\after");
        assert_filters(b"\x1b[\x9b2Jok", b"\x1b[\x18ok");
        assert_filters(b"\x1b[\x9b2\nJok", b"\x1b[\x18\nok");
        assert_filters(b"\x1b(\x90$qm\x1b\\ok", b"\x1b(\x18\x1b\\ok");
        for raw in [
            &b"\x1b\x80]52;c;eA==\x07z"[..],
            b"\x1b[1\xe2\x80\xa6mq",
            b"\x1b\xf0\x9f]52;c;eA==\x07ok\x1b\\after",
            b"\x1b\xc2\x9d52;c;eA==\x07z",
            b"\x1b[1\xe9;31mred",
        ] {
            assert_libghostty_vt_reads_alike(&mut screen, raw, &filtered(raw));
        }
    }

    #[test]
    fn a_split_sequence_waits_for_its_end() {
        let mut filter = OutputFilter::new();
        assert_eq!(filter.filter(b"a\x1b"), b"a\x1b");
        assert_eq!(filter.filter(b"]5"), b"");
        assert_eq!(filter.filter(b"2;c;eA"), b"\x18");
        assert_eq!(filter.filter(b"==\x07b\xc2"), b"b");
        assert_eq!(filter.filter(b"\x9d2;t\x07\xc2"), b"2;t\x07");
        assert_eq!(filter.filter(b"\xa0"), "\u{a0}".as_bytes());
    }

    #[test]
    fn a_whole_stream_drops_what_it_ends_on_undecided_and_ends_with_a_can() {
        assert_eq!(OutputFilter::filter_all(b"a\x1b"), b"a\x1b\x18");
        assert_eq!(OutputFilter::filter_all(b"a\xc2"), b"a\x18");
        assert_eq!(OutputFilter::filter_all(b"a\x1b]52"), b"a\x1b\x18");
    }

    #[test]
    fn what_it_holds_stays_bounded() {
        let nuls = vec![0u8; 1 << 20];
        for start in [&b"\x1b"[..], b"\x1b]1", b"\x1b]133"] {
            let mut filter = OutputFilter::new();
            filter.filter(start);
            let mut out = 0;
            for _ in 0..10 {
                out += filter.filter(&nuls).len();
                assert!(filter.held.len() <= 4, "{start:?} held {} bytes", filter.held.len());
            }
            // After an ESC the NULs go out at once; inside an OSC's number xterm.js ignores them, and so does this.
            assert_eq!(out, if start == b"\x1b" { 10 << 20 } else { 0 }, "{start:?}");
        }
        // A colour OSC is held to its end, up to the cap.
        let mut filter = OutputFilter::new();
        filter.filter(b"\x1b]4;1;");
        let mut out = Vec::new();
        for _ in 0..10 {
            out.extend(filter.filter(&vec![b'x'; MAX_COLOUR_BYTES / 4]));
            assert!(filter.held.len() <= MAX_COLOUR_BYTES);
        }
        assert_eq!(out, b"\x18", "a colour OSC past the cap is dropped");
    }

    /// What xterm.js's parser (EscapeSequenceParser.ts, OscParser.ts, DcsParser.ts) runs: the OSCs it dispatches, as
    /// (number, text), and the CSIs and DCSs, as their bytes. It reads valid UTF-8 only, which is all the filter
    /// sends. An OSC or DCS runs when ESC, BEL (OSC) or ST ends it; CAN and SUB abort it, and other C1 controls, U+009D
    /// among them, abandon it, which is the same.
    #[derive(Debug, Default, PartialEq)]
    struct Ran {
        oscs: Vec<(u32, String)>,
        csis: Vec<String>,
        dcss: Vec<String>,
    }

    fn ran(bytes: &[u8]) -> Ran {
        #[derive(Clone, Copy, PartialEq)]
        enum S {
            Ground,
            Escape,
            EscInter,
            Csi,
            Osc,
            Dcs,
            Str,
        }
        // Anything from U+00A0 prints, which is all this needs to know of it.
        let text = std::str::from_utf8(bytes).unwrap_or_else(|_| panic!("not UTF-8: {bytes:?}"));
        let units = text.chars().map(|c| u32::from(c).min(0xa0));
        let mut ran = Ran::default();
        let mut s = S::Ground;
        let mut text = String::new();
        let push = |text: &mut String, c: u32| text.push(char::from_u32(c).unwrap_or('?'));
        for u in units {
            // A string ending successfully runs.
            if matches!(u, 0x1b | 0x9c) || (s == S::Osc && u == 0x07) {
                match s {
                    S::Osc => {
                        let (id, rest) = text.split_once(';').unwrap_or((text.as_str(), ""));
                        if !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) {
                            ran.oscs.push((id.parse().unwrap_or(u32::MAX), rest.to_owned()));
                        }
                    }
                    S::Dcs => ran.dcss.push(text.clone()),
                    _ => {}
                }
            }
            let start = |text: &mut String, next| {
                text.clear();
                next
            };
            s = match (s, u) {
                (_, 0x18 | 0x1a | 0x80..=0x8f | 0x91..=0x97 | 0x99 | 0x9a | 0x9c) => S::Ground,
                (_, 0x1b) => S::Escape,
                (_, 0x9d) => start(&mut text, S::Osc),
                (_, 0x9b) => start(&mut text, S::Csi),
                (_, 0x90) => start(&mut text, S::Dcs),
                (_, 0x98 | 0x9e | 0x9f) => S::Str,
                (S::Osc, 0x07) => S::Ground,
                (S::Osc, c) if c < 0x20 => S::Osc,
                (S::Osc | S::Dcs, c) => {
                    push(&mut text, c);
                    s
                }
                (S::Str, _) => S::Str,
                (S::Escape, 0x5d) => start(&mut text, S::Osc),
                (S::Escape, 0x5b) => start(&mut text, S::Csi),
                (S::Escape, 0x50) => start(&mut text, S::Dcs),
                (S::Escape, 0x58 | 0x5e | 0x5f) => S::Str,
                (S::Escape, c) if c < 0x20 || c == 0x7f => S::Escape,
                (S::Escape | S::EscInter, 0x20..=0x2f) => S::EscInter,
                (S::Escape | S::EscInter, _) => S::Ground,
                (S::Csi, c) if c < 0x20 => S::Csi,
                (S::Csi, c @ 0x20..=0x3f) => {
                    push(&mut text, c);
                    S::Csi
                }
                (S::Csi, c @ 0x40..=0x7e) => {
                    push(&mut text, c);
                    ran.csis.push(std::mem::take(&mut text));
                    S::Ground
                }
                (S::Csi, _) => S::Ground,
                (S::Ground, _) => S::Ground,
            };
        }
        ran
    }

    /// Bytes that aren't UTF-8, alone or as the start of a character they never finish. Inside a sequence each is a
    /// C1 control, a byte that does nothing, or both.
    const JUNK: &[&[u8]] = &[
        b"\x80", b"\xbf", b"\xff", b"\xf8", b"\xc0", b"\xc1\x9d", b"\xc2", b"\xe2", b"\xe2\x80", b"\xf0\x9f", b"\xf0\x9f\x98",
        b"\xed\xa0\x80", b"\xf4\x90\x80\x80", b"\xe0\x80\x80",
    ];

    fn allowed(osc: &(u32, String)) -> bool {
        ALLOWED.contains(&osc.0) && !(QUERIES.contains(&osc.0) && osc.1.contains('?'))
    }

    const OSCS: &[&str] = &[
        "0;t", "1;t", "2;t", "2", "4;1;red", "4;1;?", "7;file:///", "8;;javascript:alert(1)", "8;;file:///etc", "10;?",
        "10;#fff", "11;?", "12;#0f0", "52;c;eA==", "52;c;?", "104", "104;1", "110", "133;A", "133;D;0", "1337;File=x",
        "5522;x", "052;c;eA==",
    ];

    /// What may reach xterm.js: valid UTF-8, never a C1 control (RAV-371), and nothing xterm.js runs from it is an OSC
    /// the filter drops. The same for any split of the bytes.
    fn assert_safe(raw: &[u8], sent: &[u8]) {
        let ran = ran(sent);
        assert!(ran.oscs.iter().all(allowed), "{raw:?} filtered to {sent:?} runs {:?}", ran.oscs);
        let c1 = |c: char| ('\u{80}'..='\u{9f}').contains(&c);
        assert!(!std::str::from_utf8(sent).unwrap().contains(c1), "{raw:?} filtered to {sent:?}");
        assert_eq!(filtered_bytewise(raw), sent, "{raw:?} byte by byte");
    }

    /// Every allowed and dropped OSC, ended by BEL, ESC \ or nothing (the next sequence cuts it off), behind nothing,
    /// stray ESCs (one with a C0 control after it), an open CSI, or an allowed OSC or a DCS left open; and followed by
    /// text that would make an OSC or a CSI if joined to what came before, or by a sequence that ends it. All 7-bit,
    /// where xterm.js and libghostty-vt read bytes alike: fed whole, split at every byte and byte by byte, the filter
    /// sends what makes xterm.js run exactly what it would on the raw bytes, less the OSCs it drops: the same allowed
    /// OSCs, CSIs and DCSs.
    #[test]
    fn no_arrangement_of_osc_and_stray_esc_lets_a_dropped_osc_through() {
        let ends: &[&[u8]] = &[b"\x07", b"\x1b\\", b""];
        let befores: &[&[u8]] = &[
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
        let tails: &[&[u8]] = &[b"]52;c;eA==\x07", b"]8;;javascript:x\x07click", b"52;c", b"\x1b]0;t2\x07ok", b"\x1b[0m"];
        let mut cases = 0;
        for before in befores {
            for osc in OSCS {
                for end in ends {
                    for tail in tails {
                        let raw = [*before, b"\x1b]", osc.as_bytes(), *end, *tail].concat();
                        let sent = filtered(&raw);
                        let mut want = ran(&raw);
                        want.oscs.retain(allowed);
                        assert_eq!(ran(&sent), want, "{raw:?} filtered to {sent:?}");
                        for at in 0..=raw.len() {
                            let mut filter = OutputFilter::new();
                            let mut split = filter.filter(&raw[..at]);
                            split.extend(filter.filter(&raw[at..]));
                            assert_eq!(split, sent, "{raw:?} split at {at}");
                        }
                        assert_safe(&raw, &sent);
                        cases += 1;
                    }
                }
            }
        }
        assert_eq!(cases, befores.len() * OSCS.len() * ends.len() * tails.len());
    }

    /// The same, with the 8-bit forms: every OSC started by U+009D or ended by U+009C, behind the 8-bit DCS and the
    /// rest. libghostty-vt reads these differently from xterm.js, so the filter follows libghostty-vt: nothing dropped
    /// runs in the pane, and libghostty-vt shows the same rows for what the filter sends as for the raw bytes.
    #[test]
    fn the_8_bit_forms_let_no_dropped_osc_through_and_read_as_libghostty_vt_reads_them() {
        let intros: &[&[u8]] = &[b"\x1b]", b"\xc2\x9d"];
        let ends: &[&[u8]] = &[b"\x07", b"\x1b\\", b"\xc2\x9c", b""];
        let befores: &[&[u8]] =
            &[b"", b"\x1b", b"\x1b[1", b"\x1b]11;#000000", b"\x1b]0;t", b"\x1bP$qm", b"\xc2\x90$qm"];
        let tails: &[&[u8]] = &[b"]52;c;eA==\x07ok", b"52;c", b"\x1b]0;t2\x07ok", b"\xc2\x9d0;t\xc2\x9cok"];
        let mut screen = None;
        let mut cases = 0;
        for before in befores {
            for osc in OSCS {
                for intro in intros {
                    for end in ends {
                        for tail in tails {
                            let raw = [*before, *intro, osc.as_bytes(), *end, *tail].concat();
                            let sent = filtered(&raw);
                            assert_safe(&raw, &sent);
                            for at in 0..=raw.len() {
                                let mut filter = OutputFilter::new();
                                let mut split = filter.filter(&raw[..at]);
                                split.extend(filter.filter(&raw[at..]));
                                assert_eq!(split, sent, "{raw:?} split at {at}");
                            }
                            // libghostty-vt takes about 3 ms to reset and read: it reads every third case.
                            if cases % 3 == 0 {
                                assert_libghostty_vt_reads_alike(&mut screen, &raw, &sent);
                            }
                            cases += 1;
                        }
                    }
                }
            }
        }
        assert_eq!(cases, befores.len() * OSCS.len() * intros.len() * ends.len() * tails.len());
    }

    /// Each of `JUNK` put at every place in and around the sequence: before the ESC, between ESC and `]`, inside the
    /// number, the text and the terminator, and after it. Nothing dropped runs in the pane, and libghostty-vt shows the
    /// same rows for what the filter sends as for the raw bytes.
    #[test]
    fn bytes_that_are_not_utf8_never_let_a_dropped_osc_through_and_read_as_libghostty_vt_reads_them() {
        let oscs: &[&str] = &[
            "0;t", "2", "4;1;red", "4;1;?", "8;;javascript:alert(1)", "10;?", "11;#000", "52;c;eA==", "104", "133;A",
            "133;D;0", "1337;File=x",
        ];
        let intros: &[&[u8]] = &[b"\x1b]", b"\xc2\x9d"];
        let ends: &[&[u8]] = &[b"\x07", b"\x1b\\", b"\xc2\x9c", b""];
        let befores: &[&[u8]] = &[b"", b"\x1b", b"\x1b\x00", b"\x1b[1", b"\x1b]11;#000000", b"\x1bP$qm"];
        let tail: &[u8] = b"]52;c;eA==\x07ok";
        let mut screen = None;
        let mut cases = 0;
        for before in befores {
            for osc in oscs {
                for intro in intros {
                    for end in ends {
                        let clean = [*before, *intro, osc.as_bytes(), *end, tail].concat();
                        for junk in JUNK {
                            for at in 0..=clean.len() {
                                let raw = [&clean[..at], junk, &clean[at..]].concat();
                                let sent = filtered(&raw);
                                assert_safe(&raw, &sent);
                                // libghostty-vt takes about 3 ms to reset and read: it reads every 31st case, a stride
                                // that falls on each junk at a different place in each arrangement.
                                if cases % 31 == 0 {
                                    assert_libghostty_vt_reads_alike(&mut screen, &raw, &sent);
                                }
                                cases += 1;
                            }
                        }
                    }
                }
            }
        }
        assert!(cases > 100_000, "{cases} cases");
    }
}
