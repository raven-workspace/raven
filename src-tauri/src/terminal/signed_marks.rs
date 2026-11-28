//! Which OSC 133 command lines Raven trusts (terminal spec §5.2, RAV-107). Target output reaches the terminal on the
//! same stream as the shell's own marks, so `cat`-ing a hostile file can print `133;C;cmdline_url=…` too. Each
//! session therefore gets a random secret when it spawns: Raven's shell integration reads it from the environment,
//! takes it out of the environment before any user file runs, and adds it to every `133;C` mark it prints
//! (`raven_secret=…`). A command line counts only when its mark carries that secret, as VS Code's shell integration
//! does with its nonce.
//!
//! libghostty-vt doesn't report a mark's other options, so this reads Raven's marks from the raw byte stream itself.
//! It only reads: the bytes still go to libghostty-vt and the webview unchanged, forged marks included.

use rand::RngCore;

/// The environment variable that hands a session's shell its secret. The integration unsets it on reading it.
pub const SECRET_ENV: &str = "RAVEN_SESSION_SECRET";

/// The `133;C` option that carries the secret.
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

/// Reads a session's output for the command lines of the `133;C` marks its own integration printed. It keeps its
/// place between calls, so a mark split across reads still counts.
pub struct SignedMarks {
    secret: SessionSecret,
    state: State,
    osc: Vec<u8>,
}

impl SignedMarks {
    pub fn new(secret: SessionSecret) -> SignedMarks {
        SignedMarks { secret, state: State::Ground, osc: Vec::new() }
    }

    /// Read the next bytes of output. Returns the command line of each signed `133;C` mark they finished, decoded,
    /// oldest first. Marks without the secret, with a wrong one or malformed are left out.
    pub fn feed(&mut self, bytes: &[u8]) -> Vec<Vec<u8>> {
        let mut commands = Vec::new();
        for &byte in bytes {
            match (self.state, byte) {
                // CAN and SUB cancel any sequence, as in a VT parser.
                (_, 0x18 | 0x1a) => self.state = State::Ground,
                // ESC ends an OSC (ESC \ is its string terminator) and starts the next sequence, so an OSC a target
                // leaves open can't swallow the shell's next mark.
                (State::Osc, 0x1b) => {
                    commands.extend(self.finish());
                    self.state = State::Escape;
                }
                (State::Osc, 0x07) => {
                    commands.extend(self.finish());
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
        commands
    }

    /// The command line of the OSC just ended, if it is a signed `133;C` mark.
    fn finish(&mut self) -> Option<Vec<u8>> {
        let body = std::mem::take(&mut self.osc);
        let options = body.strip_prefix(b"133;C;")?;
        let mut command = None;
        let mut secret = None;
        for option in options.split(|&b| b == b';') {
            let (key, value) = match option.iter().position(|&b| b == b'=') {
                Some(at) => (&option[..at], &option[at + 1..]),
                None => (option, &[][..]),
            };
            // Either option twice is never Raven's: something wrote into the middle of its mark.
            let slot = match key {
                b"cmdline_url" => &mut command,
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
        url_decode(command?)
    }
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

    const SECRET: &str = "0123456789abcdef0123456789abcdef";

    fn signed(cmdline_url: &str) -> Vec<u8> {
        format!("\x1b]133;C;cmdline_url={cmdline_url};raven_secret={SECRET}\x07").into_bytes()
    }

    fn read(bytes: &[u8]) -> Vec<Vec<u8>> {
        SignedMarks::new(SessionSecret(SECRET.into())).feed(bytes)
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
            let mut got = marks.feed(&bytes[..cut]);
            got.extend(marks.feed(&bytes[cut..]));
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
        assert_eq!(marks.feed(&signed("id")), [b"id".to_vec()]);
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
