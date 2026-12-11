//! Engagement log: typed entries, host links, screenshot/flag attachments.

use crate::db::{blank_to_none, check_in_engagement, check_scope, delete_by_id, now_ms};
use crate::error::{AppError, AppResult};
use base64::Engine;
use base64::engine::general_purpose::STANDARD;
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;

#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct CommandBlock {
    pub command: String,
    pub output: String,
    #[serde(default)]
    pub shell: Option<String>,
    /// Pasted at a bare `#` prompt: a root shell whose prompt names no user. Absent when false.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub root: Option<bool>,
}

/// Stored as JSON in `log_entries.content`; the tag equals the `kind` column.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase", rename_all_fields = "camelCase")]
pub enum LogContent {
    Command { blocks: Vec<CommandBlock> },
    Screenshot { attachment_id: String, caption: String, file_name: String },
    Http { request: String, #[serde(default)] response: Option<String> },
    Note { text: String },
    /// `proof` is the terminal block the value was read from (`whoami; ip a; cat local.txt`), if pasted.
    Flag {
        flag_kind: String,
        value: String,
        #[serde(default)]
        attachment_id: Option<String>,
        #[serde(default)]
        proof: Option<String>,
    },
}

impl LogContent {
    pub fn kind(&self) -> &'static str {
        match self {
            LogContent::Command { .. } => "command",
            LogContent::Screenshot { .. } => "screenshot",
            LogContent::Http { .. } => "http",
            LogContent::Note { .. } => "note",
            LogContent::Flag { .. } => "flag",
        }
    }
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntry {
    pub id: String,
    pub engagement_id: String,
    pub kind: String,
    pub title: String,
    pub title_edited: bool,
    pub ran_on: Option<String>,
    pub host_ids: Vec<String>,
    pub observations: Option<String>,
    pub returned_nothing: bool,
    pub private: bool,
    pub content: LogContent,
    /// Payloads drawer: which payload this command came from, and the LHOST/LPORT it was built with.
    pub payload_id: Option<String>,
    pub payload_values: Option<BTreeMap<String, String>>,
    /// Capture only: the hosts the entry's save made for new IPs before the entry (docs/specs/terminal.md §7), so a
    /// drain that finishes its interpreters after a reload files them as the save would have, and Undo removes them.
    /// Absent when the save made none.
    #[serde(skip_serializing_if = "Vec::is_empty")]
    pub created_host_ids: Vec<String>,
    pub at: i64,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NewAttachment {
    pub mime: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Attachment {
    pub id: String,
    pub mime: String,
    pub data_base64: String,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct LogEntryInput {
    pub title: String,
    #[serde(default)]
    pub title_edited: bool,
    #[serde(default)]
    pub ran_on: Option<String>,
    #[serde(default)]
    pub host_ids: Vec<String>,
    #[serde(default)]
    pub observations: Option<String>,
    #[serde(default)]
    pub returned_nothing: bool,
    #[serde(default)]
    pub private: bool,
    pub content: LogContent,
    /// On update, `None` keeps the stored value (an edit never wipes where a payload came from); a blank string clears
    /// it, and its `payload_values` with it.
    #[serde(default)]
    pub payload_id: Option<String>,
    #[serde(default)]
    pub payload_values: Option<BTreeMap<String, String>>,
    #[serde(default)]
    pub at: Option<i64>,
    #[serde(default)]
    pub attachment: Option<NewAttachment>,
    /// Capture only (docs/specs/terminal.md §7): the key of the finished command this entry is filed from, stored
    /// with the entry so `by_capture_key` finds it and the command is never filed twice. Ignored on update.
    #[serde(default)]
    pub capture_key: Option<String>,
    /// Capture only: the hosts the save made for new IPs before the entry, stored with it (`LogEntry::created_host_ids`).
    /// Each must be a host of the engagement. Ignored on update.
    #[serde(default)]
    pub created_host_ids: Vec<String>,
}

const COLS: &str = "id, engagement_id, kind, title, title_edited, ran_on, observations, \
    returned_nothing, private, content, at, created_at, updated_at, payload_id, payload_values, created_host_ids";
const MAX_ATTACHMENT: usize = 25 * 1024 * 1024;

fn from_row(r: &Row) -> rusqlite::Result<LogEntry> {
    let json: String = r.get(9)?;
    let content = serde_json::from_str(&json)
        .map_err(|e| rusqlite::Error::FromSqlConversionFailure(9, rusqlite::types::Type::Text, Box::new(e)))?;
    Ok(LogEntry {
        id: r.get(0)?,
        engagement_id: r.get(1)?,
        kind: r.get(2)?,
        title: r.get(3)?,
        title_edited: r.get(4)?,
        ran_on: r.get(5)?,
        host_ids: vec![],
        observations: r.get(6)?,
        returned_nothing: r.get(7)?,
        private: r.get(8)?,
        content,
        payload_id: r.get(13)?,
        payload_values: match r.get::<_, Option<String>>(14)? {
            None => None,
            Some(j) => Some(serde_json::from_str(&j).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(14, rusqlite::types::Type::Text, Box::new(e))
            })?),
        },
        created_host_ids: match r.get::<_, Option<String>>(15)? {
            None => vec![],
            Some(j) => serde_json::from_str(&j).map_err(|e| {
                rusqlite::Error::FromSqlConversionFailure(15, rusqlite::types::Type::Text, Box::new(e))
            })?,
        },
        at: r.get(10)?,
        created_at: r.get(11)?,
        updated_at: r.get(12)?,
    })
}

fn fill_hosts(conn: &Connection, e: &mut LogEntry) -> AppResult<()> {
    let mut st = conn.prepare("SELECT host_id FROM log_entry_hosts WHERE entry_id = ?1 ORDER BY host_id")?;
    e.host_ids = st.query_map([&e.id], |r| r.get(0))?.collect::<Result<Vec<_>, _>>()?;
    Ok(())
}

fn get(conn: &Connection, id: &str) -> AppResult<LogEntry> {
    let mut e = conn.query_row(&format!("SELECT {COLS} FROM log_entries WHERE id = ?1"), [id], from_row).optional()?.ok_or(AppError::NotFound)?;
    fill_hosts(conn, &mut e)?;
    Ok(e)
}

/// Newest `at` first.
pub fn list(conn: &Connection, engagement_id: &str) -> AppResult<Vec<LogEntry>> {
    let mut st = conn.prepare(&format!(
        "SELECT {COLS} FROM log_entries WHERE engagement_id = ?1 ORDER BY at DESC, created_at DESC, rowid DESC"
    ))?;
    let mut rows = st.query_map([engagement_id], from_row)?.collect::<Result<Vec<_>, _>>()?;
    for e in &mut rows {
        fill_hosts(conn, e)?;
    }
    Ok(rows)
}

pub(crate) fn check_title(t: &str) -> AppResult<String> {
    let t = t.trim().to_string();
    if t.is_empty() || t.chars().count() > 300 {
        return Err(AppError::validation("title", "title must be 1-300 characters"));
    }
    Ok(t)
}

pub(crate) fn check_content(c: &LogContent) -> AppResult<()> {
    let bad = |m: &str| Err(AppError::validation("content", m));
    match c {
        LogContent::Command { blocks } => {
            if blocks.is_empty() || blocks.iter().any(|b| b.command.trim().is_empty()) {
                return bad("a command entry needs at least one non-empty command");
            }
        }
        LogContent::Note { text } if text.trim().is_empty() => return bad("note text is required"),
        LogContent::Http { request, .. } if request.trim().is_empty() => return bad("request is required"),
        LogContent::Flag { flag_kind, .. } if !matches!(flag_kind.as_str(), "local" | "proof") => {
            return bad("flagKind must be local or proof");
        }
        _ => {}
    }
    Ok(())
}

fn check_hosts(conn: &Connection, engagement_id: &str, ids: &[String]) -> AppResult<Vec<String>> {
    let mut out: Vec<String> = Vec::new();
    for id in ids {
        check_in_engagement(conn, "hosts", engagement_id, id)?;
        if !out.contains(id) {
            out.push(id.clone());
        }
    }
    Ok(out)
}

/// Validates the upload and returns the decoded bytes.
pub(crate) fn decode_attachment(a: &NewAttachment) -> AppResult<Vec<u8>> {
    let bad = |m: &str| AppError::validation("attachment", m);
    if !matches!(a.mime.as_str(), "image/png" | "image/jpeg" | "image/webp" | "image/gif") {
        return Err(bad("attachment must be a png, jpeg, webp or gif image"));
    }
    // Reject oversized input before decoding (4 base64 chars carry 3 bytes).
    if a.data_base64.len() > MAX_ATTACHMENT / 3 * 4 + 8 {
        return Err(bad("attachment is larger than 25 MiB"));
    }
    let bytes = STANDARD.decode(a.data_base64.as_bytes()).map_err(|_| bad("attachment is not valid base64"))?;
    if bytes.len() > MAX_ATTACHMENT {
        return Err(bad("attachment is larger than 25 MiB"));
    }
    Ok(bytes)
}

fn write_hosts(conn: &Connection, entry_id: &str, host_ids: &[String]) -> AppResult<()> {
    for h in host_ids {
        conn.execute("INSERT INTO log_entry_hosts (entry_id, host_id) VALUES (?1, ?2)", params![entry_id, h])?;
    }
    Ok(())
}

pub fn create(conn: &Connection, engagement_id: &str, input: LogEntryInput) -> AppResult<LogEntry> {
    check_scope(conn, engagement_id, None)?;
    let title = check_title(&input.title)?;
    check_content(&input.content)?;
    let host_ids = check_hosts(conn, engagement_id, &input.host_ids)?;
    let created_host_ids = check_hosts(conn, engagement_id, &input.created_host_ids)?;
    // The unique index would refuse it too, but as a database error: this says it is final, so Capture acks it.
    if let Some(key) = blank_to_none(input.capture_key.as_deref())
        && by_capture_key(conn, &key)?.is_some()
    {
        return Err(AppError::Conflict("that command is already filed".into()));
    }
    let mut content = input.content.clone();
    let wants_attachment = matches!(content, LogContent::Screenshot { .. } | LogContent::Flag { .. });
    let attachment = match (&input.attachment, &content) {
        (Some(a), _) if wants_attachment => Some(decode_attachment(a)?),
        (None, LogContent::Screenshot { .. }) => return Err(AppError::validation("attachment", "a screenshot needs an image")),
        (Some(_), _) => return Err(AppError::validation("attachment", "this kind of entry takes no attachment")),
        _ => None,
    };

    let now = now_ms();
    let at = input.at.unwrap_or(now);
    let id = uuid::Uuid::new_v4().to_string();
    let tx = conn.unchecked_transaction()?;
    if let Some(bytes) = attachment {
        let att_id = uuid::Uuid::new_v4().to_string();
        // The entry row comes first so the attachment's FK is satisfied.
        match &mut content {
            LogContent::Screenshot { attachment_id, .. } => *attachment_id = att_id.clone(),
            LogContent::Flag { attachment_id, .. } => *attachment_id = Some(att_id.clone()),
            _ => {}
        }
        insert_entry(&tx, &id, engagement_id, &input, &title, &content, &created_host_ids, at, now)?;
        tx.execute(
            "INSERT INTO attachments (id, engagement_id, entry_id, mime, bytes, size, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![att_id, engagement_id, id, input.attachment.as_ref().unwrap().mime, bytes, bytes.len() as i64, now],
        )?;
    } else {
        // No upload, no attachment: a client-supplied id would point at nothing (or at another entry's image).
        if let LogContent::Flag { attachment_id, .. } = &mut content {
            *attachment_id = None;
        }
        insert_entry(&tx, &id, engagement_id, &input, &title, &content, &created_host_ids, at, now)?;
    }
    write_hosts(&tx, &id, &host_ids)?;
    tx.execute("UPDATE engagements SET last_activity_at = ?2 WHERE id = ?1", params![engagement_id, at])?;
    if let Some(r) = blank_to_none(input.ran_on.as_deref()) {
        crate::engagements::set_last_ran_on(&tx, engagement_id, Some(&r))?;
    }
    tx.commit()?;
    get(conn, &id)
}

#[allow(clippy::too_many_arguments)]
fn insert_entry(
    tx: &Connection,
    id: &str,
    engagement_id: &str,
    input: &LogEntryInput,
    title: &str,
    content: &LogContent,
    created_host_ids: &[String],
    at: i64,
    now: i64,
) -> AppResult<()> {
    let json = serde_json::to_string(content)?;
    let created = if created_host_ids.is_empty() { None } else { Some(serde_json::to_string(created_host_ids)?) };
    tx.execute(
        "INSERT INTO log_entries (id, engagement_id, kind, title, title_edited, ran_on, observations, \
         returned_nothing, private, content, at, created_at, updated_at, payload_id, payload_values, capture_key, \
         created_host_ids) VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,?12,?12,?13,?14,?15,?16)",
        params![
            id,
            engagement_id,
            content.kind(),
            title,
            input.title_edited,
            blank_to_none(input.ran_on.as_deref()),
            blank_to_none(input.observations.as_deref()),
            input.returned_nothing,
            input.private,
            json,
            at,
            now,
            blank_to_none(input.payload_id.as_deref()),
            values_json(&input.payload_values)?,
            blank_to_none(input.capture_key.as_deref()),
            created
        ],
    )?;
    Ok(())
}

fn values_json(v: &Option<BTreeMap<String, String>>) -> AppResult<Option<String>> {
    Ok(v.as_ref().map(serde_json::to_string).transpose()?)
}

/// Full update. The attachment is ignored and the kind cannot change; a stored
/// `attachmentId` is kept regardless of what the client sends.
pub fn update(conn: &Connection, id: &str, input: LogEntryInput) -> AppResult<LogEntry> {
    let old = get(conn, id)?;
    let title = check_title(&input.title)?;
    check_content(&input.content)?;
    if input.content.kind() != old.kind {
        return Err(AppError::validation("content", "an entry's kind cannot change"));
    }
    let host_ids = check_hosts(conn, &old.engagement_id, &input.host_ids)?;
    let mut content = input.content.clone();
    match (&mut content, &old.content) {
        (LogContent::Screenshot { attachment_id, .. }, LogContent::Screenshot { attachment_id: o, .. }) => {
            *attachment_id = o.clone()
        }
        (LogContent::Flag { attachment_id, .. }, LogContent::Flag { attachment_id: o, .. }) => *attachment_id = o.clone(),
        _ => {}
    }
    let json = serde_json::to_string(&content)?;
    // None keeps the stored payload; a blank string clears it, and the values it was built with go with it.
    let payload_id = match input.payload_id.as_deref() {
        None => old.payload_id.clone(),
        Some(_) => blank_to_none(input.payload_id.as_deref()),
    };
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "UPDATE log_entries SET title=?2, title_edited=?3, ran_on=?4, observations=?5, returned_nothing=?6, \
         private=?7, content=?8, at=?9, updated_at=?10, payload_id=?11, payload_values=?12 WHERE id=?1",
        params![
            id,
            title,
            input.title_edited,
            blank_to_none(input.ran_on.as_deref()),
            blank_to_none(input.observations.as_deref()),
            input.returned_nothing,
            input.private,
            json,
            input.at.unwrap_or(old.at),
            now_ms(),
            payload_id,
            match (&payload_id, &input.payload_values) {
                (None, _) => None,
                (Some(_), Some(_)) => values_json(&input.payload_values)?,
                (Some(_), None) => values_json(&old.payload_values)?,
            }
        ],
    )?;
    tx.execute("DELETE FROM log_entry_hosts WHERE entry_id = ?1", [id])?;
    write_hosts(&tx, id, &host_ids)?;
    tx.commit()?;
    get(conn, id)
}

/// The entry Capture filed from the finished command keyed `key`, if there is one: the drain's check that a command
/// whose save outlived a reload is already in the Log. Deleting the entry (Undo) takes its key with it.
pub fn by_capture_key(conn: &Connection, key: &str) -> AppResult<Option<LogEntry>> {
    let id: Option<String> =
        conn.query_row("SELECT id FROM log_entries WHERE capture_key = ?1", [key], |r| r.get(0)).optional()?;
    id.map(|id| get(conn, &id)).transpose()
}

/// Records that the entry's interpreters finished, so Capture never runs them again (docs/specs/terminal.md §7): on
/// its own when they found nothing to file, and inside `extractions::file`'s transaction when they filed something.
/// The first time is kept.
pub fn set_interpreted(conn: &Connection, id: &str) -> AppResult<()> {
    let n = conn.execute("UPDATE log_entries SET interpreted_at = coalesce(interpreted_at, ?2) WHERE id = ?1", params![id, now_ms()])?;
    if n == 0 { Err(AppError::NotFound) } else { Ok(()) }
}

/// Whether the entry's interpreters finished: they found nothing, or they filed an extraction (undone or not). False
/// only when a reload cut them off after the entry was saved, so the drain runs them before the ack. The `EXISTS` arm
/// is for entries filed before migration 0023, whose extraction carries no `interpreted_at`.
pub fn interpreted(conn: &Connection, id: &str) -> AppResult<bool> {
    conn.query_row(
        "SELECT interpreted_at IS NOT NULL OR EXISTS (SELECT 1 FROM extractions WHERE log_entry_id = ?1) \
         FROM log_entries WHERE id = ?1",
        [id],
        |r| r.get(0),
    )
    .optional()?
    .ok_or(AppError::NotFound)
}

pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    delete_by_id(conn, "log_entries", id)
}

