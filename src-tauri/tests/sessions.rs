//! The session manager through real PTYs and real shells (RAV-71, docs/specs/terminal.md §5.1–§5.3). Each test
//! gives the shell its own `HOME` with a small `.zshrc` / `.bash_profile`, so nothing depends on the machine's
//! dotfiles and nothing touches them. Runs with `cargo test --features terminal`; zsh and bash must be installed.
#![cfg(feature = "terminal")]

use std::ffi::OsString;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex};
use std::time::{Duration, Instant};

use raven_lib::terminal::memory::MemoryUse;
use raven_lib::terminal::{SCROLLBACK_MAX_BYTES, Screen, Size};
use raven_lib::terminal::session::{
    CaptureSink, Faults, FinishedCommand, HistorySink, OnRead, OutputSink, PinnedHost, SessionEvents, SessionId, SessionInfo,
    SessionManager, ShellConfig, SpawnRequest,
};

/// A message the session sent, with when it was sent.
type Sent = (Instant, Vec<u8>);

#[derive(Clone, Default)]
struct Buffer(Arc<Mutex<Vec<Sent>>>);

impl Buffer {
    fn messages(&self) -> Vec<Vec<u8>> {
        self.0.lock().unwrap().iter().map(|(_, bytes)| bytes.clone()).collect()
    }

    fn sent_at(&self) -> Vec<Instant> {
        self.0.lock().unwrap().iter().map(|(at, _)| *at).collect()
    }
}

impl OutputSink for Buffer {
    fn send(&mut self, bytes: Vec<u8>) -> bool {
        self.0.lock().unwrap().push((Instant::now(), bytes));
        true
    }
}

#[derive(Default)]
struct History(Mutex<Vec<(String, String)>>);

impl History {
    fn of(&self, engagement_id: &str) -> Vec<String> {
        let lines = self.0.lock().unwrap();
        lines.iter().filter(|(e, _)| e == engagement_id).map(|(_, c)| c.clone()).collect()
    }
}

impl HistorySink for History {
    fn record(&self, engagement_id: &str, command: &str) {
        self.0.lock().unwrap().push((engagement_id.into(), command.into()));
    }
}

#[derive(Default)]
struct Finished(Mutex<Vec<FinishedCommand>>);

impl Finished {
    fn all(&self) -> Vec<FinishedCommand> {
        self.0.lock().unwrap().clone()
    }
}

impl CaptureSink for Finished {
    fn finished(&self, _info: &SessionInfo, command: &FinishedCommand) {
        self.0.lock().unwrap().push(command.clone());
    }
}

#[derive(Default)]
struct Exits(Mutex<Vec<(SessionId, Option<i32>)>>);

impl SessionEvents for Exits {
    fn exited(&self, info: &SessionInfo, exit_code: Option<i32>) {
        self.0.lock().unwrap().push((info.id.clone(), exit_code));
    }
}

struct Rig {
    _dir: tempfile::TempDir,
    home: PathBuf,
    folder: PathBuf,
    manager: SessionManager,
    history: Arc<History>,
    finished: Arc<Finished>,
    exits: Arc<Exits>,
}

fn shell_path(name: &str) -> PathBuf {
    for dir in ["/bin", "/usr/bin", "/usr/local/bin", "/opt/homebrew/bin"] {
        let path = Path::new(dir).join(name);
        if path.exists() {
            return path;
        }
    }
    panic!("{name} is not installed; the session tests need it");
}

/// A manager running `shell` with its own HOME holding `files`.
fn rig(shell: &str, files: &[(&str, &str)]) -> Rig {
    rig_keeping(shell, files, SCROLLBACK_MAX_BYTES)
}

/// A manager like `rig`'s whose sessions keep `scrollback_max_bytes` of scrollback.
fn rig_keeping(shell: &str, files: &[(&str, &str)], scrollback_max_bytes: usize) -> Rig {
    rig_with(shell, files, scrollback_max_bytes, Faults::default())
}

/// A manager like `rig_keeping`'s, with `faults` set off in its sessions.
fn rig_with(shell: &str, files: &[(&str, &str)], scrollback_max_bytes: usize, faults: Faults) -> Rig {
    let dir = tempfile::tempdir().unwrap();
    // macOS temp folders sit behind a symlink; the shell's $PWD shows the real path.
    let root = dir.path().canonicalize().unwrap();
    let home = root.join("home");
    let folder = root.join("Raven").join("forge");
    std::fs::create_dir_all(&home).unwrap();
    std::fs::create_dir_all(&folder).unwrap();
    for (name, body) in files {
        std::fs::write(home.join(name), body).unwrap();
    }
    let history = Arc::new(History::default());
    let finished = Arc::new(Finished::default());
    let exits = Arc::new(Exits::default());
    let config = ShellConfig {
        shell: shell_path(shell),
        integration_dir: root.join("integration"),
        env_overrides: vec![
            (OsString::from("HOME"), home.clone().into_os_string()),
            (OsString::from("ZDOTDIR"), home.clone().into_os_string()),
        ],
        scrollback_max_bytes,
        faults,
    };
    let manager = SessionManager::new(config, history.clone(), finished.clone(), exits.clone());
    Rig { _dir: dir, home, folder, manager, history, finished, exits }
}

impl Rig {
    fn spawn(&self, host: Option<PinnedHost>) -> (SessionInfo, Buffer) {
        self.spawn_in("e1", host)
    }

    fn spawn_in(&self, engagement_id: &str, host: Option<PinnedHost>) -> (SessionInfo, Buffer) {
        let out = Buffer::default();
        let request = SpawnRequest {
            engagement_id: engagement_id.into(),
            engagement_name: "Forge".into(),
            host,
            lhost: Some("192.0.2.200".into()),
            folder: self.folder.clone(),
            history: self.history.of("e1"),
            size: Size::new(100, 30).unwrap(),
        };
        let info = self.manager.spawn(request, Box::new(out.clone())).expect("spawn a session");
        (info, out)
    }

    fn text(&self, session: &SessionInfo) -> String {
        self.manager.plain_text(&session.id).unwrap().to_string()
    }

    /// Wait until the session's screen satisfies `ok`, and return its text.
    fn wait_for(&self, session: &SessionInfo, what: &str, ok: impl Fn(&str) -> bool) -> String {
        let start = Instant::now();
        loop {
            let text = self.text(session);
            if ok(&text) {
                return text;
            }
            assert!(start.elapsed() < Duration::from_secs(15), "timed out waiting for {what}; screen:\n{text}");
            std::thread::sleep(Duration::from_millis(50));
        }
    }

    /// Wait for the prompt to be the screen's last line, ready for input.
    fn wait_prompt(&self, session: &SessionInfo) {
        self.wait_for(session, "a prompt", |text| text.trim_end().ends_with("test$"));
    }

    fn run(&self, session: &SessionInfo, line: &str) {
        self.manager.write(&session.id, format!("{line}\r").as_bytes()).unwrap();
    }

    /// The input line of the last prompt on screen.
    fn input_line(&self, session: &SessionInfo) -> String {
        let text = self.text(session);
        let last = text.lines().last().unwrap_or_default().to_string();
        last.strip_prefix("test$").unwrap_or(&last).trim().to_string()
    }

    fn wait_input(&self, session: &SessionInfo, want: &str) {
        let start = Instant::now();
        while self.input_line(session) != want {
            assert!(
                start.elapsed() < Duration::from_secs(15),
                "timed out waiting for input {want:?}; screen:\n{}",
                self.text(session)
            );
            std::thread::sleep(Duration::from_millis(50));
        }
    }
}

fn forge() -> PinnedHost {
    PinnedHost { id: "h1".into(), name: "forge".into(), ip: Some("192.0.2.5".into()) }
}

/// A user's zsh setup like Kali's: a history file that zsh would normally read and append to. It also keeps only 3
/// lines of history, fewer than Raven preloads, and takes fd 3 for itself, as rc files sometimes do: neither may cost
/// the session its preloaded history. Emacs keys, as Kali's .zshrc sets (zsh picks vi keys when $EDITOR is vi).
const ZSHRC: &str = "HISTFILE=~/.zsh_history\nHISTSIZE=3\nSAVEHIST=2000\nsetopt inc_append_history share_history\nexec 3</dev/null\nbindkey -e\nPS1='test$ '\n";
const ZSH_HISTORY: &str = "echo from-user-history\n";
/// Debian and Ubuntu's /etc/zsh/zshrc runs compinit, which stops at a prompt on CI runners whose completion
/// folders it calls insecure. The user's own .zshenv can skip it; the tests do.
const ZSHENV: &str = "skip_global_compinit=1\n";

#[test]
fn zsh_sessions_run_independently_share_history_through_raven_and_never_write_the_history_file() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC), (".zsh_history", ZSH_HISTORY)]);

    let (one, _) = r.spawn(None);
    r.wait_prompt(&one);
    r.run(&one, "echo raven-$((40 + 2))");
    r.wait_for(&one, "the first command's output", |text| text.contains("\nraven-42\n"));
    // The command line arrives with the command's OSC 133 output mark.
    let start = Instant::now();
    while r.history.of("e1").is_empty() {
        assert!(start.elapsed() < Duration::from_secs(5), "no command line recorded");
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(r.history.of("e1"), ["echo raven-$((40 + 2))"]);

    // A second session in the engagement, pinned to forge: its own shell, its own environment.
    let (two, _) = r.spawn(Some(forge()));
    r.wait_prompt(&two);
    r.run(&two, "echo \"rhost=$RHOST lhost=$LHOST eng=$RAVEN_ENGAGEMENT pwd=$PWD\"");
    let folder = r.folder.display().to_string();
    r.wait_for(&two, "the environment", |text| {
        text.contains(&format!("\nrhost=192.0.2.5 lhost=192.0.2.200 eng=Forge pwd={folder}\n"))
    });
    assert!(!r.text(&one).contains("rhost="), "the first session saw the second's command");
    r.wait_prompt(&one);
    r.run(&one, "echo \"rhost=[$RHOST]\"");
    r.wait_for(&one, "an unpinned session's RHOST", |text| text.contains("\nrhost=[]\n"));

    // A third session finds the first one's command on ↑, then the user's own history before it.
    let (three, _) = r.spawn(None);
    r.wait_prompt(&three);
    let recorded = r.history.of("e1");
    assert_eq!(recorded.len(), 3, "{recorded:?}");
    r.manager.write(&three.id, b"\x1b[A").unwrap();
    r.wait_input(&three, "echo \"rhost=[$RHOST]\"");
    r.manager.write(&three.id, b"\x1b[A\x1b[A\x1b[A").unwrap();
    r.wait_input(&three, "echo from-user-history");
    // Ctrl+R finds the first session's command too, and Enter runs it. Ctrl+C first: ↑ left the history position
    // at the oldest entry, and a backward search starts from there.
    r.manager.write(&three.id, b"\x03").unwrap();
    r.wait_input(&three, "");
    r.manager.write(&three.id, b"\x1240 + 2").unwrap();
    std::thread::sleep(Duration::from_millis(200));
    r.manager.write(&three.id, b"\r").unwrap();
    r.wait_for(&three, "Ctrl+R's command to run", |text| text.contains("\nraven-42\n"));

    for session in [&one, &two, &three] {
        r.manager.close(&session.id).unwrap();
    }
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(std::fs::read_to_string(r.home.join(".zsh_history")).unwrap(), ZSH_HISTORY);
    let stray: Vec<_> = walk(&r.home.parent().unwrap().join("integration"))
        .into_iter()
        .filter(|path| path.file_name().is_some_and(|name| name.to_string_lossy().contains("history")))
        .collect();
    assert!(stray.is_empty(), "history files written: {stray:?}");
}

#[test]
fn a_reattached_renderer_is_redrawn_from_rust_and_gets_output_from_then_on() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)]);
    let (session, first) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "echo before-reload");
    r.wait_for(&session, "output", |text| text.contains("\nbefore-reload\n"));
    r.wait_prompt(&session);
    // A tool sets a colour of its own (RAV-149).
    r.run(&session, "printf '\\033]4;3;rgb:01/02/03\\007'; echo recoloured");
    r.wait_for(&session, "output", |text| text.contains("\nrecoloured\n"));
    r.wait_prompt(&session);

    // The webview reloads: it lists the engagement's sessions and attaches a new channel.
    assert_eq!(r.manager.list("e1"), [session.clone()]);
    assert!(r.manager.list("e2").is_empty());
    let second = Buffer::default();
    r.manager.attach(&session.id, Box::new(second.clone())).unwrap();
    let start = Instant::now();
    while second.messages().is_empty() {
        assert!(start.elapsed() < Duration::from_secs(5), "no redraw");
        std::thread::sleep(Duration::from_millis(20));
    }
    // The redraw, played into a fresh terminal, shows what the session already showed.
    let mut replay = Screen::new(100, 30).unwrap();
    replay.feed(&second.messages()[0]);
    assert!(replay.plain_text().unwrap().contains("\nbefore-reload\n"));
    // Its palette is design spec §2.4's, not Ghostty's, with the tool's colour kept.
    let redraw = String::from_utf8_lossy(&second.messages()[0]).into_owned();
    assert!(redraw.contains("\x1b]4;1;rgb:f2/68/5c\x1b\\"), "no §2.4 red in the redraw");
    assert!(redraw.contains("\x1b]4;3;rgb:01/02/03\x1b\\"), "the tool's colour was lost");
    assert!(!redraw.contains("rgb:cc/66/66"), "Ghostty's red in the redraw");

    let before = first.messages().len();
    r.run(&session, "echo after-reload");
    r.wait_for(&session, "output", |text| text.contains("\nafter-reload\n"));
    std::thread::sleep(Duration::from_millis(100));
    let after: Vec<u8> = second.messages().concat();
    assert!(String::from_utf8_lossy(&after).contains("after-reload"));
    assert_eq!(first.messages().len(), before, "the old renderer still got output");
    r.manager.close(&session.id).unwrap();
}

