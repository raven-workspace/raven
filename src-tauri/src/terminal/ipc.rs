//! The terminal's IPC (docs/specs/terminal.md §5, SR-1): the webview's only way to reach a shell.
//!
//! `spawn`, `write`, `resize` and `close` are the four calls the spec names. `list` and `attach` let a reloaded
//! webview find its engagement's sessions and reattach to them, and `finished_pending` and `finished_ack` hand Capture
//! the commands that finished (§7), and `variables_set` and `variables_get` keep the shell variables Capture remembers
//! with the session (RAV-377); none of them starts a process or reaches a shell's input. The shell, its arguments, folder and environment all come from Rust and the vault, never the webview:
//! `spawn` takes only ids and a size. Output goes over a binary Tauri Channel, batched by the session thread.
//!
//! Each command is allowed by name in `capabilities/default.json`, through the app's ACL manifest in `build.rs`.

use std::sync::mpsc::{self, Sender};
use std::sync::{Arc, Mutex};

use serde::Serialize;
use tauri::ipc::{Channel, InvokeBody, InvokeResponseBody, Request};
use tauri::{AppHandle, Emitter, Manager};

use super::capture::{CaptureQueue, CapturedCommand};
use super::session::{
    Attached, CaptureSink, FinishedCommand, HistorySink, OutputSink, PinnedHost, SessionEvents, SessionId, SessionInfo,
    SessionManager, ShellConfig, SpawnRequest,
};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use super::{Size, TerminalError};
use crate::commands::{VaultState, off_main, with_vault};
use crate::error::{AppError, AppResult};
use crate::vault::Vault;
use crate::folder_protection::{self, DiskEncryptionState};
use crate::engagement_files::CloseOuts;
use crate::{engagements, hosts, settings, terminal_history};

/// The header naming the session a `terminal_write` body is for. The body itself is the raw bytes.
pub const SESSION_HEADER: &str = "raven-session";
/// The event a session's own exit sends, with an `ExitEvent`.
pub const EXIT_EVENT: &str = "terminal-exit";
/// The event a finished command sends once it is queued for Capture, with a `FinishedEvent`: the webview then reads
/// the queue with `terminal_finished_pending`.
pub const FINISHED_EVENT: &str = "terminal-finished";

impl From<TerminalError> for AppError {
    fn from(error: TerminalError) -> Self {
        match error {
            TerminalError::NoSession => AppError::NotFound,
            TerminalError::ZeroSize => AppError::validation("cols", TerminalError::ZeroSize.to_string()),
            other => AppError::Io(other.to_string()),
        }
    }
}

/// The session manager, with the user's login shell, as the app runs it.
pub fn manager(app: &AppHandle, integration_dir: std::path::PathBuf) -> SessionManager {
    SessionManager::new(
        ShellConfig::login(integration_dir),
        Arc::new(VaultHistory::start(app.clone())),
        Arc::new(AppCapture::start(app.clone())),
        Arc::new(AppEvents(app.clone())),
    )
}

/// Capture (terminal spec §7): each finished command is queued and the webview told, so it takes and files it.
struct AppCapture {
    app: AppHandle,
    queue: Arc<CaptureQueue>,
}

impl AppCapture {
    fn start(app: AppHandle) -> Self {
        let queue = Arc::new(CaptureQueue::default());
        app.manage(PendingCaptures(Arc::clone(&queue)));
        AppCapture { app, queue }
    }
}

/// The same queue, for `terminal_finished_pending` and `terminal_finished_ack`.
struct PendingCaptures(Arc<CaptureQueue>);

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct FinishedEvent {
    session_id: SessionId,
    engagement_id: String,
    command_id: u64,
    /// Which attach `output_start` and `output_end`, or `nested`, count in (`FinishedCommand::shown`); all are `None`
    /// when no renderer was attached.
    attach: Option<u64>,
    output_start: Option<u64>,
    output_end: Option<u64>,
    /// For a command a caught shell ran, where it is (`FinishedCommand::shown_nested`, RAV-158); `attach` names the
    /// attach it counts in.
    nested: Option<NestedPlace>,
}

/// `ShownNested`, less the attach `FinishedEvent` gives.
#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct NestedPlace {
    outer_start: u64,
    first_line: u64,
    drawn_by: u64,
}

