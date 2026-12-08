//! The terminal spike's proof (RAV-69): bytes from a real PTY, read back from libghostty-vt as
//! plain text and OSC 133 marks. Runs with `cargo test --features terminal`.
#![cfg(feature = "terminal")]

use raven_lib::terminal::{Cursor, MarkKind, PinnedText, Screen, SemanticRow, login_shell, run_to_exit};

/// What a shell with Raven's OSC 133 integration (docs/specs/terminal.md §5.2) prints for one
/// command, an nmap scan, then the next prompt. The test prints it with `printf` instead, so it
/// depends on no shell integration and on nothing in the user's dotfiles. `%%` is printf for `%`.
const SESSION: &str = concat!(
    "\\033]133;A\\007kali$ \\033]133;B\\007",
    "nmap -sV 192.0.2.5\\n",
    "\\033]133;C;cmdline_url=nmap%%20-sV%%20192.0.2.5\\007",
    "22/tcp open  ssh\\n80/tcp open  http\\n",
    "\\033]133;D;0\\007",
    "\\033]133;A\\007kali$ \\033]133;B\\007",
);

#[test]
fn printf_through_a_pty_reads_back_as_plain_text_and_osc_133_marks() {
    // `printf "$1"` keeps the format out of the shell's own quoting.
    let mut command = login_shell();
    command.args(["-c", "printf \"$1\"", "raven", SESSION]);
    let (screen, status) = run_to_exit(command, 80, 24).expect("run printf in a pty");
    assert!(status.success(), "printf exited with {status:?}");

    let text = screen.plain_text().unwrap();
    // A login shell may print its own banner first, so look for the session at the end.
    assert!(
        text.ends_with("kali$ nmap -sV 192.0.2.5\n22/tcp open  ssh\n80/tcp open  http\nkali$"),
        "plain text was {text:?}"
    );

    let marks = screen.marks();
    let kinds: Vec<MarkKind> = marks.iter().map(|mark| mark.kind).collect();
    assert_eq!(
        kinds,
        [
            MarkKind::PromptStart,
            MarkKind::InputStart,
            MarkKind::OutputStart,
            MarkKind::CommandEnd,
            MarkKind::PromptStart,
            MarkKind::InputStart,
        ]
    );
    let output_start = &marks[2];
    assert_eq!(output_start.command, b"nmap -sV 192.0.2.5");
    assert_eq!(marks[3].exit_code, Some(0));

    // The prompt row, split by what OSC 133 tagged each cell as.
    let prompt_row = marks[0].row;
    assert_eq!(
        screen.semantic_row(prompt_row).unwrap(),
        SemanticRow {
            prompt: "kali$".into(),
            input: "nmap -sV 192.0.2.5".into(),
            output: String::new(),
        }
    );
    assert_eq!(
        screen.semantic_row(prompt_row + 1).unwrap(),
        SemanticRow { output: "22/tcp open  ssh".into(), ..SemanticRow::default() }
    );

    // The command's output alone, as Capture will file it.
    assert_eq!(
        screen.command_output(output_start.row).unwrap().as_deref(),
        Some("22/tcp open  ssh\n80/tcp open  http")
    );
}

#[test]
fn scrollback_keeps_what_scrolled_off_the_screen() {
    let mut screen = Screen::new(40, 5).unwrap();
    for line in 1..=500 {
        screen.feed(format!("line {line}\r\n").as_bytes());
    }
    assert!(screen.scrollback_rows().unwrap() >= 495);
    let text = screen.plain_text().unwrap();
    assert!(text.starts_with("line 1\nline 2\n"), "plain text began {:?}", &text[..40]);
    assert!(text.ends_with("line 499\nline 500"));
}

#[test]
fn libghostty_vt_reads_a_signed_command_mark_like_any_other() {
    // The integration adds `raven_secret=` to its `133;C` marks (terminal spec §5.2); libghostty-vt ignores the
    // option.
    let mut screen = Screen::new(80, 24).unwrap();
    screen.feed(b"\x1b]133;C;cmdline_url=id%20-a;raven_secret=0123456789abcdef0123456789abcdef\x07uid=0\r\n");
    let marks = screen.marks();
    assert_eq!(marks.len(), 1);
    assert_eq!(marks[0].kind, MarkKind::OutputStart);
    assert_eq!(marks[0].command, b"id -a");
}