/// A proof screenshot drawn off screen (RAV-308) reads the same redraw an attaching pane gets, with the screen's size,
/// and leaves the attached renderer its output.
#[test]
fn a_snapshot_is_the_redraw_and_leaves_the_renderer_attached() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)]);
    let (session, pane) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "echo snapshot-check");
    r.wait_for(&session, "output", |text| text.contains("\nsnapshot-check\n"));
    r.wait_prompt(&session);

    let snapshot = r.manager.snapshot(&session.id).unwrap().expect("a screen to draw");
    assert_eq!((snapshot.cols, snapshot.rows), (100, 30));
    let mut replay = Screen::new(100, 30).unwrap();
    replay.feed(&snapshot.vt);
    assert!(replay.plain_text().unwrap().contains("\nsnapshot-check\n"));

    let before = pane.messages().len();
    r.run(&session, "echo still-attached");
    r.wait_for(&session, "output", |text| text.contains("\nstill-attached\n"));
    let start = Instant::now();
    while !String::from_utf8_lossy(&pane.messages()[before..].concat()).contains("still-attached") {
        assert!(start.elapsed() < Duration::from_secs(5), "the attached renderer lost its output");
        std::thread::sleep(Duration::from_millis(20));
    }
    r.manager.close(&session.id).unwrap();
    assert!(r.manager.snapshot(&session.id).is_err());
}

#[test]
fn a_shell_that_exits_ends_its_session_and_says_so() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)]);
    let (session, _) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "exit 3");
    let start = Instant::now();
    while r.exits.0.lock().unwrap().is_empty() {
        assert!(start.elapsed() < Duration::from_secs(10), "no exit reported");
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(*r.exits.0.lock().unwrap(), [(session.id.clone(), Some(3))]);
    assert!(r.manager.list("e1").is_empty());
    assert!(r.manager.write(&session.id, b"id\r").is_err());
}

#[test]
fn resize_reaches_the_shell() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)]);
    let (session, _) = r.spawn(None);
    r.wait_prompt(&session);
    r.manager.resize(&session.id, Size::new(132, 40).unwrap()).unwrap();
    r.run(&session, "echo size=$COLUMNS:$LINES");
    r.wait_for(&session, "the new size", |text| text.contains("\nsize=132:40\n"));
    r.manager.close(&session.id).unwrap();
}

/// The runtime emulator check (RAV-72) reads the session's active screen: one row per screen row, the prompt last.
#[test]
fn active_rows_are_the_sessions_screen_one_row_each() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)]);
    let (session, _) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "echo rows-check");
    r.wait_for(&session, "the echo", |text| text.contains("\nrows-check\n"));
    r.wait_prompt(&session);
    let rows = r.manager.active_rows(&session.id).unwrap();
    assert_eq!(rows.len(), 30);
    let used: Vec<&str> = rows.iter().map(String::as_str).filter(|row| !row.is_empty()).collect();
    assert_eq!(used[used.len() - 2..], ["rows-check", "test$"], "rows were {rows:?}");
    r.manager.close(&session.id).unwrap();
    assert!(r.manager.active_rows(&session.id).is_err());
}

/// Output is held a batch interval from its first byte, then sent as one message (docs/specs/terminal.md: batched every
/// 5–16 ms). Checked by when the messages were sent, not by how many there are: a loaded machine only spaces them
/// further apart, and makes more of them while the session thread works through 2000 reads, where one message per
/// read sends many within a batch interval of each other (RAV-194).
#[test]
fn output_arrives_in_batches_not_one_message_per_read() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)]);
    let (session, out) = r.spawn(None);
    r.wait_prompt(&session);
    let before = out.messages().len();
    r.run(&session, "for i in {1..2000}; do echo line-$i; done");
    // Waits on the messages, not on the screen: a screen read queues behind every read the session thread has yet to
    // get to, and on a loaded machine that can be all 2000. Slow is fine; output that stops coming fails.
    const END: &[u8] = b"line-2000\r\n";
    let mut seen = before;
    let mut progress = Instant::now();
    let last = loop {
        let messages = out.messages();
        let mut stream = Vec::new();
        let end = messages[before..].iter().position(|m| {
            // Across the messages: the line may be split between two.
            stream.extend_from_slice(m);
            let tail = &stream[stream.len().saturating_sub(m.len() + END.len())..];
            tail.windows(END.len()).any(|w| w == END)
        });
        if let Some(at) = end {
            break before + at;
        }
        if messages.len() > seen {
            seen = messages.len();
            progress = Instant::now();
        }
        assert!(
            progress.elapsed() < Duration::from_secs(15),
            "output stopped before the loop's end; screen:\n{}",
            r.text(&session)
        );
        std::thread::sleep(Duration::from_millis(50));
    };
    r.wait_for(&session, "the loop's end", |text| text.contains("\nline-2000\n"));
    let messages = &out.messages()[before..=last];
    let bytes: usize = messages.iter().map(Vec::len).sum();
    assert!(bytes > 2000 * 8, "only {bytes} bytes arrived");
    // 2000 lines are hundreds of reads, most well within a batch interval of the last; batched, no two messages are.
    // Held to the spec's shortest interval, not to `BATCH_INTERVAL`, so a change to that can't hide a regression.
    const SPEC_SHORTEST: Duration = Duration::from_millis(5);
    let sent_at = &out.sent_at()[before..=last];
    let gaps: Vec<Duration> = sent_at.windows(2).map(|pair| pair[1] - pair[0]).collect();
    let short = gaps.iter().filter(|gap| **gap < SPEC_SHORTEST).count();
    assert!(
        short == 0,
        "{short} of {} messages for {bytes} bytes came within {SPEC_SHORTEST:?} of the one before; shortest {:?}",
        messages.len(),
        gaps.iter().min()
    );
    r.manager.close(&session.id).unwrap();
}

const BASH_PROFILE: &str = "HISTFILE=~/.bash_history\nHISTSIZE=1000\nshopt -s histappend\nPS1='test$ '\n";
const BASH_HISTORY: &str = "echo from-user-history\n";

#[test]
fn bash_sessions_record_and_preload_history_without_writing_the_history_file() {
    let r = rig("bash", &[(".bash_profile", BASH_PROFILE), (".bash_history", BASH_HISTORY)]);
    let (one, _) = r.spawn(Some(forge()));
    r.wait_prompt(&one);
    r.run(&one, "echo bash-$RHOST");
    r.wait_for(&one, "output", |text| text.contains("\nbash-192.0.2.5\n"));
    let start = Instant::now();
    while r.history.of("e1").is_empty() {
        assert!(start.elapsed() < Duration::from_secs(5), "no command line recorded");
        std::thread::sleep(Duration::from_millis(20));
    }
    r.wait_prompt(&one);
    r.run(&one, "echo second");
    r.wait_for(&one, "output", |text| text.contains("\nsecond\n"));
    let start = Instant::now();
    while r.history.of("e1").len() < 2 {
        assert!(start.elapsed() < Duration::from_secs(5), "second command line not recorded");
        std::thread::sleep(Duration::from_millis(20));
    }
    assert_eq!(r.history.of("e1"), ["echo bash-$RHOST", "echo second"]);

    // Every preloaded line is its own entry: none dropped, newest first on ↑, the user's own after them.
    let (two, _) = r.spawn(None);
    r.wait_prompt(&two);
    r.manager.write(&two.id, b"\x1b[A").unwrap();
    r.wait_input(&two, "echo second");
    r.manager.write(&two.id, b"\x1b[A").unwrap();
    r.wait_input(&two, "echo bash-$RHOST");
    r.manager.write(&two.id, b"\x1b[A").unwrap();
    r.wait_input(&two, "echo from-user-history");

    r.manager.close(&one.id).unwrap();
    r.manager.close(&two.id).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(std::fs::read_to_string(r.home.join(".bash_history")).unwrap(), BASH_HISTORY);
}

/// A Linux user's bash: everything in ~/.bashrc and no profile file. It skips repeats and space-prefixed commands
/// (Kali's and Ubuntu's HISTCONTROL), appends to its history file after every command, keeps only 2 lines of
/// history, and takes fd 3 for itself.
const BASHRC: &str = "HISTFILE=~/.bash_history\nHISTSIZE=2\nHISTCONTROL=ignoreboth\nPROMPT_COMMAND='history -a'\n\
                      exec 3</dev/null\nalias raven_alias='echo from-the-alias'\nPS1='test$ '\n";

#[test]
fn bash_reads_bashrc_records_repeats_and_never_writes_history_even_with_history_a() {
    let r = rig("bash", &[(".bashrc", BASHRC), (".bash_history", BASH_HISTORY)]);
    let before: Vec<PathBuf> = walk(&r.home);

    let (one, _) = r.spawn(None);
    r.wait_prompt(&one);
    r.run(&one, "raven_alias");
    r.wait_for(&one, "the alias from ~/.bashrc", |text| text.contains("\nfrom-the-alias\n"));
    for _ in 0..2 {
        r.wait_prompt(&one);
        r.run(&one, "echo again");
    }
    r.wait_for(&one, "the repeat", |text| text.matches("\nagain\n").count() == 2);
    r.wait_prompt(&one);
    r.run(&one, " echo kept-out");
    r.wait_for(&one, "the space-prefixed command", |text| text.contains("\nkept-out\n"));
    r.wait_prompt(&one);
    let start = Instant::now();
    while r.history.of("e1").len() < 3 {
        assert!(start.elapsed() < Duration::from_secs(5), "recorded {:?}", r.history.of("e1"));
        std::thread::sleep(Duration::from_millis(20));
    }
    std::thread::sleep(Duration::from_millis(200));
    // The repeat ignoredups merged is still a command typed; a space-prefixed command is not recorded.
    assert_eq!(r.history.of("e1"), ["raven_alias", "echo again", "echo again"]);

    // A new session finds both the engagement's commands and the user's own with Ctrl+R, though the user keeps only
    // 2 lines of history and Raven preloads 3.
    let (two, _) = r.spawn(None);
    r.wait_prompt(&two);
    r.manager.write(&two.id, b"\x12raven_al").unwrap();
    std::thread::sleep(Duration::from_millis(200));
    r.manager.write(&two.id, b"\r").unwrap();
    r.wait_for(&two, "Ctrl+R's engagement command to run", |text| text.contains("\nfrom-the-alias\n"));
    r.wait_prompt(&two);
    r.manager.write(&two.id, b"\x12from-user").unwrap();
    std::thread::sleep(Duration::from_millis(200));
    r.manager.write(&two.id, b"\r").unwrap();
    r.wait_for(&two, "Ctrl+R's user command to run", |text| text.contains("\nfrom-user-history\n"));

    r.manager.close(&one.id).unwrap();
    r.manager.close(&two.id).unwrap();
    std::thread::sleep(Duration::from_millis(300));
    assert_eq!(std::fs::read_to_string(r.home.join(".bash_history")).unwrap(), BASH_HISTORY);
    assert_eq!(walk(&r.home), before, "files written in HOME");
}

/// A command line that starts with a space never reaches the vault, and every other one does, in both shells and
/// whatever the user's own history settings are (terminal spec §5.3, RAV-110). A space-prefixed repeat of the line
/// before it is left out too. ↑ still follows the user's setting: `after_up` is what it brings back.
fn space_prefixed_lines_stay_out_of_the_vault(r: &Rig, after_up: &str) {
    let (session, _) = r.spawn(None);
    for (line, output, times) in [
        ("echo repeat", "\nrepeat\n", 1),
        (" echo repeat", "\nrepeat\n", 2),
        ("echo visible", "\nvisible\n", 1),
        ("  echo secret", "\nsecret\n", 1),
    ] {
        r.wait_prompt(&session);
        r.run(&session, line);
        r.wait_for(&session, line, |text| text.matches(output).count() == times);
    }
    r.wait_prompt(&session);
    let start = Instant::now();
    while r.history.of("e1").len() < 2 {
        assert!(start.elapsed() < Duration::from_secs(5), "recorded {:?}", r.history.of("e1"));
        std::thread::sleep(Duration::from_millis(20));
    }
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(r.history.of("e1"), ["echo repeat", "echo visible"]);

    r.manager.write(&session.id, b"\x1b[A").unwrap();
    r.wait_input(&session, after_up);
    r.manager.close(&session.id).unwrap();
}

#[test]
fn zsh_keeps_space_prefixed_lines_out_of_the_vault() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)]);
    space_prefixed_lines_stay_out_of_the_vault(&r, "echo secret");
}

#[test]
fn zsh_keeps_space_prefixed_lines_out_of_the_vault_with_hist_ignore_space() {
    let zshrc = format!("{ZSHRC}setopt hist_ignore_space\n");
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", &zshrc)]);
    // zsh drops the line from history only once the next one is typed, so ↑ still finds it here.
    space_prefixed_lines_stay_out_of_the_vault(&r, "echo secret");
}

/// A transient prompt (Powerlevel10k's, or any `zle-line-finish` that resets the prompt) redraws the line on Enter
/// behind a different prompt with no Raven marks, so the typed text no longer starts where the `133;B` was. zsh says
/// itself whether the line was typed with a leading space, so the redraw changes nothing.
#[test]
fn zsh_keeps_space_prefixed_lines_out_of_the_vault_behind_a_transient_prompt() {
    for transient in ["a much longer transient prompt test$ ", "t$ "] {
        let zshrc = format!(
            "{ZSHRC}precmd() {{ PS1='test$ ' }}\n\
             zle-line-finish() {{ PS1='{transient}'; zle .reset-prompt }}\nzle -N zle-line-finish\n"
        );
        let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", &zshrc)]);
        space_prefixed_lines_stay_out_of_the_vault(&r, "echo secret");
    }
}

#[test]
fn bash_keeps_space_prefixed_lines_out_of_the_vault_whatever_histcontrol_is() {
    for (histcontrol, after_up) in [
        ("", "echo secret"),
        ("HISTCONTROL=ignoredups\n", "echo secret"),
        ("HISTCONTROL=ignorespace\n", "echo visible"),
        ("HISTCONTROL=ignoreboth\n", "echo visible"),
        ("HISTCONTROL=erasedups:ignorespace\n", "echo visible"),
        ("export HISTCONTROL=ignoreboth\n", "echo visible"),
        ("HISTIGNORE='[ ]*'\n", "echo visible"),
        ("HISTCONTROL=ignoredups\nHISTIGNORE='&:[ ]*'\n", "echo visible"),
    ] {
        let profile = format!("{BASH_PROFILE}{histcontrol}");
        let r = rig("bash", &[(".bash_profile", &profile)]);
        space_prefixed_lines_stay_out_of_the_vault(&r, after_up);
    }
}

/// Runs each line in a bash session set up by `settings`, after `.bash_history` holding `user_history`, waiting for
/// the output that follows it, and checks what the vault got and what ↑ brings back, newest first: bash's own
/// history, exactly as plain bash keeps it.
fn bash_history_as_plain_bash_keeps_it(
    settings: &str,
    user_history: &str,
    lines: &[(&str, &str)],
    stored: &[&str],
    up: &[&str],
) {
    let profile = format!("{BASH_PROFILE}{settings}");
    let r = rig("bash", &[(".bash_profile", &profile), (".bash_history", user_history)]);
    let (session, _) = r.spawn(None);
    for (line, output) in lines {
        r.wait_prompt(&session);
        r.run(&session, line);
        r.wait_for(&session, line, |text| text.contains(&format!("\n{output}\n")));
    }
    r.wait_prompt(&session);
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(r.history.of("e1"), stored, "{settings}");
    for want in up {
        r.manager.write(&session.id, b"\x1b[A").unwrap();
        r.wait_input(&session, want);
    }
    r.manager.close(&session.id).unwrap();
}

