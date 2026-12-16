//! The session manager (docs/specs/terminal.md §5.1). A **session** is one shell and its terminal state, owned by
//! Rust, belonging to one engagement and pinned to a host or to the engagement alone. Sessions are keyed by id and
//! listed per engagement; a webview reload reattaches to one with `attach`, which redraws it from Rust's state.
//!
//! Threads, per session (four, though only one ever touches the terminal): the session thread owns the
//! libghostty-vt `Screen` (which can't leave the thread that made it), feeds it, records command lines and sends
//! output, filtered (SR-2), to the webview in batches; a reader moves the PTY's bytes onto its channel; a reaper
//! waits for the shell to exit; and a short-lived one writes the history preload into its pipe. Writes and resizes
//! go straight to the PTY.
//!
//! Wipes (SR-5 and SR-7, RAV-83): a session's `Screen`, its scrollback with it, is dropped on its own thread, where its
//! allocator zeroises what it held (`memory`), when the session closes, when Raven quits (`shutdown`) and on a wipe
//! (`wipe`: Lock and clear, or a lock in an engagement set to clear on every lock). A wipe gives the session a fresh,
//! empty screen and leaves the shell running.

use std::collections::HashMap;
use std::ffi::OsString;
use std::io::{Read, Write};
use std::path::PathBuf;
use std::sync::mpsc::{self, Receiver, RecvTimeoutError, Sender};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Arc, Mutex, MutexGuard};
use std::time::{Duration, Instant};

use portable_pty::MasterPty;
use serde::{Deserialize, Serialize};
use zeroize::Zeroizing;

use super::output_filter::OutputFilter;
use super::{listener, prompts};
use super::prompts::Quiet;
use super::shell::{self, SessionEnv, ShellKind};
use super::signed_marks::{SessionSecret, SignedMark, SignedMarkKind, SignedMarks};
use super::memory::MemoryUse;
use super::{Cursor, Pin, PinnedText, Screen, Size, TerminalError, TerminalResult, pty};

/// Output is held this long after its first byte, then sent as one message (spec: every 5–16 ms).
pub const BATCH_INTERVAL: Duration = Duration::from_millis(8);
/// A batch this big goes out at once, without waiting.
const BATCH_MAX_BYTES: usize = 256 * 1024;
/// After the shell exits, how long to wait for the rest of its output.
const EXIT_DRAIN: Duration = Duration::from_millis(200);
/// How long a wipe or quit waits for each session thread to drop its screen.
const WIPE_WAIT: Duration = Duration::from_secs(5);
/// A caught shell's command held back (`Nested`) is filed once output has been quiet this long at its last prompt, so
/// quitting Raven doesn't lose it; a typed-ahead command still to come is then filed on its own.
const HELD_QUIET: Duration = Duration::from_secs(1);
/// A bare `$` or `#` with nothing after it counts as a caught shell's prompt once output has been quiet on the cursor's
/// line this long, not one batch interval as a distinctive prompt does: output that stalls right after a line-start
/// `# ` is not split there (RAV-189).
const BARE_PROMPT_QUIET: Duration = Duration::from_millis(250);

/// Where a session's output goes: the webview's binary channel, or a test's buffer. `false` means it is gone.
pub trait OutputSink: Send + 'static {
    fn send(&mut self, bytes: Vec<u8>) -> bool;
}

/// Where typed command lines go: the vault (SR-4). Called on the session thread, so it must not block for long. Only
/// command lines from marks signed with the session's secret arrive here (`signed_marks`, terminal spec §5.2).
pub trait HistorySink: Send + Sync + 'static {
    fn record(&self, engagement_id: &str, command: &str);
}

/// A finished command: one the session's shell ran, read from its own signed marks. `133;A` to `133;B` is the
/// prompt, `133;C` starts the output and `133;D` ends it with the exit code (terminal spec §5.2, §7). Marks target
/// output prints, which lack the session's secret, never start, split or end one, nor change its exit code.
///
/// Or one a caught shell ran inside a command's output (`nc -lvnp`, `ssh`), split from it by prompt (RAV-85): from
/// its prompt line to the next prompt, with no exit code and no marks.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FinishedCommand {
    /// The prompt the command was typed at, as plain text; empty if no signed prompt came before it.
    pub prompt: String,
    /// The command line, from the integration's `133;C`; empty if the shell sent none.
    pub command: String,
    /// Everything printed from its `133;C` to its `133;D`, as plain text. Its start is pinned to the text, so a
    /// resize or a scrollback trim while the command ran doesn't move it (RAV-127).
    pub output: String,
    /// The output's start was trimmed out of scrollback, or reset away, before the command finished: `output` is only
    /// what's left of it, and Capture says so in the Log entry.
    pub output_cut_short: bool,
    /// `None` for a caught shell's command: only Raven's own shell reports one.
    pub exit_code: Option<i32>,
    /// Where its signed marks are in the output the attached renderer was sent; `None` with no renderer attached, and
    /// for a caught shell's command, which has none.
    pub shown: Option<Shown>,
    /// Where a caught shell's command is in the output the attached renderer was sent (RAV-158); `None` for a command
    /// Raven's own shell ran, and when its place can't be given.
    pub shown_nested: Option<ShownNested>,
    /// Where the caught shell that ran it was, for a command a caught shell ran; `None` for a command Raven's own
    /// shell ran.
    pub caught_shell: Option<CaughtShell>,
}

/// Where a caught shell is, as far as its output says (terminal spec §7, RAV-165): what Capture files a nested
/// command on when its prompt (`bash-5.1$`, `PS C:\>`) and its command line name no host. Capture resolves these to
/// an engagement host in the webview: the latest prompt that named a host if there was one, or else the host the
/// outer command names, or else the listener's peer.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CaughtShell {
    /// The `user@host` of the latest prompt in the caught shell that named one, the command's own included.
    pub prompt_host: Option<String>,
    /// The outer command line that holds the caught shell (`ssh bob@192.0.2.20`, `evil-winrm -i 192.0.2.5`,
    /// `nc -lvnp 4444`).
    pub outer_command: String,
    /// The address a listener printed when the shell connected (`connect to […] from (UNKNOWN) [192.0.2.5] 41234`),
    /// read from the outer command's output before the first prompt (`listener`).
    pub peer: Option<String>,
}

impl CaughtShell {
    /// A caught shell inside `outer_command`, before its output has said anything about where it is.
    fn inside(outer_command: String) -> Self {
        CaughtShell { prompt_host: None, outer_command, peer: None }
    }
}

/// Where a finished command's signed marks are in the output sent to one attached renderer (RAV-130): byte offsets
/// counted from the end of that renderer's redraw, each just past the mark as `SignedMark::end` reads it. The pane
/// marks the rows of a command Capture filed from these, so a mark target output prints, which Rust never signs,
/// can't place, move or end them.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct Shown {
    /// Which attach the offsets count in: what `attach` returned.
    pub attach: u64,
    /// The end of its `133;C`; `None` when that came before this renderer's redraw.
    pub output_start: Option<u64>,
    /// The end of its `133;D`.
    pub output_end: u64,
}

/// Where a command a caught shell ran is in the output sent to one attached renderer (RAV-158). It has no signed marks
/// of its own, so its place is given from its outer command's signed `133;C`: the pane marks its filed lines as soon
/// as it is filed, counted from that mark's row, as it marks a command Raven's own shell ran from its own (RAV-140).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct ShownNested {
    /// Which attach the offsets count in: what `attach` returned.
    pub attach: u64,
    /// The end of the outer command's signed `133;C`, as `Shown::output_start` counts it.
    pub outer_start: u64,
    /// The logical line its output starts on, counted from the row the outer command's `133;C` left the cursor on
    /// (0): soft-wrapped rows are one line, so a resize or a reflow doesn't change it.
    pub first_line: u64,
    /// How much output had been sent when it was filed: once the pane has drawn this much, its rows are all there.
    pub drawn_by: u64,
}

/// What `SessionManager::snapshot` reads: the redraw's bytes, zeroised when dropped, and the screen's size.
pub struct Snapshot {
    pub vt: Zeroizing<Vec<u8>>,
    pub cols: u16,
    pub rows: u16,
}

/// What `attach` tells the webview: the session, the number its finished commands' `Shown` offsets name, and the
/// session's secret.
#[derive(Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attached {
    #[serde(flatten)]
    pub info: SessionInfo,
    pub attach: u64,
    /// The secret the integration signs its OSC 133 marks with. The pane already receives it inside every signed
    /// mark; with it, the pane keeps only the marks Raven printed, so any number of forged ones can't crowd out a real
    /// one (RAV-130). It goes to the webview only, never into the session's environment or onto the screen.
    pub mark_secret: String,
    /// The session has no screen: a wipe dropped the old one and no fresh one could be built yet (RAV-83). The shell
    /// runs on; the pane shows a notice instead of a redraw, and output from the next screen on.
    pub blank: bool,
}

impl std::fmt::Debug for Attached {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.debug_struct("Attached")
            .field("info", &self.info)
            .field("attach", &self.attach)
            .field("blank", &self.blank)
            .finish_non_exhaustive()
    }
}

/// Where finished commands go: Capture (terminal spec §7). Called on the session thread, so it must not block for
/// long.
pub trait CaptureSink: Send + Sync + 'static {
    fn finished(&self, info: &SessionInfo, command: &FinishedCommand);
}