#[test]
fn libghostty_vt_reads_signed_prompt_input_and_finished_marks_like_any_other() {
    // The integration signs its `133;A`, `133;B` and `133;D` marks too (RAV-123); libghostty-vt still reads the
    // exit code first and ignores the option.
    let s = "raven_secret=0123456789abcdef0123456789abcdef";
    let mut screen = Screen::new(80, 24).unwrap();
    screen.feed(format!("\x1b]133;A;{s}\x07kali$ \x1b]133;B;{s}\x07false\r\n").as_bytes());
    screen.feed(format!("\x1b]133;C;cmdline_url=false;{s}\x07").as_bytes());
    screen.feed(format!("\x1b]133;D;1;{s}\x07").as_bytes());
    let marks = screen.marks();
    let kinds: Vec<_> = marks.iter().map(|m| (m.kind, m.exit_code)).collect();
    assert_eq!(
        kinds,
        [
            (MarkKind::PromptStart, None),
            (MarkKind::InputStart, None),
            (MarkKind::OutputStart, None),
            (MarkKind::CommandEnd, Some(1)),
        ]
    );
    assert_eq!(screen.semantic_row(0).unwrap().prompt, "kali$");
}

#[test]
fn text_between_two_cursor_positions_is_what_was_printed_there() {
    let mut screen = Screen::new(20, 5).unwrap();
    screen.feed(b"kali$ ");
    let prompt = screen.cursor().unwrap();
    assert_eq!(prompt, Cursor { row: 0, col: 6 });
    screen.feed(b"id\r\n");
    let start = screen.cursor().unwrap();
    screen.feed(b"uid=0(root)\r\ngid=0(root)\r\n");
    let end = screen.cursor().unwrap();
    assert_eq!(screen.text_between(Cursor { row: 0, col: 0 }, prompt).unwrap(), "kali$");
    assert_eq!(screen.text_between(start, end).unwrap(), "uid=0(root)\ngid=0(root)");
    // Output with no final newline ends mid-row.
    screen.feed(b"no newline");
    let mid = screen.cursor().unwrap();
    assert_eq!(screen.text_between(end, mid).unwrap(), "no newline");
    // Nothing printed, or the wrong way round: nothing.
    assert_eq!(screen.text_between(mid, mid).unwrap(), "");
    assert_eq!(screen.text_between(mid, start).unwrap(), "");
    // Output that ends in the last column leaves its wrap pending: the cursor is one past the last column, and the
    // last character still counts. The next text starts on the next row.
    let mut edge = Screen::new(10, 5).unwrap();
    edge.feed(b"$ x\r\n");
    let from = edge.cursor().unwrap();
    edge.feed(b"0123456789");
    let full = edge.cursor().unwrap();
    assert_eq!(full, Cursor { row: 1, col: 10 });
    assert_eq!(edge.text_between(from, full).unwrap(), "0123456789");
    edge.feed(b"ab");
    let after = edge.cursor().unwrap();
    assert_eq!(edge.text_between(full, after).unwrap(), "ab");
    assert_eq!(edge.text_between(full, full).unwrap(), "");
    // Rows that scrolled into scrollback still read back.
    for line in 0..10 {
        screen.feed(format!("\r\nline {line}").as_bytes());
    }
    assert_eq!(screen.text_between(start, end).unwrap(), "uid=0(root)\ngid=0(root)");
}

#[test]
fn a_pin_keeps_its_place_in_the_text_through_reflow() {
    let mut screen = Screen::new(20, 5).unwrap();
    // A prompt and a command line long enough to wrap once the screen narrows, so every row below them moves.
    screen.feed(b"kali$ cat a-long-file.txt\r\n");
    let start = screen.pin(screen.cursor().unwrap()).unwrap();
    let noted = screen.cursor().unwrap();
    screen.feed(b"0123456789abcdefghijklmnopqrstuvwxyz\r\n");
    screen.resize(8, 5).unwrap();
    screen.feed(b"done\r\n");
    let end = screen.cursor().unwrap();
    // The noted row now holds the end of the wrapped command line; the pin moved with the output.
    assert_ne!(screen.text_between(noted, end).unwrap(), "0123456789abcdefghijklmnopqrstuvwxyz\ndone");
    let read = screen.text_from(&start, end).unwrap();
    assert_eq!(read, PinnedText { text: "0123456789abcdefghijklmnopqrstuvwxyz\ndone".into(), cut_short: false });
    // Widening joins the rows again; the pin still starts the output.
    screen.resize(80, 5).unwrap();
    let end = screen.cursor().unwrap();
    assert_eq!(screen.text_from(&start, end).unwrap().text, "0123456789abcdefghijklmnopqrstuvwxyz\ndone");
}