/// Raven leaves bash's HISTCONTROL and HISTIGNORE to bash: a line HISTIGNORE matches stays out of ↑ and the vault
/// (RAV-197 asks whether the vault should take it), an `&` anywhere in a pattern is the previous line, `nocasematch`
/// doesn't apply, and an ignored line erases nothing under `erasedups`.
#[test]
fn bash_applies_the_users_histignore_itself() {
    bash_history_as_plain_bash_keeps_it(
        "HISTIGNORE='*PASS*'\n",
        BASH_HISTORY,
        &[("echo before", "before"), ("echo PASS=hunter2", "PASS=hunter2")],
        &["echo before"],
        &["echo before", "echo from-user-history"],
    );
    bash_history_as_plain_bash_keeps_it(
        "HISTIGNORE='echo x&'\n",
        BASH_HISTORY,
        &[("echo x", "x"), ("echo xecho x", "xecho x")],
        &["echo x"],
        &["echo x", "echo from-user-history"],
    );
    bash_history_as_plain_bash_keeps_it(
        "HISTIGNORE='ECHO UPPER'\nshopt -s nocasematch\n",
        BASH_HISTORY,
        &[("echo upper", "upper")],
        &["echo upper"],
        &["echo upper", "echo from-user-history"],
    );
    bash_history_as_plain_bash_keeps_it(
        "HISTCONTROL=erasedups\nHISTIGNORE='echo ignored'\n",
        "echo ignored\necho old\n",
        &[("echo a", "a"), ("echo ignored", "ignored")],
        &["echo a"],
        &["echo a", "echo old", "echo ignored"],
    );
}

/// What the session runs sees the user's own HISTCONTROL and HISTIGNORE, never the ones Raven reads lines with.
#[test]
fn bash_commands_see_the_users_own_histcontrol() {
    let profile = format!("{BASH_PROFILE}export HISTCONTROL=ignoreboth\nexport HISTIGNORE='&:ls'\n");
    let r = rig("bash", &[(".bash_profile", &profile)]);
    let (session, _) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "echo shell=$HISTCONTROL; printenv HISTCONTROL | sed 's/^/child=/'");
    r.wait_for(&session, "HISTCONTROL", |text| text.contains("\nshell=ignoreboth\nchild=ignoreboth\n"));
    r.wait_prompt(&session);
    r.run(&session, "printenv HISTIGNORE | sed 's/^/ignore=/'");
    r.wait_for(&session, "HISTIGNORE", |text| text.contains("\nignore=&:ls\n"));
    r.wait_prompt(&session);
    r.run(&session, "HISTCONTROL=ignoredups");
    r.wait_prompt(&session);
    r.run(&session, "echo now=$HISTCONTROL");
    r.wait_for(&session, "the changed HISTCONTROL", |text| text.contains("\nnow=ignoredups\n"));
    r.manager.close(&session.id).unwrap();
}

fn walk(dir: &Path) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Ok(entries) = std::fs::read_dir(dir) {
        for entry in entries.flatten() {
            let path = entry.path();
            if path.is_dir() {
                out.extend(walk(&path));
            } else {
                out.push(path);
            }
        }
    }
    out
}

/// What a hostile file or a caught shell can print: command marks with no secret, a guessed one, the `cmdline=`
/// form, and one left open so it would run into the shell's next mark.
const FORGED_MARKS: &[u8] = b"line one\n\
    \x1b]133;C;cmdline_url=forged%20unsigned\x07\
    \x1b]133;C;cmdline_url=forged%20guessed;raven_secret=0123456789abcdef0123456789abcdef\x07\
    \x1b]133;C;cmdline=forged plain\x07\
    \x1b]133;D;0\x07\
    line two\n\
    \x1b]133;C;cmdline_url=forged%20open;";

/// A target's output can't plant a command line in the vault's history; the integration's own marks still reach it,
/// and the secret that tells them apart is in no process's environment.
fn forged_marks_never_reach_history(r: &Rig) {
    std::fs::write(r.folder.join("hostile.txt"), FORGED_MARKS).unwrap();
    let (session, out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "cat hostile.txt");
    r.wait_for(&session, "the hostile file", |text| text.contains("\nline two\n"));
    r.wait_prompt(&session);
    r.run(&session, "printenv RAVEN_SESSION_SECRET; echo secret-exit-$?");
    r.wait_for(&session, "the environment check", |text| text.contains("\nsecret-exit-1\n"));
    r.wait_prompt(&session);
    let start = Instant::now();
    while r.history.of("e1").len() < 2 {
        assert!(start.elapsed() < Duration::from_secs(5), "recorded {:?}", r.history.of("e1"));
        std::thread::sleep(Duration::from_millis(20));
    }
    std::thread::sleep(Duration::from_millis(200));
    assert_eq!(r.history.of("e1"), ["cat hostile.txt", "printenv RAVEN_SESSION_SECRET; echo secret-exit-$?"]);

    // The forged marks still went through unchanged, to libghostty-vt and the webview alike. The PTY turns the
    // file's `\n` into `\r\n` on the way out.
    let printed: Vec<u8> =
        FORGED_MARKS.iter().flat_map(|&b| if b == b'\n' { vec![b'\r', b'\n'] } else { vec![b] }).collect();
    let sent = out.messages().concat();
    assert!(sent.windows(printed.len()).any(|w| w == printed), "the forged marks were changed on the way through");
    r.manager.close(&session.id).unwrap();
}

#[test]
fn zsh_history_takes_only_the_integrations_own_command_marks() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)]);
    forged_marks_never_reach_history(&r);
}

#[test]
fn bash_history_takes_only_the_integrations_own_command_marks() {
    let r = rig("bash", &[(".bash_profile", BASH_PROFILE)]);
    forged_marks_never_reach_history(&r);
}

/// What a hostile file can print to end a command early, mislabel it a success or start a fake prompt: prompt, input
/// and finished marks with no secret and with a guessed one.
const FORGED_BOUNDARIES: &[u8] = b"before\n\
    \x1b]133;D;0\x07\
    \x1b]133;D;0;raven_secret=0123456789abcdef0123456789abcdef\x07\
    \x1b]133;A\x07fake$ \x1b]133;B\x07\
    \x1b]133;A;raven_secret=0123456789abcdef0123456789abcdef\x07forged$ \
    \x1b]133;B;raven_secret=0123456789abcdef0123456789abcdef\x07\
    after\n";

/// Forged `133;A`, `133;B` and `133;D;0` marks neither end a command nor change its exit code; the
/// integration's own signed marks still do. A user file that exports PS1 doesn't put the secret, which the prompt
/// marks now carry, into what the session runs.
fn forged_boundaries_never_split_or_relabel_a_command(r: &Rig) {
    std::fs::write(r.folder.join("hostile.txt"), FORGED_BOUNDARIES).unwrap();
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "cat hostile.txt; false");
    r.wait_for(&session, "the hostile file", |text| text.contains(" after\n"));
    r.wait_prompt(&session);
    r.run(&session, "echo ok");
    r.wait_prompt(&session);
    r.run(&session, "env | grep -c raven_secret");
    r.wait_prompt(&session);
    let start = Instant::now();
    while r.finished.all().len() < 3 {
        assert!(start.elapsed() < Duration::from_secs(5), "filed {:#?}", r.finished.all());
        std::thread::sleep(Duration::from_millis(20));
    }
    std::thread::sleep(Duration::from_millis(200));
    let finished = r.finished.all();
    let summary: Vec<(&str, &str, &str, Option<i32>)> =
        finished.iter().map(|b| (b.prompt.as_str(), b.command.as_str(), b.output.as_str(), b.exit_code)).collect();
    assert_eq!(
        summary,
        [
            // libghostty-vt sees the forged marks too: a `133;A` starts a fresh line on screen, as in any terminal.
            ("test$", "cat hostile.txt; false", "before\nfake$\nforged$ after", Some(1)),
            ("test$", "echo ok", "ok", Some(0)),
            ("test$", "env | grep -c raven_secret", "0", Some(1)),
        ]
    );
    r.manager.close(&session.id).unwrap();
}

#[test]
fn zsh_capture_takes_only_the_integrations_own_prompt_input_and_finished_marks() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    forged_boundaries_never_split_or_relabel_a_command(&r);
}

#[test]
fn bash_capture_takes_only_the_integrations_own_prompt_input_and_finished_marks() {
    let r = rig("bash", &[(".bash_profile", "export PS1='test$ '\n")]);
    forged_boundaries_never_split_or_relabel_a_command(&r);
}

/// A right-hand prompt starts with a signed `133;P;k=r`, which zsh draws after the line's `133;B`, so the pane can
/// tell the prompt from what's typed (RAV-353). A user file that exports RPROMPT doesn't put the secret, which the mark
/// now carries, into what the session runs, and a finished command's prompt doesn't take the right prompt in. Users
/// set it as RPROMPT or RPS1, which zsh keeps as one prompt.
#[test]
fn zsh_right_prompt_starts_with_a_signed_mark_after_the_line() {
    for name in ["RPROMPT", "RPS1"] {
        right_prompt_starts_with_a_signed_mark_after_the_line(&format!("bindkey -e\nPS1='test$ '\nexport {name}='%(?..%? X)'\n"));
    }
}

fn right_prompt_starts_with_a_signed_mark_after_the_line(zshrc: &str) {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", zshrc)]);
    let (session, _spawned) = r.spawn(None);
    r.wait_prompt(&session);
    let pane = Buffer::default();
    let attached = r.manager.attach(&session.id, Box::new(pane.clone())).unwrap();
    r.run(&session, "false");
    r.wait_for(&session, "the exit code on the right", |text| text.trim_end().ends_with("1 X"));
    r.run(&session, "env | grep -c raven_secret");
    let start = Instant::now();
    while r.finished.all().len() < 2 {
        assert!(start.elapsed() < Duration::from_secs(5), "filed {:#?}", r.finished.all());
        std::thread::sleep(Duration::from_millis(20));
    }
    std::thread::sleep(Duration::from_millis(200));
    let live = String::from_utf8_lossy(&pane.messages()[1..].concat()).into_owned();
    let input = format!("\x1b]133;B;raven_secret={}\x07", attached.mark_secret);
    let right = format!("\x1b]133;P;k=r;raven_secret={}\x071 X", attached.mark_secret);
    let at = live.find(&right).unwrap_or_else(|| panic!("a signed right prompt with {zshrc:?}: {live:?}"));
    assert!(live[..at].contains(&input), "the right prompt comes after the line's 133;B: {live:?}");
    let finished = r.finished.all();
    let summary: Vec<(&str, &str, &str, Option<i32>)> =
        finished.iter().map(|b| (b.prompt.as_str(), b.command.as_str(), b.output.as_str(), b.exit_code)).collect();
    assert_eq!(summary, [("test$", "false", "", Some(1)), ("test$", "env | grep -c raven_secret", "0", Some(1))]);
    r.manager.close(&session.id).unwrap();
}

/// A finished command says where its signed `133;C` and `133;D` end in the output the attached renderer got after
/// its redraw, so the pane can mark its rows from Rust's word alone (RAV-130). Forged marks in its output, and the
/// spawn's own sink, which no renderer reads, name nothing.
fn finished_commands_say_where_their_signed_marks_are_in_the_attached_output(r: &Rig) {
    std::fs::write(r.folder.join("hostile.txt"), FORGED_BOUNDARIES).unwrap();
    let (session, _spawned) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "echo before-attach");
    let before = filed(r, 1);
    assert_eq!(before[0].shown, None, "the spawn's sink has no renderer");

    let pane = Buffer::default();
    let attached = r.manager.attach(&session.id, Box::new(pane.clone())).unwrap();
    assert_eq!(attached.info, session);
    r.run(&session, "cat hostile.txt");
    let finished = filed(r, 2);
    std::thread::sleep(Duration::from_millis(200));
    let shown = finished[1].shown.expect("an attached renderer");
    assert_eq!(shown.attach, attached.attach);
    // Everything after the redraw, in the order the pane got it.
    let live: Vec<u8> = pane.messages()[1..].concat();
    assert!(
        String::from_utf8_lossy(&live).contains(&format!("raven_secret={}\x07", attached.mark_secret)),
        "the secret attach returns is the one the marks carry"
    );
    let start = shown.output_start.expect("its 133;C was sent to the pane") as usize;
    let end = shown.output_end as usize;
    let before_start = String::from_utf8_lossy(&live[..start]);
    let output_and_end = String::from_utf8_lossy(&live[start..end]);
    assert!(before_start.ends_with('\x07') && before_start.contains("133;C;cmdline_url=cat%20hostile.txt"), "{before_start:?}");
    assert!(output_and_end.contains("forged$"), "the forged marks are inside its output: {output_and_end:?}");
    let d = output_and_end.rfind("\x1b]133;D;").expect("a 133;D");
    assert!(!output_and_end[d..].contains("0123456789abcdef"), "the end named is the signed one: {output_and_end:?}");
    assert!(output_and_end.ends_with('\x07'));
    r.manager.close(&session.id).unwrap();
}

#[test]
fn zsh_finished_commands_say_where_their_signed_marks_are_in_the_attached_output() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    finished_commands_say_where_their_signed_marks_are_in_the_attached_output(&r);
}

#[test]
fn bash_finished_commands_say_where_their_signed_marks_are_in_the_attached_output() {
    let r = rig("bash", &[(".bash_profile", "export PS1='test$ '\n")]);
    finished_commands_say_where_their_signed_marks_are_in_the_attached_output(&r);
}

/// Wait until `n` commands are filed, and return them.
fn filed(r: &Rig, n: usize) -> Vec<FinishedCommand> {
    let start = Instant::now();
    while r.finished.all().len() < n {
        assert!(start.elapsed() < Duration::from_secs(30), "filed {:#?}", r.finished.all());
        std::thread::sleep(Duration::from_millis(20));
    }
    r.finished.all()
}