/// Told when a session's shell exits by itself.
pub trait SessionEvents: Send + Sync + 'static {
    fn exited(&self, info: &SessionInfo, exit_code: Option<i32>);
}

/// A session's id: a UUID Rust gives it when it opens. The webview only ever hands one back.
#[derive(Debug, Clone, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(transparent)]
pub struct SessionId(String);

impl SessionId {
    fn new() -> Self {
        SessionId(uuid::Uuid::new_v4().to_string())
    }

    pub fn as_str(&self) -> &str {
        &self.0
    }
}

impl From<String> for SessionId {
    fn from(id: String) -> Self {
        SessionId(id)
    }
}

/// What the webview knows about a session.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionInfo {
    pub id: SessionId,
    pub engagement_id: String,
    /// The host that was Target when it opened; `None` for the engagement alone.
    pub host_id: Option<String>,
    /// The pinned host's name, for the terminal tab.
    pub host_name: Option<String>,
    /// The engagement folder the shell started in.
    pub cwd: String,
    /// The shell, as a path.
    pub shell: String,
}

/// The host a new session is pinned to.
#[derive(Debug, Clone)]
pub struct PinnedHost {
    pub id: String,
    pub name: String,
    /// Its address, for `RHOST`.
    pub ip: Option<String>,
}

/// Everything Raven looked up in the vault to open a session.
#[derive(Debug, Clone)]
pub struct SpawnRequest {
    pub engagement_id: String,
    pub engagement_name: String,
    pub host: Option<PinnedHost>,
    /// Settings → Your IP, for `LHOST`.
    pub lhost: Option<String>,
    /// The engagement folder, already created.
    pub folder: PathBuf,
    /// This engagement's command lines, oldest first.
    pub history: Vec<String>,
    pub size: Size,
}

/// Which shell sessions run and where Raven's integration files live.
#[derive(Debug, Clone)]
pub struct ShellConfig {
    pub shell: PathBuf,
    pub integration_dir: PathBuf,
    /// Set last in every session's environment. Tests give the shell its own `HOME` with them.
    pub env_overrides: Vec<(OsString, OsString)>,
    /// Scrollback each session keeps. Tests make it small, to trim it quickly.
    pub scrollback_max_bytes: usize,
    /// Faults tests set off; the app never does.
    pub faults: Faults,
}

/// Faults a test sets off in sessions, to see Raven survive them. The app runs with none (`Faults::default`).
#[derive(Debug, Clone, Default)]
pub struct Faults {
    /// While true, no screen can be built, as when memory runs out or libghostty-vt fails.
    pub fresh_screens_fail: Arc<AtomicBool>,
    /// A session thread takes this long over each wipe, as one busy or stuck would.
    pub wipe_delay: Duration,
    /// The shell's output is read from the PTY this long after the last read, as on a loaded machine: it comes in
    /// fewer, bigger reads.
    pub read_delay: Duration,
    /// A session thread wakes this long after output has gone quiet, as one on a loaded machine would.
    pub quiet_delay: Duration,
    /// Called with each read from the PTY once what had been typed by then is counted, before the session thread
    /// gets it: what a test does there happens while a slow session thread has yet to get to that read.
    pub on_read: Option<OnRead>,
}

/// `Faults::on_read`.
#[derive(Clone)]
pub struct OnRead(pub Arc<ReadHook>);

/// What `OnRead` calls with each read.
pub type ReadHook = dyn Fn(&[u8]) + Send + Sync;

impl std::fmt::Debug for OnRead {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str("OnRead")
    }
}

impl ShellConfig {
    /// The user's login shell, with integration files under `integration_dir`.
    pub fn login(integration_dir: PathBuf) -> ShellConfig {
        ShellConfig {
            shell: shell::login_shell_path(),
            integration_dir,
            env_overrides: Vec::new(),
            scrollback_max_bytes: super::SCROLLBACK_MAX_BYTES,
            faults: Faults::default(),
        }
    }
}

enum Message {
    /// Output, when it was read from the PTY, and what had been typed into the shell by then.
    Output(Vec<u8>, Instant, Typed),
    Eof,
    Exited(Option<i32>),
    /// Attach a renderer; the reply says whether the session has no screen to redraw (`Attached::blank`).
    Attach(Box<dyn OutputSink>, u64, Sender<bool>),
    Resize(Size),
    PlainText(Sender<Zeroizing<String>>),
    ActiveRows(Sender<Vec<String>>),
    /// A redraw of the screen and scrollback, and the screen's size, for a picture drawn off screen; `None` with no
    /// screen. The renderer attached, if any, gets nothing.
    Snapshot(Sender<Option<Snapshot>>),
    /// Drop the screen and start a fresh one.
    Wipe,
    Close,
}

struct Session {
    info: SessionInfo,
    to_thread: Sender<Message>,
    writer: Arc<Mutex<Box<dyn Write + Send>>>,
    master: Arc<Mutex<Box<dyn MasterPty + Send>>>,
    pid: u32,
    /// Opening order, for `list`.
    seq: u64,
    /// What its integration signs marks with, for an attaching pane (`Attached::mark_secret`).
    secret: SessionSecret,
    /// Counts what is typed into its shell (`SessionThread::typing`).
    typing: Arc<Typing>,
    /// `SessionThread::running_since`, for `list_with_state`.
    running_since: RunningSince,
    /// What its screen's allocator holds: it reads 0 once the screen is dropped.
    memory: Arc<Mutex<Arc<MemoryUse>>>,
    /// Closes once the session thread has stopped and dropped its screen.
    done: Receiver<()>,
    /// The variables Capture remembers from the shell's typed lines (RAV-377), as the webview wrote them: kept here so
    /// a reloaded webview finds them for as long as the shell lives, never in the vault. Zeroised when replaced or
    /// dropped with the session.
    variables: Zeroizing<String>,
}

impl Session {
    /// Hang up the shell and stop the session thread. The session must already be out of the map. Returns what tells
    /// when the thread has dropped its screen.
    fn end(self) -> Receiver<()> {
        hang_up(self.pid);
        let _ = self.to_thread.send(Message::Close);
        self.done
    }
}

/// Wait until a session thread has stopped, or `WIPE_WAIT` is up.
fn wait_done(done: &Receiver<()>, until: Instant) {
    let _ = done.recv_timeout(until.saturating_duration_since(Instant::now()));
}

type Sessions = Arc<Mutex<HashMap<SessionId, Session>>>;

/// When the command its shell is running started, from its signed `133;C`; `None` at a prompt.
type RunningSince = Arc<Mutex<Option<Instant>>>;

fn locked<T>(m: &Mutex<T>) -> MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

pub struct SessionManager {
    config: ShellConfig,
    sessions: Sessions,
    history: Arc<dyn HistorySink>,
    capture: Arc<dyn CaptureSink>,
    events: Arc<dyn SessionEvents>,
    integration_written: Mutex<bool>,
    next_seq: AtomicU64,
    /// Numbers each attach, across sessions.
    next_attach: AtomicU64,
}

impl SessionManager {
    pub fn new(
        config: ShellConfig,
        history: Arc<dyn HistorySink>,
        capture: Arc<dyn CaptureSink>,
        events: Arc<dyn SessionEvents>,
    ) -> Self {
        SessionManager {
            config,
            sessions: Arc::default(),
            history,
            capture,
            events,
            integration_written: Mutex::new(false),
            next_seq: AtomicU64::new(0),
            next_attach: AtomicU64::new(1),
        }
    }