#[test]
fn a_pin_taken_with_a_wrap_pending_starts_after_the_last_column() {
    let mut screen = Screen::new(10, 5).unwrap();
    screen.feed(b"0123456789");
    let at = screen.cursor().unwrap();
    assert_eq!(at, Cursor { row: 0, col: 10 });
    let start = screen.pin(at).unwrap();
    screen.feed(b"abc\r\n");
    screen.resize(15, 5).unwrap();
    let end = screen.cursor().unwrap();
    assert_eq!(screen.text_from(&start, end).unwrap().text, "abc");
}

#[test]
fn a_pin_keeps_its_place_as_trimming_shifts_every_row_and_says_when_its_start_is_trimmed_away() {
    // A small scrollback, so a few thousand lines trim it.
    let mut screen = Screen::with_scrollback(40, 5, 512 * 1024).unwrap();
    let mut n = 0;
    // Print the next 1,000 lines.
    let mut lines = |screen: &mut Screen| {
        let chunk: String = (n..n + 1000).map(|k| format!("line {k}\r\n")).collect();
        screen.feed(chunk.as_bytes());
        n += 1000;
        n
    };
    // Fill scrollback past its cap, so every row printed from here on trims rows off the top.
    let mut rows = 0;
    loop {
        lines(&mut screen);
        let now = screen.scrollback_rows().unwrap();
        if now < rows {
            break;
        }
        rows = now;
    }
    screen.feed(b"$ cmd\r\n");
    let at = screen.cursor().unwrap();
    let start = screen.pin(at).unwrap();
    let first = lines(&mut screen) - 1000;
    // Print until a trim moves the rows: the noted row no longer holds the output's first line.
    let mut printed = 1000;
    while screen.cursor().unwrap().row >= at.row + printed {
        lines(&mut screen);
        printed += 1000;
    }
    let end = screen.cursor().unwrap();
    assert_ne!(screen.text_between(at, end).unwrap().lines().next(), Some(format!("line {first}").as_str()));
    let want: Vec<String> = (first..first + printed as usize).map(|k| format!("line {k}")).collect();
    assert_eq!(screen.text_from(&start, end).unwrap(), PinnedText { text: want.join("\n"), cut_short: false });

    // Print a full scrollback more: the start is trimmed away, and what's left is read and marked cut short.
    for _ in 0..rows / 1000 + 2 {
        lines(&mut screen);
    }
    let end = screen.cursor().unwrap();
    let read = screen.text_from(&start, end).unwrap();
    assert!(read.cut_short);
    assert_eq!(read.text, *screen.plain_text().unwrap());
    assert!(read.text.ends_with(&format!("line {}", n - 1)));
}

/// libghostty-vt's effect callbacks (`libghostty_vt::effect`): it acts on a clipboard write or read (OSC 52, OSC 1337
/// Copy, OSC 5522) or answers a query (DA, XTVERSION, ENQ, a size or colour-scheme report) only through one of these,
/// and writes the answer to the PTY only through `on_pty_write`.
const EFFECT_CALLBACKS: &[&str] = &[
    "on_bell", "on_clipboard_read", "on_clipboard_write", "on_color_scheme", "on_desktop_notification",
    "on_device_attributes", "on_enquiry", "on_program_status", "on_progress_report", "on_pty_write",
    "on_pwd_changed", "on_render_hold", "on_reset", "on_resize_window", "on_semantic_prompt", "on_size",
    "on_title_changed", "on_unknown_sequence", "on_xtversion",
];

fn rust_sources(dir: &std::path::Path, found: &mut Vec<(std::path::PathBuf, String)>) {
    for entry in std::fs::read_dir(dir).unwrap() {
        let path = entry.unwrap().path();
        if path.is_dir() {
            rust_sources(&path, found);
        } else if path.extension().is_some_and(|ext| ext == "rs") {
            let text = std::fs::read_to_string(&path).unwrap();
            found.push((path, text));
        }
    }
}

