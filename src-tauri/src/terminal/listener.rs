//! Where a caught shell came from when a listener caught it (terminal spec §7, RAV-165): `nc -lvnp 4444` names no
//! host, but prints the address that connected before the shell's first prompt. Capture files a caught shell's
//! commands at a prompt that names no host on that address's host, when no earlier prompt in it named one.

/// The address a listener's line says a shell connected from, as the listener printed it (an IPv4 address, or a name
/// the listener resolved it to); `None` for any other line. Read from:
///
/// - netcat-traditional, Kali's `nc`: `connect to [10.10.14.2] from (UNKNOWN) [10.10.11.5] 41234`;
/// - OpenBSD netcat: `Connection received on 10.10.11.5 41234`;
/// - ncat: `Ncat: Connection from 10.10.11.5:41234.`;
/// - socat with `-d -d`: `… accepting connection from AF=2 10.10.11.5:41234 on AF=2 10.10.14.2:4444`;
/// - penelope: `[+] Got reverse shell from forge~10.10.11.5-Linux-x86_64 …`.
pub fn peer(line: &str) -> Option<String> {
    let line = line.trim();
    if let Some(rest) = line.strip_prefix("connect to [") {
        let (_, from) = rest.split_once("] from ")?;
        let (_, bracketed) = from.split_once('[')?;
        let (address, _) = bracketed.split_once(']')?;
        return address_or_name(address);
    }
    if let Some(rest) = line.strip_prefix("Connection received on ") {
        return address_or_name(first_word(rest));
    }
    if let Some(rest) = line.strip_prefix("Ncat: Connection from ") {
        return address_or_name(without_port(first_word(rest).trim_end_matches('.')));
    }
    if let Some((_, rest)) = line.split_once("accepting connection from AF=2 ") {
        return address_or_name(without_port(first_word(rest)));
    }
    if let Some((_, rest)) = line.split_once("Got reverse shell from ") {
        return ipv4_in(first_word(rest)).map(str::to_owned);
    }
    None
}

fn first_word(text: &str) -> &str {
    text.split_whitespace().next().unwrap_or_default()
}

/// `10.10.11.5:41234` without its port.
fn without_port(address: &str) -> &str {
    address.split_once(':').map_or(address, |(host, _)| host)
}

/// `word` if it can be a host's address or name: letters, digits, `.` and `-`, and not netcat's `UNKNOWN`.
fn address_or_name(word: &str) -> Option<String> {
    let plain = !word.is_empty() && word.chars().all(|c| c.is_ascii_alphanumeric() || c == '.' || c == '-');
    (plain && word != "UNKNOWN").then(|| word.to_owned())
}

/// The first IPv4 address inside `text` (`forge~10.10.11.5-Linux-x86_64`).
fn ipv4_in(text: &str) -> Option<&str> {
    let bytes = text.as_bytes();
    (0..bytes.len()).filter(|&i| i == 0 || !bytes[i - 1].is_ascii_digit() && bytes[i - 1] != b'.').find_map(|start| {
        let mut end = start;
        for part in 0..4 {
            let digits = bytes[end..].iter().take_while(|b| b.is_ascii_digit()).count();
            if !(1..=3).contains(&digits) {
                return None;
            }
            end += digits;
            if part < 3 {
                if bytes.get(end) != Some(&b'.') {
                    return None;
                }
                end += 1;
            }
        }
        let next = bytes.get(end);
        (!next.is_some_and(|b| b.is_ascii_digit() || *b == b'.' && bytes.get(end + 1).is_some_and(u8::is_ascii_digit)))
            .then(|| &text[start..end])
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn listeners_name_the_address_a_shell_connected_from() {
        let cases = [
            ("connect to [10.10.14.2] from (UNKNOWN) [10.10.11.5] 41234", Some("10.10.11.5")),
            ("connect to [10.10.14.2] from forge.htb [10.10.11.5] 41234", Some("10.10.11.5")),
            ("Connection received on 10.10.11.6 50812", Some("10.10.11.6")),
            ("Connection received on forge.htb 50812", Some("forge.htb")),
            ("Ncat: Connection from 10.10.11.7:41234.", Some("10.10.11.7")),
            ("Ncat: Connection from 10.10.11.7.", Some("10.10.11.7")),
            (
                "2026/11/30 01:02:03 socat[1234] N accepting connection from AF=2 10.10.11.8:41234 on AF=2 10.10.14.2:4444",
                Some("10.10.11.8"),
            ),
            ("[+] Got reverse shell from forge~10.10.11.9-Linux-x86_64 😍️ Assigned SessionID <1>", Some("10.10.11.9")),
        ];
        for (line, want) in cases {
            assert_eq!(peer(line).as_deref(), want, "{line:?}");
        }
    }

    #[test]
    fn other_lines_name_no_peer() {
        for line in [
            "listening on [any] 4444 ...",
            "Listening on 0.0.0.0 4444",
            "Ncat: Listening on 0.0.0.0:4444",
            "connect to [10.10.14.2] from (UNKNOWN) [UNKNOWN] 41234",
            "the log said Connection received on 10.10.11.6 50812",
            "uid=33(www-data) gid=33(www-data)",
            "",
        ] {
            assert_eq!(peer(line), None, "{line:?}");
        }
    }

    #[test]
    fn an_ipv4_address_is_found_whole() {
        assert_eq!(ipv4_in("forge~10.10.11.9-Linux"), Some("10.10.11.9"));
        assert_eq!(ipv4_in("1.2.3.4.5"), None);
        assert_eq!(ipv4_in("v1.2.3"), None);
        assert_eq!(ipv4_in("1234.1.1.1"), None);
    }
}