    /// Open a session: start the shell in the engagement folder and send its output to `sink`.
    pub fn spawn(&self, request: SpawnRequest, sink: Box<dyn OutputSink>) -> TerminalResult<SessionInfo> {
        {
            let mut written = locked(&self.integration_written);
            if !*written {
                shell::write_integration(&self.config.integration_dir)
                    .map_err(|e| TerminalError::pty(format!("could not write the shell integration: {e}")))?;
                *written = true;
            }
        }
        let kind = ShellKind::of(&self.config.shell);
        let secret = SessionSecret::generate();
        let env = SessionEnv {
            engagement: request.engagement_name.clone(),
            rhost: request.host.as_ref().and_then(|host| host.ip.clone()),
            lhost: request.lhost.clone(),
            secret: secret.clone(),
        };
        let preload = kind.preloads_history().then(|| shell::history_bytes(&request.history));
        let cmd = shell::command(
            &self.config.shell,
            &self.config.integration_dir,
            &request.folder,
            &env,
            preload.is_some(),
            &self.config.env_overrides,
        );

        let info = SessionInfo {
            id: SessionId::new(),
            engagement_id: request.engagement_id.clone(),
            host_id: request.host.as_ref().map(|host| host.id.clone()),
            host_name: request.host.as_ref().map(|host| host.name.clone()),
            cwd: request.folder.to_string_lossy().into_owned(),
            shell: self.config.shell.to_string_lossy().into_owned(),
        };

        // The session thread makes the Screen first: a libghostty-vt terminal stays on the thread that made it.
        let (to_thread, from_outside) = mpsc::channel();
        let (ready_tx, ready_rx) = mpsc::channel();
        let (done_tx, done) = mpsc::channel::<()>();
        let memory: Arc<Mutex<Arc<MemoryUse>>> = Arc::default();
        let kept_secret = secret.clone();
        let typing = Arc::new(Typing::default());
        let running_since = RunningSince::default();
        {
            let typing = Arc::clone(&typing);
            let running_since = Arc::clone(&running_since);
            let info = info.clone();
            let sessions = Arc::clone(&self.sessions);
            let history = Arc::clone(&self.history);
            let capture = Arc::clone(&self.capture);
            let events = Arc::clone(&self.events);
            let size = request.size;
            let scrollback = self.config.scrollback_max_bytes;
            let faults = self.config.faults.clone();
            let memory = Arc::clone(&memory);
            std::thread::Builder::new()
                .name("raven-session".into())
                .spawn(move || {
                    // Dropped when this closure ends, after `run` has dropped the screen: what `done` waits for.
                    let _done = done_tx;
                    let screen = match Screen::with_scrollback(size.cols(), size.rows(), scrollback) {
                        Ok(screen) => screen,
                        Err(error) => {
                            let _ = ready_tx.send(Err(error));
                            return;
                        }
                    };
                    *locked(&memory) = screen.memory();
                    let _ = ready_tx.send(Ok(()));
                    let marks = SignedMarks::new(secret);
                    run(SessionThread {
                        info,
                        open: OpenCommand::default(),
                        screen: ScreenSlot(Some(screen)),
                        size,
                        scrollback,
                        faults,
                        memory,
                        marks,
                        filter: OutputFilter::new(),
                        typing,
                        running_since,
                        read_typed: Typed::default(),
                        sink: Some(sink),
                        stream: None,
                        rx: from_outside,
                        sessions,
                        history,
                        capture,
                        events,
                    });
                })
                .map_err(TerminalError::pty)?;
        }
        ready_rx.recv().map_err(|_| TerminalError::pty("the session thread stopped"))??;

        let spawned = match pty::spawn(cmd, request.size, preload) {
            Ok(spawned) => spawned,
            Err(error) => {
                let _ = to_thread.send(Message::Close);
                return Err(error);
            }
        };
        let pty::Spawned { master, mut child } = spawned;
        let pid = child.id();
        let reader = master.try_clone_reader().map_err(TerminalError::pty);
        let writer = master.take_writer().map_err(TerminalError::pty);
        let (mut reader, writer) = match (reader, writer) {
            (Ok(reader), Ok(writer)) => (reader, writer),
            (Err(error), _) | (_, Err(error)) => {
                hang_up(pid);
                let _ = child.wait();
                let _ = to_thread.send(Message::Close);
                return Err(error);
            }
        };

        let output = to_thread.clone();
        let read_delay = self.config.faults.read_delay;
        let read_typing = Arc::clone(&typing);
        let on_read = self.config.faults.on_read.clone();
        std::thread::Builder::new()
            .name("raven-session-reader".into())
            .spawn(move || {
                let mut buf = vec![0u8; 64 * 1024];
                loop {
                    if !read_delay.is_zero() {
                        std::thread::sleep(read_delay);
                    }
                    match reader.read(&mut buf) {
                        Ok(0) => break,
                        Ok(n) => {
                            let read_at = Instant::now();
                            let typed = read_typing.now();
                            if let Some(OnRead(on_read)) = &on_read {
                                on_read(&buf[..n]);
                            }
                            if output.send(Message::Output(buf[..n].to_vec(), read_at, typed)).is_err() {
                                return;
                            }
                        }
                        Err(error) if error.kind() == std::io::ErrorKind::Interrupted => continue,
                        // Linux reports EIO, not end of file, once the child side closes.
                        Err(_) => break,
                    }
                }
                let _ = output.send(Message::Eof);
            })
            .map_err(TerminalError::pty)?;
        let exited = to_thread.clone();
        std::thread::Builder::new()
            .name("raven-session-reaper".into())
            .spawn(move || {
                let code = child.wait().ok().and_then(|status| status.code());
                let _ = exited.send(Message::Exited(code));
            })
            .map_err(TerminalError::pty)?;

        locked(&self.sessions).insert(
            info.id.clone(),
            Session {
                info: info.clone(),
                to_thread,
                writer: Arc::new(Mutex::new(writer)),
                master: Arc::new(Mutex::new(master)),
                pid,
                seq: self.next_seq.fetch_add(1, Ordering::Relaxed),
                secret: kept_secret,
                typing,
                running_since,
                memory,
                done,
                variables: Zeroizing::new(String::new()),
            },
        );
        Ok(info)
    }

    /// The engagement's open sessions, oldest first.
    pub fn list(&self, engagement_id: &str) -> Vec<SessionInfo> {
        self.list_with_state(engagement_id).into_iter().map(|(info, _)| info).collect()
    }

    /// The engagement's open sessions, oldest first, each with how long the command its shell is running has run:
    /// `None` when it waits at a prompt, or its shell sends no signed marks to tell.
    pub fn list_with_state(&self, engagement_id: &str) -> Vec<(SessionInfo, Option<Duration>)> {
        let sessions = locked(&self.sessions);
        let mut list: Vec<(u64, SessionInfo, Option<Duration>)> = sessions
            .values()
            .filter(|session| session.info.engagement_id == engagement_id)
            .map(|session| (session.seq, session.info.clone(), locked(&session.running_since).map(|at| at.elapsed())))
            .collect();
        drop(sessions);
        list.sort_by_key(|(seq, _, _)| *seq);
        list.into_iter().map(|(_, info, running)| (info, running)).collect()
    }

    /// Send the session's output to `sink` from now on, starting with a redraw of everything Rust holds. The
    /// previous sink, from a webview that reloaded, gets nothing more. Returns the attach's number, which the
    /// `Shown` offsets of commands finished from then on name.
    pub fn attach(&self, session_id: &SessionId, sink: Box<dyn OutputSink>) -> TerminalResult<Attached> {
        let (reply, blank) = mpsc::channel();
        let attached = {
            let sessions = locked(&self.sessions);
            let session = sessions.get(session_id).ok_or(TerminalError::NoSession)?;
            let attach = self.next_attach.fetch_add(1, Ordering::Relaxed);
            session.to_thread.send(Message::Attach(sink, attach, reply)).map_err(|_| TerminalError::NoSession)?;
            Attached { info: session.info.clone(), attach, mark_secret: session.secret.as_str().to_owned(), blank: false }
        };
        // The session thread says whether it had a screen to redraw. One that doesn't answer in time is taken to have
        // one: the pane then waits for output, as it would for a redraw.
        Ok(Attached { blank: blank.recv_timeout(WIPE_WAIT).unwrap_or(false), ..attached })
    }

    /// Type `bytes` into the session's shell.
    pub fn write(&self, session_id: &SessionId, bytes: &[u8]) -> TerminalResult<()> {
        let writer = {
            let sessions = locked(&self.sessions);
            let session = sessions.get(session_id).ok_or(TerminalError::NoSession)?;
            session.typing.add(bytes);
            Arc::clone(&session.writer)
        };
        let mut writer = locked(&writer);
        writer.write_all(bytes).and_then(|()| writer.flush()).map_err(TerminalError::pty)
    }

    /// Resize the session's PTY and screen.
    pub fn resize(&self, session_id: &SessionId, size: Size) -> TerminalResult<()> {
        let (master, to_thread) = {
            let sessions = locked(&self.sessions);
            let session = sessions.get(session_id).ok_or(TerminalError::NoSession)?;
            (Arc::clone(&session.master), session.to_thread.clone())
        };
        locked(&master).resize(size.pty()).map_err(TerminalError::pty)?;
        let _ = to_thread.send(Message::Resize(size));
        Ok(())
    }

    /// Keep what Capture remembers of the session's shell variables (RAV-377), replacing what was there.
    pub fn set_variables(&self, session_id: &SessionId, variables: String) -> TerminalResult<()> {
        let mut sessions = locked(&self.sessions);
        let session = sessions.get_mut(session_id).ok_or(TerminalError::NoSession)?;
        session.variables = Zeroizing::new(variables);
        Ok(())
    }

    /// What `set_variables` last kept for the session; empty when nothing was.
    pub fn variables(&self, session_id: &SessionId) -> TerminalResult<Zeroizing<String>> {
        let sessions = locked(&self.sessions);
        let session = sessions.get(session_id).ok_or(TerminalError::NoSession)?;
        Ok(session.variables.clone())
    }

    /// End the session: hang up its shell and drop its state. Its screen is dropped, and zeroised, on its own thread
    /// a moment later.
    pub fn close(&self, session_id: &SessionId) -> TerminalResult<()> {
        drop(locked(&self.sessions).remove(session_id).ok_or(TerminalError::NoSession)?.end());
        Ok(())
    }

    /// Give every session `which` picks a fresh, empty screen, its old screen and scrollback dropped and zeroised on
    /// its own thread; the shells keep running. One whose fresh screen can't be built keeps none for now: its shell
    /// runs on behind a blank pane. Queues each wipe once and doesn't wait for it: everything asked of a session after
    /// this, a reattaching pane's redraw included, comes after its wipe on the same channel, so the old output can't
    /// come back however late the wipe is. Returns how many sessions it was queued for.
    pub fn wipe(&self, which: impl Fn(&SessionInfo) -> bool) -> usize {
        let sessions = locked(&self.sessions);
        sessions.values().filter(|session| which(&session.info)).filter(|session| session.to_thread.send(Message::Wipe).is_ok()).count()
    }