impl CaptureSink for AppCapture {
    fn finished(&self, info: &SessionInfo, command: &FinishedCommand) {
        let command_id = self.queue.push(info, command);
        let _ = self.app.emit(
            FINISHED_EVENT,
            FinishedEvent {
                session_id: info.id.clone(),
                engagement_id: info.engagement_id.clone(),
                command_id,
                attach: command.shown.map(|s| s.attach).or(command.shown_nested.map(|s| s.attach)),
                output_start: command.shown.and_then(|s| s.output_start),
                output_end: command.shown.map(|s| s.output_end),
                nested: command.shown_nested.map(|s| NestedPlace {
                    outer_start: s.outer_start,
                    first_line: s.first_line,
                    drawn_by: s.drawn_by,
                }),
            },
        );
    }
}

struct ChannelSink(Channel);

impl OutputSink for ChannelSink {
    fn send(&mut self, bytes: Vec<u8>) -> bool {
        self.0.send(InvokeResponseBody::Raw(bytes)).is_ok()
    }
}

#[derive(Clone, Serialize)]
#[serde(rename_all = "camelCase")]
struct ExitEvent {
    session_id: SessionId,
    engagement_id: String,
    exit_code: Option<i32>,
}

struct AppEvents(AppHandle);

impl SessionEvents for AppEvents {
    fn exited(&self, info: &SessionInfo, exit_code: Option<i32>) {
        let _ = self.0.emit(
            EXIT_EVENT,
            ExitEvent { session_id: info.id.clone(), engagement_id: info.engagement_id.clone(), exit_code },
        );
    }
}

/// A typed command line on its way to the vault.
struct QueuedCommand {
    engagement_id: String,
    command: String,
}

/// Command lines waiting to be written to the vault, oldest first.
type Pending = Arc<Mutex<Vec<QueuedCommand>>>;

/// Records typed command lines in the vault from a thread of its own, so a session never waits on the vault
/// lock. While the vault is locked they wait in memory and are written once it is open again.
struct VaultHistory {
    pending: Pending,
    wake: Mutex<Sender<()>>,
}

impl VaultHistory {
    fn start(app: AppHandle) -> Self {
        let pending: Pending = Arc::default();
        let (wake, woken) = mpsc::channel::<()>();
        let queue = Arc::clone(&pending);
        app.manage(PendingHistory(Arc::clone(&pending)));
        let _ = std::thread::Builder::new().name("raven-terminal-history".into()).spawn(move || {
            while woken.recv().is_ok() {
                let state = app.state::<VaultState>();
                let vault = state.lock().unwrap_or_else(|e| e.into_inner());
                write_pending(&vault, &queue);
            }
        });
        VaultHistory { pending, wake: Mutex::new(wake) }
    }
}

impl HistorySink for VaultHistory {
    fn record(&self, engagement_id: &str, command: &str) {
        self.pending.lock().unwrap_or_else(|e| e.into_inner()).push(QueuedCommand {
            engagement_id: engagement_id.into(),
            command: command.into(),
        });
        let _ = self.wake.lock().unwrap_or_else(|e| e.into_inner()).send(());
    }
}

/// The same queue, for `spawn` to write out before it reads the engagement's history.
struct PendingHistory(Pending);

/// Write every waiting command line. Called with the vault lock held, and taking the queue's lock inside it, so a
/// line is either still queued or already in the vault for anyone else holding the vault lock.
fn write_pending(vault: &Vault, pending: &Pending) {
    let Ok(conn) = vault.conn() else { return };
    let lines = std::mem::take(&mut *pending.lock().unwrap_or_else(|e| e.into_inner()));
    for QueuedCommand { engagement_id, command } in lines {
        // An engagement deleted since is the only way this fails: its history goes with it.
        let _ = terminal_history::record(conn, &engagement_id, &command);
    }
}

fn sessions(app: &AppHandle) -> tauri::State<'_, SessionManager> {
    app.state::<SessionManager>()
}

/// A lock's wipe (terminal spec §6, SR-5 and SR-7): the sessions of `engagements`, or every session for `None` (Lock
/// and clear), get a fresh, empty screen, their scrollback dropped and zeroised. Their shells keep running. Each wipe is
/// queued, not waited for: whatever reaches a session after the lock, a reattach after unlock included, comes after it.
pub fn wipe_sessions(app: &AppHandle, engagements: Option<&[String]>) {
    let Some(sessions) = app.try_state::<SessionManager>() else { return };
    match engagements {
        None => sessions.wipe(|_| true),
        Some([]) => 0,
        Some(ids) => sessions.wipe(|info| ids.contains(&info.engagement_id)),
    };
}

