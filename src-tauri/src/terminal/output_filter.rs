//! What of a session's output the webview may see (SR-2, terminal spec §6, RAV-81). Target output is hostile, and
//! xterm.js acts on some OSC sequences by itself: OSC 0, 1 and 2 set the window title, OSC 8 makes a link its default
//! handler opens, and OSC 52 writes the clipboard once a handler is registered. So Rust drops every OSC xterm.js would
//! act on that the pane doesn't need, before the bytes cross into the webview. libghostty-vt still gets the raw bytes:
//! the session thread feeds it first and filters only what goes to the renderer (docs/adr/0003).
//!
//! It keeps an allow-list, not a block-list, so an OSC a later xterm.js learns is dropped until someone decides it is
//! safe. It keeps OSC 133, the command marks the pane reads (RAV-107, RAV-123, RAV-130), byte for byte, so the offsets
//! Rust gives for signed marks still point at them; and the colour OSCs, which only paint the pane and which a
//! redraw from libghostty-vt uses to restore the palette. Everything else between the OSC's start and its end goes,
//! the text a link wrapped staying as plain text: the pane still copies an http(s) URL it shows on a click (RAV-125).
//!
//! It reads the stream as xterm.js's parser does, after xterm.js decodes UTF-8: an OSC starts at `ESC ]`, with any C0
//! controls between them, or at the C1 control U+009D, which is `C2 9D` in UTF-8, from any state; its number is the
//! digits before its first `;`, C0 controls ignored, leading zeros allowed; and it ends at BEL, ESC, CAN, SUB or
//! U+009C, or is left at any other C1 control. Reading it any other way would let a target hide an OSC from this
//! filter that xterm.js still acts on.

/// The OSCs that reach the webview: indexed colours (4, 104), foreground, background and cursor colour (10–12,
/// 110–112), and the command marks (133). Each paints the pane or marks rows, nothing more.
const ALLOWED: &[u32] = &[4, 10, 11, 12, 104, 110, 111, 112, 133];

/// An OSC number this many digits long is none of `ALLOWED`: it is dropped without reading further.
const MAX_ID_DIGITS: usize = 3;

const ESC: u8 = 0x1b;
const BEL: u8 = 0x07;
const CAN: u8 = 0x18;
const SUB: u8 = 0x1a;
const DEL: u8 = 0x7f;
/// UTF-8 for U+0080–U+00BF starts with this byte; U+0080–U+009F are the C1 controls.
const C1_LEAD: u8 = 0xc2;
/// The C1 controls' second bytes: U+009C (ST) ends an OSC, U+009D (OSC) starts one.
const C1_ST: u8 = 0x9c;
const C1_OSC: u8 = 0x9d;

/// One step of the stream: a byte, or a C1 control, which arrives as two.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum Unit {
    Byte(u8),
    /// A C1 control, by its code point's low byte (0x80–0x9f).
    C1(u8),
}

impl Unit {
    fn push_to(self, out: &mut Vec<u8>) {
        match self {
            Unit::Byte(b) => out.push(b),
            Unit::C1(b) => out.extend_from_slice(&[C1_LEAD, b]),
        }
    }
}

/// A C0 control that xterm.js runs, or ignores, without leaving the sequence it is in: all of them but CAN, SUB and
/// ESC. Inside an OSC it is ignored, so `ESC ] 5 \x01 2 ;` is OSC 52.
fn is_quiet_c0(b: u8) -> bool {
    b < 0x20 && !matches!(b, CAN | SUB | ESC)
}

#[derive(Debug, Clone, PartialEq, Eq)]
enum State {
    /// Plain output: it goes through.
    Ground,
    /// After an ESC, perhaps with C0 controls after it: held until the next byte says whether an OSC starts.
    Escape,
    /// In an OSC, reading its number; what it has read so far is held. `None` until a digit.
    Id(Option<u32>, usize),
    /// In an allowed OSC: it goes through to its end.
    Pass,
    /// In any other OSC: dropped to its end.
    Drop,
}

