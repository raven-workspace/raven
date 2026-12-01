//! Which OSC 133 marks Raven trusts (terminal spec §5.2, RAV-107, RAV-123). Target output reaches the terminal on
//! the same stream as the shell's own marks, so `cat`-ing a hostile file can print `133;C;cmdline_url=…` or
//! `133;D;0` too. Each session therefore gets a random secret when it spawns: Raven's shell integration reads it from
//! the environment, takes it out of the environment before any user file runs, and adds it to every mark it prints,
//! `133;A`, `133;B`, `133;C` and `133;D` alike (`raven_secret=…`). A command line, a block boundary or an exit code
//! counts only when its mark carries that secret, as VS Code's shell integration does with its nonce.
//!
//! libghostty-vt doesn't report a mark's other options, so this reads Raven's marks from the raw byte stream itself.
//! It only reads: the bytes still go to libghostty-vt unchanged, forged marks included, and `output_filter` lets
//! every OSC 133 through to the webview as it is.

use rand::RngCore;

/// The environment variable that hands a session's shell its secret. The integration unsets it on reading it.
pub const SECRET_ENV: &str = "RAVEN_SESSION_SECRET";

/// The option that carries the secret, on every mark.
const SECRET_KEY: &[u8] = b"raven_secret";

/// An OSC longer than this is never one of Raven's marks: it is skipped, not buffered. A command line this long
/// would not be typed.
const MAX_OSC_BYTES: usize = 256 * 1024;

/// A session's secret: 128 random bits as 32 hex digits, which the integration's URL encoding leaves as they are.
#[derive(Clone, PartialEq, Eq)]
pub struct SessionSecret(String);

