//! Capture's side in Rust (docs/specs/terminal.md §7, RAV-84): finished commands wait here until the webview files
//! them as Log entries. The filing itself (attribution, the skip list, interpreters, the per-engagement setting) runs
//! in the webview, where the log entry tab's rules already live, so pasted and terminal commands follow one set.
//!
//! The queue is memory only, like the rest of a session's state, and outlives a vault lock: a command that finishes
//! behind the lock waits, and is filed once the vault is open again. `take` empties it, so each command is handed out
//! once.

use std::sync::Mutex;

use serde::Serialize;

use super::session::{FinishedCommand, SessionId, SessionInfo};

/// A finished command waiting to be filed, with the session it ran in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedCommand {
    /// Raven's number for this command, unique while the app runs: what the webview reports it was filed as.
    pub id: u64,
    pub session_id: SessionId,
    pub engagement_id: String,
    /// The host the session is pinned to: what `$RHOST` names. `None` for the engagement alone.
    pub host_id: Option<String>,
    pub prompt: String,
    pub command: String,
    pub output: String,
    pub output_cut_short: bool,
    pub exit_code: i32,
}

/// Finished commands, oldest first, each numbered as it arrives.
#[derive(Default)]
pub struct CaptureQueue {
    inner: Mutex<(u64, Vec<CapturedCommand>)>,
}

impl CaptureQueue {
    /// Queue a finished command; returns its number.
    pub fn push(&self, info: &SessionInfo, finished: &FinishedCommand) -> u64 {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.0 += 1;
        let id = inner.0;
        inner.1.push(CapturedCommand {
            id,
            session_id: info.id.clone(),
            engagement_id: info.engagement_id.clone(),
            host_id: info.host_id.clone(),
            prompt: finished.prompt.clone(),
            command: finished.command.clone(),
            output: finished.output.clone(),
            output_cut_short: finished.output_cut_short,
            exit_code: finished.exit_code,
        });
        id
    }

    /// Every queued command, oldest first, leaving the queue empty.
    pub fn take(&self) -> Vec<CapturedCommand> {
        std::mem::take(&mut self.inner.lock().unwrap_or_else(|e| e.into_inner()).1)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn info(engagement: &str, host: Option<&str>) -> SessionInfo {
        SessionInfo {
            id: SessionId::from(format!("s-{engagement}")),
            engagement_id: engagement.into(),
            host_id: host.map(Into::into),
            host_name: host.map(Into::into),
            cwd: "/tmp".into(),
            shell: "/bin/zsh".into(),
        }
    }

    fn finished(command: &str, exit_code: i32) -> FinishedCommand {
        FinishedCommand {
            prompt: "kali@kali:~$ ".into(),
            command: command.into(),
            output: format!("{command} ran"),
            output_cut_short: false,
            exit_code,
        }
    }

    #[test]
    fn take_hands_out_each_command_once_oldest_first() {
        let q = CaptureQueue::default();
        assert_eq!(q.push(&info("forge", Some("h1")), &finished("nmap -p- $RHOST", 0)), 1);
        assert_eq!(q.push(&info("lab", None), &finished("nxc smb 10.10.11.0/24", 1)), 2);
        let taken = q.take();
        assert_eq!(taken.iter().map(|c| (c.id, c.command.as_str())).collect::<Vec<_>>(), [
            (1, "nmap -p- $RHOST"),
            (2, "nxc smb 10.10.11.0/24")
        ]);
        assert_eq!((taken[0].host_id.as_deref(), taken[1].host_id.as_deref()), (Some("h1"), None));
        assert_eq!(taken[1].exit_code, 1);
        assert!(q.take().is_empty(), "taken commands are gone");
        assert_eq!(q.push(&info("forge", None), &finished("id", 0)), 3, "numbers keep counting after a take");
    }

    #[test]
    fn a_command_serializes_camel_case() {
        let q = CaptureQueue::default();
        q.push(&info("forge", Some("h1")), &FinishedCommand { output_cut_short: true, ..finished("id", 0) });
        let j = serde_json::to_value(&q.take()[0]).unwrap();
        assert_eq!(j["sessionId"], "s-forge");
        assert_eq!(j["engagementId"], "forge");
        assert_eq!(j["hostId"], "h1");
        assert_eq!(j["outputCutShort"], true);
        assert_eq!(j["exitCode"], 0);
    }
}