/// A resize while a command runs reflows its soft-wrapped output and the wrapped command line above it. The filed
/// output is still exactly what the command printed (RAV-127).
fn a_resize_while_a_command_runs_leaves_its_output_whole(r: &Rig) {
    let wide = "x".repeat(150);
    std::fs::write(r.folder.join("wide.txt"), format!("{wide}\n")).unwrap();
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    // The command waits for `go` so the resize lands while it runs; its line is long enough to wrap at 40 columns.
    r.run(&session, "cat wide.txt; until [ -e go ]; do sleep 0.05; done; echo done-after-the-resize");
    r.wait_for(&session, "the wide line", |text| text.contains(&wide));
    r.manager.resize(&session.id, Size::new(40, 30).unwrap()).unwrap();
    std::fs::write(r.folder.join("go"), "").unwrap();
    r.wait_for(&session, "the command's end", |text| text.contains("\ndone-after-the-resize\n"));
    let finished = filed(r, 1);
    assert_eq!(finished[0].output, format!("{wide}\ndone-after-the-resize"));
    assert!(!finished[0].output_cut_short);
    r.manager.close(&session.id).unwrap();
}

#[test]
fn zsh_a_resize_while_a_command_runs_leaves_its_output_whole() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    a_resize_while_a_command_runs_leaves_its_output_whole(&r);
}

#[test]
fn bash_a_resize_while_a_command_runs_leaves_its_output_whole() {
    let r = rig("bash", &[(".bash_profile", "export PS1='test$ '\n")]);
    a_resize_while_a_command_runs_leaves_its_output_whole(&r);
}

/// The prompt a caught shell shows unless a test gives it another: Debian's, naming the target.
const FORGE_PROMPT: &str = "www-data@forge:/var/www$";

/// A caught shell, as `nc -lvnp` gives one: a bash with no Raven integration, so no marks, showing `prompt`, and no
/// job control, which a shell without a terminal of its own doesn't have. `sudo` is a stand-in that prints what
/// `sudo -l` would.
fn caught_shell(prompt: &str) -> String {
    format!("env -i BASH_SILENCE_DEPRECATION_WARNING=1 PATH=\"$PWD/bin:/usr/bin:/bin\" PS1='{prompt} ' bash --norc --noprofile +m -i")
}
const PROOF: &str = "0123456789abcdef0123456789abcdef";

fn caught_shell_folder(r: &Rig) {
    let bin = r.folder.join("bin");
    std::fs::create_dir_all(&bin).unwrap();
    let sudo = bin.join("sudo");
    std::fs::write(&sudo, "#!/bin/sh\necho 'User www-data may run the following commands on forge:'\necho '    (root) NOPASSWD: /usr/bin/find'\n").unwrap();
    std::fs::set_permissions(&sudo, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    std::fs::write(r.folder.join("proof.txt"), format!("{PROOF}\n")).unwrap();
}

/// `output` without the line macOS's bash 3.2 sometimes prints when it starts a child under load
/// (`bash: child setpgid (…): Operation not permitted`): the machine's noise, not the caught shell's.
fn without_setpgid_noise(output: &str) -> String {
    output.lines().filter(|l| !(l.starts_with("bash: child setpgid (") && l.ends_with("Operation not permitted"))).collect::<Vec<_>>().join("\n")
}

/// Wait for the caught shell's `count`th prompt to be the screen's last line. The command line that started it names
/// the prompt once too.
fn wait_caught_prompt(r: &Rig, session: &SessionInfo, count: usize) {
    wait_caught_prompt_at(r, session, FORGE_PROMPT, count);
}

/// `wait_caught_prompt`, for a caught shell showing `prompt`.
fn wait_caught_prompt_at(r: &Rig, session: &SessionInfo, prompt: &str, count: usize) {
    r.wait_for(session, "the caught shell's prompt", |text| text.trim_end().ends_with(prompt) && text.matches(prompt).count() > count);
}

/// Inside a caught shell, each command is filed when the next prompt appears, with the prompt that names its host
/// (RAV-85); the outer command, filed when it ends, keeps only what came before the first prompt.
fn a_caught_shell_files_each_command_by_prompt(r: &Rig) {
    caught_shell_folder(r);
    let (session, _out) = r.spawn(Some(forge()));
    r.wait_prompt(&session);
    let caught = caught_shell(FORGE_PROMPT);
    r.run(&session, &format!("echo listening on 4444; {caught}"));
    wait_caught_prompt(r, &session, 1);
    r.run(&session, "id");
    wait_caught_prompt(r, &session, 2);
    r.run(&session, "sudo -l");
    let first = filed(r, 1);
    assert_eq!((first[0].prompt.as_str(), first[0].command.as_str()), ("www-data@forge:/var/www$", "id"));
    assert!(without_setpgid_noise(&first[0].output).starts_with("uid="), "{:?}", first[0].output);
    assert_eq!(first[0].exit_code, None);
    wait_caught_prompt(r, &session, 3);
    r.run(&session, "cat proof.txt");
    wait_caught_prompt(r, &session, 4);
    r.run(&session, "exit");
    filed(r, 5);
    let finished = r.finished.all().into_iter().skip(1).map(|b| FinishedCommand { output: without_setpgid_noise(&b.output), ..b }).collect::<Vec<_>>();
    let summary: Vec<(&str, &str, &str, Option<i32>)> =
        finished.iter().map(|b| (b.prompt.as_str(), b.command.as_str(), b.output.as_str(), b.exit_code)).collect();
    assert_eq!(
        summary,
        [
            (
                "www-data@forge:/var/www$",
                "sudo -l",
                "User www-data may run the following commands on forge:\n    (root) NOPASSWD: /usr/bin/find",
                None
            ),
            ("www-data@forge:/var/www$", "cat proof.txt", PROOF, None),
            ("www-data@forge:/var/www$", "exit", "exit", None),
            ("test$", &format!("echo listening on 4444; {caught}") as &str, "listening on 4444", Some(0)),
        ]
    );
    assert!(finished.iter().all(|b| b.shown.is_none() || b.exit_code.is_some()), "a nested command has no marks");
    r.manager.close(&session.id).unwrap();
}

#[test]
fn zsh_a_caught_shell_files_each_command_by_prompt() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    a_caught_shell_files_each_command_by_prompt(&r);
}

#[test]
fn bash_a_caught_shell_files_each_command_by_prompt() {
    let r = rig("bash", &[(".bash_profile", "export PS1='test$ '\n")]);
    a_caught_shell_files_each_command_by_prompt(&r);
}

/// A caught shell's command says where it is in the output the attached renderer got (RAV-158): from its outer
/// command's signed `133;C`, the logical line its output starts on. Played from that mark into a fresh terminal, the
/// line before it is the command's prompt line, a soft-wrapped line before it counting once. The outer command, filed
/// when it ends, says where its own signed marks are, as any command does.
#[test]
fn a_caught_shells_commands_say_where_their_output_is_in_the_attached_output() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    caught_shell_folder(&r);
    let (session, _spawned) = r.spawn(Some(forge()));
    r.wait_prompt(&session);
    let pane = Buffer::default();
    let attached = r.manager.attach(&session.id, Box::new(pane.clone())).unwrap();
    r.run(&session, &format!("echo listening on 4444; {}", caught_shell(FORGE_PROMPT)));
    // A line wider than the session's 100 columns: it soft-wraps.
    std::fs::write(r.folder.join("wide.txt"), format!("{}\nafter the wide line\n", "w".repeat(150))).unwrap();
    let commands = ["id", "cat wide.txt", "sudo -l", "exit"];
    for (count, command) in commands.into_iter().enumerate() {
        wait_caught_prompt(&r, &session, count + 1);
        r.run(&session, command);
    }
    let finished = filed(&r, commands.len() + 1);
    std::thread::sleep(Duration::from_millis(200));
    let live: Vec<u8> = pane.messages()[1..].concat();
    let outer = finished[commands.len()].shown.expect("the outer command's signed marks");
    let outer_start = outer.output_start.expect("its 133;C was sent to the pane");
    for (nested, command) in finished[..commands.len()].iter().zip(commands) {
        assert_eq!(nested.command, command);
        assert_eq!(nested.shown, None, "a caught shell's command has no signed marks");
        let place = nested.shown_nested.unwrap_or_else(|| panic!("{command}: no place"));
        assert_eq!((place.attach, place.outer_start), (attached.attach, outer_start), "{command}");
        assert!(place.drawn_by as usize <= live.len(), "{command}: drawn by output the pane was sent");
        let mut replay = Screen::new(100, 30).unwrap();
        replay.feed(&live[outer_start as usize..place.drawn_by as usize]);
        let text = replay.plain_text().unwrap();
        let lines: Vec<&str> = text.split('\n').collect();
        let first = place.first_line as usize;
        assert_eq!(lines.get(first - 1).copied(), Some(format!("{FORGE_PROMPT} {command}").as_str()), "{command}: {lines:#?}");
        let output: Vec<&str> = nested.output.split('\n').collect();
        assert_eq!(lines.get(first..first + output.len()).map(|l| l.join("\n")), Some(nested.output.clone()), "{command}");
    }
    r.manager.close(&session.id).unwrap();
}

/// Run `steps` in a caught shell started in a zsh session, one at a time, each at a fresh prompt, then leave it with
/// `exit`. A step ending in `?` asks for input: the next one is typed once the screen ends in what it asks, without
/// waiting for a prompt. Returns the commands filed from the caught shell, oldest first, and the outer command's
/// output.
fn caught_session(r: &Rig, steps: &[&[u8]]) -> (Vec<(String, String)>, String) {
    let (nested, outer) = caught_session_at(r, FORGE_PROMPT, steps);
    (nested.into_iter().map(|(_, command, output)| (command, output)).collect(), outer)
}

/// `caught_session`, in a caught shell showing `prompt`, each command filed with the prompt it was typed at.
fn caught_session_at(r: &Rig, prompt: &str, steps: &[&[u8]]) -> (Vec<(String, String, String)>, String) {
    caught_shell_folder(r);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, &caught_shell(prompt));
    wait_caught_prompt_at(r, &session, prompt, 1);
    let mut prompts = 1;
    for step in steps {
        if let Some(asked) = step.strip_suffix(b"?") {
            let (command, question) = std::str::from_utf8(asked).unwrap().split_once('|').unwrap();
            r.manager.write(&session.id, command.as_bytes()).unwrap();
            r.wait_for(&session, question, |text| text.trim_end().ends_with(question.trim_end()));
            continue;
        }
        r.manager.write(&session.id, step).unwrap();
        prompts += 1;
        wait_caught_prompt_at(r, &session, prompt, prompts);
    }
    r.run(&session, "exit");
    r.wait_prompt(&session);
    let start = Instant::now();
    while !r.finished.all().iter().any(|b| b.exit_code.is_some()) {
        assert!(start.elapsed() < Duration::from_secs(15), "the outer command never finished: {:#?}", r.finished.all());
        std::thread::sleep(Duration::from_millis(20));
    }
    let finished = r.finished.all();
    r.manager.close(&session.id).unwrap();
    let outer = without_setpgid_noise(&finished.iter().find(|b| b.exit_code.is_some()).unwrap().output);
    let nested =
        finished.into_iter().filter(|b| b.exit_code.is_none()).map(|b| (b.prompt, b.command, without_setpgid_noise(&b.output))).collect();
    (nested, outer)
}

/// Red Hat's default prompt splits a caught shell, and each command keeps the prompt that names its host (RAV-164).
#[test]
fn a_caught_shell_splits_at_red_hats_prompt() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    let (nested, _) = caught_session_at(&r, "[apache@web html]$", &[b"echo id\r", b"sudo -l\r"]);
    let prompt = "[apache@web html]$";
    assert_eq!(nested, [
        (prompt.into(), "echo id".into(), "id".into()),
        (prompt.into(), "sudo -l".into(), "User www-data may run the following commands on forge:\n    (root) NOPASSWD: /usr/bin/find".into()),
        (prompt.into(), "exit".into(), "exit".into()),
    ]);
}

/// bash's own prompt, shown when no rc file sets PS1, splits a caught shell too, though it names no host (RAV-164).
#[test]
fn a_caught_shell_splits_at_bashs_fallback_prompt() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    let (nested, _) = caught_session_at(&r, "bash-5.1$", &[b"echo id\r", b"echo whoami\r"]);
    let prompt = "bash-5.1$";
    assert_eq!(nested, [
        (prompt.into(), "echo id".into(), "id".into()),
        (prompt.into(), "echo whoami".into(), "whoami".into()),
        (prompt.into(), "exit".into(), "exit".into()),
    ]);
}

/// Each nested command says where the caught shell is (RAV-165): the outer command, the latest prompt that named a
/// host, the command's own included, and nothing printed by a listener here. A host-naming prompt moves it; `sudo -i`
/// to a prompt that names none (`bash-5.1#`) leaves it on forge.
#[test]
fn a_caught_shell_carries_the_host_its_last_host_naming_prompt_named() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    caught_shell_folder(&r);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    let outer = caught_shell(FORGE_PROMPT);
    r.run(&session, &outer);
    wait_caught_prompt(&r, &session, 1);
    r.run(&session, "PS1='bash-5.1# '");
    let root = |n: usize| move |text: &str| text.trim_end().ends_with("bash-5.1#") && text.matches("bash-5.1#").count() > n;
    r.wait_for(&session, "the root prompt", root(1));
    r.run(&session, "echo id");
    r.wait_for(&session, "the next root prompt", root(2));
    r.run(&session, "exit");
    r.wait_prompt(&session);
    let finished = filed(&r, 4);
    r.manager.close(&session.id).unwrap();
    let where_: Vec<(&str, Option<&str>, Option<&str>, Option<&str>)> = finished
        .iter()
        .map(|b| {
            let caught = b.caught_shell.as_ref();
            (
                b.command.as_str(),
                caught.and_then(|c| c.prompt_host.as_deref()),
                caught.map(|c| c.outer_command.as_str()),
                caught.and_then(|c| c.peer.as_deref()),
            )
        })
        .collect();
    assert_eq!(where_, [
        ("PS1='bash-5.1# '", Some("www-data@forge"), Some(outer.as_str()), None),
        ("echo id", Some("www-data@forge"), Some(outer.as_str()), None),
        ("exit", Some("www-data@forge"), Some(outer.as_str()), None),
        (outer.as_str(), None, None, None),
    ]);
}