/// Filters one session's output for the webview. It keeps its place between calls, so a sequence split across reads
/// is still read whole. Bytes that might start a dropped OSC wait inside it until the next call decides them.
pub struct OutputFilter {
    state: State,
    /// The bytes of a sequence not yet decided: an ESC and what followed it, or an OSC's start and number so far.
    held: Vec<u8>,
    /// A `C2` that may start a C1 control, waiting for its second byte.
    lead: bool,
    /// The held ESC ended a dropped OSC: if a `\` follows, the two are its terminator, and go with it.
    dropped_by_esc: bool,
}

impl Default for OutputFilter {
    fn default() -> Self {
        OutputFilter::new()
    }
}

impl OutputFilter {
    pub fn new() -> OutputFilter {
        OutputFilter { state: State::Ground, held: Vec::new(), lead: false, dropped_by_esc: false }
    }

    /// Filter a whole stream on its own, such as a redraw: whatever is still held at its end goes out too, unless it
    /// is an OSC's start.
    pub fn filter_all(bytes: &[u8]) -> Vec<u8> {
        let mut filter = OutputFilter::new();
        let mut out = filter.filter(bytes);
        if filter.lead {
            out.push(C1_LEAD);
        }
        if filter.state == State::Escape {
            out.extend_from_slice(&filter.held);
        }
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
            if self.lead {
                self.lead = false;
                if (0x80..=0x9f).contains(&b) {
                    self.step(Unit::C1(b), out);
                    continue;
                }
                // Not a C1 control: the `C2` is text, or a malformed byte xterm.js drops.
                self.step(Unit::Byte(C1_LEAD), out);
            }
            if b == C1_LEAD {
                self.lead = true;
            } else {
                self.step(Unit::Byte(b), out);
            }
        }
    }

    fn step(&mut self, unit: Unit, out: &mut Vec<u8>) {
        let dropped_by_esc = std::mem::take(&mut self.dropped_by_esc);
        match (&self.state, unit) {
            // From any state, ESC and U+009D start over; in an OSC, they end it first.
            (State::Escape, Unit::Byte(ESC)) => {
                out.append(&mut self.held);
                unit.push_to(&mut self.held);
            }
            (_, Unit::Byte(ESC)) => {
                self.dropped_by_esc = self.end_osc(out);
                unit.push_to(&mut self.held);
                self.state = State::Escape;
            }
            (State::Escape, Unit::C1(C1_OSC)) => {
                out.append(&mut self.held);
                self.start_osc(unit);
            }
            (_, Unit::C1(C1_OSC)) => {
                self.end_osc(out);
                self.start_osc(unit);
            }

            (State::Ground, unit) => unit.push_to(out),

            (State::Escape, Unit::Byte(b'\\')) if dropped_by_esc => {
                self.held.clear();
                self.state = State::Ground;
            }
            (State::Escape, Unit::Byte(b']')) => {
                self.held.push(b']');
                self.state = State::Id(None, 0);
            }
            (State::Escape, Unit::Byte(b)) if is_quiet_c0(b) || b == DEL => self.held.push(b),
            (State::Escape, unit) => {
                out.append(&mut self.held);
                self.state = State::Ground;
                self.step(unit, out);
            }

            (State::Id(id, digits), Unit::Byte(b @ b'0'..=b'9')) => {
                let (id, digits) = (*id, *digits + 1);
                if digits > MAX_ID_DIGITS {
                    self.held.clear();
                    self.state = State::Drop;
                } else {
                    self.held.push(b);
                    self.state = State::Id(Some(id.unwrap_or(0) * 10 + u32::from(b - b'0')), digits);
                }
            }
            (State::Id(..), Unit::Byte(b';')) => {
                if self.decided_allowed() {
                    out.append(&mut self.held);
                    out.push(b';');
                    self.state = State::Pass;
                } else {
                    self.held.clear();
                    self.state = State::Drop;
                }
            }
            (State::Id(..), Unit::Byte(b)) if is_quiet_c0(b) && b != BEL => self.held.push(b),
            (State::Id(..), Unit::Byte(BEL) | Unit::C1(C1_ST)) => {
                // Ended with a number and no text.
                if self.decided_allowed() {
                    out.append(&mut self.held);
                    unit.push_to(out);
                } else {
                    self.held.clear();
                }
                self.state = State::Ground;
            }
            // Anything else before the `;` makes xterm.js give the OSC up; so does this, dropping it.
            (State::Id(..), Unit::Byte(b)) if b != CAN && b != SUB => {
                self.held.clear();
                self.state = State::Drop;
            }

            (State::Pass, Unit::Byte(BEL) | Unit::C1(C1_ST)) => {
                unit.push_to(out);
                self.state = State::Ground;
            }
            (State::Pass, Unit::Byte(_)) => unit.push_to(out),
            (State::Drop, Unit::Byte(BEL) | Unit::C1(C1_ST)) => self.state = State::Ground,
            (State::Drop, Unit::Byte(b)) if b != CAN && b != SUB => {}

            // CAN, SUB and the other C1 controls leave an OSC, as they leave any sequence; what they do then, they do
            // as plain output.
            (State::Id(..) | State::Pass | State::Drop, unit) => {
                self.end_osc(out);
                self.state = State::Ground;
                self.step(unit, out);
            }
        }
    }

    fn start_osc(&mut self, unit: Unit) {
        unit.push_to(&mut self.held);
        self.state = State::Id(None, 0);
    }

    /// The OSC being read ends here, without its terminator: one still reading its number goes through only if that
    /// number is allowed, as xterm.js runs an OSC that ends early with no text. Says whether it was dropped.
    fn end_osc(&mut self, out: &mut Vec<u8>) -> bool {
        let dropped = match self.state {
            State::Id(..) if self.decided_allowed() => {
                out.append(&mut self.held);
                false
            }
            State::Id(..) => {
                self.held.clear();
                true
            }
            State::Escape => {
                out.append(&mut self.held);
                false
            }
            State::Drop => true,
            State::Ground | State::Pass => false,
        };
        self.state = State::Ground;
        dropped
    }

    fn decided_allowed(&self) -> bool {
        matches!(self.state, State::Id(Some(id), _) if ALLOWED.contains(&id))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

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

    #[test]
    fn plain_output_and_other_sequences_pass_unchanged() {
        let colourful = "ls\r\n\x1b[1;31mred\x1b[0m \x1b(B\x1b7\x1b8 caf\u{e9} \u{a0}\u{9f}\u{2603} \x1bP$q m\x1b\\done\x07";
        assert_filters(colourful.as_bytes(), colourful.as_bytes());
    }

    #[test]
    fn osc_52_clipboard_writes_never_pass() {
        assert_filters(b"a\x1b]52;c;aGVsbG8=\x07b", b"ab");
        assert_filters(b"a\x1b]52;c;aGVsbG8=\x1b\\b", b"ab");
        // A read of the clipboard, too.
        assert_filters(b"\x1b]52;c;?\x07", b"");
        // Written as xterm.js still reads it: leading zeros, C0 controls in the number or before the `]`, the
        // 8-bit OSC and ST.
        assert_filters(b"\x1b]052;c;eA==\x07", b"");
        assert_filters(b"\x1b]5\x002;c;eA==\x07", b"");
        assert_filters(b"\x1b\x00\x08]52;c;eA==\x07", b"");
        assert_filters("\u{9d}52;c;eA==\u{9c}after".as_bytes(), b"after");
        // A stray UTF-8 lead before it doesn't hide it.
        assert_filters(b"\xe2\xc2\x9d52;c;eA==\x07", b"\xe2");
    }

    #[test]
    fn osc_8_links_lose_their_target_and_keep_their_text() {
        assert_filters(b"\x1b]8;;javascript:alert(1)\x07click\x1b]8;;\x07", b"click");
        assert_filters(b"\x1b]8;id=x;file:///etc/passwd\x1b\\open me\x1b]8;;\x1b\\", b"open me");
        // An ESC that ends one and starts something else keeps what it starts.
        assert_filters(b"\x1b]8;;file:///\x1b[1mbold", b"\x1b[1mbold");
        // The text of an http(s) link stays, so the pane still copies it on a click (RAV-125).
        assert_filters(b"\x1b]8;;https://evil.example/\x07https://192.0.2.5/\x1b]8;;\x07", b"https://192.0.2.5/");
    }

    #[test]
    fn title_changes_never_pass() {
        assert_filters(b"\x1b]0;<img src=x onerror=alert(1)>\x07$ ", b"$ ");
        assert_filters(b"\x1b]1;icon\x07\x1b]2;Raven \xe2\x80\x94 pwned\x07ok", b"ok");
        assert_filters(b"\x1b]2\x07ok", b"ok");
        assert_filters(b"\x1b]2;t\x1b\\\x1b\\ok", b"\x1b\\ok");
    }

    #[test]
    fn osc_133_marks_pass_byte_for_byte() {
        let marks = b"\x1b]133;A;raven_secret=00\x07$ \x1b]133;B;raven_secret=00\x07\x1b]133;C;cmdline_url=id;raven_secret=00\x07out\r\n\x1b]133;D;0;raven_secret=00\x1b\\";
        assert_filters(marks, marks);
        // Forged ones too: the pane tells them apart by the secret, and the offsets Rust gives count them.
        assert_filters(b"\x1b]133;D;0\x07", b"\x1b]133;D;0\x07");
    }

    #[test]
    fn colour_changes_pass() {
        let colours = b"\x1b]4;1;rgb:ff/00/00\x07\x1b]10;?\x07\x1b]11;#000000\x1b\\\x1b]104\x07\x1b]112\x07";
        assert_filters(colours, colours);
    }

    #[test]
    fn anything_not_allowed_is_dropped() {
        assert_filters(b"\x1b]7;file://forge/etc\x07\x1b]1337;File=x\x07\x1b]9;note\x07\x1b]5522;x\x07ok", b"ok");
        // An OSC whose number xterm.js gives up on, or that has none.
        assert_filters(b"\x1b]x52;c;eA==\x07\x1b];c\x07\x1b]\x07ok", b"ok");
        // A number too long to be allowed, or one that only starts like one.
        assert_filters(b"\x1b]1330;x\x07\x1b]00000133;x\x07\x1b]13;x\x07ok", b"ok");
    }

    #[test]
    fn an_unterminated_osc_is_cut_off_by_the_next_sequence() {
        // An OSC 52 left open can't swallow, or smuggle, what follows; ESC ends it as xterm.js ends it.
        assert_filters(b"\x1b]52;c;eA==\x1b]133;A;raven_secret=00\x07$ ", b"\x1b]133;A;raven_secret=00\x07$ ");
        assert_filters(b"\x1b]52;c;eA==\x1b[31mred", b"\x1b[31mred");
        // CAN and SUB cancel it, and the C1 controls other than ST leave it.
        assert_filters(b"\x1b]52;c;eA==\x18ok", b"\x18ok");
        assert_filters("\x1b]52;c;eA==\u{9b}31mred".as_bytes(), "\u{9b}31mred".as_bytes());
        // An allowed OSC ended by a forbidden one's start: the forbidden one still goes.
        assert_filters("\x1b]133;A\u{9d}0;title\x07ok".as_bytes(), b"\x1b]133;Aok");
    }

    #[test]
    fn an_allowed_osc_ended_early_passes_and_a_forbidden_one_does_not() {
        assert_filters(b"\x1b]104\x1b[0m", b"\x1b]104\x1b[0m");
        assert_filters(b"\x1b]2\x1b[0m", b"\x1b[0m");
        assert_filters(b"\x1b]8\x18ok", b"\x18ok");
    }

    #[test]
    fn a_split_sequence_waits_for_its_end() {
        let mut filter = OutputFilter::new();
        assert_eq!(filter.filter(b"a\x1b"), b"a");
        assert_eq!(filter.filter(b"]5"), b"");
        assert_eq!(filter.filter(b"2;c;eA"), b"");
        assert_eq!(filter.filter(b"==\x07b\xc2"), b"b");
        assert_eq!(filter.filter(b"\x9d2;t\x07\xc2"), b"");
        assert_eq!(filter.filter(b"\xa0"), "\u{a0}".as_bytes());
    }

    #[test]
    fn a_whole_stream_keeps_what_it_ends_on_unless_an_osc_starts_there() {
        assert_eq!(OutputFilter::filter_all(b"a\x1b"), b"a\x1b");
        assert_eq!(OutputFilter::filter_all(b"a\xc2"), b"a\xc2");
        assert_eq!(OutputFilter::filter_all(b"a\x1b]52"), b"a");
    }
}
