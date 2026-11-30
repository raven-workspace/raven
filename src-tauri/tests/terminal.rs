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
    assert_eq!(read.text, screen.plain_text().unwrap());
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

/// How many OSC 4 sets a redraw holds, and the redraw as text.
fn palette_sets(screen: &Screen) -> (usize, String) {
    let redraw = String::from_utf8_lossy(&screen.vt_snapshot().unwrap()).into_owned();
    (redraw.matches("\x1b]4;").count(), redraw)
}

#[test]
fn a_redraw_leaves_the_palette_to_ravens_theme_and_restores_only_what_a_program_changed() {
    // libghostty-vt's default palette is Ghostty's, not Raven's theme (RAV-149): a redraw of a screen no program
    // recoloured resets the renderer's palette to its own theme and sets no colour.
    let mut screen = Screen::new(80, 24).unwrap();
    screen.feed(b"\x1b[31mred\x1b[0m\r\n");
    let (sets, redraw) = palette_sets(&screen);
    assert!(redraw.starts_with("\x1bc\x1b]104\x1b\\"), "redraw began {:?}", &redraw[..redraw.len().min(16)]);
    assert_eq!(sets, 0, "redraw was {redraw:?}");

    // A colour a program set survives the redraw, and only that one is sent.
    screen.feed(b"\x1b]4;1;rgb:12/34/56\x1b\\");
    let (sets, redraw) = palette_sets(&screen);
    assert_eq!(sets, 1, "redraw was {redraw:?}");
    assert!(redraw.contains("\x1b]4;1;rgb:12/34/56\x1b\\"), "redraw was {redraw:?}");

    // Once the program resets it, the redraw goes back to the theme.
    screen.feed(b"\x1b]104;1\x1b\\");
    assert_eq!(palette_sets(&screen).0, 0);
}