/// A listener's caught shell, whose prompt names no host, says which address connected: what netcat printed before
/// the shell's first prompt (RAV-165).
#[test]
fn a_caught_shell_from_a_listener_says_which_address_connected() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    caught_shell_folder(&r);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    let outer = format!(
        "echo 'listening on [any] 4444 ...'; echo 'connect to [192.0.2.200] from (UNKNOWN) [192.0.2.6] 41234'; {}",
        caught_shell("bash-5.1$")
    );
    r.run(&session, &outer);
    wait_caught_prompt_at(&r, &session, "bash-5.1$", 1);
    r.run(&session, "echo id");
    wait_caught_prompt_at(&r, &session, "bash-5.1$", 2);
    r.run(&session, "exit");
    r.wait_prompt(&session);
    let finished = filed(&r, 3);
    r.manager.close(&session.id).unwrap();
    let id = finished.iter().find(|b| b.command == "echo id").unwrap();
    let caught = id.caught_shell.as_ref().expect("a nested command says where its shell is");
    assert_eq!((caught.prompt_host.as_deref(), caught.outer_command.as_str(), caught.peer.as_deref()), (
        None,
        outer.as_str(),
        Some("192.0.2.6")
    ));
}

/// A wipe keeps where the caught shell is, and never reads the caught shell's own output for a listener's peer: a
/// listener that printed none (`nc -lnp`, no `-v`) gets none from a log line `cat` prints after the wipe, before the
/// caught shell's next prompt (RAV-165).
#[test]
fn a_wipe_keeps_where_a_caught_shell_is_and_never_reads_its_output_for_a_peer() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    caught_shell_folder(&r);
    std::fs::write(r.folder.join("pivot.log"), "Connection received on 192.0.2.9 41234\n").unwrap();
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    let outer = caught_shell(FORGE_PROMPT);
    r.run(&session, &outer);
    wait_caught_prompt(&r, &session, 1);
    r.run(&session, "echo hi");
    wait_caught_prompt(&r, &session, 2);
    filed(&r, 1);
    assert_eq!(r.manager.wipe(|_| true), 1);
    // Its prompt went with the wipe, so the log line comes before the caught shell's first prompt on the new screen.
    r.run(&session, "cat pivot.log; PS1='bash-5.1$ '");
    r.wait_for(&session, "the bash prompt after the wipe", |text| text.trim_end().ends_with("bash-5.1$"));
    r.run(&session, "echo id");
    r.wait_for(&session, "the next bash prompt", |text| text.trim_end().ends_with("bash-5.1$") && text.matches("bash-5.1$").count() >= 3);
    r.run(&session, "exit");
    r.wait_prompt(&session);
    let finished = filed(&r, 4);
    r.manager.close(&session.id).unwrap();
    let id = finished.iter().find(|b| b.command == "echo id").expect("echo id is filed after the wipe");
    let caught = id.caught_shell.as_ref().unwrap();
    assert_eq!((caught.prompt_host.as_deref(), caught.outer_command.as_str(), caught.peer.as_deref()), (
        Some("www-data@forge"),
        outer.as_str(),
        None
    ));
}

fn pairs(list: &[(&str, &str)]) -> Vec<(String, String)> {
    list.iter().map(|(c, o)| (c.to_string(), o.to_string())).collect()
}

/// An output line that only looks like a prompt (`# …` in a crontab) never ends a command, so the next one is still
/// filed from its own prompt.
#[test]
fn a_caught_shell_reads_hash_comments_as_output_not_prompts() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    let crontab = "# /etc/crontab: system-wide crontab\nSHELL=/bin/sh\n# m h dom mon dow user command\n$5 a month\n17 * * * * root cd / && run-parts /etc/cron.hourly";
    std::fs::write(r.folder.join("crontab"), format!("{crontab}\n")).unwrap();
    let (nested, _) = caught_session(&r, &[b"cat crontab\r", b"echo after\r"]);
    assert_eq!(nested, pairs(&[("cat crontab", crontab), ("echo after", "after"), ("exit", "exit")]));
}

/// A root shell with a bare `# ` prompt inside a caught shell, as `sudo sh` gives one (RAV-161): each command typed at
/// its prompt is filed on its own, as the prompt waits on the cursor's line, while `# ` lines in output, a crontab's
/// comments or one printed mid-output, split nothing. The commands carry the host the last host-naming prompt named.
#[test]
fn a_caught_shell_splits_at_a_bare_root_prompt_waiting_for_input() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    caught_shell_folder(&r);
    let crontab = "# /etc/crontab: system-wide crontab\nSHELL=/bin/sh\n# m h dom mon dow user command\n17 * * * * root cd / && run-parts /etc/cron.hourly";
    std::fs::write(r.folder.join("crontab"), format!("{crontab}\n")).unwrap();
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    let outer = caught_shell(FORGE_PROMPT);
    r.run(&session, &outer);
    wait_caught_prompt(&r, &session, 1);
    // A stand-in for `sudo sh`: a root shell whose prompt is a bare `# `.
    let su = r.folder.join("bin").join("su");
    std::fs::write(&su, format!("#!/bin/sh\nexec {}\n", caught_shell("#"))).unwrap();
    std::fs::set_permissions(&su, std::os::unix::fs::PermissionsExt::from_mode(0o755)).unwrap();
    let root = "su";
    let at_root = |shown: &'static str| move |text: &str| text.contains(shown) && text.trim_end().ends_with("\n#");
    // A bare prompt counts only once output has gone quiet on it, waiting for input: so each command is typed a moment
    // after its prompt shows, as a person would, not the instant the screen has it.
    let waited = || std::thread::sleep(Duration::from_millis(300));
    r.run(&session, root);
    r.wait_for(&session, "the root prompt", |text| text.trim_end().ends_with("\n#"));
    waited();
    let mid_output = "printf 'a\\n# \\nb\\n'";
    for (command, shown) in [
        ("echo id", "\nid\n"),
        ("cat crontab", "cron.hourly\n"),
        (mid_output, "\nb\n"),
        ("echo whoami", "\nwhoami\n"),
    ] {
        r.run(&session, command);
        r.wait_for(&session, command, at_root(shown));
        waited();
    }
    r.run(&session, "exit");
    wait_caught_prompt(&r, &session, 2);
    r.run(&session, "exit");
    r.wait_prompt(&session);
    filed(&r, 8);
    let finished: Vec<FinishedCommand> = r.finished.all().into_iter().filter(|b| b.exit_code.is_none()).collect();
    r.manager.close(&session.id).unwrap();
    let nested: Vec<(&str, &str, String)> =
        finished.iter().map(|b| (b.prompt.as_str(), b.command.as_str(), without_setpgid_noise(&b.output))).collect();
    assert_eq!(nested, [
        (FORGE_PROMPT, root, String::new()),
        ("#", "echo id", "id".into()),
        ("#", "cat crontab", crontab.into()),
        ("#", mid_output, "a\n#\nb".into()),
        ("#", "echo whoami", "whoami".into()),
        ("#", "exit", "exit".into()),
        (FORGE_PROMPT, "exit", "exit".into()),
    ]);
    assert!(
        finished.iter().all(|b| b.caught_shell.as_ref().and_then(|c| c.prompt_host.as_deref()) == Some("www-data@forge")),
        "{finished:#?}"
    );
}

/// A caught shell whose only prompts are bare (`nc -lvnp` catching `sh -i`) splits at them too (RAV-161), and with no
/// prompt naming a host, its commands carry what the outer command gives: here the address the listener printed.
#[test]
fn a_caught_shell_with_only_bare_prompts_files_its_commands_on_the_outer_commands_host() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    caught_shell_folder(&r);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    let outer = format!(
        "echo 'listening on [any] 4444 ...'; echo 'connect to [192.0.2.200] from (UNKNOWN) [192.0.2.6] 41234'; {}",
        caught_shell("$")
    );
    let at_bare = |shown: &'static str| move |text: &str| text.contains(shown) && text.trim_end().ends_with("\n$");
    // As in the root-prompt test, each command is typed a moment after its bare prompt shows, as a person would.
    let waited = || std::thread::sleep(Duration::from_millis(300));
    r.run(&session, &outer);
    r.wait_for(&session, "the bare prompt", |text| text.trim_end().ends_with("\n$"));
    waited();
    for (command, shown) in [("echo id", "\nid\n"), ("echo whoami", "\nwhoami\n")] {
        r.run(&session, command);
        r.wait_for(&session, command, at_bare(shown));
        waited();
    }
    r.run(&session, "exit");
    r.wait_prompt(&session);
    filed(&r, 4);
    let finished: Vec<FinishedCommand> = r.finished.all().into_iter().filter(|b| b.exit_code.is_none()).collect();
    r.manager.close(&session.id).unwrap();
    let nested: Vec<(&str, &str, String)> =
        finished.iter().map(|b| (b.prompt.as_str(), b.command.as_str(), without_setpgid_noise(&b.output))).collect();
    assert_eq!(nested, [("$", "echo id", "id".into()), ("$", "echo whoami", "whoami".into()), ("$", "exit", "exit".into())]);
    for b in &finished {
        let caught = b.caught_shell.as_ref().expect("a nested command says where its shell is");
        assert_eq!(
            (caught.prompt_host.as_deref(), caught.outer_command.as_str(), caught.peer.as_deref()),
            (None, outer.as_str(), Some("192.0.2.6")),
            "{}",
            b.command
        );
    }
}

/// Output that stalls right after a line-start `# ` (a slow pipe, a loaded machine) splits nothing: a bare prompt with
/// nothing after it counts only once output has been quiet on it for longer than a stall like this (RAV-189).
#[test]
fn a_caught_shell_keeps_output_that_stalls_after_a_hash_in_its_command() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    let stalls = "printf 'one\\n# '; sleep 0.05; echo comment";
    let (nested, _) = caught_session(&r, &[format!("{stalls}\r").as_bytes(), b"echo after\r"]);
    assert_eq!(nested, pairs(&[(stalls, "one\n# comment"), ("echo after", "after"), ("exit", "exit")]));
}

/// A command typed at a bare prompt before the session thread has read it waiting there (as soon as it shows, while
/// the thread is slow to wake for the quiet) is filed on its own: the text after the prompt is no more than the keys
/// typed since it was printed, so it was typed at it (RAV-189). Text printed after a bare `$`, never typed, is output.
#[test]
fn a_caught_shell_files_each_command_typed_at_a_bare_prompt_before_it_is_read() {
    let faults = loaded(0, 2000);
    let r = rig_with("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")], SCROLLBACK_MAX_BYTES, faults);
    caught_shell_folder(&r);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    let at_bare = |shown: &'static str| move |text: &str| text.contains(shown) && text.trim_end().ends_with("\n$");
    r.run(&session, &caught_shell("$"));
    r.wait_for(&session, "the bare prompt", |text| text.trim_end().ends_with("\n$"));
    let price = "printf '$ 5.00\\n'";
    for (command, shown) in [("echo id", "\nid\n"), (price, "\n$ 5.00\n"), ("echo whoami", "\nwhoami\n")] {
        r.run(&session, command);
        r.wait_for(&session, command, at_bare(shown));
    }
    r.run(&session, "exit");
    r.wait_prompt(&session);
    filed(&r, 5);
    let finished: Vec<FinishedCommand> = r.finished.all().into_iter().filter(|b| b.exit_code.is_none()).collect();
    r.manager.close(&session.id).unwrap();
    let nested: Vec<(&str, &str, String)> =
        finished.iter().map(|b| (b.prompt.as_str(), b.command.as_str(), without_setpgid_noise(&b.output))).collect();
    assert_eq!(nested, [
        ("$", "echo id", "id".into()),
        ("$", price, "$ 5.00".into()),
        ("$", "echo whoami", "whoami".into()),
        ("$", "exit", "exit".into()),
    ]);
}

/// A prompt printed again with no Enter (Ctrl-C at a half-typed line) takes the old one's place: the next command
/// is read from the fresh prompt, never from `sudo -l^C`, and the half-typed line stays in the command before (RAV-168).
#[test]
fn a_caught_shell_prompt_reprinted_after_ctrl_c_takes_the_old_ones_place() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    let (nested, _) = caught_session(&r, &[b"echo first\r", HALF_TYPED_SUDO, b"\x03", b"echo second\r"]);
    let nested: Vec<(String, String)> = nested.into_iter().map(|(c, o)| (c, without_echoed_ctrl_c(&o))).collect();
    assert_eq!(nested, pairs(&[("echo first", &format!("first\n{FORGE_PROMPT} sudo -l")), ("echo second", "second"), ("exit", "exit")]));
}

/// `output` without the `^C` a shell's readline echoes for Ctrl-C: Kali's bash does, macOS's bash 3.2 doesn't.
fn without_echoed_ctrl_c(output: &str) -> String {
    output.replace("^C", "")
}

/// `sudo -l` typed at a caught shell's prompt, without Enter: the next step is typed once it shows, so a Ctrl-C after it
/// reaches a line readline has already echoed rather than flushing the keys unread.
const HALF_TYPED_SUDO: &[u8] = b"sudo -l|sudo -l?";

/// Tab-Tab's completion list, and the prompt it reprints, stay in the command before; the command finished at the
/// reprinted prompt is filed from it (RAV-168).
#[test]
fn a_caught_shell_keeps_tab_tabs_list_in_the_command_before() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    caught_shell_folder(&r);
    std::fs::write(r.folder.join("tab-one.txt"), "one\n").unwrap();
    std::fs::write(r.folder.join("tab-two.txt"), "two\n").unwrap();
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, &caught_shell(FORGE_PROMPT));
    wait_caught_prompt(&r, &session, 1);
    r.run(&session, "echo first");
    wait_caught_prompt(&r, &session, 2);
    r.manager.write(&session.id, b"cat tab-").unwrap();
    r.wait_for(&session, "the half-typed line", |text| text.trim_end().ends_with("cat tab-"));
    r.manager.write(&session.id, b"\t\t").unwrap();
    r.wait_for(&session, "the completion list and the reprinted prompt", |text| {
        text.contains("tab-two.txt") && text.trim_end().ends_with(&format!("{FORGE_PROMPT} cat tab-"))
    });
    r.run(&session, "one.txt");
    wait_caught_prompt(&r, &session, 4);
    r.run(&session, "exit");
    r.wait_prompt(&session);
    filed(&r, 4);
    let finished = r.finished.all();
    r.manager.close(&session.id).unwrap();
    let nested: Vec<(&str, &str)> =
        finished.iter().filter(|b| b.exit_code.is_none()).map(|b| (b.command.as_str(), b.output.as_str())).collect();
    let commands: Vec<&str> = nested.iter().map(|(c, _)| *c).collect();
    assert_eq!(commands, ["echo first", "cat tab-one.txt", "exit"], "{nested:#?}");
    let first = nested[0].1;
    assert!(first.starts_with(&format!("first\n{FORGE_PROMPT} cat tab-\n")), "{first:?}");
    assert!(first.contains("tab-one.txt") && first.contains("tab-two.txt"), "{first:?}");
    assert_eq!(nested[1].1, "one");
}