/// The engagement's open sessions, oldest first, with whether each is running a command (RAV-119, RAV-238: they
/// block its close-out, and the prompt lists them).
pub fn open_sessions(app: &AppHandle, engagement_id: &str) -> Vec<crate::engagement_files::OpenSession> {
    let Some(sessions) = app.try_state::<SessionManager>() else { return Vec::new() };
    sessions
        .list_with_state(engagement_id)
        .into_iter()
        .map(|(info, running)| crate::engagement_files::OpenSession {
            id: info.id.as_str().to_string(),
            host_name: info.host_name,
            shell: info.shell,
            running_secs: running.map(|d| d.as_secs()),
        })
        .collect()
}

/// Raven is quitting: end every session, its screen dropped and zeroised on its own thread first.
pub fn shutdown(app: &AppHandle) {
    if let Some(sessions) = app.try_state::<SessionManager>() {
        sessions.shutdown();
    }
}

/// Open a session in `engagement_id`, pinned to `host_id` (the Target) or to the engagement alone.
#[tauri::command]
pub async fn terminal_spawn(
    app: AppHandle,
    engagement_id: String,
    host_id: Option<String>,
    cols: u16,
    rows: u16,
    on_output: Channel,
) -> AppResult<SessionInfo> {
    let size = Size::new(cols, rows)?;
    let root = engagements::folder_root()?;
    let lookup = app.clone();
    let request = with_vault(app.clone(), move |v| {
        if let Some(pending) = lookup.try_state::<PendingHistory>() {
            write_pending(v, &pending.0);
        }
        let conn = v.conn()?;
        let engagement = engagements::get(conn, &engagement_id)?;
        let host = match host_id {
            Some(id) => {
                let host = hosts::get(conn, &id)?;
                if host.engagement_id != engagement.id {
                    return Err(AppError::validation("hostId", "that host belongs to another engagement"));
                }
                Some(PinnedHost { id: host.id, name: host.name, ip: host.ip })
            }
            None => None,
        };
        let lhost = Some(settings::get(conn)?.attacker_ip).filter(|ip| !ip.trim().is_empty());
        let (folder, created) = engagements::folder(conn, &root, &engagement.id)?;
        let history = terminal_history::recent(conn, &engagement.id, terminal_history::PRELOAD_LIMIT)?;
        Ok((created, SpawnRequest {
            engagement_id: engagement.id,
            engagement_name: engagement.name,
            host,
            lhost,
            folder,
            history,
            size,
        }))
    })
    .await?;
    let (created, request) = request;
    if created {
        // RAV-118: a new engagement folder goes out of backups, and the disk check runs again for Settings.
        // On its own thread, since `tmutil` can take seconds: the session doesn't wait, and nothing is blocked if it fails.
        let (app, folder) = (app.clone(), request.folder.clone());
        std::thread::spawn(move || {
            if let Err(e) = folder_protection::protect(&folder) {
                eprintln!("raven: could not keep {} out of backups: {e}", folder.display());
            }
            app.state::<DiskEncryptionState>().refresh();
        });
    }
    // Registered under the close-out lock: refused while the engagement's folder is being moved into the vault (RAV-119),
    // and counted by any close-out that starts after.
    off_main(move || {
        let engagement_id = request.engagement_id.clone();
        app.state::<CloseOuts>().unless_closing(&engagement_id, || Ok(sessions(&app).spawn(request, Box::new(ChannelSink(on_output)))?))
    })
    .await
}

/// The engagement's open sessions, oldest first: what a reloaded webview reattaches to.
#[tauri::command]
pub async fn terminal_list(app: AppHandle, engagement_id: String) -> AppResult<Vec<SessionInfo>> {
    Ok(sessions(&app).list(&engagement_id))
}

/// Send a session's output to `on_output` from now on, starting with a redraw of its screen and scrollback. Returns
/// the session with the attach's number, which later `FinishedEvent`s name.
#[tauri::command]
pub async fn terminal_attach(app: AppHandle, session_id: SessionId, on_output: Channel) -> AppResult<Attached> {
    Ok(sessions(&app).attach(&session_id, Box::new(ChannelSink(on_output)))?)
}

/// Type bytes into a session. The body is the raw bytes; the `raven-session` header names the session.
#[tauri::command]
pub async fn terminal_write(app: AppHandle, request: Request<'_>) -> AppResult<()> {
    let session_id: SessionId = request
        .headers()
        .get(SESSION_HEADER)
        .and_then(|value| value.to_str().ok())
        .ok_or_else(|| AppError::validation("session", "no session named"))?
        .to_owned()
        .into();
    let InvokeBody::Raw(bytes) = request.body() else {
        return Err(AppError::validation("body", "write takes raw bytes"));
    };
    let bytes = bytes.clone();
    off_main(move || Ok(sessions(&app).write(&session_id, &bytes)?)).await
}

