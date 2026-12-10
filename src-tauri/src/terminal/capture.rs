//! Capture's side in Rust (docs/specs/terminal.md §7, RAV-84): finished commands wait here until the webview files
//! them as Log entries. The filing itself (attribution, the skip list, interpreters, the per-engagement setting) runs
//! in the webview, where the log entry tab's rules already live, so pasted and terminal commands follow one set.
//!
//! The queue is memory only, like the rest of a session's state, and outlives a vault lock: a command that finishes
//! behind the lock waits, and is filed once the vault is open again. `pending` lists it without removing it; only
//! `ack`, once the webview has filed or skipped it, takes it out, so a lock, a reload or a failed save mid-way leaves
//! it waiting. Each command carries a key unique across app runs, which the entry it is filed as keeps, so a reload
//! between the save and the ack files nothing twice (RAV-139): the drain finds the key in the Log and only acks.

use std::sync::Mutex;

use serde::Serialize;

use super::session::{CaughtShell, FinishedCommand, SessionId, SessionInfo};

/// A finished command waiting to be filed, with the session it ran in.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CapturedCommand {
    /// Raven's number for this command, unique while the app runs: what the webview reports it was filed as.
    pub id: u64,
    /// Unique across app runs: this run's id and `id`. The Log entry the command is filed as keeps it.
    pub key: String,
    pub session_id: SessionId,
    pub engagement_id: String,
    /// The host the session is pinned to: what `$RHOST` names. `None` for the engagement alone.
    pub host_id: Option<String>,
    pub prompt: String,
    pub command: String,
    pub output: String,
    pub output_cut_short: bool,
    /// `None` for a command a caught shell ran: only Raven's own shell reports one.
    pub exit_code: Option<i32>,
    /// Where the caught shell that ran it was, which Capture files it on when its prompt and command line name no
    /// host (RAV-165); `None` for a command Raven's own shell ran.
    pub caught_shell: Option<CaughtShell>,
}

/// Finished commands, oldest first, each numbered as it arrives.
pub struct CaptureQueue {
    /// New each time the app starts, since numbers start again at 1 with it.
    run: String,
    inner: Mutex<(u64, Vec<CapturedCommand>)>,
}

impl Default for CaptureQueue {
    fn default() -> Self {
        CaptureQueue { run: uuid::Uuid::new_v4().to_string(), inner: Mutex::default() }
    }
}

impl CaptureQueue {
    /// Queue a finished command; returns its number.
    pub fn push(&self, info: &SessionInfo, finished: &FinishedCommand) -> u64 {
        let mut inner = self.inner.lock().unwrap_or_else(|e| e.into_inner());
        inner.0 += 1;
        let id = inner.0;
        inner.1.push(CapturedCommand {
            id,
            key: format!("{}:{id}", self.run),
            session_id: info.id.clone(),
            engagement_id: info.engagement_id.clone(),
            host_id: info.host_id.clone(),
            prompt: finished.prompt.clone(),
            command: finished.command.clone(),
            output: finished.output.clone(),
            output_cut_short: finished.output_cut_short,
            exit_code: finished.exit_code,
            caught_shell: finished.caught_shell.clone(),
        });
        id
    }

    /// Every queued command, oldest first. They stay queued until acknowledged.
    pub fn pending(&self) -> Vec<CapturedCommand> {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).1.clone()
    }

    /// Take the commands numbered `ids` out of the queue: they are filed or deliberately skipped. Unknown numbers are
    /// ignored, so acknowledging twice is harmless.
    pub fn ack(&self, ids: &[u64]) {
        self.inner.lock().unwrap_or_else(|e| e.into_inner()).1.retain(|c| !ids.contains(&c.id));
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

    fn finished(command: &str, exit_code: Option<i32>) -> FinishedCommand {
        FinishedCommand {
            prompt: "kali@kali:~$ ".into(),
            command: command.into(),
            output: format!("{command} ran"),
            output_cut_short: false,
            exit_code,
            shown: None,
            shown_nested: None,
            caught_shell: None,
        }
    }

    #[test]
    fn a_command_waits_oldest_first_until_it_is_acknowledged() {
        let q = CaptureQueue::default();
        assert_eq!(q.push(&info("forge", Some("h1")), &finished("nmap -p- $RHOST", Some(0))), 1);
        assert_eq!(q.push(&info("lab", None), &finished("nxc smb 10.10.11.0/24", Some(1))), 2);
        let pending = q.pending();
        assert_eq!(pending.iter().map(|c| (c.id, c.command.as_str())).collect::<Vec<_>>(), [
            (1, "nmap -p- $RHOST"),
            (2, "nxc smb 10.10.11.0/24")
        ]);
        assert_eq!((pending[0].host_id.as_deref(), pending[1].host_id.as_deref()), (Some("h1"), None));
        assert_eq!(pending[1].exit_code, Some(1));
        assert_eq!(q.pending(), pending, "listing removes nothing");
        q.ack(&[1, 99]);
        assert_eq!(q.pending().iter().map(|c| c.id).collect::<Vec<_>>(), [2]);
        q.ack(&[1, 2]);
        assert!(q.pending().is_empty());
        assert_eq!(q.push(&info("forge", None), &finished("id", None)), 3, "numbers keep counting after an ack");
    }

    #[test]
    fn a_command_serializes_camel_case() {
        let q = CaptureQueue::default();
        q.push(&info("forge", Some("h1")), &FinishedCommand { output_cut_short: true, ..finished("id", None) });
        let j = serde_json::to_value(&q.pending()[0]).unwrap();
        assert_eq!(j["sessionId"], "s-forge");
        assert_eq!(j["engagementId"], "forge");
        assert_eq!(j["hostId"], "h1");
        assert_eq!(j["outputCutShort"], true);
        assert_eq!(j["exitCode"], serde_json::Value::Null, "a caught shell's command has no exit code");
        assert_eq!(j["key"], format!("{}:1", q.run));
        assert_eq!(j["caughtShell"], serde_json::Value::Null, "Raven's own shell's command");
    }

    #[test]
    fn a_caught_shells_command_says_where_the_shell_is() {
        let q = CaptureQueue::default();
        let caught_shell = CaughtShell {
            prompt_host: None,
            outer_command: "nc -lvnp 4444".into(),
            peer: Some("192.0.2.6".into()),
        };
        q.push(&info("forge", None), &FinishedCommand { caught_shell: Some(caught_shell), ..finished("id", None) });
        let j = serde_json::to_value(&q.pending()[0]).unwrap();
        assert_eq!(
            j["caughtShell"],
            serde_json::json!({ "promptHost": null, "outerCommand": "nc -lvnp 4444", "peer": "192.0.2.6" })
        );
    }

    #[test]
    fn a_key_is_unique_across_app_runs() {
        let (this_run, next_run) = (CaptureQueue::default(), CaptureQueue::default());
        this_run.push(&info("forge", None), &finished("id", None));
        this_run.push(&info("forge", None), &finished("id", None));
        next_run.push(&info("forge", None), &finished("id", None));
        let (a, b) = (this_run.pending(), next_run.pending());
        assert_eq!((a[0].id, b[0].id), (1, 1), "numbers start again with each run");
        assert_ne!(a[0].key, a[1].key);
        assert_ne!(a[0].key, b[0].key, "the run id tells them apart");
    }
}