/// A `cat` of a saved transcript in a caught shell is one command holding the whole transcript: its prompts split
/// nothing, and none of it is dropped (RAV-168).
#[test]
fn a_caught_shell_keeps_a_transcript_whole() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    let transcript = "saved session\nroot@forge:~# id\nuid=0(root)\nroot@forge:~# whoami\nroot";
    std::fs::write(r.folder.join("transcript.txt"), format!("{transcript}\n")).unwrap();
    let (nested, _) = caught_session(&r, &[b"cat transcript.txt\r", b"echo after\r"]);
    assert_eq!(nested, pairs(&[("cat transcript.txt", transcript), ("echo after", "after"), ("exit", "exit")]));
}

/// The terminal closed while a command waits for what a reprint may add: it is filed, with the reprint's text, not lost
/// with the session (RAV-168).
#[test]
fn a_caught_shell_files_a_command_waiting_after_a_reprint_when_the_session_closes() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    caught_shell_folder(&r);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, &caught_shell(FORGE_PROMPT));
    wait_caught_prompt(&r, &session, 1);
    r.run(&session, "echo first");
    wait_caught_prompt(&r, &session, 2);
    r.manager.write(&session.id, b"sudo -l").unwrap();
    r.wait_for(&session, "the half-typed line", |text| text.trim_end().ends_with("sudo -l"));
    r.manager.write(&session.id, b"\x03").unwrap();
    wait_caught_prompt(&r, &session, 3);
    r.manager.close(&session.id).unwrap();
    let finished = filed(&r, 1);
    let summary: Vec<(&str, String)> = finished.iter().map(|b| (b.command.as_str(), without_echoed_ctrl_c(&b.output))).collect();
    assert_eq!(summary, [("echo first", format!("first\n{FORGE_PROMPT} sudo -l"))]);
}

/// Commands typed ahead of their prompts, all three before the first prompt is printed, are kept in the first one's
/// output in order, not split and not dropped (RAV-162). The next command typed at a prompt of its own splits as usual.
#[test]
fn a_caught_shell_keeps_commands_typed_ahead_in_the_first_ones_output() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    caught_shell_folder(&r);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, &caught_shell(FORGE_PROMPT));
    wait_caught_prompt(&r, &session, 1);
    // The shell is still answering the first when the other two are typed.
    r.manager.write(&session.id, b"sleep 0.5; echo one\recho two\recho three\r").unwrap();
    wait_caught_prompt(&r, &session, 4);
    r.run(&session, "echo after");
    wait_caught_prompt(&r, &session, 5);
    r.run(&session, "exit");
    r.wait_prompt(&session);
    filed(&r, 4);
    let finished = r.finished.all();
    r.manager.close(&session.id).unwrap();
    let nested: Vec<(String, String)> =
        finished.into_iter().filter(|b| b.exit_code.is_none()).map(|b| (b.command, without_setpgid_noise(&b.output))).collect();
    let commands: Vec<&str> = nested.iter().map(|(c, _)| c.as_str()).collect();
    assert_eq!(commands, ["sleep 0.5; echo one", "echo after", "exit"], "{nested:#?}");
    let output = &nested[0].1;
    let at = |text: &str| output.find(text).unwrap_or_else(|| panic!("{text:?} missing from {output:?}"));
    assert!(at("one\n") < at("echo two") && at("echo two") < at("two\n") && at("two\n") < at("echo three"), "{output:?}");
    assert!(output.trim_end().ends_with("three"), "{output:?}");
    assert_eq!(nested[1].1, "after");
}

/// The extra Enters a command takes (a password) are spent with it: a later command that prints prompts, with
/// nothing typed while it runs, files none of them, and keeps them all in its own output (RAV-168).
#[test]
fn a_caught_shell_spends_a_passwords_enter_with_its_command() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    let transcript = "saved session\nroot@forge:~# id\nuid=0(root)\nroot@forge:~# whoami\nroot";
    std::fs::write(r.folder.join("transcript.txt"), format!("{transcript}\n")).unwrap();
    // `read` stands in for sudo's password prompt; the password is typed once it asks.
    let (nested, _) =
        caught_session(&r, &[b"read -r -p 'password: ' pw; echo ok\r|password:?", b"secret\r", b"cat transcript.txt\r", b"echo after\r"]);
    let commands: Vec<&str> = nested.iter().map(|(c, _)| c.as_str()).collect();
    assert_eq!(commands, ["read -r -p 'password: ' pw; echo ok", "cat transcript.txt", "echo after", "exit"]);
    assert_eq!(nested[1].1, transcript);
}

/// Type a caught shell's commands ahead in one write, wait for `prompts` more prompts, then leave it with `exit`.
/// Returns the commands filed from it, oldest first, with their output.
fn typed_ahead(r: &Rig, ahead: &[u8], prompts: usize, leave: bool) -> Vec<(String, String)> {
    caught_shell_folder(r);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, &caught_shell(FORGE_PROMPT));
    wait_caught_prompt(r, &session, 1);
    r.manager.write(&session.id, ahead).unwrap();
    if leave {
        wait_caught_prompt(r, &session, 1 + prompts);
        r.run(&session, "exit");
    }
    r.wait_prompt(&session);
    let start = Instant::now();
    while !r.finished.all().iter().any(|b| b.exit_code.is_some()) {
        assert!(start.elapsed() < Duration::from_secs(15), "the outer command never finished: {:#?}", r.finished.all());
        std::thread::sleep(Duration::from_millis(20));
    }
    let finished = r.finished.all();
    r.manager.close(&session.id).unwrap();
    finished.into_iter().filter(|b| b.exit_code.is_none()).map(|b| (b.command, without_setpgid_noise(&b.output))).collect()
}

/// Type-ahead slower than `HELD_QUIET`: the first command is filed once output goes quiet, so quitting Raven can't
/// lose it, and each command typed ahead after it is then filed on its own. None is dropped.
#[test]
fn a_caught_shell_files_type_ahead_slower_than_a_second_command_by_command() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    let nested = typed_ahead(&r, b"echo one\rsleep 1.5; echo two\recho three\r", 3, true);
    assert_eq!(nested, pairs(&[("echo one", "one"), ("sleep 1.5; echo two", "two"), ("echo three", "three"), ("exit", "exit")]));
}

/// `exit` typed ahead too: the caught shell ends before the held command's Enters are spent, and both are filed.
#[test]
fn a_caught_shell_files_type_ahead_that_ends_with_exit() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    let nested = typed_ahead(&r, b"echo one\recho two\rexit\r", 2, false);
    let commands: Vec<&str> = nested.iter().map(|(c, _)| c.as_str()).collect();
    assert_eq!(commands, ["echo one", "exit"], "{nested:#?}");
    assert!(nested[0].1.starts_with("one\n") && nested[0].1.ends_with("echo two\ntwo"), "{:?}", nested[0].1);
}

/// A loaded machine, as a CI runner can be: output is read from the PTY `read_delay` after the last read, so in fewer,
/// bigger reads, and the session thread wakes `quiet_delay` late once output goes quiet.
fn loaded(read_delay: u64, quiet_delay: u64) -> Faults {
    Faults {
        read_delay: Duration::from_millis(read_delay),
        quiet_delay: Duration::from_millis(quiet_delay),
        ..Faults::default()
    }
}

/// On a loaded machine, each command typed as soon as its prompt shows is filed on its own: keys typed once a prompt is
/// on the screen are typed at it, though the session thread reads the line it waits on only after they are typed and
/// before their echo comes (RAV-191).
#[test]
fn a_caught_shell_on_a_loaded_machine_files_each_command_typed_at_its_prompt() {
    let faults = loaded(500, 200);
    let r = rig_with("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")], SCROLLBACK_MAX_BYTES, faults);
    let (nested, _) = caught_session(&r, &[b"echo id\r", b"echo whoami\r"]);
    assert_eq!(nested, pairs(&[("echo id", "id"), ("echo whoami", "whoami"), ("exit", "exit")]));
}

/// Type-ahead slower than `HELD_QUIET`, on a loaded machine: a prompt printed and finished within one read follows the
/// Enters typed before that read, and the second of quiet during `sleep 1.5` files the first command though the
/// session thread wakes for it only once `two` has come (RAV-191).
#[test]
fn a_caught_shell_on_a_loaded_machine_files_type_ahead_slower_than_a_second_command_by_command() {
    let faults = loaded(150, 800);
    let r = rig_with("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")], SCROLLBACK_MAX_BYTES, faults);
    let nested = typed_ahead(&r, b"echo one\rsleep 1.5; echo two\recho three\r", 3, true);
    assert_eq!(nested, pairs(&[("echo one", "one"), ("sleep 1.5; echo two", "two"), ("echo three", "three"), ("exit", "exit")]));
}

/// `exit` typed ahead at a caught shell, then a key typed once a read carrying `after` has been read from the PTY and
/// before the session thread gets it, or with the commands, for `None`. Reads come `read_delay` ms apart, so a slow
/// read can carry the last prompt and the outer command's end together. Returns the commands filed from the caught
/// shell, with their output.
fn exit_typed_ahead_then_a_key(read_delay: u64, after: Option<&'static [u8]>) -> Vec<(String, String)> {
    // Armed once the commands are typed: the first read after that carrying `after` waits there for the key.
    let armed = Arc::new(std::sync::atomic::AtomicBool::new(false));
    let (read, at_read) = std::sync::mpsc::channel::<()>();
    let (typed, key_typed) = std::sync::mpsc::channel::<()>();
    let key_typed = Mutex::new(key_typed);
    let hook_armed = Arc::clone(&armed);
    let on_read = OnRead(Arc::new(move |bytes: &[u8]| {
        let Some(after) = after else { return };
        if hook_armed.load(std::sync::atomic::Ordering::SeqCst)
            && bytes.windows(after.len()).any(|w| w == after)
            && read.send(()).is_ok()
        {
            hook_armed.store(false, std::sync::atomic::Ordering::SeqCst);
            let _ = key_typed.lock().unwrap().recv_timeout(Duration::from_secs(15));
        }
    }));
    let faults = Faults { on_read: Some(on_read), ..loaded(read_delay, 0) };
    let r = rig_with("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")], SCROLLBACK_MAX_BYTES, faults);
    caught_shell_folder(&r);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, &caught_shell(FORGE_PROMPT));
    wait_caught_prompt(&r, &session, 1);
    if after.is_none() {
        r.manager.write(&session.id, b"echo one\rexit\rl").unwrap();
    } else {
        armed.store(true, std::sync::atomic::Ordering::SeqCst);
        r.manager.write(&session.id, b"echo one\rexit\r").unwrap();
        at_read.recv_timeout(Duration::from_secs(15)).expect("the read the key waits for");
        r.manager.write(&session.id, b"l").unwrap();
        typed.send(()).unwrap();
    }
    let start = Instant::now();
    while !r.finished.all().iter().any(|b| b.exit_code.is_some()) {
        assert!(start.elapsed() < Duration::from_secs(15), "the outer command never finished: {:#?}", r.finished.all());
        std::thread::sleep(Duration::from_millis(20));
    }
    let finished = r.finished.all();
    r.manager.close(&session.id).unwrap();
    finished.into_iter().filter(|b| b.exit_code.is_none()).map(|b| (b.command, without_setpgid_noise(&b.output))).collect()
}

/// The signed mark that ends a command (`133;D`), as it is read from the PTY.
const END_MARK: &[u8] = b"133;D;";

/// `exit` typed ahead, then a key typed at the outer shell's prompt: `exit` is filed all the same, whenever the key
/// comes, before or after the last prompt or the outer command's end is read, and whether those two come in one read
/// or two. Only Ctrl-C typed once the last prompt showed means the caught shell was left without it (RAV-191).
#[test]
fn a_caught_shell_files_type_ahead_that_ends_with_exit_and_a_key_typed_with_it() {
    assert_eq!(exit_typed_ahead_then_a_key(0, None), pairs(&[("echo one", "one"), ("exit", "exit")]));
}

#[test]
fn a_caught_shell_on_a_loaded_machine_files_type_ahead_that_ends_with_exit_and_a_key_typed_once_its_last_prompt_is_read()
{
    let prompt: &'static [u8] = FORGE_PROMPT.as_bytes();
    let nested = exit_typed_ahead_then_a_key(0, Some(prompt));
    // The terminal can echo the key around the `exit` the caught shell prints as it ends: it is on the screen there.
    let commands: Vec<&str> = nested.iter().map(|(c, _)| c.as_str()).collect();
    assert_eq!(commands, ["echo one", "exit"], "{nested:#?}");
    assert!(nested[0].1 == "one" && nested[1].1.contains("exit"), "{nested:#?}");
}

#[test]
fn a_caught_shell_on_a_loaded_machine_files_type_ahead_that_ends_with_exit_and_a_key_typed_once_its_end_is_read() {
    assert_eq!(exit_typed_ahead_then_a_key(0, Some(END_MARK)), pairs(&[("echo one", "one"), ("exit", "exit")]));
}

/// Read slowly, the last prompt and the outer command's end come in one read, and the key is typed after it.
#[test]
fn a_caught_shell_on_a_loaded_machine_files_type_ahead_that_ends_with_exit_and_a_key_typed_once_one_read_carries_its_last_prompt_and_end()
{
    assert_eq!(exit_typed_ahead_then_a_key(400, Some(END_MARK)), pairs(&[("echo one", "one"), ("exit", "exit")]));
}

/// The command line that asks for a password in these tests: `read` stands in for `sudo`'s prompt, and the step after
/// it types the password once it asks.
const PASSWORD_STEP: &[u8] = b"read -r -p 'password: ' pw; echo ok\r|password:?";

/// A command that took a password, then Ctrl-C at the next prompt: the reprinted prompt follows keys typed at the old
/// one, so it spends none of the password's Enter (RAV-162), and the half-typed line stays in the command's output
/// (RAV-168).
#[test]
fn a_caught_shell_keeps_a_passwords_command_whole_through_a_ctrl_c_reprint() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    let (nested, _) = caught_session(&r, &[PASSWORD_STEP, b"secret\r", HALF_TYPED_SUDO, b"\x03", b"echo after\r"]);
    let commands: Vec<&str> = nested.iter().map(|(c, _)| c.as_str()).collect();
    assert_eq!(commands, ["read -r -p 'password: ' pw; echo ok", "echo after", "exit"], "{nested:#?}");
    assert_eq!(without_echoed_ctrl_c(&nested[0].1), format!("password: secret\nok\n{FORGE_PROMPT} sudo -l"));
}