#[tauri::command]
pub async fn terminal_resize(app: AppHandle, session_id: SessionId, cols: u16, rows: u16) -> AppResult<()> {
    Ok(sessions(&app).resize(&session_id, Size::new(cols, rows)?)?)
}

/// The finished commands waiting for Capture, oldest first. Only while the vault is open, so none of their output
/// reaches a locked webview; behind the lock they keep waiting. Listing removes nothing: see `terminal_finished_ack`.
#[tauri::command]
pub async fn terminal_finished_pending(app: AppHandle) -> AppResult<Vec<CapturedCommand>> {
    let pending = app.state::<PendingCaptures>().0.clone();
    with_vault(app, move |v| {
        v.conn()?;
        Ok(pending.pending())
    })
    .await
}

/// Take finished commands out of Capture's queue once each is filed or deliberately skipped. It reads nothing and
/// needs no vault, so a lock between a save and its acknowledgement can't leave the command to be filed twice.
#[tauri::command]
pub async fn terminal_finished_ack(app: AppHandle, ids: Vec<u64>) -> AppResult<()> {
    app.state::<PendingCaptures>().0.ack(&ids);
    Ok(())
}

/// The session's active screen as libghostty-vt holds it, one string per row: for the developer setting that compares
/// it with what xterm.js drew (RAV-72, `src/engines/terminal/emulatorCompare.ts`). Debug builds only: a release build
/// doesn't register it.
#[cfg(debug_assertions)]
#[tauri::command]
pub async fn terminal_screen_rows(app: AppHandle, session_id: SessionId) -> AppResult<Vec<String>> {
    off_main(move || Ok(sessions(&app).active_rows(&session_id)?)).await
}

/// A session's screen and scrollback as a redraw, for a picture drawn off screen (`terminal_snapshot`).
#[derive(Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SessionSnapshot {
    pub cols: u16,
    pub rows: u16,
    /// The redraw's bytes, as an attaching pane's starts with, in base64.
    pub vt_base64: String,
}

/// A redraw of a session's screen and scrollback, and its size, without attaching: Capture draws a flag's proof
/// screenshot from it when no pane draws the session (design spec §2.3, RAV-308). The pane attached, if any, keeps
/// its output. Only while the vault is open, so no output reaches a locked webview. `None` when the session has no
/// screen (a wipe dropped it and no fresh one could be built yet); after a wipe that built one, the redraw is blank.
#[tauri::command]
pub async fn terminal_snapshot(app: AppHandle, session_id: SessionId) -> AppResult<Option<SessionSnapshot>> {
    let manager = app.clone();
    with_vault(app, move |v| {
        v.conn()?;
        let snapshot = sessions(&manager).snapshot(&session_id)?;
        Ok(snapshot.map(|s| SessionSnapshot { cols: s.cols, rows: s.rows, vt_base64: STANDARD.encode(s.vt.as_slice()) }))
    })
    .await
}

/// The most `terminal_variables_set` keeps for one session. What Capture writes is a few names and addresses.
const VARIABLES_MAX: usize = 64 * 1024;

/// Keep what Capture remembers of a session's shell variables (RAV-377): only values naming a target, as the webview
/// chose them. In memory with the session, never in the vault, so a reloaded webview finds them while the shell lives.
#[tauri::command]
pub async fn terminal_variables_set(app: AppHandle, session_id: SessionId, variables: String) -> AppResult<()> {
    if variables.len() > VARIABLES_MAX {
        return Err(AppError::validation("variables", "too long"));
    }
    Ok(sessions(&app).set_variables(&session_id, variables)?)
}

/// What `terminal_variables_set` kept for a session. Only while the vault is open, as it names engagement targets.
#[tauri::command]
pub async fn terminal_variables_get(app: AppHandle, session_id: SessionId) -> AppResult<String> {
    let manager = app.clone();
    with_vault(app, move |v| {
        v.conn()?;
        Ok(sessions(&manager).variables(&session_id)?.as_str().to_owned())
    })
    .await
}

/// End a session: its shell is hung up and its state dropped.
#[tauri::command]
pub async fn terminal_close(app: AppHandle, session_id: SessionId) -> AppResult<()> {
    Ok(sessions(&app).close(&session_id)?)
}