    /// End every session, as Raven quits: each shell is hung up and its screen dropped, and zeroised, on its own
    /// thread. Waits for them (or `WIPE_WAIT`), since the process is about to exit.
    pub fn shutdown(&self) {
        let ended: Vec<Receiver<()>> = locked(&self.sessions).drain().map(|(_, session)| session.end()).collect();
        let until = Instant::now() + WIPE_WAIT;
        for done in &ended {
            wait_done(done, until);
        }
    }

    /// What the session's screen holds in memory now, through its allocator (`memory`): 0 once a wipe or close has
    /// dropped it. For tests and diagnostics; it reads no screen content.
    pub fn memory(&self, session_id: &SessionId) -> TerminalResult<Arc<MemoryUse>> {
        let sessions = locked(&self.sessions);
        let session = sessions.get(session_id).ok_or(TerminalError::NoSession)?;
        Ok(Arc::clone(&locked(&session.memory)))
    }

    /// The session's screen and scrollback as plain text, read from libghostty-vt. Zeroised when dropped.
    pub fn plain_text(&self, session_id: &SessionId) -> TerminalResult<Zeroizing<String>> {
        self.read_screen(session_id, Message::PlainText)
    }

    /// A redraw of the session's screen and scrollback, as an attaching pane's starts with, and the screen's size: for
    /// a proof screenshot drawn off screen when no pane draws the session (RAV-308). The pane attached, if any, keeps
    /// its output. `None` when the session has no screen (a wipe dropped it and no fresh one could be built yet).
    pub fn snapshot(&self, session_id: &SessionId) -> TerminalResult<Option<Snapshot>> {
        self.read_screen(session_id, Message::Snapshot)
    }

    /// The session's active screen, one string per row, as `Screen::active_rows` reads it: what the emulator check
    /// (RAV-72) holds the renderer's screen to.
    pub fn active_rows(&self, session_id: &SessionId) -> TerminalResult<Vec<String>> {
        self.read_screen(session_id, Message::ActiveRows)
    }

    /// Ask the session's thread, which owns its `Screen`, for something read from it, and wait for the answer.
    fn read_screen<T>(&self, session_id: &SessionId, ask: fn(Sender<T>) -> Message) -> TerminalResult<T> {
        let (tx, rx) = mpsc::channel();
        {
            let sessions = locked(&self.sessions);
            let session = sessions.get(session_id).ok_or(TerminalError::NoSession)?;
            session.to_thread.send(ask(tx)).map_err(|_| TerminalError::NoSession)?;
        }
        rx.recv_timeout(Duration::from_secs(5)).map_err(|_| TerminalError::NoSession)
    }
}

impl Drop for SessionManager {
    fn drop(&mut self) {
        self.shutdown();
    }
}

/// The Enter presses in bytes typed into a shell: each `\r`, and each `\n` that isn't the end of a `\r\n`. A pasted
/// line counts as one.
fn enter_presses(bytes: &[u8]) -> u64 {
    let lone_newline = |i: usize| bytes[i] == b'\n' && (i == 0 || bytes[i - 1] != b'\r');
    (0..bytes.len()).filter(|&i| bytes[i] == b'\r' || lone_newline(i)).count() as u64
}

/// SIGHUP to the shell, as a closing terminal sends; the shell passes it on to its jobs.
fn hang_up(pid: u32) {
    if let Ok(pid) = libc::pid_t::try_from(pid) {
        // SAFETY: kill() with a pid this manager started and has not yet reaped.
        unsafe {
            libc::kill(pid, libc::SIGHUP);
        }
    }
}

/// A session's screen, or none: after a wipe that couldn't build a fresh one (RAV-83). With none, every read is an
/// error and output fed to it goes nowhere, so the session thread's readers need no case of their own.
struct ScreenSlot(Option<Screen>);

impl ScreenSlot {
    fn is_empty(&self) -> bool {
        self.0.is_none()
    }

    fn get(&self) -> TerminalResult<&Screen> {
        self.0.as_ref().ok_or(TerminalError::NoScreen)
    }

    fn feed(&mut self, bytes: &[u8]) {
        if let Some(screen) = &mut self.0 {
            screen.feed(bytes);
        }
    }

    fn take_marks(&mut self) -> Vec<super::Mark> {
        self.0.as_mut().map(Screen::take_marks).unwrap_or_default()
    }

    fn resize(&mut self, cols: u16, rows: u16) -> TerminalResult<()> {
        self.0.as_mut().ok_or(TerminalError::NoScreen)?.resize(cols, rows)
    }

    fn cursor(&self) -> TerminalResult<Cursor> {
        self.get()?.cursor()
    }

    fn text_between(&self, start: Cursor, end: Cursor) -> TerminalResult<String> {
        self.get()?.text_between(start, end)
    }

    fn pin(&self, at: Cursor) -> TerminalResult<Pin> {
        self.get()?.pin(at)
    }

    fn text_from(&self, start: &Pin, end: Cursor) -> TerminalResult<PinnedText> {
        self.get()?.text_from(start, end)
    }

    fn row_of(&self, pin: &Pin) -> TerminalResult<Option<u32>> {
        self.get()?.row_of(pin)
    }

    fn is_alternate(&self) -> TerminalResult<bool> {
        self.get()?.is_alternate()
    }

    fn is_wrapped(&self, row: u32) -> TerminalResult<bool> {
        self.get()?.is_wrapped(row)
    }

    fn lines(&self, from: u32, to: u32) -> TerminalResult<Vec<prompts::Line>> {
        self.get()?.lines(from, to)
    }

    fn vt_snapshot(&self) -> TerminalResult<Zeroizing<Vec<u8>>> {
        self.get()?.vt_snapshot()
    }

    fn plain_text(&self) -> TerminalResult<Zeroizing<String>> {
        self.get()?.plain_text()
    }

    fn active_rows(&self) -> TerminalResult<Vec<String>> {
        self.get()?.active_rows()
    }
}

struct SessionThread {
    info: SessionInfo,
    /// The command its signed marks have started and not yet ended. Before `screen`: its pins belong to the screen's
    /// terminal, so they must be dropped first.
    open: OpenCommand,
    screen: ScreenSlot,
    /// The screen's size, as last set: what a fresh screen is made at.
    size: Size,
    /// The scrollback a fresh screen keeps.
    scrollback: usize,
    /// `ShellConfig::faults`.
    faults: Faults,
    /// Where `Session::memory` reads the screen's allocator from: changed when a wipe makes a fresh screen.
    memory: Arc<Mutex<Arc<MemoryUse>>>,
    /// Reads the marks Raven's own integration printed from the same bytes the screen is fed.
    marks: SignedMarks,
    /// What of those bytes the renderer may see (SR-2).
    filter: OutputFilter,
    /// What has been typed into the shell: what lets a caught shell's prompt end a command, and tells a reprinted
    /// prompt from a typed-ahead command's (`Nested`).
    typing: Arc<Typing>,
    /// When the command signed marks started began: set by its `133;C`, cleared by its `133;D` or the next `133;A`.
    /// Read by the close-out prompt (RAV-238), which lists a session as running or idle. Unlike `open.output`, a wipe
    /// or a screen too broken to pin keeps it, since the command still runs.
    running_since: RunningSince,
    /// What had been typed into the shell when the output being fed was read from the PTY: keys typed after it, while
    /// this thread was slow to get to it, came after everything in it.
    read_typed: Typed,
    sink: Option<Box<dyn OutputSink>>,
    /// The attached renderer's number and how many bytes of filtered output it has been sent past its redraw
    /// (counting what waits in the batch). `None` for the spawn's own sink, or once the renderer is gone.
    stream: Option<(u64, u64)>,
    rx: Receiver<Message>,
    sessions: Sessions,
    history: Arc<dyn HistorySink>,
    capture: Arc<dyn CaptureSink>,
    events: Arc<dyn SessionEvents>,
}

/// The command signed marks have started and not yet ended, in screen positions and pins.
#[derive(Default)]
struct OpenCommand {
    /// Where the last signed `133;A` left the cursor.
    prompt_start: Option<Cursor>,
    /// The prompt's text, read at its `133;B`.
    prompt: String,
    /// Where the typed command line starts, from the last signed `133;B`: pinned, because the line can be edited for
    /// a long while, and the terminal resized, before Enter.
    input: Option<Pin>,
    /// The command line and where its output starts, from its `133;C`: pinned to the text, because a command can run
    /// for hours while the terminal is resized and its scrollback trimmed.
    output: Option<(String, Pin)>,
    /// Where its `133;C` ended in the attached renderer's output, as (attach, offset).
    output_shown: Option<(u64, u64)>,
    /// The commands a caught shell runs inside its output, split by prompt.
    nested: Option<Nested>,
    /// A wipe dropped the screen while it ran: its output starts after the wipe, and is filed as cut short.
    wiped: bool,
}