/// A command that took a password, then `exit`: it is filed with its own output, ending at the last prompt.
#[test]
fn a_caught_shell_files_a_passwords_command_before_exit() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    let (nested, _) = caught_session(&r, &[PASSWORD_STEP, b"secret\r"]);
    assert_eq!(nested, pairs(&[("read -r -p 'password: ' pw; echo ok", "password: secret\nok"), ("exit", "exit")]));
}

/// A command that took a password, then the caught shell left with Ctrl-C: it is filed with its own output, ending at
/// the last prompt, and no `^C` command is.
#[test]
fn a_caught_shell_left_with_ctrl_c_files_a_passwords_command() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    left_with_ctrl_c_files_a_passwords_command(&r);
}

/// The same on a loaded machine, where the `^C` and the prompt after the caught shell come in one read: Ctrl-C typed
/// at the last prompt still leaves the password's Enter nothing to run (RAV-191).
#[test]
fn a_caught_shell_left_with_ctrl_c_on_a_loaded_machine_files_a_passwords_command() {
    let faults = loaded(300, 0);
    let r = rig_with("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")], SCROLLBACK_MAX_BYTES, faults);
    left_with_ctrl_c_files_a_passwords_command(&r);
}

fn left_with_ctrl_c_files_a_passwords_command(r: &Rig) {
    let script = "while printf 'www-data@forge:/var/www$ '; read -r line; do printf 'password: '; read -r pw; echo \"ran $line\"; done";
    std::fs::write(r.folder.join("caught.sh"), script).unwrap();
    let (session, _out) = r.spawn(Some(forge()));
    r.wait_prompt(&session);
    r.run(&session, "sh caught.sh");
    let prompts = |n: usize| move |text: &str| text.trim_end().ends_with("www-data@forge:/var/www$") && text.matches("www-data@forge:").count() >= n;
    r.wait_for(&session, "the caught shell's prompt", prompts(1));
    r.run(&session, "sudo -l");
    r.wait_for(&session, "the password prompt", |text| text.trim_end().ends_with("password:"));
    r.run(&session, "secret");
    r.wait_for(&session, "the next prompt", prompts(2));
    r.manager.write(&session.id, b"\x03").unwrap();
    r.wait_prompt(&session);
    let start = Instant::now();
    while !r.finished.all().iter().any(|b| b.exit_code.is_some()) {
        assert!(start.elapsed() < Duration::from_secs(15), "the outer command never finished: {:#?}", r.finished.all());
        std::thread::sleep(Duration::from_millis(20));
    }
    let summary: Vec<(String, String)> = r.finished.all().into_iter().map(|b| (b.command, b.output)).collect();
    assert_eq!(summary, pairs(&[("sudo -l", "password: secret\nran sudo -l"), ("sh caught.sh", "")]));
    r.manager.close(&session.id).unwrap();
}

/// A command that took a password, then the terminal closed while still in the caught shell: the command is filed,
/// not lost with the session.
#[test]
fn a_caught_shell_files_a_passwords_command_when_the_session_closes() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    files_a_passwords_command_when_the_session_closes(&r);
}

/// The same on a loaded machine, closed before the session thread has read the prompt waiting on the cursor's line:
/// closing reads it, so the command it ends is filed (RAV-191).
#[test]
fn a_caught_shell_on_a_loaded_machine_files_a_passwords_command_when_the_session_closes() {
    let faults = loaded(0, 800);
    let r = rig_with("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")], SCROLLBACK_MAX_BYTES, faults);
    files_a_passwords_command_when_the_session_closes(&r);
}

fn files_a_passwords_command_when_the_session_closes(r: &Rig) {
    caught_shell_folder(r);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, &caught_shell(FORGE_PROMPT));
    wait_caught_prompt(r, &session, 1);
    r.manager.write(&session.id, b"read -r -p 'password: ' pw; echo ok\r").unwrap();
    r.wait_for(&session, "the password prompt", |text| text.trim_end().ends_with("password:"));
    r.manager.write(&session.id, b"secret\r").unwrap();
    wait_caught_prompt(r, &session, 2);
    r.manager.close(&session.id).unwrap();
    let finished = filed(r, 1);
    let summary: Vec<(&str, &str)> = finished.iter().map(|b| (b.command.as_str(), b.output.as_str())).collect();
    assert_eq!(summary, [("read -r -p 'password: ' pw; echo ok", "password: secret\nok")]);
}

/// A line far longer than any prompt, printed as one, is filed whole and doesn't hide the prompt after it.
#[test]
fn a_caught_shell_files_a_very_long_line_whole() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    std::fs::write(r.folder.join("long.txt"), format!("{}\n", "x".repeat(30000))).unwrap();
    let (nested, _) = caught_session(&r, &[b"cat long.txt\r", b"echo after\r"]);
    assert_eq!(nested[0].1, "x".repeat(30000));
    assert_eq!(nested[1], ("echo after".to_string(), "after".to_string()));
}

/// An Enter pressed to wake the shell before its first prompt files nothing.
#[test]
fn a_caught_shell_files_nothing_for_an_enter_before_its_first_prompt() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    caught_shell_folder(&r);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    // The shell waits for the wake-up Enter before its first prompt, as a quiet reverse shell seems to.
    r.run(&session, &format!("read -r _; {}", caught_shell(FORGE_PROMPT)));
    r.run(&session, "");
    wait_caught_prompt(&r, &session, 1);
    r.run(&session, "echo one");
    wait_caught_prompt(&r, &session, 2);
    r.run(&session, "exit");
    filed(&r, 3);
    let finished = r.finished.all();
    let commands: Vec<&str> = finished.iter().map(|b| b.command.as_str()).collect();
    assert_eq!(commands[..2], ["echo one", "exit"]);
    assert_eq!(finished.len(), 3);
    r.manager.close(&session.id).unwrap();
}

/// Leaving a caught shell with Ctrl-C files no `^C` command: only what was run there, and the outer command.
#[test]
fn a_caught_shell_left_with_ctrl_c_files_no_ctrl_c_command() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    // A shell Ctrl-C ends, as it ends `nc`: a plain sh loop, which SIGINT kills.
    let script = "echo connected; while printf 'www-data@forge:/var/www$ '; read -r line; do echo \"ran $line\"; done";
    std::fs::write(r.folder.join("caught.sh"), script).unwrap();
    let (session, _out) = r.spawn(Some(forge()));
    r.wait_prompt(&session);
    r.run(&session, "sh caught.sh");
    let prompts = |n: usize| move |text: &str| text.trim_end().ends_with("www-data@forge:/var/www$") && text.matches("www-data@forge:").count() >= n;
    r.wait_for(&session, "the caught shell's prompt", prompts(1));
    r.run(&session, "id");
    r.wait_for(&session, "the next prompt", prompts(2));
    r.manager.write(&session.id, b"\x03").unwrap();
    r.wait_prompt(&session);
    let start = Instant::now();
    while !r.finished.all().iter().any(|b| b.exit_code.is_some()) {
        assert!(start.elapsed() < Duration::from_secs(15), "the outer command never finished: {:#?}", r.finished.all());
        std::thread::sleep(Duration::from_millis(20));
    }
    let summary: Vec<(String, String)> = r.finished.all().into_iter().map(|b| (b.command, b.output)).collect();
    assert_eq!(summary, pairs(&[("id", "ran id"), ("sh caught.sh", "connected")]));
    r.manager.close(&session.id).unwrap();
}

/// A PowerShell prompt (`PS C:\\Users\\carol>`) splits too. The stand-in reads a line at a time and answers as
/// PowerShell would; its prompt names no host, so it ends without a newline as PowerShell's does.
#[test]
fn a_caught_powershell_files_each_command_by_prompt() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    let script = "while printf 'PS C:\\\\Users\\\\carol> '; read -r line; do case \"$line\" in whoami) echo 'ms01\\\\carol';; exit) break;; *) echo \"ran $line\";; esac; done";
    std::fs::write(r.folder.join("ps.sh"), script).unwrap();
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "sh ps.sh");
    let ps = |n: usize| move |text: &str| text.trim_end().ends_with("PS C:\\Users\\carol>") && text.matches("PS C:").count() >= n;
    r.wait_for(&session, "the first PowerShell prompt", ps(1));
    r.run(&session, "whoami");
    r.wait_for(&session, "the second", ps(2));
    r.run(&session, "Get-ChildItem");
    r.wait_for(&session, "the third", ps(3));
    r.run(&session, "exit");
    filed(&r, 4);
    let finished = r.finished.all();
    let summary: Vec<(&str, &str, &str)> =
        finished.iter().map(|b| (b.prompt.as_str(), b.command.as_str(), b.output.as_str())).collect();
    assert_eq!(summary, [
        ("PS C:\\Users\\carol>", "whoami", "ms01\\carol"),
        ("PS C:\\Users\\carol>", "Get-ChildItem", "ran Get-ChildItem"),
        ("PS C:\\Users\\carol>", "exit", ""),
        ("test$", "sh ps.sh", ""),
    ]);
    r.manager.close(&session.id).unwrap();
}

/// A command that only prints prompts, with nothing typed while it runs, is one command: `cat` of a saved transcript
/// files nothing of its own.
#[test]
fn a_transcript_printed_with_nothing_typed_stays_one_command() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    let transcript = "www-data@forge:/var/www$ id\nuid=33(www-data)\nwww-data@forge:/var/www$ whoami\nwww-data\n";
    std::fs::write(r.folder.join("transcript.txt"), transcript).unwrap();
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "cat transcript.txt");
    let finished = filed(&r, 1);
    assert_eq!(r.finished.all().len(), 1);
    assert_eq!((finished[0].command.as_str(), finished[0].output.as_str()), ("cat transcript.txt", transcript.trim_end()));
    r.manager.close(&session.id).unwrap();
}

/// Lines `from..=to` as `seq` prints them.
fn seq(from: u64, to: u64) -> String {
    (from..=to).map(|n| n.to_string()).collect::<Vec<_>>().join("\n")
}

/// Scrollback trimmed at its cap while a command runs shifts every row under it. The filed output is still exactly what
/// the command printed; once its start is trimmed away, it is what's left, marked cut short (RAV-127). The sessions keep
/// a small scrollback, so a few thousand lines trim it.
#[test]
fn a_scrollback_trim_while_a_command_runs_leaves_its_output_whole_or_marks_it_cut_short() {
    let zshrc = "bindkey -e\nexport PS1='test$ '\n";
    let r = rig_keeping("zsh", &[(".zshenv", ZSHENV), (".zshrc", zshrc)], TRIMMED_SCROLLBACK);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    // More lines than the scrollback holds: its start is trimmed away before it ends.
    r.run(&session, "seq 1 3000");
    let full = filed(&r, 1);
    assert!(full[0].output_cut_short, "3,000 lines didn't fill the scrollback");
    let first: u64 = full[0].output.lines().next().unwrap().parse().unwrap();
    assert!(first > 1);
    assert_eq!(full[0].output, seq(first, 3000));
    // The scrollback is full now, and trims a page of about 465 rows off its top for every page printed. A command
    // that prints more than a page but less than the scrollback is trimmed under while it runs, and keeps its start.
    r.wait_prompt(&session);
    let top = |r: &Rig| r.text(&session).lines().next().unwrap_or_default().to_string();
    let before = top(&r);
    r.run(&session, "seq 1 600");
    let finished = filed(&r, 2);
    assert_ne!(top(&r), before, "nothing was trimmed while the command ran");
    assert_eq!(finished[1].output, seq(1, 600));
    assert!(!finished[1].output_cut_short);
    r.manager.close(&session.id).unwrap();
}

/// Scrollback for the trim test: two pages of about 465 rows each at 100 columns, past the screen itself.
const TRIMMED_SCROLLBACK: usize = 512 * 1024;

/// Target output that tries the webview (SR-2, RAV-81): a clipboard write and a clipboard read (OSC 52, also as the
/// 8-bit OSC), links to `javascript:` and `file:` targets (OSC 8), a title carrying markup (OSC 0 and 2), and colour
/// queries xterm.js would answer into the shell (OSC 10 and 4).
const HOSTILE_OSC: &[u8] = b"start\n\
    \x1b]52;c;cm0gLXJmIH4K\x07\
    \x1b]52;c;?\x1b\\\
    \xc2\x9d52;p;cGFzdGU=\xc2\x9c\
    \x1b]8;;javascript:alert(document.domain)\x07js-link\x1b]8;;\x07\n\
    \x1b]8;id=1;file:///etc/passwd\x1b\\file-link\x1b]8;;\x1b\\\n\
    \x1b]0;<img src=x onerror=alert(1)>\x07\
    \x1b]2;pwned-title\x07\
    \x1b]10;?\x07\x1b]4;1;?\x1b\\\
    end\n";

/// What of `HOSTILE_OSC` must never reach the webview. The 8-bit OSC 52's payload is checked apart: libghostty-vt
/// reads it as text, so the pane shows it as text (RAV-145).
const HOSTILE_PARTS: &[&str] =
    &["]52;", "\u{9d}", "cm0gLXJmIH4K", "javascript:", "file:///etc/passwd", "]8;", "onerror", "pwned-title", "]10;?", ";?"];

fn assert_none_hostile(what: &str, bytes: &[u8]) {
    let text = String::from_utf8_lossy(bytes);
    for part in HOSTILE_PARTS {
        assert!(!text.contains(part), "{what} carries {part:?}: {text:?}");
    }
}