/// Retake (design spec §2.3): a flag entry's screenshot becomes `attachment`. A stored one keeps its id, so whatever
/// points at it (the report's figures) shows the new picture; a flag with none gets one. Nothing else changes.
pub fn flag_set_image(conn: &Connection, id: &str, attachment: &NewAttachment) -> AppResult<LogEntry> {
    let old = get(conn, id)?;
    let LogContent::Flag { attachment_id, .. } = &old.content else {
        return Err(AppError::validation("content", "only a flag entry's screenshot can be retaken"));
    };
    let bytes = decode_attachment(attachment)?;
    let tx = conn.unchecked_transaction()?;
    let now = now_ms();
    // A stored id whose row is gone is replaced like a missing one.
    let updated = match attachment_id {
        Some(att) => tx.execute(
            "UPDATE attachments SET mime = ?2, bytes = ?3, size = ?4 WHERE id = ?1 AND entry_id = ?5",
            params![att, attachment.mime, bytes, bytes.len() as i64, id],
        )?,
        None => 0,
    };
    if updated == 0 {
        let att = uuid::Uuid::new_v4().to_string();
        tx.execute(
            "INSERT INTO attachments (id, engagement_id, entry_id, mime, bytes, size, created_at) VALUES (?1,?2,?3,?4,?5,?6,?7)",
            params![att, old.engagement_id, id, attachment.mime, bytes, bytes.len() as i64, now],
        )?;
        let mut content = old.content.clone();
        if let LogContent::Flag { attachment_id, .. } = &mut content {
            *attachment_id = Some(att);
        }
        tx.execute(
            "UPDATE log_entries SET content = ?2, updated_at = ?3 WHERE id = ?1",
            params![id, serde_json::to_string(&content)?, now],
        )?;
    } else {
        tx.execute("UPDATE log_entries SET updated_at = ?2 WHERE id = ?1", params![id, now])?;
    }
    tx.commit()?;
    get(conn, id)
}