/// A caught shell inside the open command's output (terminal spec §7, RAV-85). OSC 133 marks come only from Raven's
/// own shell, so `nc -lvnp 4444`, `ssh` or `evil-winrm` is one command that never ends while everything done in it is
/// its output. Its output is read for prompts (`prompts::caught_shell_prompts`), and each command a prompt starts is
/// filed when the next prompt appears. A distinctive prompt counts on any line; a bare `$` or `#` only where it waits
/// for input (RAV-161): as the cursor's line once output has been quiet there for `BARE_PROMPT_QUIET`, or with only
/// keys typed after it was printed following it (RAV-189). So `# comment` lines in output split nothing.
///
/// A prompt ends the command before it only if Enter was typed after that one's prompt appeared. Otherwise it is the
/// same prompt printed again (after Ctrl-C, or Tab-Tab's list), and takes its place, with the text before it kept in
/// the command before (RAV-168): so a command that only prints prompts (`cat` of a saved transcript) files nothing of
/// its own and keeps them all, and extra Enters a command takes (a `sudo` password, `vim`) are spent with it. Complete
/// lines are read as they arrive; the cursor's line, where a prompt waits for input, only once output has gone quiet,
/// so a line still printing is never taken for a prompt.
///
/// So the prompt that ends a command holds it back, and it runs on to each prompt after that doesn't end it, until the
/// next one that does. Commands typed ahead of their prompts (`id`, `whoami`, `hostname`, all typed while a slow shell
/// still answers) are kept in the first one's output this way, not split (RAV-162): the prompt that ends a command,
/// printed after more than the one Enter that ran it, holds it with the extra Enters still unspent, and each prompt
/// that then comes with nothing typed at the one before spends one. A reprinted prompt follows keys typed at the old one
/// (Ctrl-C, Tab-Tab), and so does anything typed at the latest prompt: either means no Enter typed ahead is left. The
/// held command is filed, running to its last prompt, when the next prompt that ends a command comes, once output has
/// been quiet there for `HELD_QUIET`, or when the session ends. Quitting Raven loses whatever the webview hasn't filed,
/// so a held command waits no longer than that, and a reprint after it is in no entry. Type-ahead slower than it isn't
/// dropped: each prompt that then comes with nothing typed at the one before, while Enters typed ahead are left, files
/// the command typed at the one before on its own. A `sudo` password's Enter is unspent too, with the same output.
///
/// When the outer command ends, the last nested command is filed if Enter was typed at its prompt, and the outer
/// command keeps only the output before the first nested prompt, so nothing is filed twice.
struct Nested {
    /// Where the next scan starts: the first line not yet read whole (the cursor's, or a Kali header waiting for the
    /// prompt line under it).
    scan: Pin,
    /// `scan` is inside a line longer than `LONG_LINE_ROWS`, which is skipped to its end rather than read again.
    in_long_line: bool,
    /// The prompt the open nested command was typed at.
    prompt: Option<OpenPrompt>,
    /// The command the latest prompt that split ended, held back so reprinted prompts and the commands Enters typed
    /// ahead ran join its output.
    held: Option<HeldCommand>,
    /// The Enters typed ahead that a held command filed on quiet left unspent: each files a typed-ahead command of its
    /// own.
    left_unspent: u64,
    /// The cursor's line when last seen, and what had been typed when the first text was printed on it: when a prompt
    /// there was printed, before its own Enter.
    cursor_line: Option<CursorLine>,
    /// Where the outer command's own output ends: the first nested command's prompt, once one is filed.
    outer_end: Option<Pin>,
    /// The start of the last row a nested command's line was counted at, and its line, counted from the outer
    /// command's `133;C` row (0), so each count goes on from the last (`ShownNested::first_line`). `None` once no line
    /// can be counted: after a wipe, or once that row was trimmed away.
    line: Option<(Pin, u64)>,
    /// Where the caught shell is, so far: what its commands are filed on when their prompts name no host. It
    /// outlives a wipe, which drops the screen but leaves the shell where it was.
    shell: CaughtShell,
    /// The outer command's own output, up to the first prompt, has been read for a listener's peer. Outlives a wipe
    /// too, so the caught shell's own output is never read for one.
    outer_read: bool,
}

/// The line the cursor is on, as a scan last saw it.
struct CursorLine {
    /// Where the line starts.
    at: Pin,
    /// What had been typed when its first text was printed, or when the cursor reached it, while it is still blank.
    typed: Typed,
    /// Nothing has been printed on it yet: the next scan that finds text there notes what had been typed by then.
    blank: bool,
}

/// A caught shell's prompt: where its line starts, and what had been typed when it was printed.
struct OpenPrompt {
    at: Pin,
    typed: Typed,
}

/// How many Enters, bytes and Ctrl-Cs had been typed into the shell at some moment.
#[derive(Clone, Copy, Default)]
struct Typed {
    enters: u64,
    keys: u64,
    interrupts: u64,
}

/// Counts what is typed into a shell, from `SessionManager::write`, for its session thread and PTY reader to read.
#[derive(Default)]
struct Typing {
    enters: AtomicU64,
    keys: AtomicU64,
    interrupts: AtomicU64,
}

impl Typing {
    /// Count `bytes`, about to be typed.
    fn add(&self, bytes: &[u8]) {
        self.enters.fetch_add(enter_presses(bytes), Ordering::Relaxed);
        self.keys.fetch_add(bytes.len() as u64, Ordering::Relaxed);
        self.interrupts.fetch_add(bytes.iter().filter(|&&b| b == 0x03).count() as u64, Ordering::Relaxed);
    }

    /// What has been typed so far.
    fn now(&self) -> Typed {
        Typed {
            enters: self.enters.load(Ordering::Relaxed),
            keys: self.keys.load(Ordering::Relaxed),
            interrupts: self.interrupts.load(Ordering::Relaxed),
        }
    }
}

/// A nested command held back until the next prompt that splits: where its prompt line starts, and how many Enters
/// typed ahead of its prompts are left unspent. It runs to the open prompt.
struct HeldCommand {
    at: Pin,
    unspent: u64,
}

/// A line this many rows long is never a prompt: the scan skips it instead of reading it again on every read, which
/// a long line still printing (a base64 blob) would make quadratic.
const LONG_LINE_ROWS: u32 = 64;

/// What a caught shell inside the outer command came to when it ended.
enum NestedEnd {
    /// It filed nothing: the outer command keeps all its output.
    NoCaughtShell,
    /// The outer command's own output ends on this row, where the first nested prompt is.
    OuterEndsAt(u32),
    /// That row was trimmed out of scrollback: none of the outer command's own output is left.
    OuterEndTrimmed,
}

impl SessionThread {
    /// Feed output to the screen, stopping at each signed mark to note where the cursor is: target output can't move
    /// where a command starts or ends, because only signed marks are read. What the renderer may see of it is added
    /// to `out`: libghostty-vt reads the raw bytes, the webview only filtered ones (SR-2, `output_filter`), and a
    /// mark's place is counted in those. Each piece goes out before it is read for a caught shell's prompts, so a
    /// nested command filed there names output the renderer will have been sent (`ShownNested::drawn_by`).
    fn feed(&mut self, bytes: &[u8], out: &mut Vec<u8>) {
        let marks = self.marks.feed(bytes);
        let mut fed = 0;
        for mark in marks {
            self.screen.feed(&bytes[fed..mark.end]);
            // The filter passes OSC 133 as it is, so the signed mark's bytes are all out by its end.
            self.send(&bytes[fed..mark.end], out);
            self.scan_nested(Quiet::No, self.read_typed);
            fed = mark.end;
            self.on_mark(mark, self.stream);
        }
        self.screen.feed(&bytes[fed..]);
        self.send(&bytes[fed..], out);
        self.scan_nested(Quiet::No, self.read_typed);
        // libghostty-vt's marks carry whatever the stream gives them, target output's included, so history and
        // Capture take only signed ones. Its marks are dropped, unused.
        self.screen.take_marks();
    }

    /// Add what the renderer may see of `bytes` to `out`, and count it as sent.
    fn send(&mut self, bytes: &[u8], out: &mut Vec<u8>) {
        let before = out.len();
        self.filter.filter_into(bytes, out);
        if let Some((_, sent)) = &mut self.stream {
            *sent += (out.len() - before) as u64;
        }
    }

    /// Whether the command line whose `133;C` left the cursor at `at` was typed starting with a space, the convention
    /// for keeping a command out of history, when the shell couldn't say (terminal spec §5.3, RAV-110). zsh always
    /// can. bash can't when its history didn't change: `ignorespace` dropped the line, or `ignoredups` merged a repeat,
    /// and its integration then sends the last entry again for a repeat it can't tell from a space-prefixed one. Then
    /// the line is read as the screen shows it, from the signed `133;B` (`input`) to here, as VS Code's shell
    /// integration falls back to reading a command line from the buffer. With no `133;B` to read from, the command
    /// line the shell sent decides; a screen too broken to read keeps the line out.
    fn typed_with_a_leading_space(&self, input: Option<Pin>, command: &str, at: Cursor) -> bool {
        match input {
            Some(start) => match self.screen.text_from(&start, at) {
                Ok(typed) => typed.cut_short || typed.text.starts_with(' '),
                Err(_) => true,
            },
            None => command.starts_with(' '),
        }
    }