/// None of `HOSTILE_OSC`'s clipboard writes, link targets or titles reaches the webview, live or in a redraw, while
/// the links' text does and libghostty-vt still reads it all. A signed mark's place still counts in what the pane
/// got, though the filter dropped bytes before it.
fn hostile_osc_never_reaches_the_webview(r: &Rig) {
    std::fs::write(r.folder.join("hostile.txt"), HOSTILE_OSC).unwrap();
    let (session, spawned) = r.spawn(None);
    r.wait_prompt(&session);
    let pane = Buffer::default();
    let attached = r.manager.attach(&session.id, Box::new(pane.clone())).unwrap();
    r.run(&session, "cat hostile.txt");
    let finished = filed(r, 1);
    r.wait_prompt(&session);
    std::thread::sleep(Duration::from_millis(200));

    // Capture files plain text from libghostty-vt (SR-3): no sequence, only the links' text. libghostty-vt reads the
    // 8-bit OSC as text where xterm.js would run it, so that one's payload is filed as text, never run.
    assert!(finished[0].output.contains("js-link\nfile-link\nend"), "{:?}", finished[0].output);
    assert!(!finished[0].output.contains('\x1b') && !finished[0].output.contains("javascript:"), "{:?}", finished[0].output);
    assert!(r.text(&session).contains("js-link"), "the screen shows the link's text");

    let live: Vec<u8> = pane.messages()[1..].concat();
    assert_none_hostile("the live output", &live);
    assert_none_hostile("the spawn's sink", &spawned.messages().concat());
    // libghostty-vt prints the 8-bit OSC as text, and the pane shows the same text Capture files, its U+009D (among
    // `HOSTILE_PARTS`) and U+009C dropped as libghostty-vt ignores them, so xterm.js can't run it (RAV-145, RAV-371).
    let text = String::from_utf8_lossy(&live);
    assert!(finished[0].output.contains("52;p;cGFzdGU="), "{:?}", finished[0].output);
    assert!(text.contains("52;p;cGFzdGU=") && !text.contains('\u{9c}'), "{text:?}");
    assert!(text.contains("js-link") && text.contains("file-link") && text.contains("end"), "{text:?}");

    let shown = finished[0].shown.expect("an attached renderer");
    assert_eq!(shown.attach, attached.attach);
    let start = shown.output_start.expect("its 133;C was sent to the pane") as usize;
    let end = shown.output_end as usize;
    let before_start = String::from_utf8_lossy(&live[..start]);
    assert!(before_start.ends_with('\x07') && before_start.contains("133;C;cmdline_url=cat%20hostile.txt"), "{before_start:?}");
    let output_and_end = String::from_utf8_lossy(&live[start..end]);
    let d = output_and_end.rfind("\x1b]133;D;").expect("a 133;D");
    assert!(output_and_end[d..].contains(&format!("raven_secret={}\x07", attached.mark_secret)), "{output_and_end:?}");
    assert!(output_and_end.ends_with('\x07') && output_and_end.contains("end"), "{output_and_end:?}");

    // A webview that reloads is redrawn from libghostty-vt, which read the links and titles: they stay out of it too.
    let again = Buffer::default();
    r.manager.attach(&session.id, Box::new(again.clone())).unwrap();
    let begun = Instant::now();
    while again.messages().is_empty() {
        assert!(begun.elapsed() < Duration::from_secs(5), "no redraw");
        std::thread::sleep(Duration::from_millis(20));
    }
    let redraw = &again.messages()[0];
    assert_none_hostile("the redraw", redraw);
    // Played into a fresh terminal, it still shows the links' text.
    let mut replay = Screen::new(100, 30).unwrap();
    replay.feed(redraw);
    let shown = replay.plain_text().unwrap();
    assert!(shown.contains("js-link\nfile-link\nend"), "{shown:?}");
    r.manager.close(&session.id).unwrap();
}

#[test]
fn zsh_hostile_osc_never_reaches_the_webview() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    hostile_osc_never_reaches_the_webview(&r);
}

#[test]
fn bash_hostile_osc_never_reaches_the_webview() {
    let r = rig("bash", &[(".bash_profile", "export PS1='test$ '\n")]);
    hostile_osc_never_reaches_the_webview(&r);
}

/// Wait until `memory` reads nothing held: the screen it belonged to is dropped and all of it freed.
fn wait_freed(memory: &MemoryUse, what: &str) {
    let start = Instant::now();
    while memory.bytes() != 0 || memory.blocks() != 0 {
        assert!(start.elapsed() < Duration::from_secs(5), "{what}: {} bytes in {} blocks still held", memory.bytes(), memory.blocks());
        std::thread::sleep(Duration::from_millis(20));
    }
}

/// What a renderer attaching now is redrawn with, played into a fresh terminal.
fn redraw(r: &Rig, session: &SessionInfo) -> String {
    let out = Buffer::default();
    r.manager.attach(&session.id, Box::new(out.clone())).unwrap();
    let start = Instant::now();
    while out.messages().is_empty() {
        assert!(start.elapsed() < Duration::from_secs(5), "no redraw");
        std::thread::sleep(Duration::from_millis(20));
    }
    let mut replay = Screen::new(100, 30).unwrap();
    replay.feed(&out.messages()[0]);
    replay.plain_text().unwrap().to_string()
}

#[test]
fn a_wipe_leaves_nothing_to_replay_and_the_shell_takes_input() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)]);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "echo secret-$((40 + 2))");
    r.wait_for(&session, "output", |text| text.contains("\nsecret-42\n"));
    r.wait_prompt(&session);
    let old = r.manager.memory(&session.id).unwrap();
    assert!(old.blocks() > 0, "the screen allocates through Raven's allocator");

    assert_eq!(r.manager.wipe(|_| true), 1);
    // Reads come after the wipe on the session's channel: the old output is gone from them.
    assert!(!r.text(&session).contains("secret-42"));
    // Everything the old screen held is freed, and zeroised on the way.
    wait_freed(&old, "the wiped screen");
    assert!(!redraw(&r, &session).contains("secret-42"), "a reattaching pane replays it");

    // The shell is still there, and takes input; no exit was reported.
    r.run(&session, "echo after-the-wipe");
    r.wait_for(&session, "output after the wipe", |text| text.contains("\nafter-the-wipe\n") || text.starts_with("after-the-wipe\n"));
    assert!(!r.text(&session).contains("secret-42"));
    assert_eq!(r.manager.list("e1"), [session.clone()]);
    assert!(r.exits.0.lock().unwrap().is_empty());
    r.manager.close(&session.id).unwrap();
}

#[test]
fn a_wipe_of_one_engagement_leaves_the_others_sessions_alone() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)]);
    let (a, _) = r.spawn_in("client", None);
    let (b, _) = r.spawn_in("exam", None);
    for session in [&a, &b] {
        r.wait_prompt(session);
        r.run(session, "echo kept-$((1 + 1))");
        r.wait_for(session, "output", |text| text.contains("\nkept-2\n"));
    }
    assert_eq!(r.manager.wipe(|info| info.engagement_id == "client"), 1);
    assert!(!r.text(&a).contains("kept-2"));
    assert!(r.text(&b).contains("\nkept-2\n"));
    assert!(redraw(&r, &b).contains("kept-2"), "the other engagement's lock replays as before");
    for session in [&a, &b] {
        r.manager.close(&session.id).unwrap();
    }
}

#[test]
fn closing_a_session_drops_its_screen_and_frees_its_memory() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)]);
    let (session, _) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "seq 1 500");
    r.wait_for(&session, "output", |text| text.contains("\n500\n"));
    let memory = r.manager.memory(&session.id).unwrap();
    assert!(memory.blocks() > 0);
    r.manager.close(&session.id).unwrap();
    wait_freed(&memory, "closed session");
}

#[test]
fn quitting_ends_every_session_and_frees_their_memory_before_it_returns() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)]);
    let sessions = [r.spawn(None).0, r.spawn_in("e2", None).0];
    let memory: Vec<_> = sessions
        .iter()
        .map(|session| {
            r.wait_prompt(session);
            r.run(session, "seq 1 200");
            r.wait_for(session, "output", |text| text.contains("\n200\n"));
            r.manager.memory(&session.id).unwrap()
        })
        .collect();
    r.manager.shutdown();
    for m in &memory {
        assert_eq!((m.bytes(), m.blocks()), (0, 0), "shutdown returned before a screen was freed");
    }
    assert!(r.manager.list("e1").is_empty() && r.manager.list("e2").is_empty());
}

#[test]
fn a_command_running_through_a_wipe_is_filed_with_what_it_printed_after_as_cut_short() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)]);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "echo before-the-wipe; until [ -e go ]; do sleep 0.05; done; echo after-the-wipe");
    r.wait_for(&session, "the first line", |text| text.contains("\nbefore-the-wipe"));
    assert_eq!(r.manager.wipe(|_| true), 1);
    std::fs::write(r.folder.join("go"), "").unwrap();
    let finished = filed(&r, 1);
    assert_eq!(finished[0].command, "echo before-the-wipe; until [ -e go ]; do sleep 0.05; done; echo after-the-wipe");
    assert_eq!(finished[0].output, "after-the-wipe");
    assert!(finished[0].output_cut_short);
    r.manager.close(&session.id).unwrap();
}

/// Wait until the session's shell has printed `marker` to whatever renderer `out` is.
fn wait_output(out: &Buffer, marker: &str) {
    let start = Instant::now();
    while !String::from_utf8_lossy(&out.messages().concat()).contains(marker) {
        assert!(start.elapsed() < Duration::from_secs(15), "no {marker:?} reached the renderer");
        std::thread::sleep(Duration::from_millis(20));
    }
}

#[test]
fn a_wipe_that_cant_build_a_fresh_screen_drops_the_old_one_and_keeps_the_shell() {
    let faults = Faults::default();
    let r = rig_with("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)], SCROLLBACK_MAX_BYTES, faults.clone());
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "echo secret-$((40 + 2))");
    r.wait_for(&session, "output", |text| text.contains("\nsecret-42\n"));
    let old = r.manager.memory(&session.id).unwrap();

    faults.fresh_screens_fail.store(true, std::sync::atomic::Ordering::Relaxed);
    assert_eq!(r.manager.wipe(|_| true), 1);
    // The pane that reattaches is told there's nothing to redraw, and gets nothing of the old output.
    let pane = Buffer::default();
    let attached = r.manager.attach(&session.id, Box::new(pane.clone())).unwrap();
    assert!(attached.blank);
    assert!(pane.messages().is_empty(), "something was redrawn");
    wait_freed(&old, "the wiped screen");
    assert!(r.manager.plain_text(&session.id).unwrap().is_empty(), "no screen, so nothing to read");

    // The shell is alive: the session is listed, no exit was reported, and it takes input.
    assert_eq!(r.manager.list("e1"), [session.clone()]);
    assert!(r.exits.0.lock().unwrap().is_empty());
    r.run(&session, "touch alive");
    let start = Instant::now();
    while !r.folder.join("alive").exists() {
        assert!(start.elapsed() < Duration::from_secs(15), "the shell didn't run a command");
        std::thread::sleep(Duration::from_millis(20));
    }

    // Once a screen can be built, the next output builds one and shows: new output only.
    faults.fresh_screens_fail.store(false, std::sync::atomic::Ordering::Relaxed);
    r.run(&session, "echo back-$((1 + 1))");
    wait_output(&pane, "back-2");
    r.wait_for(&session, "the new screen's output", |text| text.contains("back-2"));
    assert!(!r.text(&session).contains("secret-42"));
    assert!(!String::from_utf8_lossy(&pane.messages().concat()).contains("secret-42"));
    assert!(!r.manager.attach(&session.id, Box::new(Buffer::default())).unwrap().blank);
    r.manager.close(&session.id).unwrap();
}

#[test]
fn a_late_wipe_is_queued_once_and_a_pane_reattached_after_it_keeps_its_output() {
    let faults = Faults { wipe_delay: Duration::from_secs(1), ..Faults::default() };
    let r = rig_with("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)], SCROLLBACK_MAX_BYTES, faults);
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    r.run(&session, "echo secret-$((40 + 2))");
    r.wait_for(&session, "output", |text| text.contains("\nsecret-42\n"));

    // The lock doesn't wait for the slow session.
    let start = Instant::now();
    assert_eq!(r.manager.wipe(|_| true), 1);
    assert!(start.elapsed() < Duration::from_millis(500), "the wipe waited {:?}", start.elapsed());

    // The unlock's reattach queues behind the wipe: its redraw is the fresh screen, and output keeps reaching it.
    let pane = Buffer::default();
    assert!(!r.manager.attach(&session.id, Box::new(pane.clone())).unwrap().blank);
    assert!(!String::from_utf8_lossy(&pane.messages().concat()).contains("secret-42"));
    r.run(&session, "echo after-$((2 + 2))");
    wait_output(&pane, "after-4");
    std::thread::sleep(Duration::from_millis(1200));
    r.run(&session, "echo later-$((3 + 3))");
    wait_output(&pane, "later-6");
    r.manager.close(&session.id).unwrap();
}

/// The close-out prompt lists a session as running while its command runs and idle at a prompt (RAV-238).
fn a_session_says_whether_a_command_is_running(r: &Rig) {
    let (session, _out) = r.spawn(None);
    r.wait_prompt(&session);
    let state = || {
        let list = r.manager.list_with_state("e1");
        assert_eq!(list.len(), 1);
        list[0].1
    };
    assert_eq!(state(), None, "idle at its first prompt");
    r.run(&session, "until [ -e go ]; do sleep 0.05; done; echo done-running");
    let start = Instant::now();
    while state().is_none() {
        assert!(start.elapsed() < Duration::from_secs(15), "never seen running");
        std::thread::sleep(Duration::from_millis(50));
    }
    std::thread::sleep(Duration::from_millis(1100));
    assert!(state().is_some_and(|ran| ran >= Duration::from_secs(1)), "counts from when it started");
    std::fs::write(r.folder.join("go"), "").unwrap();
    r.wait_for(&session, "the command's end", |text| text.contains("\ndone-running\n"));
    r.wait_prompt(&session);
    let start = Instant::now();
    while state().is_some() {
        assert!(start.elapsed() < Duration::from_secs(15), "still running after its prompt came back");
        std::thread::sleep(Duration::from_millis(50));
    }
    r.manager.close(&session.id).unwrap();
}

#[test]
fn zsh_a_session_says_whether_a_command_is_running() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", "bindkey -e\nexport PS1='test$ '\n")]);
    a_session_says_whether_a_command_is_running(&r);
}

#[test]
fn bash_a_session_says_whether_a_command_is_running() {
    let r = rig("bash", &[(".bash_profile", "export PS1='test$ '\n")]);
    a_session_says_whether_a_command_is_running(&r);
}

/// RAV-377: what Capture keeps of a session's shell variables stays with the session, for a reloaded webview, until it
/// closes; a closed session has none to give.
#[test]
fn a_sessions_variables_stay_with_it_until_it_closes() {
    let r = rig("zsh", &[(".zshenv", ZSHENV), (".zshrc", ZSHRC)]);
    let (session, _) = r.spawn(None);
    let (other, _) = r.spawn(None);
    assert_eq!(r.manager.variables(&session.id).unwrap().as_str(), "");
    r.manager.set_variables(&session.id, r#"{"scopes":{"own":{"IP":"10.10.11.5"}},"last":"own"}"#.into()).unwrap();
    assert!(r.manager.variables(&session.id).unwrap().contains("10.10.11.5"));
    assert_eq!(r.manager.variables(&other.id).unwrap().as_str(), "");
    r.manager.close(&session.id).unwrap();
    assert!(r.manager.variables(&session.id).is_err());
    assert!(r.manager.set_variables(&session.id, String::new()).is_err());
}