pub fn attachment_get(conn: &Connection, id: &str) -> AppResult<Attachment> {
    let (id, mime, bytes) = conn.query_row("SELECT id, mime, bytes FROM attachments WHERE id = ?1", [id], |r| {
        Ok((r.get::<_, String>(0)?, r.get::<_, String>(1)?, r.get::<_, Vec<u8>>(2)?))
    }).optional()?.ok_or(AppError::NotFound)?;
    Ok(Attachment { id, mime, data_base64: STANDARD.encode(bytes) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engagements::{self, EngagementInput};
    use crate::hosts::{self, HostInput};
    use crate::paths::DataPaths;
    use crate::vault::Vault;

    fn unlocked() -> (tempfile::TempDir, Vault) {
        let dir = tempfile::tempdir().unwrap();
        let mut v = Vault::new(DataPaths::for_root(dir.path().to_path_buf()));
        v.create_for_test("correct horse battery").unwrap();
        (dir, v)
    }

    fn eng(c: &Connection) -> String {
        engagements::create(
            c,
            EngagementInput {
                name: "lab".into(),
                kind: "lab".into(),
                client: None,
                sub_label: None,
                scope_cidrs: vec![],
                domain: None,
                starts_at: None,
                ends_at: None,
                timebox_start: None,
                timebox_minutes: None,
            },
        )
        .unwrap()
        .id
    }

    fn host(c: &Connection, e: &str, ip: &str) -> String {
        hosts::create(c, e, HostInput { name: ip.into(), ip: Some(ip.into()), os: None, access: None, dual_homed: None, ad_set: None }).unwrap().id
    }

    fn input(content: LogContent) -> LogEntryInput {
        LogEntryInput {
            title: "  nmap sweep ".into(),
            title_edited: false,
            ran_on: None,
            host_ids: vec![],
            observations: None,
            returned_nothing: false,
            private: false,
            content,
            payload_id: None,
            payload_values: None,
            at: None,
            attachment: None,
            capture_key: None,
            created_host_ids: vec![],
        }
    }

    #[test]
    fn migrates_11_to_12_keeps_rows() {
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch("PRAGMA foreign_keys = ON").unwrap();
        crate::migrations::migrate_with(&mut c, &crate::migrations::MIGRATIONS[..11], &mut |_, _| Ok(())).unwrap();
        c.execute("INSERT INTO engagements (id,name,kind,scope_cidrs,status,created_at,updated_at) VALUES ('e1','x','lab','[]','active',1,1)", []).unwrap();
        c.execute("INSERT INTO log_entries (id,engagement_id,kind,title,content,at,created_at,updated_at) VALUES ('l1','e1','note','old','{\"kind\":\"note\",\"text\":\"t\"}',1,1,1)", []).unwrap();
        let mut calls = 0;
        let out = crate::migrations::migrate_with(&mut c, &crate::migrations::MIGRATIONS[..12], &mut |f, t| {
            assert_eq!((f, t), (11, 12));
            calls += 1;
            Ok(())
        })
        .unwrap();
        assert_eq!((calls, out.to), (1, 12));
        // Read as the v12 schema has it: `get` reads columns later migrations add.
        let e: (String, Option<String>, Option<String>) = c
            .query_row("SELECT title, payload_id, payload_values FROM log_entries WHERE id = 'l1'", [], |r| {
                Ok((r.get(0)?, r.get(1)?, r.get(2)?))
            })
            .unwrap();
        assert_eq!(e, ("old".to_string(), None, None));
    }

    #[test]
    fn log_round_trips_payload_id() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let mut i = input(cmd());
        i.payload_id = Some("nc-exe".into());
        i.payload_values = Some(BTreeMap::from([("LHOST".into(), "192.0.2.10".into()), ("LPORT".into(), "443".into())]));
        let en = create(c, &e, i).unwrap();
        assert_eq!(en.payload_id.as_deref(), Some("nc-exe"));
        let listed = list(c, &e).unwrap();
        assert_eq!(listed[0].payload_values.as_ref().unwrap()["LPORT"], "443");
        // An update that omits them keeps them.
        let up = update(c, &en.id, input(cmd())).unwrap();
        assert_eq!(up.payload_id.as_deref(), Some("nc-exe"));
        assert_eq!(up.payload_values.unwrap()["LHOST"], "192.0.2.10");
        let json = serde_json::to_value(&listed[0]).unwrap();
        assert_eq!(json["payloadId"], "nc-exe");
    }

    #[test]
    fn log_update_clears_payload_id_on_empty_string() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let mut i = input(cmd());
        i.payload_id = Some("nc-exe".into());
        i.payload_values = Some(BTreeMap::from([("LHOST".into(), "192.0.2.10".into())]));
        let en = create(c, &e, i).unwrap();
        // None keeps; a blank string clears the id and the values it was built with.
        let kept = update(c, &en.id, input(cmd())).unwrap();
        assert_eq!(kept.payload_id.as_deref(), Some("nc-exe"));
        let mut clear = input(cmd());
        clear.payload_id = Some("  ".into());
        let cleared = update(c, &en.id, clear).unwrap();
        assert_eq!((cleared.payload_id, cleared.payload_values), (None, None));
        // And it stays cleared on a later edit that omits it.
        let later = update(c, &en.id, input(cmd())).unwrap();
        assert_eq!(later.payload_id, None);
    }

    #[test]
    fn an_entry_records_once_that_its_interpreters_finished() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let en = create(c, &e, input(cmd())).unwrap();
        assert!(!interpreted(c, &en.id).unwrap(), "saved, but its interpreters haven't finished");
        set_interpreted(c, &en.id).unwrap();
        assert!(interpreted(c, &en.id).unwrap());
        let first: i64 = c.query_row("SELECT interpreted_at FROM log_entries WHERE id = ?1", [&en.id], |r| r.get(0)).unwrap();
        c.execute("UPDATE log_entries SET interpreted_at = 1 WHERE id = ?1", [&en.id]).unwrap();
        set_interpreted(c, &en.id).unwrap();
        let kept: i64 = c.query_row("SELECT interpreted_at FROM log_entries WHERE id = ?1", [&en.id], |r| r.get(0)).unwrap();
        assert_eq!(kept, 1, "the first time is kept (was {first})");
        // An edit keeps it.
        update(c, &en.id, input(cmd())).unwrap();
        assert!(interpreted(c, &en.id).unwrap());
        assert!(matches!(interpreted(c, "nope"), Err(AppError::NotFound)));
        assert!(matches!(set_interpreted(c, "nope"), Err(AppError::NotFound)));
    }

    #[test]
    fn a_captured_entry_keeps_its_command_key_until_it_is_deleted() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        assert_eq!(by_capture_key(c, "run-a:1").unwrap(), None);
        let mut i = input(cmd());
        i.capture_key = Some("run-a:1".into());
        let en = create(c, &e, i).unwrap();
        assert_eq!(by_capture_key(c, "run-a:1").unwrap().map(|x| x.id), Some(en.id.clone()));
        assert_eq!(by_capture_key(c, "run-b:1").unwrap(), None, "another run's command 1 is another command");
        // An edit keeps the key, and the same key can't file a second entry.
        update(c, &en.id, input(cmd())).unwrap();
        assert!(by_capture_key(c, "run-a:1").unwrap().is_some());
        let mut again = input(cmd());
        again.capture_key = Some("run-a:1".into());
        assert!(matches!(create(c, &e, again), Err(AppError::Conflict(_))));
        assert_eq!(list(c, &e).unwrap().len(), 1);
        // Undo deletes the entry, and its key with it.
        delete(c, &en.id).unwrap();
        assert_eq!(by_capture_key(c, "run-a:1").unwrap(), None);
        // A pasted entry carries no key.
        create(c, &e, input(cmd())).unwrap();
        let keys: i64 = c.query_row("SELECT count(*) FROM log_entries WHERE capture_key IS NOT NULL", [], |r| r.get(0)).unwrap();
        assert_eq!(keys, 0);
    }

    #[test]
    fn a_captured_entry_keeps_the_hosts_its_save_created() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let made = host(c, &e, "10.0.0.5");
        let mut i = input(cmd());
        i.capture_key = Some("run-a:1".into());
        i.host_ids = vec![made.clone()];
        i.created_host_ids = vec![made.clone(), made.clone()];
        let en = create(c, &e, i).unwrap();
        assert_eq!(en.created_host_ids, vec![made.clone()], "stored once each");
        assert_eq!(by_capture_key(c, "run-a:1").unwrap().unwrap().created_host_ids, vec![made.clone()]);
        assert_eq!(serde_json::to_value(&en).unwrap()["createdHostIds"], serde_json::json!([made.clone()]));
        // An edit keeps them, whatever it sends.
        let mut edit = input(cmd());
        edit.created_host_ids = vec![];
        assert_eq!(update(c, &en.id, edit).unwrap().created_host_ids, vec![made.clone()]);
        // A save that made none stores none, and the entry carries no field.
        let plain = create(c, &e, input(cmd())).unwrap();
        assert!(plain.created_host_ids.is_empty());
        assert!(serde_json::to_value(&plain).unwrap().get("createdHostIds").is_none());
        let stored: Option<String> =
            c.query_row("SELECT created_host_ids FROM log_entries WHERE id = ?1", [&plain.id], |r| r.get(0)).unwrap();
        assert_eq!(stored, None);
        // Only the engagement's own hosts.
        let other = engagements::create(c, EngagementInput {
            name: "other".into(), kind: "lab".into(), client: None, sub_label: None, scope_cidrs: vec![], domain: None,
            starts_at: None, ends_at: None, timebox_start: None, timebox_minutes: None,
        }).unwrap().id;
        let theirs = host(c, &other, "10.0.0.9");
        let mut bad = input(cmd());
        bad.created_host_ids = vec![theirs];
        assert!(create(c, &e, bad).is_err());
    }

    fn cmd() -> LogContent {
        LogContent::Command { blocks: vec![CommandBlock { command: "nmap -sV 10.0.0.5".into(), output: "".into(), shell: None, root: None }] }
    }

    fn shot() -> LogContent {
        LogContent::Screenshot { attachment_id: "client-supplied".into(), caption: "c".into(), file_name: "a.png".into() }
    }

    fn png(data: &[u8]) -> NewAttachment {
        NewAttachment { mime: "image/png".into(), data_base64: STANDARD.encode(data) }
    }

    fn flag(kind: &str) -> LogContent {
        LogContent::Flag { flag_kind: kind.into(), value: "deadbeef".into(), attachment_id: None, proof: None }
    }

    fn field<T: std::fmt::Debug>(r: AppResult<T>) -> String {
        match r {
            Err(AppError::Validation { field, .. }) => field,
            o => panic!("expected validation, got {o:?}"),
        }
    }

    #[test]
    fn create_command_entry_links_hosts_and_bumps_activity() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let h = host(c, &e, "10.0.0.5");
        let mut i = input(cmd());
        i.host_ids = vec![h.clone(), h.clone()];
        i.ran_on = Some(" Kali (VM) ".into());
        i.at = Some(1234);
        let en = create(c, &e, i).unwrap();
        assert_eq!((en.title.as_str(), en.kind.as_str(), en.at), ("nmap sweep", "command", 1234));
        assert_eq!(en.host_ids, vec![h]);
        assert_eq!(en.ran_on.as_deref(), Some("Kali (VM)"));
        let g = engagements::get(c, &e).unwrap();
        assert_eq!((g.last_activity_at, g.last_ran_on.as_deref()), (Some(1234), Some("Kali (VM)")));
        assert_eq!(list(c, &e).unwrap(), vec![en.clone()]);
        let newer = create(c, &e, { let mut i = input(cmd()); i.at = Some(5000); i }).unwrap();
        assert_eq!(list(c, &e).unwrap()[0].id, newer.id);
        // validation
        assert_eq!(field(create(c, &e, { let mut i = input(cmd()); i.title = "  ".into(); i })), "title");
        assert_eq!(field(create(c, &e, input(LogContent::Command { blocks: vec![] }))), "content");
        assert_eq!(field(create(c, &e, input(LogContent::Note { text: " ".into() }))), "content");
        assert_eq!(field(create(c, &e, input(LogContent::Http { request: "".into(), response: None }))), "content");
        assert_eq!(field(create(c, &e, input(flag("root")))), "content");
    }

    #[test]
    fn create_rejects_foreign_host() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let (a, b) = (eng(c), eng(c));
        let hb = host(c, &b, "10.0.0.9");
        let mut i = input(cmd());
        i.host_ids = vec![hb];
        assert_eq!(create(c, &a, i), Err(AppError::NotFound));
        assert!(list(c, &a).unwrap().is_empty());
    }

    #[test]
    fn screenshot_requires_attachment_and_stores_bytes() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        assert_eq!(field(create(c, &e, input(shot()))), "attachment");
        let mut bad = input(shot());
        bad.attachment = Some(NewAttachment { mime: "image/svg+xml".into(), data_base64: STANDARD.encode(b"x") });
        assert_eq!(field(create(c, &e, bad)), "attachment");
        let mut bad = input(shot());
        bad.attachment = Some(NewAttachment { mime: "image/png".into(), data_base64: "!!not base64".into() });
        assert_eq!(field(create(c, &e, bad)), "attachment");
        let mut ok = input(shot());
        ok.attachment = Some(png(&[1, 2, 3, 4]));
        let en = create(c, &e, ok).unwrap();
        let LogContent::Screenshot { attachment_id, .. } = &en.content else { panic!() };
        assert_ne!(attachment_id, "client-supplied");
        let a = attachment_get(c, attachment_id).unwrap();
        assert_eq!(STANDARD.decode(&a.data_base64).unwrap(), vec![1, 2, 3, 4]);
        assert_eq!(a.mime, "image/png");
        let size: i64 = c.query_row("SELECT size FROM attachments WHERE id=?1", [attachment_id], |r| r.get(0)).unwrap();
        assert_eq!(size, 4);
        assert_eq!(attachment_get(c, "nope"), Err(AppError::NotFound));
        // a flag may carry one; a note may not
        let mut f = input(flag("proof"));
        f.attachment = Some(png(&[9]));
        let fe = create(c, &e, f).unwrap();
        assert!(matches!(&fe.content, LogContent::Flag { attachment_id: Some(_), .. }));
        let mut n = input(LogContent::Note { text: "x".into() });
        n.attachment = Some(png(&[9]));
        assert_eq!(field(create(c, &e, n)), "attachment");
        // deleting the entry removes its attachment
        delete(c, &en.id).unwrap();
        assert_eq!(attachment_get(c, attachment_id), Err(AppError::NotFound));
    }

    #[test]
    fn flag_without_upload_ignores_client_attachment_id() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let i = input(LogContent::Flag { flag_kind: "local".into(), value: "deadbeef".into(), attachment_id: Some("forged".into()), proof: None });
        let en = create(c, &e, i).unwrap();
        assert!(matches!(&en.content, LogContent::Flag { attachment_id: None, .. }), "got {:?}", en.content);
    }

    #[test]
    fn flag_set_image_replaces_the_picture_in_place() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let mut f = input(flag("proof"));
        f.attachment = Some(png(&[1]));
        let fe = create(c, &e, f).unwrap();
        let LogContent::Flag { attachment_id: Some(att), .. } = &fe.content else { panic!() };
        let up = flag_set_image(c, &fe.id, &png(&[7, 7])).unwrap();
        // Same id, new bytes: a report figure pointing at it shows the retake.
        assert!(matches!(&up.content, LogContent::Flag { attachment_id: Some(a), .. } if a == att));
        assert_eq!(STANDARD.decode(attachment_get(c, att).unwrap().data_base64).unwrap(), vec![7, 7]);
        let n: i64 = c.query_row("SELECT count(*) FROM attachments WHERE entry_id=?1", [&fe.id], |r| r.get(0)).unwrap();
        assert_eq!(n, 1);
    }

    #[test]
    fn flag_set_image_gives_a_flag_without_one_its_picture() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let fe = create(c, &e, input(flag("local"))).unwrap();
        let up = flag_set_image(c, &fe.id, &png(&[3])).unwrap();
        let LogContent::Flag { attachment_id: Some(att), value, .. } = &up.content else { panic!("got {:?}", up.content) };
        assert_eq!(STANDARD.decode(attachment_get(c, att).unwrap().data_base64).unwrap(), vec![3]);
        let LogContent::Flag { value: was, .. } = &fe.content else { panic!() };
        assert_eq!(value, was);
    }

    #[test]
    fn flag_set_image_refuses_other_kinds_and_bad_images() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let cmd_entry = create(c, &e, input(cmd())).unwrap();
        assert_eq!(field(flag_set_image(c, &cmd_entry.id, &png(&[1]))), "content");
        let fe = create(c, &e, input(flag("proof"))).unwrap();
        let svg = NewAttachment { mime: "image/svg+xml".into(), data_base64: STANDARD.encode(b"x") };
        assert_eq!(field(flag_set_image(c, &fe.id, &svg)), "attachment");
        assert_eq!(flag_set_image(c, "nope", &png(&[1])), Err(AppError::NotFound));
    }

    #[test]
    fn attachment_too_large_rejected() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let mut i = input(shot());
        i.attachment = Some(png(&vec![0u8; MAX_ATTACHMENT + 1]));
        assert_eq!(field(create(c, &e, i)), "attachment");
        let mut i = input(shot());
        i.attachment = Some(png(&vec![0u8; MAX_ATTACHMENT]));
        assert!(create(c, &e, i).is_ok());
    }

    #[test]
    fn update_cannot_change_kind() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let h = host(c, &e, "10.0.0.5");
        let en = create(c, &e, input(cmd())).unwrap();
        assert_eq!(field(update(c, &en.id, input(LogContent::Note { text: "x".into() }))), "content");
        let mut i = input(cmd());
        i.title = "renamed".into();
        i.host_ids = vec![h.clone()];
        i.private = true;
        let u = update(c, &en.id, i).unwrap();
        assert_eq!((u.title.as_str(), u.private, u.host_ids.clone()), ("renamed", true, vec![h]));
        assert_eq!(u.at, en.at);
        assert_eq!(update(c, "nope", input(cmd())), Err(AppError::NotFound));
        // screenshot keeps its stored attachment id
        let mut s = input(shot());
        s.attachment = Some(png(&[1]));
        let se = create(c, &e, s).unwrap();
        let su = update(c, &se.id, input(shot())).unwrap();
        assert_eq!(su.content, se.content);
    }

    #[test]
    fn deleting_proving_entry_keeps_confirmation() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let h = host(c, &e, "10.0.0.5");
        let mut i = input(cmd());
        i.host_ids = vec![h.clone()];
        let en = create(c, &e, i).unwrap();
        let s = crate::services::create(c, &h, crate::services::ServiceInput { port: 80, protocol: None, nmap_service: None, nmap_version: None }).unwrap();
        let s = crate::services::confirm(
            c,
            &s.id,
            crate::services::ConfirmInput { product: "nginx".into(), version: None, entry_id: Some(en.id.clone()) },
        )
        .unwrap();
        assert_eq!(s.confirmed_entry_id.as_deref(), Some(en.id.as_str()));
        delete(c, &en.id).unwrap();
        let s = crate::services::get(c, &s.id).unwrap();
        assert_eq!((s.confirmed_product.as_deref(), s.confirmed_entry_id), (Some("nginx"), None));
        let links: i64 = c.query_row("SELECT COUNT(*) FROM log_entry_hosts", [], |r| r.get(0)).unwrap();
        assert_eq!(links, 0);
        assert_eq!(delete(c, &en.id), Err(AppError::NotFound));
    }

    #[test]
    fn progress_counts_rooted_and_flags() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let e2 = eng(c);
        let (a, b, _z) = (host(c, &e, "10.0.0.1"), host(c, &e, "10.0.0.2"), host(c, &e, "10.0.0.3"));
        host(c, &e2, "10.0.0.1");
        let mk = |kind: &str, hs: &[&String]| {
            let mut i = input(flag(kind));
            i.host_ids = hs.iter().map(|h| (*h).clone()).collect();
            create(c, &e, i).unwrap();
        };
        mk("local", &[&a]);
        mk("local", &[&a]); // duplicate pair counts once
        mk("proof", &[&a]);
        mk("local", &[&b]);
        let p = engagements::progress_all(c).unwrap();
        let pe = &p[&e];
        assert_eq!((pe.hosts_total, pe.hosts_rooted, pe.flags_found, pe.flags_total), (3, 1, 3, 6));
        let p2 = &p[&e2];
        assert_eq!((p2.hosts_total, p2.hosts_rooted, p2.flags_found, p2.flags_total), (1, 0, 0, 2));
    }

    #[test]
    fn content_json_round_trips_each_kind() {
        let kinds = vec![
            cmd(),
            LogContent::Command { blocks: vec![CommandBlock { command: "id".into(), output: "uid=0".into(), shell: Some("bash".into()), root: None }] },
            shot(),
            LogContent::Http { request: "GET / HTTP/1.1".into(), response: Some("200".into()) },
            LogContent::Http { request: "GET /".into(), response: None },
            LogContent::Note { text: "hi".into() },
            LogContent::Flag { flag_kind: "local".into(), value: "v".into(), attachment_id: Some("a".into()), proof: Some("cat local.txt\nv".into()) },
        ];
        for k in kinds {
            let j = serde_json::to_value(&k).unwrap();
            assert_eq!(j["kind"], k.kind());
            assert_eq!(serde_json::from_value::<LogContent>(j).unwrap(), k);
        }
        let j = serde_json::to_value(shot()).unwrap();
        assert!(j.get("attachmentId").is_some() && j.get("fileName").is_some());
        // A root block keeps its flag through the store; a plain one writes no `root` key.
        let root: LogContent = serde_json::from_str(r#"{"kind":"command","blocks":[{"command":"id","output":"uid=0","shell":"sh","root":true}]}"#).unwrap();
        assert_eq!(serde_json::to_value(&root).unwrap()["blocks"][0]["root"], true);
        assert!(serde_json::to_value(cmd()).unwrap()["blocks"][0].get("root").is_none());
        let f: LogContent = serde_json::from_str(r#"{"kind":"flag","flagKind":"proof","value":"x"}"#).unwrap();
        assert_eq!(f, LogContent::Flag { flag_kind: "proof".into(), value: "x".into(), attachment_id: None, proof: None });
        // stored round trip keeps kind column == tag
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let en = create(c, &e, input(LogContent::Http { request: "GET /".into(), response: None })).unwrap();
        let kind: String = c.query_row("SELECT kind FROM log_entries WHERE id=?1", [&en.id], |r| r.get(0)).unwrap();
        assert_eq!(kind, "http");
    }
}