    /// `shown` is where the mark ends in the attached renderer's output, as (attach, offset).
    fn on_mark(&mut self, mark: SignedMark, shown: Option<(u64, u64)>) {
        match mark.kind {
            SignedMarkKind::OutputStart { .. } => *locked(&self.running_since) = Some(Instant::now()),
            SignedMarkKind::PromptStart | SignedMarkKind::CommandEnd { .. } => *locked(&self.running_since) = None,
            SignedMarkKind::InputStart => {}
        }
        // Positions only fail on a screen too broken to read; then the command is lost, never misread.
        let Ok(at) = self.screen.cursor() else {
            self.open = OpenCommand::default();
            return;
        };
        match mark.kind {
            SignedMarkKind::PromptStart => {
                // A new prompt: a command still open never got its signed end, and stays unfiled.
                self.open = OpenCommand { prompt_start: Some(at), ..OpenCommand::default() };
            }
            SignedMarkKind::InputStart => {
                if let Some(start) = self.open.prompt_start.take() {
                    self.open.prompt = self.screen.text_between(start, at).unwrap_or_default();
                }
                self.open.input = self.screen.pin(at).ok();
            }
            SignedMarkKind::OutputStart { command, space_prefixed } => {
                let command = String::from_utf8_lossy(&command).into_owned();
                // The input's pin goes either way: the screen is read only when the shell can't tell.
                let input = self.open.input.take();
                let space_prefixed = match space_prefixed {
                    Some(said) => said,
                    None => self.typed_with_a_leading_space(input, &command, at),
                };
                if !command.is_empty() && !space_prefixed {
                    self.history.record(&self.info.engagement_id, &command);
                }
                // Like a position, a pin only fails on a broken screen: the command then goes unfiled.
                let shell = CaughtShell::inside(command.clone());
                self.open.output = self.screen.pin(at).ok().map(|start| (command, start));
                self.open.output_shown = shown;
                self.open.nested = self.new_nested(at.row, shell, false, true);
            }
            SignedMarkKind::CommandEnd { exit_code } => {
                // Taking the pin releases it once the output is read.
                let Some((command, start)) = self.open.output.take() else { return };
                // A caught shell's last command runs to here, and the outer command's own output ends at its first.
                let end = match self.open.nested.take().map(|nested| self.end_nested(nested)) {
                    Some(NestedEnd::OuterEndsAt(row)) => Cursor { row, col: 0 },
                    Some(NestedEnd::OuterEndTrimmed) => Cursor { row: 0, col: 0 },
                    Some(NestedEnd::NoCaughtShell) | None => at,
                };
                let output = self.screen.text_from(&start, end).unwrap_or_else(|_| PinnedText {
                    text: String::new(),
                    cut_short: true,
                });
                let finished = FinishedCommand {
                    prompt: std::mem::take(&mut self.open.prompt),
                    command,
                    output: output.text,
                    output_cut_short: output.cut_short || std::mem::take(&mut self.open.wiped),
                    exit_code: Some(exit_code),
                    // A start shown to an earlier renderer is in this one's redraw, which has no marks.
                    shown: shown.map(|(attach, output_end)| Shown {
                        attach,
                        output_start: self.open.output_shown.take().filter(|(a, _)| *a == attach).map(|(_, at)| at),
                        output_end,
                    }),
                    shown_nested: None,
                    caught_shell: None,
                };
                self.capture.finished(&self.info, &finished);
            }
        }
    }
}

impl SessionThread {
    /// A fresh caught-shell scan of the open command's output, from the start of screen row `row`, for a caught shell
    /// known to be at `shell` (`outer_read`: the outer command's own output was already read for a peer). `counted`:
    /// `row` is the outer command's `133;C` row, which its nested commands' lines are counted from.
    fn new_nested(&self, row: u32, shell: CaughtShell, outer_read: bool, counted: bool) -> Option<Nested> {
        let line = if counted { self.screen.pin(Cursor { row, col: 0 }).ok().map(|at| (at, 0)) } else { None };
        self.screen.pin(Cursor { row, col: 0 }).ok().map(|scan| Nested {
            scan,
            line,
            in_long_line: false,
            prompt: None,
            held: None,
            left_unspent: 0,
            cursor_line: None,
            outer_end: None,
            shell,
            outer_read,
        })
    }

    /// Drop the screen, and with it the scrollback, for a fresh, empty one of the same size (SR-5, RAV-83). The old
    /// one goes on this thread, the only one its terminal may be used from, and its allocator zeroises what it held.
    ///
    /// Capture carries on: a caught shell's command held back is filed first, as it would be once output went quiet.
    /// A command still running keeps running and is filed when it ends, with only what it prints after the wipe, as
    /// cut short. Commands a caught shell inside it had started are lost with the screen; where the caught shell is
    /// (`Nested::shell`) isn't, since the shell is still there.
    ///
    /// No fresh screen could be built (out of memory, a libghostty-vt error): the old one goes all the same, and the
    /// session keeps no screen until `rebuild` makes one. Its shell runs on (a wipe never ends one); a command running
    /// is lost with the screen.
    fn wipe(&mut self) {
        self.release_held();
        if !self.faults.wipe_delay.is_zero() {
            std::thread::sleep(self.faults.wipe_delay);
        }
        let fresh = self.build_screen();
        let running = self.open.output.take().map(|(command, _)| command);
        let prompt = std::mem::take(&mut self.open.prompt);
        let output_shown = self.open.output_shown.take();
        let caught = self.open.nested.as_ref().map(|nested| (nested.shell.clone(), nested.outer_read));
        // The pins first: they belong to the old screen's terminal.
        self.open = OpenCommand::default();
        self.set_screen(fresh);
        if let Some(command) = running
            && !self.screen.is_empty()
        {
            let top = Cursor { row: 0, col: 0 };
            let (shell, outer_read) = caught.unwrap_or_else(|| (CaughtShell::inside(command.clone()), false));
            self.open = OpenCommand {
                prompt,
                output: self.screen.pin(top).ok().map(|start| (command, start)),
                output_shown,
                // The pane's rows hold what the wipe dropped: no line counted from here is on them.
                nested: self.new_nested(0, shell, outer_read, false),
                wiped: true,
                ..OpenCommand::default()
            };
        }
    }

    /// A fresh, empty screen at the session's size, or `None` when one can't be built.
    fn build_screen(&self) -> Option<Screen> {
        if self.faults.fresh_screens_fail.load(Ordering::Relaxed) {
            return None;
        }
        Screen::with_scrollback(self.size.cols(), self.size.rows(), self.scrollback).ok()
    }

    /// Put `screen` in the slot, dropping, and so zeroising, whatever was there.
    fn set_screen(&mut self, screen: Option<Screen>) {
        *locked(&self.memory) = screen.as_ref().map_or_else(Arc::default, Screen::memory);
        drop(std::mem::replace(&mut self.screen.0, screen));
    }

    /// With no screen, try to build one: output from then on shows and is captured again.
    fn rebuild(&mut self) {
        if self.screen.is_empty() {
            let fresh = self.build_screen();
            if fresh.is_some() {
                self.set_screen(fresh);
            }
        }
    }

    /// Read what the open command printed since the last scan for a caught shell's prompts, and file each nested
    /// command the next prompt ends. `quiet`: how long output has been quiet; unless `Quiet::No`, the cursor's own line
    /// is read too.
    /// Nothing is read while a full-screen program has the alternate screen up.
    ///
    /// `now` is what had been typed by the moment the screen is read as of: when the output just fed was read from the
    /// PTY, or, read with none waiting, now. So every count compared here, and the one `end_nested` compares them with,
    /// is taken at the same point in the output, however late this thread gets to it (RAV-191).
    fn scan_nested(&mut self, quiet: Quiet, now: Typed) {
        let Some(mut nested) = self.open.nested.take() else { return };
        if !self.screen.is_alternate().unwrap_or(true) {
            // Positions only fail on a screen too broken to read: then nothing more is split.
            let _ = self.scan_lines(&mut nested, quiet, now);
        }
        self.open.nested = Some(nested);
    }

