//! The terminal spike's proof (RAV-69): bytes from a real PTY, read back from libghostty-vt as
//! plain text and OSC 133 marks. Runs with `cargo test --features terminal`.
#![cfg(feature = "terminal")]

use raven_lib::terminal::{Cursor, MarkKind, Screen, SemanticRow, login_shell, run_to_exit};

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