/// An OSC 52 write reaches no clipboard (SR-2, RAV-69, RAV-81). libghostty-vt only writes a clipboard through a
/// clipboard callback, and Raven registers none: of its effect callbacks, Raven's code registers OSC 133's alone. So
/// a change that adds a clipboard or query handler fails here, and has to come with the owner prompt the issue asks
/// for. Through the webview it is `output_filter`'s tests and the session tests that show OSC 52 never arrives.
#[test]
fn osc_52_reaches_no_clipboard_because_raven_registers_no_clipboard_or_query_handler() {
    let mut sources = Vec::new();
    rust_sources(&std::path::Path::new(env!("CARGO_MANIFEST_DIR")).join("src"), &mut sources);
    assert!(sources.iter().any(|(path, _)| path.ends_with("terminal/mod.rs")), "read the terminal's sources");
    let mut registered: Vec<&str> = EFFECT_CALLBACKS
        .iter()
        .copied()
        .filter(|name| sources.iter().any(|(_, text)| text.contains(&format!(".{name}("))))
        .collect();
    registered.sort_unstable();
    assert_eq!(registered, ["on_semantic_prompt"]);

    // And fed to the screen Raven builds, a write and a read do nothing it can see: no text, nothing to answer.
    let mut screen = Screen::new(80, 4).unwrap();
    screen.feed(b"before\x1b]52;c;cm0gLXJmIH4K\x07\x1b]52;c;?\x07\x1b]5522;type=write\x07after");
    let text = screen.plain_text().unwrap();
    assert_eq!(text.trim_end(), "beforeafter");
}

/// Each colour a redraw sets with OSC 4, as `rgb:rr/gg/bb` by palette index, in the order it sets them.
fn redraw_palette(redraw: &[u8]) -> Vec<(usize, String)> {
    let redraw = String::from_utf8_lossy(redraw);
    redraw
        .split("\x1b]4;")
        .skip(1)
        .map(|set| {
            let set = set.split(['\x07', '\x1b']).next().unwrap();
            let (index, colour) = set.split_once(';').unwrap();
            (index.parse().unwrap(), colour.to_owned())
        })
        .collect()
}

/// `#rrggbb` as OSC 4 writes it.
fn osc_colour(hex: &str) -> String {
    format!("rgb:{}/{}/{}", &hex[1..3], &hex[3..5], &hex[5..7])
}

/// The 256 colours the pane draws without a redraw: design spec §2.4's 16, then xterm.js's cube and greys.
fn theme_palette() -> Vec<(usize, String)> {
    let cube = [0x00u8, 0x5f, 0x87, 0xaf, 0xd7, 0xff];
    let mut colours: Vec<String> = raven_lib::terminal::palette::ANSI.iter().map(|(_, hex)| osc_colour(hex)).collect();
    for i in 0..216 {
        colours.push(format!("rgb:{:02x}/{:02x}/{:02x}", cube[i / 36], cube[i / 6 % 6], cube[i % 6]));
    }
    for i in 0..24u8 {
        let level = 8 + 10 * i;
        colours.push(format!("rgb:{level:02x}/{level:02x}/{level:02x}"));
    }
    colours.into_iter().enumerate().collect()
}

#[test]
fn libghostty_vts_own_default_palette_is_ghosttys_not_ravens_theme() {
    // The bug RAV-149 fixes: a terminal left with libghostty-vt's default redraws with Ghostty's colours. Made with
    // Raven's allocator all the same: with Raven's Ghostty patch, libghostty-vt's default one can't hold cell pages
    // (src/terminal/memory.rs).
    let alloc = raven_lib::terminal::memory::LockedAllocator::new();
    // SAFETY: the terminal and formatter are dropped before `alloc`, at the end of this test, in reverse order.
    let terminal = libghostty_vt::Terminal::new_in(unsafe { alloc.ghostty() }, 80, 24).unwrap();
    let mut formatter = libghostty_vt::fmt::Formatter::new(&terminal).unwrap();
    formatter
        .set_format(libghostty_vt::fmt::Format::Vt)
        .unwrap()
        .set_extras(libghostty_vt::fmt::Extras::ALL)
        .unwrap();
    let sets = redraw_palette(&formatter.format_alloc(None).unwrap());
    assert_eq!(sets[1], (1, "rgb:cc/66/66".to_owned()), "Ghostty's red");
    assert_eq!(sets[2], (2, "rgb:b5/bd/68".to_owned()), "Ghostty's green");
}