    fn scan_lines(&mut self, nested: &mut Nested, quiet: Quiet, now: Typed) -> TerminalResult<()> {
        let cursor = self.screen.cursor()?;
        // The scan's start trimmed away: read what's left.
        let scanned = self.screen.row_of(&nested.scan)?.unwrap_or(0);
        let mut from = scanned;
        if nested.in_long_line {
            while from < cursor.row && self.screen.is_wrapped(from)? {
                from += 1;
            }
            if from == cursor.row {
                nested.scan = self.screen.pin(Cursor { row: from, col: 0 })?;
                return self.note_cursor_line(nested, cursor, cursor.row, now);
            }
            from += 1;
            nested.in_long_line = false;
        }
        // Where the cursor's line starts, looked for no further back than a prompt line can be long.
        let mut start = cursor.row;
        while start > from && cursor.row - start < LONG_LINE_ROWS && self.screen.is_wrapped(start - 1)? {
            start -= 1;
        }
        let long = start > from && self.screen.is_wrapped(start - 1)?;
        let mut lines = self.screen.lines(from, start)?;
        if long {
            // The long line's head: it is no prompt, and the rest of it is skipped.
            lines.pop();
        }
        let complete = lines.len();
        if quiet != Quiet::No && !long {
            lines.extend(self.screen.lines(start, cursor.row + 1)?.into_iter().take(1));
        }
        // The cursor's line when last seen, if text had been printed on it by then.
        let seen_line = match &nested.cursor_line {
            Some(line) if !line.blank => self.screen.row_of(&line.at)?.map(|row| (row, line.typed)),
            _ => None,
        };
        // Keys typed since the cursor's line, when last seen, got its first text: text after a bare prompt there that
        // they cover was typed at it (RAV-189).
        let typed = seen_line.map(|(row, at)| (row, now.keys.saturating_sub(at.keys)));
        let quiet = if lines.len() > complete { quiet } else { Quiet::No };
        let found = prompts::caught_shell_prompts(&lines, quiet, typed);
        // A listener says where the shell connected from before the shell's first prompt: only the outer command's own
        // output is read for it, never what the caught shell prints.
        if !nested.outer_read {
            let first_prompt = found.first().map_or(u32::MAX, |&(row, _)| row);
            nested.shell.peer =
                lines[..complete].iter().take_while(|line| line.row < first_prompt).find_map(|line| listener::peer(&line.text));
            nested.outer_read = nested.shell.peer.is_some() || !found.is_empty();
        }
        for (row, line_row) in found {
            // A prompt was printed as the first text on the cursor's line when a scan last saw it, or within this read.
            // Keys typed after that scan and before this read were typed before it showed, so ahead of it. Keys typed
            // after it are for it even while their echo hasn't come yet, as when the cursor's line is read only once
            // output goes quiet (RAV-191).
            let printed = match seen_line {
                Some((seen, at)) if seen == line_row => at,
                _ => now,
            };
            self.nested_prompt(nested, row, printed);
        }
        // Something typed at the latest prompt, still the cursor's line: it is the owner's now, so no Enter typed ahead
        // is left for the prompts to come. A held command still waits, for a reprint (Ctrl-C, Tab-Tab) may follow. Once
        // the cursor has left it, keys may be for a prompt not read yet, which judges them itself.
        if let Some(open) = &nested.prompt
            && now.keys > open.typed.keys
            && self.screen.row_of(&open.at)? == Some(start)
        {
            if let Some(held) = &mut nested.held {
                held.unspent = 0;
            }
            nested.left_unspent = 0;
        }
        // Next time, from the cursor's line, or the Kali header above it, still waiting for its prompt line.
        let next = match &lines[..complete] {
            _ if long => cursor.row,
            [.., header] if prompts::kali_prompt_header(&header.text).is_some() => header.row,
            _ => start,
        };
        nested.in_long_line = long;
        if next != scanned {
            nested.scan = self.screen.pin(Cursor { row: next, col: 0 })?;
        }
        self.note_cursor_line(nested, cursor, start, now)
    }

    /// What has been typed into the shell so far.
    fn typed(&self) -> Typed {
        self.typing.now()
    }

    /// Note what had been typed when the first text was printed on the cursor's line, starting on row `start`: when the
    /// cursor reaches a line, or, if it is blank then, once text is printed on it. So a prompt printed on a line the
    /// cursor reached earlier is read as printed after the keys typed in between, not before them.
    fn note_cursor_line(&self, nested: &mut Nested, cursor: Cursor, start: u32, now: Typed) -> TerminalResult<()> {
        let blank = cursor.row == start && cursor.col == 0;
        let noted = match &nested.cursor_line {
            Some(line) => self.screen.row_of(&line.at)?.map(|row| (row, line.blank)),
            None => None,
        };
        match noted {
            Some((row, true)) if row == start && !blank => {
                if let Some(line) = &mut nested.cursor_line {
                    line.typed = now;
                    line.blank = false;
                }
            }
            Some((row, _)) if row == start => {}
            _ => nested.cursor_line = Some(CursorLine { at: self.screen.pin(Cursor { row: start, col: 0 })?, typed: now, blank }),
        }
        Ok(())
    }

    /// A caught shell's prompt starts on screen row `row`, printed once `typed` had been typed. If Enter was
    /// typed after the open nested command's prompt appeared and before this one, this one ends it; if not, this one is
    /// the same prompt printed again and takes its place. A prompt read again changes nothing.
    ///
    /// The command it ends is held back, with the Enters typed for it past the one that ran it unspent, and runs on to
    /// each prompt that doesn't end it, so the text before a reprint stays in its output (RAV-168). A prompt with no new
    /// Enter, and nothing typed at the one before, spends one of those Enters if any are left; one that follows keys typed
    /// there (a Ctrl-C or Tab-Tab reprint) leaves none. With no command held but Enters typed ahead left
    /// (`Nested::left_unspent`), such a prompt files the one before on its own.
    fn nested_prompt(&mut self, nested: &mut Nested, row: u32, typed: Typed) {
        if let Some(open) = nested.prompt.take() {
            if self.screen.row_of(&open.at).ok().flatten().is_some_and(|open_row| row <= open_row) {
                nested.prompt = Some(open);
                return;
            }
            let end = Cursor { row, col: 0 };
            if typed.enters > open.typed.enters {
                let open_start = self.line_start(&open.at);
                self.file_held(nested, open_start);
                nested.left_unspent = 0;
                nested.held = Some(HeldCommand { at: open.at, unspent: typed.enters - open.typed.enters - 1 });
            } else if let Some(held) = &mut nested.held {
                held.unspent = if typed.keys > open.typed.keys { 0 } else { held.unspent.saturating_sub(1) };
            } else if typed.keys > open.typed.keys {
                nested.left_unspent = 0;
            } else if nested.left_unspent > 0 {
                nested.left_unspent -= 1;
                self.file_nested(nested, open.at, end);
            }
        }
        nested.prompt = self.screen.pin(Cursor { row, col: 0 }).ok().map(|at| OpenPrompt { at, typed });
    }

    /// Where the line `at` is on starts: the screen's first row once it was trimmed away, so a held command before it
    /// is filed with nothing left, marked cut short.
    fn line_start(&self, at: &Pin) -> Cursor {
        Cursor { row: self.screen.row_of(at).ok().flatten().unwrap_or(0), col: 0 }
    }

    /// File the held command, if there is one, running up to `end`.
    fn file_held(&mut self, nested: &mut Nested, end: Cursor) {
        if let Some(held) = nested.held.take() {
            self.file_nested(nested, held.at, end);
        }
    }

    /// File a nested command, from its prompt line `at` up to `end`, with where the caught shell is: a prompt that names
    /// a host moves it there. Commands are filed in the order their prompts came. The first one filed marks where the
    /// outer command's own output ends.
    fn file_nested(&mut self, nested: &mut Nested, at: Pin, end: Cursor) {
        let text = self.screen.text_from(&at, end).unwrap_or_else(|_| PinnedText { text: String::new(), cut_short: true });
        let command = prompts::split_command(&text.text);
        if let Some(host) = prompts::prompt_host(&command.prompt) {
            nested.shell.prompt_host = Some(host);
        }
        // The lines before its output: its prompt's (a Kali header's too), or none when no prompt was read there.
        let prompt_lines = if command.prompt.is_empty() { 0 } else { command.prompt.split('\n').count() as u64 };
        let first_line = self.line_of(nested, &at).map(|line| line + prompt_lines);
        let shown_nested = match (self.open.output_shown, self.stream, first_line) {
            (Some((attach, outer_start)), Some((now, drawn_by)), Some(first_line)) if attach == now && !text.cut_short => {
                Some(ShownNested { attach, outer_start, first_line, drawn_by })
            }
            _ => None,
        };
        let finished = FinishedCommand {
            prompt: command.prompt,
            command: command.command,
            output: command.output,
            output_cut_short: text.cut_short,
            exit_code: None,
            shown: None,
            shown_nested,
            caught_shell: Some(nested.shell.clone()),
        };
        nested.outer_end.get_or_insert(at);
        self.capture.finished(&self.info, &finished);
    }

    /// The logical line `at`'s row is on, counted from the outer command's `133;C` row, going on from the last count:
    /// nested commands are filed in the order their prompts came, so each count reads only the rows since the last.
    /// `None`, from then on, once it can't be counted.
    fn line_of(&self, nested: &mut Nested, at: &Pin) -> Option<u64> {
        let (from, line) = nested.line.take()?;
        let from = self.screen.row_of(&from).ok().flatten()?;
        let to = self.screen.row_of(at).ok().flatten()?;
        if to < from {
            return None;
        }
        let mut line = line;
        for row in from..to {
            if !self.screen.is_wrapped(row).ok()? {
                line += 1;
            }
        }
        nested.line = Some((self.screen.pin(Cursor { row: to, col: 0 }).ok()?, line));
        Some(line)
    }

    /// Whether a caught shell's command is held back.
    fn holds_nested(&self) -> bool {
        self.open.nested.as_ref().is_some_and(|nested| nested.held.is_some())
    }

    /// File a held caught-shell command up to its last prompt: output went quiet there, or the session is ending, so it
    /// runs no further and is never lost. The Enters typed ahead it hadn't spent are left for the prompts still to come.
    fn release_held(&mut self) {
        let Some(mut nested) = self.open.nested.take() else { return };
        if let Some(open) = &nested.prompt
            && let Some(unspent) = nested.held.as_ref().map(|held| held.unspent)
        {
            let end = self.line_start(&open.at);
            self.file_held(&mut nested, end);
            nested.left_unspent = unspent;
        }
        self.open.nested = Some(nested);
    }

    /// The session is ending, and no more output comes: a prompt waiting on the cursor's line is read now, though a slow
    /// session thread hasn't read it yet (RAV-191), and the held command, with whatever that prompt ended, is filed.
    fn end_session(&mut self) {
        self.scan_nested(Quiet::ForABarePrompt, self.typed());
        self.release_held();
    }