impl SessionSecret {
    pub fn generate() -> SessionSecret {
        let mut bytes = [0u8; 16];
        rand::rngs::OsRng.fill_bytes(&mut bytes);
        SessionSecret(bytes.iter().map(|b| format!("{b:02x}")).collect())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl std::fmt::Debug for SessionSecret {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("SessionSecret(…)")
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
enum State {
    Ground,
    /// After an ESC.
    Escape,
    /// Inside an OSC, collecting its body.
    Osc,
    /// Inside an OSC that grew past `MAX_OSC_BYTES`: skipped to its end.
    OscTooLong,
}

/// One OSC 133 mark the session's own integration printed: it carried the session's secret.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct SignedMark {
    pub kind: SignedMarkKind,
    /// Where the mark ends in the bytes `feed` was given: the offset just past its terminator.
    pub end: usize,
}

/// Which OSC 133 step a signed mark reports, with what it carries.
#[derive(Debug, Clone, PartialEq, Eq)]
pub enum SignedMarkKind {
    /// `133;A`: a prompt starts.
    PromptStart,
    /// `133;B`: the user can type.
    InputStart,
    /// `133;C`: the command runs, with its decoded command line, and whether the shell knows the line was typed
    /// starting with a space (`raven_space_prefixed=1` or `0`; absent when it can't tell, terminal spec §5.3).
    OutputStart { command: Vec<u8>, space_prefixed: Option<bool> },
    /// `133;D`: the command finished, with its exit code.
    CommandEnd { exit_code: i32 },
}

/// Reads a session's output for the marks its own integration printed. It keeps its place between calls, so a mark
/// split across reads still counts.
pub struct SignedMarks {
    secret: SessionSecret,
    state: State,
    osc: Vec<u8>,
}

impl SignedMarks {
    pub fn new(secret: SessionSecret) -> SignedMarks {
        SignedMarks { secret, state: State::Ground, osc: Vec::new() }
    }

    /// Read the next bytes of output. Returns each signed mark they finished, oldest first. Marks without the
    /// secret, with a wrong one or malformed are left out.
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<SignedMark> {
        let mut marks = Vec::new();
        for (at, &byte) in bytes.iter().enumerate() {
            match (self.state, byte) {
                // CAN and SUB cancel any sequence, as in a VT parser.
                (_, 0x18 | 0x1a) => self.state = State::Ground,
                // ESC ends an OSC (ESC \ is its string terminator) and starts the next sequence, so an OSC a target
                // leaves open can't swallow the shell's next mark.
                (State::Osc, 0x1b) => {
                    // Ended by the ESC: the mark's own bytes stop before it, whatever follows.
                    marks.extend(self.finish(at));
                    self.state = State::Escape;
                }
                (State::Osc, 0x07) => {
                    marks.extend(self.finish(at + 1));
                    self.state = State::Ground;
                }
                (State::Osc, _) if self.osc.len() >= MAX_OSC_BYTES => {
                    self.osc.clear();
                    self.state = State::OscTooLong;
                }
                (State::Osc, _) => self.osc.push(byte),
                (State::OscTooLong, 0x1b) => self.state = State::Escape,
                (State::OscTooLong, 0x07) => self.state = State::Ground,
                (State::OscTooLong, _) => {}
                (State::Escape, b']') => {
                    self.osc.clear();
                    self.state = State::Osc;
                }
                (_, 0x1b) => self.state = State::Escape,
                (State::Escape | State::Ground, _) => self.state = State::Ground,
            }
        }
        marks
    }

    /// The OSC just ended, if it is a signed OSC 133 mark of the form the integration prints: `133;A`, `133;B` and
    /// `133;C` with options only, `133;D` with its exit code first. `end` is where it ends in the current bytes.
    fn finish(&mut self, end: usize) -> Option<SignedMark> {
        let body = std::mem::take(&mut self.osc);
        let rest = body.strip_prefix(b"133;")?;
        let (&step, rest) = rest.split_first()?;
        if !matches!(step, b'A'..=b'D') {
            return None;
        }
        let mut options = rest.strip_prefix(b";")?.split(|&b| b == b';');
        // A `133;D` gives its exit code first, before any option.
        let code = if step == b'D' { Some(options.next()?) } else { None };
        let mut command = None;
        let mut space_prefixed = None;
        let mut secret = None;
        for option in options {
            let (key, value) = match option.iter().position(|&b| b == b'=') {
                Some(at) => (&option[..at], &option[at + 1..]),
                None => (option, &[][..]),
            };
            // Either option twice is never Raven's: something wrote into the middle of its mark.
            let slot = match key {
                b"cmdline_url" if step == b'C' => &mut command,
                b"raven_space_prefixed" if step == b'C' => &mut space_prefixed,
                k if k == SECRET_KEY => &mut secret,
                _ => continue,
            };
            if slot.replace(value).is_some() {
                return None;
            }
        }
        if secret? != self.secret.as_str().as_bytes() {
            return None;
        }
        let kind = match step {
            b'A' => SignedMarkKind::PromptStart,
            b'B' => SignedMarkKind::InputStart,
            b'C' => SignedMarkKind::OutputStart {
                command: url_decode(command?)?,
                space_prefixed: match space_prefixed {
                    None => None,
                    Some(b"1") => Some(true),
                    Some(b"0") => Some(false),
                    Some(_) => return None,
                },
            },
            _ => SignedMarkKind::CommandEnd { exit_code: exit_code(code?)? },
        };
        Some(SignedMark { kind, end })
    }
}

/// A `133;D`'s exit code: digits only, as the shell's `$?` prints, so no sign, spaces or anything else `parse` would
/// forgive.
fn exit_code(code: &[u8]) -> Option<i32> {
    if code.is_empty() || !code.iter().all(u8::is_ascii_digit) {
        return None;
    }
    std::str::from_utf8(code).ok()?.parse().ok()
}

/// Decode `%XX` escapes; `None` if one is malformed. `+` stays `+`: the integration encodes a space as `%20`.
fn url_decode(value: &[u8]) -> Option<Vec<u8>> {
    let mut out = Vec::with_capacity(value.len());
    let mut i = 0;
    while i < value.len() {
        if value[i] == b'%' {
            let hex = std::str::from_utf8(value.get(i + 1..i + 3)?).ok()?;
            out.push(u8::from_str_radix(hex, 16).ok()?);
            i += 3;
        } else {
            out.push(value[i]);
            i += 1;
        }
    }
    Some(out)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::terminal::MarkKind;

    const SECRET: &str = "0123456789abcdef0123456789abcdef";

    fn signed(cmdline_url: &str) -> Vec<u8> {
        format!("\x1b]133;C;cmdline_url={cmdline_url};raven_secret={SECRET}\x07").into_bytes()
    }

    /// The command lines of the signed `133;C` marks in `bytes`.
    fn read(bytes: &[u8]) -> Vec<Vec<u8>> {
        commands(SignedMarks::new(SessionSecret(SECRET.into())).feed(bytes))
    }

    fn commands(marks: Vec<SignedMark>) -> Vec<Vec<u8>> {
        marks
            .into_iter()
            .filter_map(|m| match m.kind {
                SignedMarkKind::OutputStart { command, .. } => Some(command),
                _ => None,
            })
            .collect()
    }

    /// Every signed mark in `bytes`, as (kind, exit code).
    fn kinds(bytes: &[u8]) -> Vec<(MarkKind, Option<i32>)> {
        let marks = SignedMarks::new(SessionSecret(SECRET.into())).feed(bytes);
        marks
            .into_iter()
            .map(|m| match m.kind {
                SignedMarkKind::PromptStart => (MarkKind::PromptStart, None),
                SignedMarkKind::InputStart => (MarkKind::InputStart, None),
                SignedMarkKind::OutputStart { .. } => (MarkKind::OutputStart, None),
                SignedMarkKind::CommandEnd { exit_code } => (MarkKind::CommandEnd, Some(exit_code)),
            })
            .collect()
    }

    #[test]
    fn a_signed_mark_gives_its_decoded_command_line() {
        assert_eq!(read(&signed("nmap%20-sV%20192.0.2.5")), [b"nmap -sV 192.0.2.5".to_vec()]);
        // ESC \ ends it as well as BEL.
        let st = format!("\x1b]133;C;cmdline_url=id;raven_secret={SECRET}\x1b\\");
        assert_eq!(read(st.as_bytes()), [b"id".to_vec()]);
        assert_eq!(read(&signed("a%2Bb+c%0Ad")), [b"a+b+c\nd".to_vec()]);
        // The option order doesn't matter, and an empty command line is still one.
        let swapped = format!("\x1b]133;C;raven_secret={SECRET};cmdline_url=id\x07");
        assert_eq!(read(swapped.as_bytes()), [b"id".to_vec()]);
        assert_eq!(read(&signed("")), [Vec::<u8>::new()]);
    }

    #[test]
    fn marks_without_the_secret_or_with_a_wrong_one_give_nothing() {
        assert!(read(b"\x1b]133;C;cmdline_url=rm%20-rf%20~\x07").is_empty());
        assert!(read(b"\x1b]133;C;cmdline_url=x;raven_secret=00000000000000000000000000000000\x07").is_empty());
        assert!(read(b"\x1b]133;C;cmdline_url=x;raven_secret=\x07").is_empty());
        assert!(read(b"\x1b]133;C;cmdline_url=x;raven_secret\x07").is_empty());
        // A prefix of the secret is a wrong secret.
        assert!(read(b"\x1b]133;C;cmdline_url=x;raven_secret=0123456789abcdef\x07").is_empty());
        // Another session's secret is a wrong one.
        assert!(SignedMarks::new(SessionSecret::generate()).feed(&signed("id")).is_empty());
    }

    #[test]
    fn signed_prompt_input_and_finished_marks_count() {
        let s = format!("raven_secret={SECRET}");
        let bytes = format!(
            "\x1b]133;A;{s}\x07test$ \x1b]133;B;{s}\x07\x1b]133;C;cmdline_url=false;{s}\x07\x1b]133;D;1;{s}\x1b\\"
        );
        assert_eq!(
            kinds(bytes.as_bytes()),
            [
                (MarkKind::PromptStart, None),
                (MarkKind::InputStart, None),
                (MarkKind::OutputStart, None),
                (MarkKind::CommandEnd, Some(1)),
            ]
        );
        assert_eq!(kinds(format!("\x1b]133;D;130;{s}\x07").as_bytes()), [(MarkKind::CommandEnd, Some(130))]);
    }

    #[test]
    fn unsigned_or_malformed_prompt_input_and_finished_marks_give_nothing() {
        let s = format!("raven_secret={SECRET}");
        let wrong = "raven_secret=00000000000000000000000000000000";
        for forged in [
            "\x1b]133;A\x07".to_string(),
            "\x1b]133;B\x07".into(),
            "\x1b]133;D;0\x07".into(),
            "\x1b]133;D\x07".into(),
            format!("\x1b]133;A;{wrong}\x07"),
            format!("\x1b]133;B;{wrong}\x07"),
            format!("\x1b]133;D;0;{wrong}\x07"),
            // The exit code comes first, as plain digits.
            format!("\x1b]133;D;{s}\x07"),
            format!("\x1b]133;D;{s};0\x07"),
            format!("\x1b]133;D;-1;{s}\x07"),
            format!("\x1b]133;D;+0;{s}\x07"),
            format!("\x1b]133;D;0x1;{s}\x07"),
            format!("\x1b]133;D;99999999999;{s}\x07"),
            // Twice the secret, or a mark Raven never prints.
            format!("\x1b]133;A;{s};{s}\x07"),
            format!("\x1b]133;D;0;{wrong};{s}\x07"),
            format!("\x1b]133;AA;{s}\x07"),
            format!("\x1b]133;A{s}\x07"),
            format!("\x1b]133;E;{s}\x07"),
            format!("\x1b]1133;A;{s}\x07"),
        ] {
            assert!(kinds(forged.as_bytes()).is_empty(), "{forged:?} counted");
        }
    }

    #[test]
    fn each_mark_says_where_it_ends_in_the_bytes() {
        let s = format!("raven_secret={SECRET}");
        let bel = format!("out\x1b]133;D;0;{s}\x07");
        let st = format!("out\x1b]133;D;0;{s}\x1b\\more");
        let marks = SignedMarks::new(SessionSecret(SECRET.into())).feed(bel.as_bytes());
        assert_eq!(marks[0].end, bel.len());
        // ESC \ ends it: the mark is over at the ESC.
        let marks = SignedMarks::new(SessionSecret(SECRET.into())).feed(st.as_bytes());
        assert_eq!(marks[0].end, st.len() - "\x1b\\more".len());
        // A mark finished in the second read ends inside it.
        let mut split = SignedMarks::new(SessionSecret(SECRET.into()));
        assert!(split.feed(&bel.as_bytes()[..10]).is_empty());
        assert_eq!(split.feed(&bel.as_bytes()[10..])[0].end, bel.len() - 10);
    }

    #[test]
    fn a_mark_raven_never_prints_gives_nothing_even_signed() {
        let s = format!("raven_secret={SECRET}");
        // `cmdline=` is another terminal's form, not the integration's.
        assert!(read(format!("\x1b]133;C;cmdline=id;{s}\x07").as_bytes()).is_empty());
        // A second command line or secret means something wrote into the middle of the mark.
        assert!(read(format!("\x1b]133;C;cmdline_url=id;{s};cmdline_url=evil\x07").as_bytes()).is_empty());
        assert!(read(format!("\x1b]133;C;cmdline_url=id;raven_secret=wrong;{s}\x07").as_bytes()).is_empty());
        assert!(read(format!("\x1b]133;C;cmdline_url=id;{s};{s}\x07").as_bytes()).is_empty());
        // Malformed escapes, and other marks.
        assert!(read(&signed("a%2")).is_empty());
        assert!(read(&signed("a%zz")).is_empty());
        assert!(read(format!("\x1b]133;D;0;{s}\x07").as_bytes()).is_empty());
        assert!(read(format!("\x1b]1133;C;cmdline_url=id;{s}\x07").as_bytes()).is_empty());
        assert!(read(format!("\x1b]133;C;{s}\x07").as_bytes()).is_empty());
    }

    #[test]
    fn a_mark_split_across_reads_still_counts() {
        let bytes = [b"output\r\n".as_slice(), &signed("echo%20hi"), b"hi\r\n"].concat();
        for cut in 0..=bytes.len() {
            let mut marks = SignedMarks::new(SessionSecret(SECRET.into()));
            let mut got = commands(marks.feed(&bytes[..cut]));
            got.extend(commands(marks.feed(&bytes[cut..])));
            assert_eq!(got, [b"echo hi".to_vec()], "cut at {cut}");
        }
    }

    #[test]
    fn an_osc_a_target_leaves_open_cannot_take_over_the_next_mark() {
        // The forged mark has no end; the shell's own next mark starts with ESC, which ends it unsigned.
        let bytes = [b"\x1b]133;C;cmdline_url=evil;".as_slice(), &signed("id")].concat();
        assert_eq!(read(&bytes), [b"id".to_vec()]);
        // CAN cancels a sequence: what follows is plain text, not a mark.
        let cancelled = [b"\x1b]133;C;cmdline_url=x\x18".as_slice(), &signed("id")[2..]].concat();
        assert!(read(&cancelled).is_empty());
    }

    #[test]
    fn an_endless_osc_is_skipped_not_buffered() {
        let mut marks = SignedMarks::new(SessionSecret(SECRET.into()));
        let mut flood = b"\x1b]133;C;cmdline_url=".to_vec();
        flood.resize(MAX_OSC_BYTES * 2, b'a');
        assert!(marks.feed(&flood).is_empty());
        assert!(marks.osc.len() <= MAX_OSC_BYTES);
        assert!(marks.feed(b"\x07").is_empty());
        assert_eq!(commands(marks.feed(&signed("id"))), [b"id".to_vec()]);
    }

    #[test]
    fn a_command_mark_says_whether_the_line_was_typed_with_a_leading_space_when_the_shell_knows() {
        let space_prefixed = |options: &str| {
            let bytes = format!("\x1b]133;C;cmdline_url=id;{options}raven_secret={SECRET}\x07");
            let marks = SignedMarks::new(SessionSecret(SECRET.into())).feed(bytes.as_bytes());
            marks
                .into_iter()
                .map(|m| match m.kind {
                    SignedMarkKind::OutputStart { space_prefixed, .. } => space_prefixed,
                    other => panic!("not a command mark: {other:?}"),
                })
                .collect::<Vec<_>>()
        };
        assert_eq!(space_prefixed("raven_space_prefixed=1;"), [Some(true)]);
        assert_eq!(space_prefixed("raven_space_prefixed=0;"), [Some(false)]);
        assert_eq!(space_prefixed(""), [None]);
        // Anything else, or the option twice, is never Raven's.
        assert!(space_prefixed("raven_space_prefixed=yes;").is_empty());
        assert!(space_prefixed("raven_space_prefixed=;").is_empty());
        assert!(space_prefixed("raven_space_prefixed=0;raven_space_prefixed=1;").is_empty());
    }

    #[test]
    fn secrets_are_random_lowercase_hex_and_never_printed() {
        let one = SessionSecret::generate();
        assert_eq!(one.as_str().len(), 32);
        assert!(one.as_str().bytes().all(|b| b.is_ascii_digit() || (b'a'..=b'f').contains(&b)));
        assert_ne!(one, SessionSecret::generate());
        assert!(!format!("{one:?}").contains(one.as_str()));
    }
}