#[test]
fn a_redraw_sets_design_spec_2_4s_palette() {
    let mut screen = Screen::new(80, 24).unwrap();
    screen.feed(b"\x1b[31mred\x1b[0m\r\n");
    assert_eq!(redraw_palette(&screen.vt_snapshot().unwrap()), theme_palette());
}

#[test]
fn a_colour_a_program_sets_survives_a_redraw_even_one_equal_to_ghosttys() {
    let mut screen = Screen::new(80, 24).unwrap();
    // A colour of the program's own, and one that is Ghostty's default green.
    screen.feed(b"\x1b]4;1;rgb:12/34/56\x1b\\\x1b]4;2;rgb:b5/bd/68\x07\x1b]4;200;rgb:01/02/03\x07");
    let mut expected = theme_palette();
    expected[1].1 = "rgb:12/34/56".to_owned();
    expected[2].1 = "rgb:b5/bd/68".to_owned();
    expected[200].1 = "rgb:01/02/03".to_owned();
    assert_eq!(redraw_palette(&screen.vt_snapshot().unwrap()), expected);

    // Once the program resets one, the redraw sets the theme's colour again.
    screen.feed(b"\x1b]104;1\x07");
    expected[1] = theme_palette()[1].clone();
    assert_eq!(redraw_palette(&screen.vt_snapshot().unwrap()), expected);
}

#[test]
fn rusts_palette_is_terminal_options_ts_palette() {
    // The renderer's theme and libghostty-vt's default are one list kept in two languages: they must not drift.
    let path = concat!(env!("CARGO_MANIFEST_DIR"), "/../src/features/terminal/terminalOptions.ts");
    let source = std::fs::read_to_string(path).unwrap();
    let theme = &source[source.find("export const TERMINAL_THEME").unwrap()..];
    let theme = &theme[..theme.find("} as const").unwrap()];
    let ansi: Vec<(&str, &str)> = theme
        .lines()
        .filter_map(|line| {
            let (key, rest) = line.trim().split_once(": \"")?;
            Some((key, rest.split('"').next()?))
        })
        .filter(|(key, _)| raven_lib::terminal::palette::ANSI.iter().any(|(name, _)| name == key))
        .collect();
    let mut rust = raven_lib::terminal::palette::ANSI.to_vec();
    let mut ts = ansi.clone();
    rust.sort_unstable();
    ts.sort_unstable();
    assert_eq!(rust, ts, "src-tauri/src/terminal/palette.rs and terminalOptions.ts list different ANSI colours");
}

/// The scrollback cap (`SCROLLBACK_MAX_BYTES`, SR-5) keeps at least the 1,000 lines the spec once promised of long
/// tool output, `nmap -A` and linPEAS lines (linPEAS's in colour), up to the widest pane a 1440px window has: about
/// 176 columns with the Explorer hidden. Measured at 2 MiB: 2,777 lines at 80 columns, 1,585 at 120 and 1,251 at 176;
/// what a row costs depends on the width more than the text. `--nocapture` prints them.
#[test]
fn scrollback_cap_keeps_the_lines_the_spec_promises() {
    let line = |i: usize| match i % 2 {
        0 => format!("{:>5}/tcp open  http    Apache httpd 2.4.41 ((Ubuntu)) |_http-title: Site {i}\r\n", 1000 + i % 9000),
        _ => format!("\x1b[1;31m[+]\x1b[0m \x1b[1;33m/usr/bin/pkexec\x1b[0m (Unknown SUID binary) -rwsr-xr-x 1 root root {i}\r\n"),
    };
    let output: String = (0..4000).map(line).collect();
    for cols in [80u16, 120, 176] {
        let mut screen = Screen::new(cols, 40).unwrap();
        for chunk in output.as_bytes().chunks(64 * 1024) {
            screen.feed(chunk);
        }
        let kept = screen.scrollback_rows().unwrap();
        eprintln!("{cols} columns: {kept} lines kept");
        assert!(kept >= 1000, "{cols} columns: only {kept} lines");
        assert!(kept < 4000, "{cols} columns: nothing was trimmed, so this measured nothing");
    }
}