    /// The outer command ended at the cursor: file its caught shell's last command if Enter was typed at its prompt
    /// (not when the shell was left with Ctrl-C), and say where the outer command's own output ends. A held command
    /// runs to that last prompt, and the last one is filed too if an Enter typed ahead ran it (`id⏎exit⏎`), unless
    /// Ctrl-C was typed once it showed: then the shell was left with Ctrl-C, whatever the Enters left unspent, and
    /// whether or not a scan saw the `^C` before the cursor left the prompt's line. Any other key typed since went to
    /// the outer shell, or after the typed-ahead line in the shell's input, and changes nothing (RAV-191).
    ///
    /// Both counts are taken as of a read from the PTY: the prompt's when it was read, this one when the outer
    /// command's end was, so keys typed after it, before a slow session thread gets to it, count for nothing.
    fn end_nested(&mut self, mut nested: Nested) -> NestedEnd {
        let now = self.read_typed;
        if let Some(open) = nested.prompt.take() {
            let typed_ahead = now.interrupts == open.typed.interrupts
                && (nested.left_unspent > 0 || nested.held.as_ref().is_some_and(|held| held.unspent > 0));
            let open_start = self.line_start(&open.at);
            self.file_held(&mut nested, open_start);
            if (now.enters > open.typed.enters || typed_ahead)
                && let Ok(at) = self.screen.cursor()
            {
                self.file_nested(&mut nested, open.at, at);
            }
        }
        match nested.outer_end.map(|end| self.screen.row_of(&end).ok().flatten()) {
            None => NestedEnd::NoCaughtShell,
            Some(Some(row)) => NestedEnd::OuterEndsAt(row),
            Some(None) => NestedEnd::OuterEndTrimmed,
        }
    }
}

fn run(mut session: SessionThread) {
    let mut pending: Vec<u8> = Vec::new();
    let mut batch_started: Option<Instant> = None;
    let mut eof = false;
    let mut exit: Option<(Option<i32>, Instant)> = None;
    // When output last arrived while a command runs: once it has been quiet for a batch interval, the cursor's line is
    // read for a caught shell's prompt waiting there.
    let mut quiet_since: Option<Instant> = None;
    // The same, until the cursor's line is read for a bare prompt waiting there: quiet for `BARE_PROMPT_QUIET`.
    let mut bare_quiet_since: Option<Instant> = None;
    // When output last arrived while a caught shell's command is held back (`Nested`): quiet for `HELD_QUIET`, it is
    // filed.
    let mut held_since: Option<Instant> = None;
    // When the last output was read from the PTY.
    let mut last_read = Instant::now();
    let late = session.faults.quiet_delay;
    loop {
        let now = Instant::now();
        let deadlines = [
            batch_started.map(|t| t + BATCH_INTERVAL),
            exit.map(|(_, t)| t + EXIT_DRAIN),
            quiet_since.map(|t| t + BATCH_INTERVAL + late),
            bare_quiet_since.map(|t| t + BARE_PROMPT_QUIET + late),
            held_since.map(|t| t + HELD_QUIET + late),
        ];
        let wait = deadlines.into_iter().flatten().min().map(|t| t.saturating_duration_since(now));
        let message = match wait {
            Some(wait) => session.rx.recv_timeout(wait),
            None => session.rx.recv().map_err(|_| RecvTimeoutError::Disconnected),
        };
        // Nothing is waiting: quiet so far is quiet. Any other message comes back here at once, with no wait, if a
        // deadline has passed, and output waiting is read for the quiet before it first.
        let timed_out = matches!(message, Err(RecvTimeoutError::Timeout));
        match message {
            Ok(Message::Output(bytes, read_at, typed)) => {
                session.rebuild();
                // With no screen yet, output can't be shown or captured: it goes nowhere.
                if session.screen.is_empty() {
                    continue;
                }
                session.read_typed = typed;
                // Quiet is timed by when output was read, not by when this thread got to it: one that wakes late, on a
                // loaded machine, with more output already waiting, still reads what waited through the quiet before it
                // (RAV-191).
                let quiet_for = |since: Option<Instant>, wait| since.is_some_and(|t| read_at.saturating_duration_since(t) >= wait);
                if quiet_for(bare_quiet_since, BARE_PROMPT_QUIET) {
                    session.scan_nested(Quiet::ForABarePrompt, typed);
                } else if quiet_for(quiet_since, BATCH_INTERVAL) {
                    session.scan_nested(Quiet::ForABatch, typed);
                }
                if held_since.is_some_and(|t| read_at.saturating_duration_since(t) >= HELD_QUIET) {
                    session.release_held();
                }
                session.feed(&bytes, &mut pending);
                batch_started.get_or_insert_with(Instant::now);
                quiet_since = session.open.nested.is_some().then_some(read_at);
                bare_quiet_since = quiet_since;
                held_since = None;
                last_read = read_at;
            }
            Ok(Message::Eof) => eof = true,
            Ok(Message::Exited(code)) => exit = Some((code, Instant::now())),
            Ok(Message::Attach(mut sink, attach, blank)) => {
                // The redraw already holds whatever was waiting to go out.
                pending.clear();
                batch_started = None;
                session.rebuild();
                if session.screen.is_empty() {
                    // Nothing to redraw: the pane shows a notice, and output from the next screen on.
                    let _ = blank.send(true);
                    session.sink = Some(sink);
                    session.stream = Some((attach, 0));
                    continue;
                }
                let _ = blank.send(false);
                // libghostty-vt redraws what it was fed, links, titles and the rest: the redraw is filtered too.
                let snapshot = OutputFilter::filter_all(&session.screen.vt_snapshot().unwrap_or_default());
                if sink.send(snapshot) {
                    session.sink = Some(sink);
                    session.stream = Some((attach, 0));
                }
            }
            Ok(Message::Resize(size)) => {
                session.size = size;
                let _ = session.screen.resize(size.cols(), size.rows());
            }
            Ok(Message::PlainText(reply)) => {
                let _ = reply.send(session.screen.plain_text().unwrap_or_default());
            }
            Ok(Message::ActiveRows(reply)) => {
                let _ = reply.send(session.screen.active_rows().unwrap_or_default());
            }
            Ok(Message::Snapshot(reply)) => {
                session.rebuild();
                let snapshot = session.screen.vt_snapshot().ok().map(|vt| Snapshot {
                    // Filtered as the attach's redraw is.
                    vt: Zeroizing::new(OutputFilter::filter_all(&vt)),
                    cols: session.size.cols(),
                    rows: session.size.rows(),
                });
                let _ = reply.send(snapshot);
            }
            Ok(Message::Wipe) => {
                // Output still waiting to go out came from the old screen: it goes with it. So does the renderer: a
                // wipe comes with a lock, which drops the webview's panes, and they reattach, redrawn from the fresh
                // screen, on unlock.
                pending.clear();
                session.sink = None;
                session.stream = None;
                batch_started = None;
                quiet_since = None;
                bare_quiet_since = None;
                held_since = None;
                session.wipe();
            }
            Ok(Message::Close) | Err(RecvTimeoutError::Disconnected) => {
                session.end_session();
                return;
            }
            Err(RecvTimeoutError::Timeout) => {}
        }

        if timed_out && bare_quiet_since.is_some_and(|t| t.elapsed() >= BARE_PROMPT_QUIET + late) {
            quiet_since = None;
            bare_quiet_since = None;
            session.scan_nested(Quiet::ForABarePrompt, session.typed());
        } else if timed_out && quiet_since.is_some_and(|t| t.elapsed() >= BATCH_INTERVAL + late) {
            quiet_since = None;
            session.scan_nested(Quiet::ForABatch, session.typed());
        }
        if timed_out && held_since.is_some_and(|t| t.elapsed() >= HELD_QUIET + late) {
            session.release_held();
        }
        // Counted from the last output, which the scans above may just have made a command held back for.
        held_since = if session.holds_nested() { held_since.or(Some(last_read)) } else { None };
        let due = batch_started.is_some_and(|t| t.elapsed() >= BATCH_INTERVAL) || pending.len() >= BATCH_MAX_BYTES;
        if due || (exit.is_some() && eof) {
            flush(&mut session.sink, &mut pending);
            batch_started = None;
            if session.sink.is_none() {
                session.stream = None;
            }
        }
        if let Some((code, at)) = exit
            && (eof || at.elapsed() >= EXIT_DRAIN)
        {
            flush(&mut session.sink, &mut pending);
            // The shell ended with a caught shell's command still held: it is filed, not lost.
            session.end_session();
            // Gone already if the session was closed: then nobody needs telling.
            let removed = locked(&session.sessions).remove(&session.info.id).is_some();
            if removed {
                session.events.exited(&session.info, code);
            }
            return;
        }
    }
}

fn flush(sink: &mut Option<Box<dyn OutputSink>>, pending: &mut Vec<u8>) {
    if pending.is_empty() {
        return;
    }
    let bytes = std::mem::take(pending);
    if let Some(out) = sink
        && !out.send(bytes)
    {
        // The webview is gone; output keeps landing in the Screen until one reattaches.
        *sink = None;
    }
}

#[cfg(test)]
mod tests {
    use super::enter_presses;

    #[test]
    fn enter_presses_count_each_line_typed_or_pasted_once() {
        assert_eq!(enter_presses(b"id"), 0);
        assert_eq!(enter_presses(b"id\r"), 1);
        assert_eq!(enter_presses(b"id\rwhoami\r"), 2);
        assert_eq!(enter_presses(b"\x1b[200~id\r\nwhoami\n\x1b[201~"), 2, "a paste's \\r\\n is one line");
        assert_eq!(enter_presses(b"\n"), 1);
    }
}
