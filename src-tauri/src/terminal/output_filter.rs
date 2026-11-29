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
//! the pane, and which a redraw from libghostty-vt sends to restore its palette. A colour OSC that asks for a colour
//! instead (a `?` in its text) is dropped, so the webview never answers a query (RAV-69). Everything else between the
//! OSC's start and its end goes, the text a link wrapped staying as plain text: the pane still copies an http(s) URL
//! it shows on a click (RAV-125).
//!
//! It reads the stream as xterm.js's parser does, after xterm.js decodes UTF-8: an OSC starts at `ESC ]`, with any C0
//! controls between them, or at the C1 control U+009D, which is `C2 9D` in UTF-8, from any state; its number is the
//! digits before its first `;`, C0 controls ignored, leading zeros allowed; and it ends at BEL, ESC, CAN, SUB or
//! U+009C, or is left at any other C1 control. Reading it any other way would let a target hide an OSC from this
//! filter that xterm.js still acts on.
//!
//! Dropping bytes must not join what came before them to what comes after into a sequence the target never sent:
//! `ESC ESC ]0;t BEL ]52;…` is harmless as it is, since the second ESC starts the title and `]52;…` is text, but
//! without the title it would read `ESC ]52;…`. So each dropped OSC is replaced by one CAN, which xterm.js runs as
//! nothing but which cancels whatever sequence the bytes before it left open, as the OSC's start did. And an ESC that
//! another ESC, a C1 control, CAN or SUB cuts off is never sent at all: xterm.js has already given it up.
//!
//! What it holds back is bounded: at most an ESC, or an OSC's start and number (5 bytes), and the text of a colour OSC
//! up to `MAX_COLOUR_BYTES`. C0 controls after an ESC go out at once, since xterm.js runs them the same inside the
//! escape or before it; C0 controls inside an OSC's number or a colour OSC's text are dropped, since xterm.js ignores
//! them there. A colour OSC longer than the cap is dropped.

/// The OSCs that reach the webview: indexed colours (4, 104), foreground, background and cursor colour (10–12,
/// 110–112), and the command marks (133). Each paints the pane or marks rows, nothing more.
const ALLOWED: &[u32] = &[4, 10, 11, 12, 104, 110, 111, 112, 133];

/// The allowed OSCs that can be a query: held to their end, and dropped if their text asks for a colour.
const QUERIES: &[u32] = &[4, 10, 11, 12];

/// A colour OSC whose text grows past this is dropped. libghostty-vt's redraw sets each of the 256 colours in an OSC
/// of its own, about 25 bytes; a program setting the whole palette in one takes about 5 KiB.
pub const MAX_COLOUR_BYTES: usize = 16 * 1024;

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

    /// BEL or ST: the end of an OSC.
    fn ends_osc(self) -> bool {
        matches!(self, Unit::Byte(BEL) | Unit::C1(C1_ST))
    }
}

/// A C0 control that xterm.js runs, or ignores, without leaving the sequence it is in: all of them but CAN, SUB and
/// ESC. Inside an OSC it is ignored, so `ESC ] 5 \x01 2 ;` is OSC 52.
fn is_quiet_c0(b: u8) -> bool {
    b < 0x20 && !matches!(b, CAN | SUB | ESC)
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    /// Plain output: it goes through.
    Ground,
    /// After an ESC, held until the next byte says whether an OSC starts.
    Escape,
    /// In an OSC, reading its number; its start and number so far are held. `None` until a digit.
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
    /// The bytes of a sequence not yet decided: an ESC, an OSC's start and number so far, or a colour OSC.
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

    /// Filter a whole stream on its own, such as a redraw. Whatever is still held at its end is dropped: a lone ESC
    /// or `C2` there would join the next bytes sent into a sequence.
    pub fn filter_all(bytes: &[u8]) -> Vec<u8> {
        OutputFilter::new().filter(bytes)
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
        match (self.state, unit) {
            // From any state, ESC and U+009D start over: an OSC they cut off ends, and an ESC they cut off is gone.
            (_, Unit::Byte(ESC)) => {
                self.dropped_by_esc = self.end(out);
                self.held.push(ESC);
                self.state = State::Escape;
            }
            (_, Unit::C1(C1_OSC)) => {
                self.end(out);
                unit.push_to(&mut self.held);
                self.state = State::Id(None, 0);
            }

            (State::Ground, unit) => unit.push_to(out),

            (State::Escape, Unit::Byte(b'\\')) if dropped_by_esc => {
                // The dropped OSC's terminator.
                self.held.clear();
                self.state = State::Ground;
            }
            (State::Escape, Unit::Byte(b']')) => {
                self.held.push(b']');
                self.state = State::Id(None, 0);
            }
            // xterm.js runs a C0 control inside an escape as it would before it, and stays in the escape.
            (State::Escape, Unit::Byte(b)) if is_quiet_c0(b) => out.push(b),
            (State::Escape, Unit::Byte(DEL)) => {}
            // CAN, SUB and C1 controls give the ESC up.
            (State::Escape, Unit::Byte(CAN | SUB) | Unit::C1(_)) => {
                self.held.clear();
                self.state = State::Ground;
                unit.push_to(out);
            }
            // Anything else continues the ESC's sequence, so the two go out together.
            (State::Escape, unit) => {
                out.append(&mut self.held);
                unit.push_to(out);
                self.state = State::Ground;
            }

            (State::Id(id, digits), Unit::Byte(b @ b'0'..=b'9')) => {
                if digits + 1 > MAX_ID_DIGITS {
                    self.drop_osc(out);
                } else {
                    self.held.push(b);
                    self.state = State::Id(Some(id.unwrap_or(0) * 10 + u32::from(b - b'0')), digits + 1);
                }
            }
            (State::Id(id, _), Unit::Byte(b';')) => match id {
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
            (State::Id(..), unit) if unit.ends_osc() => {
                // Ended with a number and no text.
                if !self.end(out) {
                    unit.push_to(out);
                }
            }
            (State::Id(..) | State::Hold, Unit::Byte(b)) if is_quiet_c0(b) && b != BEL => {}
            // Anything else before the `;` makes xterm.js give the OSC up; so does this, dropping it.
            (State::Id(..), Unit::Byte(b)) if b != CAN && b != SUB => self.drop_osc(out),

            (State::Pass, unit) if unit.ends_osc() => {
                unit.push_to(out);
                self.state = State::Ground;
            }
            (State::Pass, Unit::Byte(b)) if b != CAN && b != SUB => out.push(b),

            (State::Hold, unit) if unit.ends_osc() => {
                if !self.end(out) {
                    unit.push_to(out);
                }
            }
            (State::Hold, Unit::Byte(b)) if b != CAN && b != SUB => {
                if self.held.len() >= MAX_COLOUR_BYTES {
                    self.drop_osc(out);
                } else {
                    self.held.push(b);
                }
            }

            (State::Drop, unit) if unit.ends_osc() => self.state = State::Ground,
            (State::Drop, Unit::Byte(b)) if b != CAN && b != SUB => {}

            // CAN, SUB and the other C1 controls leave an OSC, as they leave any sequence; what they do then, they do
            // as plain output.
            (State::Id(..) | State::Pass | State::Hold | State::Drop, unit) => {
                self.end(out);
                self.step(unit, out);
            }
        }
    }

    /// Drop the OSC being read: a CAN goes out in its place, and the rest of it is dropped to its end.
    fn drop_osc(&mut self, out: &mut Vec<u8>) {
        self.held.clear();
        out.push(CAN);
        self.state = State::Drop;
    }

    /// The sequence being read ends here, without a terminator; back to ground. An OSC still reading its number goes
    /// through only if the number is allowed, as xterm.js runs an OSC that ends early with no text; a held colour OSC
    /// only if it asks for nothing. A held ESC is given up. Says whether an OSC was dropped (its CAN is out).
    fn end(&mut self, out: &mut Vec<u8>) -> bool {
        let dropped = match self.state {
            State::Ground | State::Pass => false,
            State::Escape => {
                self.held.clear();
                false
            }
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
        };
        self.state = State::Ground;
        dropped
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
        assert_filters(b"a\x1b]52;c;aGVsbG8=\x07b", b"a\x18b");
        assert_filters(b"a\x1b]52;c;aGVsbG8=\x1b\\b", b"a\x18b");
        // A read of the clipboard, too.
        assert_filters(b"\x1b]52;c;?\x07", b"\x18");
        // Written as xterm.js still reads it: leading zeros, C0 controls in the number or before the `]`, the
        // 8-bit OSC and ST.
        assert_filters(b"\x1b]052;c;eA==\x07", b"\x18");
        assert_filters(b"\x1b]5\x002;c;eA==\x07", b"\x18");
        assert_filters(b"\x1b\x00\x08]52;c;eA==\x07", b"\x00\x08\x18");
        assert_filters("\u{9d}52;c;eA==\u{9c}after".as_bytes(), b"\x18after");
        // A stray UTF-8 lead before it doesn't hide it.
        assert_filters(b"\xe2\xc2\x9d52;c;eA==\x07", b"\xe2\x18");
    }

    #[test]
    fn osc_8_links_lose_their_target_and_keep_their_text() {
        assert_filters(b"\x1b]8;;javascript:alert(1)\x07click\x1b]8;;\x07", b"\x18click\x18");
        assert_filters(b"\x1b]8;id=x;file:///etc/passwd\x1b\\open me\x1b]8;;\x1b\\", b"\x18open me\x18");
        // An ESC that ends one and starts something else keeps what it starts.
        assert_filters(b"\x1b]8;;file:///\x1b[1mbold", b"\x18\x1b[1mbold");
        // The text of an http(s) link stays, so the pane still copies it on a click (RAV-125).
        assert_filters(b"\x1b]8;;https://evil.example/\x07https://192.0.2.5/\x1b]8;;\x07", b"\x18https://192.0.2.5/\x18");
    }

    #[test]
    fn title_changes_never_pass() {
        assert_filters(b"\x1b]0;<img src=x onerror=alert(1)>\x07$ ", b"\x18$ ");
        assert_filters(b"\x1b]1;icon\x07\x1b]2;Raven \xe2\x80\x94 pwned\x07ok", b"\x18\x18ok");
        assert_filters(b"\x1b]2\x07ok", b"\x18ok");
        assert_filters(b"\x1b]2;t\x1b\\\x1b\\ok", b"\x18\x1b\\ok");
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
        assert_filters(b"\x1b]10;?\x07\x1b]11;?\x1b\\\x1b]4;1;red;2;?\x07\x1b]12;?\x1b\\ok", b"\x18\x18\x18\x18ok");
        assert_filters("\u{9d}10;?\u{9c}ok".as_bytes(), b"\x18ok");
    }

    #[test]
    fn anything_not_allowed_is_dropped() {
        assert_filters(b"\x1b]7;file://forge/etc\x07\x1b]1337;File=x\x07\x1b]9;note\x07\x1b]5522;x\x07ok", b"\x18\x18\x18\x18ok");
        // An OSC whose number xterm.js gives up on, or that has none.
        assert_filters(b"\x1b]x52;c;eA==\x07\x1b];c\x07\x1b]\x07ok", b"\x18\x18\x18ok");
        // A number too long to be allowed, or one that only starts like one.
        assert_filters(b"\x1b]1330;x\x07\x1b]00000133;x\x07\x1b]13;x\x07ok", b"\x18\x18\x18ok");
    }

    #[test]
    fn an_unterminated_osc_is_cut_off_by_the_next_sequence() {
        // An OSC 52 left open can't swallow, or smuggle, what follows; ESC ends it as xterm.js ends it.
        assert_filters(b"\x1b]52;c;eA==\x1b]133;A;raven_secret=00\x07$ ", b"\x18\x1b]133;A;raven_secret=00\x07$ ");
        assert_filters(b"\x1b]52;c;eA==\x1b[31mred", b"\x18\x1b[31mred");
        // CAN and SUB cancel it, and the C1 controls other than ST leave it.
        assert_filters(b"\x1b]52;c;eA==\x18ok", b"\x18\x18ok");
        assert_filters("\x1b]52;c;eA==\u{9b}31mred".as_bytes(), "\x18\u{9b}31mred".as_bytes());
        // An allowed OSC ended by a forbidden one's start: the forbidden one still goes.
        assert_filters("\x1b]133;A\u{9d}0;title\x07ok".as_bytes(), b"\x1b]133;A\x18ok");
    }

    #[test]
    fn an_allowed_osc_ended_early_passes_and_a_forbidden_one_does_not() {
        assert_filters(b"\x1b]104\x1b[0m", b"\x1b]104\x1b[0m");
        assert_filters(b"\x1b]2\x1b[0m", b"\x18\x1b[0m");
        assert_filters(b"\x1b]8\x18ok", b"\x18\x18ok");
    }

    /// Review round 1 of RAV-81: an ESC another sequence cut off was sent, and joined what followed the dropped OSC
    /// into one xterm.js would run.
    #[test]
    fn a_cut_off_esc_never_joins_what_follows_a_dropped_osc() {
        assert_filters(b"\x1b\x1b]0;t\x07]52;c;cm0gLXJm\x07", b"\x18]52;c;cm0gLXJm\x07");
        assert_filters(b"\x1b\xc2\x9d0;t\x07]52;c;cm0gLXJm\x07", b"\x18]52;c;cm0gLXJm\x07");
        assert_filters(b"\x1b\x00\x1b]0;t\x07]52;c;cm0gLXJm\x07", b"\x00\x18]52;c;cm0gLXJm\x07");
        assert_filters(b"\x1b\x1b]2;x\x07]8;;javascript:alert(1)\x07click", b"\x18]8;;javascript:alert(1)\x07click");
        // A CSI the dropped OSC cut off can't take what follows as its parameters either.
        assert_filters("\x1b[1\u{9d}0;t\x0752;c".as_bytes(), b"\x1b[1\x1852;c");
    }

    #[test]
    fn a_split_sequence_waits_for_its_end() {
        let mut filter = OutputFilter::new();
        assert_eq!(filter.filter(b"a\x1b"), b"a");
        assert_eq!(filter.filter(b"]5"), b"");
        assert_eq!(filter.filter(b"2;c;eA"), b"\x18");
        assert_eq!(filter.filter(b"==\x07b\xc2"), b"b");
        assert_eq!(filter.filter(b"\x9d2;t\x07\xc2"), b"\x18");
        assert_eq!(filter.filter(b"\xa0"), "\u{a0}".as_bytes());
    }

    #[test]
    fn a_whole_stream_drops_what_it_ends_on_undecided() {
        assert_eq!(OutputFilter::filter_all(b"a\x1b"), b"a");
        assert_eq!(OutputFilter::filter_all(b"a\xc2"), b"a");
        assert_eq!(OutputFilter::filter_all(b"a\x1b]52"), b"a");
    }

    #[test]
    fn what_it_holds_stays_bounded() {
        let nuls = vec![0u8; 1 << 20];
        for start in [&b"\x1b"[..], b"\x1b]1", b"\xc2\x9d13"] {
            let mut filter = OutputFilter::new();
            filter.filter(start);
            let mut out = 0;
            for _ in 0..10 {
                out += filter.filter(&nuls).len();
                assert!(filter.held.len() <= 5, "{start:?} held {} bytes", filter.held.len());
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

    /// xterm.js's parser (EscapeSequenceParser.ts, OscParser.ts), reduced to what it dispatches: the OSCs it runs, as
    /// (number, text), and the CSIs, as their bytes. Bytes are read as code points the way the filter reads them.
    fn dispatched(bytes: &[u8]) -> (Vec<(u32, String)>, Vec<String>) {
        #[derive(PartialEq)]
        enum S {
            Ground,
            Escape,
            EscInter,
            Csi,
            Osc,
            Str,
        }
        let mut units = Vec::new();
        let mut i = 0;
        while i < bytes.len() {
            if bytes[i] == C1_LEAD && i + 1 < bytes.len() && (0x80..=0x9f).contains(&bytes[i + 1]) {
                units.push(u32::from(bytes[i + 1]));
                i += 2;
            } else {
                // Anything else above ASCII prints, which is all this needs to know of it.
                units.push(if bytes[i] >= 0x80 { 0xa0 } else { u32::from(bytes[i]) });
                i += 1;
            }
        }
        let (mut oscs, mut csis) = (Vec::new(), Vec::new());
        let mut s = S::Ground;
        let mut osc = String::new();
        let mut csi = String::new();
        let finish_osc = |osc: &mut String, oscs: &mut Vec<(u32, String)>| {
            let (id, text) = osc.split_once(';').unwrap_or((osc.as_str(), ""));
            if !id.is_empty() && id.bytes().all(|b| b.is_ascii_digit()) {
                oscs.push((id.parse().unwrap_or(u32::MAX), text.to_owned()));
            }
            osc.clear();
        };
        for u in units {
            if s == S::Osc && matches!(u, 0x07 | 0x9c | 0x1b) {
                finish_osc(&mut osc, &mut oscs);
            }
            s = match (s, u) {
                (_, 0x18 | 0x1a | 0x80..=0x8f | 0x91..=0x97 | 0x99 | 0x9a | 0x9c) => S::Ground,
                (_, 0x1b) => S::Escape,
                (_, 0x9d) => {
                    osc.clear();
                    S::Osc
                }
                (_, 0x9b) => {
                    csi.clear();
                    S::Csi
                }
                (_, 0x90 | 0x98 | 0x9e | 0x9f) => S::Str,
                (S::Osc, 0x07) => S::Ground,
                (S::Osc, c) if c < 0x20 => S::Osc,
                (S::Osc, c) => {
                    osc.push(char::from_u32(c).unwrap_or('?'));
                    S::Osc
                }
                (S::Str, _) => S::Str,
                (S::Escape, 0x5d) => {
                    osc.clear();
                    S::Osc
                }
                (S::Escape, 0x5b) => {
                    csi.clear();
                    S::Csi
                }
                (S::Escape, 0x50 | 0x58 | 0x5e | 0x5f) => S::Str,
                (S::Escape, c) if c < 0x20 || c == 0x7f => S::Escape,
                (S::Escape | S::EscInter, 0x20..=0x2f) => S::EscInter,
                (S::Escape | S::EscInter, _) => S::Ground,
                (S::Csi, c) if c < 0x20 => S::Csi,
                (S::Csi, c @ 0x20..=0x3f) => {
                    csi.push(char::from_u32(c).unwrap_or('?'));
                    S::Csi
                }
                (S::Csi, c @ 0x40..=0x7e) => {
                    csi.push(char::from_u32(c).unwrap_or('?'));
                    csis.push(std::mem::take(&mut csi));
                    S::Ground
                }
                (S::Csi, _) => S::Ground,
                (S::Ground, _) => S::Ground,
            };
        }
        (oscs, csis)
    }

    fn allowed(osc: &(u32, String)) -> bool {
        ALLOWED.contains(&osc.0) && !(QUERIES.contains(&osc.0) && osc.1.contains('?'))
    }

    /// Every allowed and dropped OSC, written 7-bit and 8-bit, ended by BEL, ESC \ and 8-bit ST, behind 0, 1 or 2 stray
    /// ESCs (one with a C0 control after it) and an open CSI, and followed by text that would make an OSC or a CSI if
    /// joined to what came before. Fed whole and split at every byte, the filter sends exactly the allowed OSCs xterm.js
    /// would run on the raw bytes, and never a CSI it wouldn't.
    #[test]
    fn no_arrangement_of_osc_and_stray_esc_lets_a_dropped_osc_through() {
        let oscs: &[&str] = &[
            "0;t", "1;t", "2;t", "2", "4;1;red", "4;1;?", "7;file:///", "8;;javascript:alert(1)", "8;;file:///etc",
            "10;?", "10;#fff", "11;?", "12;#0f0", "52;c;eA==", "52;c;?", "104", "104;1", "110", "133;A",
            "133;D;0", "1337;File=x", "5522;x", "052;c;eA==",
        ];
        let intros: &[&[u8]] = &[b"\x1b]", b"\xc2\x9d"];
        let ends: &[&[u8]] = &[b"\x07", b"\x1b\\", b"\xc2\x9c"];
        let strays: &[&[u8]] = &[b"", b"\x1b", b"\x1b\x1b", b"\x1b\x00", b"\x1b[1"];
        let tails: &[&[u8]] = &[b"]52;c;eA==\x07", b"]8;;javascript:x\x07click", b"52;c", b"\x1b]0;t2\x07ok"];
        let mut cases = 0;
        for stray in strays {
            for osc in oscs {
                for intro in intros {
                    for end in ends {
                        for tail in tails {
                            let raw = [*stray, *intro, osc.as_bytes(), *end, *tail].concat();
                            let want = filtered(&raw);
                            let (raw_oscs, raw_csis) = dispatched(&raw);
                            let (got_oscs, got_csis) = dispatched(&want);
                            let allowed_oscs: Vec<_> = raw_oscs.into_iter().filter(allowed).collect();
                            assert_eq!(got_oscs, allowed_oscs, "{raw:?} filtered to {want:?}");
                            assert_eq!(got_csis, raw_csis, "{raw:?} filtered to {want:?}");
                            for at in 0..=raw.len() {
                                let mut filter = OutputFilter::new();
                                let mut split = filter.filter(&raw[..at]);
                                split.extend(filter.filter(&raw[at..]));
                                assert_eq!(split, want, "{raw:?} split at {at}");
                            }
                            assert_eq!(filtered_bytewise(&raw), want, "{raw:?} byte by byte");
                            cases += 1;
                        }
                    }
                }
            }
        }
        assert_eq!(cases, strays.len() * oscs.len() * intros.len() * ends.len() * tails.len());
    }
}
