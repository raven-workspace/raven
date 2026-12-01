//! Engagement repository.

use crate::db::{blank_to_none, check_scope, delete_by_id, now_ms};
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};
use std::path::{Path, PathBuf};

/// Whether an engagement row clears terminal history on every lock, as SQL: its own setting, or else its kind's
/// default (only client work clears). The one place that default is written; migration 0024 backfilled the same.
macro_rules! clears_on_lock {
    () => {
        "COALESCE(clear_terminal_on_lock, kind = 'client')"
    };
}

const COLS: &str = concat!(
    "id, name, kind, client, sub_label, scope_cidrs, domain, starts_at, ends_at, ",
    "timebox_start, timebox_minutes, status, created_at, updated_at, last_activity_at, last_ran_on, msf_host_id, ",
    "timebox_paused_ms, timebox_paused_at, COALESCE(capture_on, 1), ",
    clears_on_lock!()
);

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Engagement {
    pub id: String,
    pub name: String,
    pub kind: String,
    pub client: Option<String>,
    pub sub_label: Option<String>,
    pub scope_cidrs: Vec<String>,
    pub domain: Option<String>,
    pub starts_at: Option<i64>,
    pub ends_at: Option<i64>,
    pub timebox_start: Option<i64>,
    pub timebox_minutes: Option<i64>,
    pub status: String,
    pub created_at: i64,
    pub updated_at: i64,
    pub last_activity_at: Option<i64>,
    pub last_ran_on: Option<String>,
    /// The host that holds the Metasploit lock, if any.
    pub msf_host_id: Option<String>,
    /// Exam sims: time the timebox has spent paused, not counting a pause still running.
    pub timebox_paused_ms: i64,
    /// Exam sims: when the running pause began; `None` while the timebox runs.
    pub timebox_paused_at: Option<i64>,
    /// Capture (terminal spec §7): finished terminal commands are filed as Log entries. On by default.
    pub capture_on: bool,
    /// Every lock also wipes the scrollback of this engagement's terminal sessions (terminal spec §6, SR-5 and SR-7).
    /// On by default for client engagements, off for exam sims and labs.
    pub clear_terminal_on_lock: bool,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct EngagementInput {
    pub name: String,
    pub kind: String,
    #[serde(default)]
    pub client: Option<String>,
    #[serde(default)]
    pub sub_label: Option<String>,
    #[serde(default)]
    pub scope_cidrs: Vec<String>,
    #[serde(default)]
    pub domain: Option<String>,
    #[serde(default)]
    pub starts_at: Option<i64>,
    #[serde(default)]
    pub ends_at: Option<i64>,
    #[serde(default)]
    pub timebox_start: Option<i64>,
    #[serde(default)]
    pub timebox_minutes: Option<i64>,
}

pub(crate) fn valid_cidr(s: &str) -> bool {
    let (ip, prefix) = match s.split_once('/') {
        Some((ip, p)) => (ip, Some(p)),
        None => (s, None),
    };
    if let Some(p) = prefix
        && (p.is_empty() || p.len() > 2 || (p.len() > 1 && p.starts_with('0')) || !p.bytes().all(|b| b.is_ascii_digit()) || p.parse::<u8>().map_or(true, |n| n > 32)) {
            return false;
        }
    let parts: Vec<&str> = ip.split('.').collect();
    parts.len() == 4
        && parts.iter().all(|o| !o.is_empty() && o.len() <= 3 && !(o.len() > 1 && o.starts_with('0')) && o.bytes().all(|b| b.is_ascii_digit()) && o.parse::<u16>().is_ok_and(|n| n <= 255))
}

/// A single IPv4 address with no prefix.
pub(crate) fn valid_ipv4(s: &str) -> bool {
    !s.contains('/') && valid_cidr(s)
}

/// Validated, normalised input ready to store.
fn normalise(mut i: EngagementInput) -> AppResult<EngagementInput> {
    i.name = i.name.trim().to_string();
    if i.name.is_empty() || i.name.chars().count() > 120 {
        return Err(AppError::validation("name", "name must be 1-120 characters"));
    }
    if !matches!(i.kind.as_str(), "exam-sim" | "lab" | "client") {
        return Err(AppError::validation("kind", "kind must be exam-sim, lab or client"));
    }
    i.client = blank_to_none(i.client.as_deref());
    i.sub_label = blank_to_none(i.sub_label.as_deref());
    i.domain = blank_to_none(i.domain.as_deref());
    i.scope_cidrs = i.scope_cidrs.iter().map(|c| c.trim().to_string()).collect();
    if let Some(bad) = i.scope_cidrs.iter().find(|c| !valid_cidr(c)) {
        return Err(AppError::validation("scopeCidrs", format!("invalid IPv4 CIDR: {bad}")));
    }
    if let (Some(s), Some(e)) = (i.starts_at, i.ends_at)
        && e < s {
            return Err(AppError::validation("endsAt", "end must not be before start"));
        }
    if i.kind != "exam-sim" {
        i.timebox_start = None;
        i.timebox_minutes = None;
    } else if let Some(m) = i.timebox_minutes
        && !(1..=4320).contains(&m) {
            return Err(AppError::validation("timeboxMinutes", "timebox must be 1-4320 minutes"));
        }
    Ok(i)
}

fn from_row(r: &Row) -> rusqlite::Result<Engagement> {
    let cidrs: String = r.get(5)?;
    Ok(Engagement {
        id: r.get(0)?,
        name: r.get(1)?,
        kind: r.get(2)?,
        client: r.get(3)?,
        sub_label: r.get(4)?,
        scope_cidrs: serde_json::from_str(&cidrs).unwrap_or_default(),
        domain: r.get(6)?,
        starts_at: r.get(7)?,
        ends_at: r.get(8)?,
        timebox_start: r.get(9)?,
        timebox_minutes: r.get(10)?,
        status: r.get(11)?,
        created_at: r.get(12)?,
        updated_at: r.get(13)?,
        last_activity_at: r.get(14)?,
        last_ran_on: r.get(15)?,
        msf_host_id: r.get(16)?,
        timebox_paused_ms: r.get(17)?,
        timebox_paused_at: r.get(18)?,
        capture_on: r.get(19)?,
        clear_terminal_on_lock: r.get(20)?,
    })
}

pub fn list(conn: &Connection) -> AppResult<Vec<Engagement>> {
    let mut st = conn.prepare(&format!(
        "SELECT {COLS} FROM engagements ORDER BY status ASC, COALESCE(last_activity_at, updated_at) DESC, created_at DESC, rowid DESC"
    ))?;
    let rows = st.query_map([], from_row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn get(conn: &Connection, id: &str) -> AppResult<Engagement> {
    conn.query_row(&format!("SELECT {COLS} FROM engagements WHERE id = ?1"), [id], from_row).optional()?.ok_or(AppError::NotFound)
}

pub fn create(conn: &Connection, input: EngagementInput) -> AppResult<Engagement> {
    let i = normalise(input)?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_ms();
    // The scope sync shares the transaction: both land or neither does.
    let tx = conn.unchecked_transaction()?;
    tx.execute(
        "INSERT INTO engagements (id, name, kind, client, sub_label, scope_cidrs, domain, starts_at, ends_at, \
         timebox_start, timebox_minutes, status, created_at, updated_at) \
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?10,?11,'active',?12,?12)",
        params![
            id, i.name, i.kind, i.client, i.sub_label,
            serde_json::to_string(&i.scope_cidrs)?,
            i.domain, i.starts_at, i.ends_at, i.timebox_start, i.timebox_minutes, now
        ],
    )?;
    // Its kind's default, set now so a later change of kind doesn't change it.
    tx.execute(concat!("UPDATE engagements SET clear_terminal_on_lock = ", clears_on_lock!(), " WHERE id = ?1"), params![id])?;
    crate::hosts::sync_scope(&tx, &id, &i.scope_cidrs)?;
    tx.commit()?;
    get(conn, &id)
}

pub fn update(conn: &Connection, id: &str, input: EngagementInput) -> AppResult<Engagement> {
    let i = normalise(input)?;
    let tx = conn.unchecked_transaction()?;
    let json = tx.query_row("SELECT scope_cidrs FROM engagements WHERE id = ?1", params![id], |r| r.get::<_, String>(0)).optional()?.ok_or(AppError::NotFound)?;
    let previous: Vec<String> = serde_json::from_str(&json).unwrap_or_default();
    let n = tx.execute(
        "UPDATE engagements SET name=?2, kind=?3, client=?4, sub_label=?5, scope_cidrs=?6, domain=?7, \
         starts_at=?8, ends_at=?9, timebox_start=?10, timebox_minutes=?11, updated_at=?12, \
         timebox_paused_ms = CASE WHEN ?10 IS NULL OR ?11 IS NULL THEN 0 ELSE timebox_paused_ms END, \
         timebox_paused_at = CASE WHEN ?10 IS NULL OR ?11 IS NULL THEN NULL ELSE timebox_paused_at END \
         WHERE id=?1",
        params![
            id, i.name, i.kind, i.client, i.sub_label,
            serde_json::to_string(&i.scope_cidrs)?,
            i.domain, i.starts_at, i.ends_at, i.timebox_start, i.timebox_minutes, now_ms()
        ],
    )?;
    if n == 0 {
        return Err(AppError::NotFound);
    }
    crate::hosts::sync_scope_added(&tx, id, &previous, &i.scope_cidrs)?;
    tx.commit()?;
    get(conn, id)
}

/// Remembers the machine label last used for a log entry (the capture panel's default).
pub fn set_last_ran_on(conn: &Connection, id: &str, value: Option<&str>) -> AppResult<()> {
    if conn.execute("UPDATE engagements SET last_ran_on = ?2 WHERE id = ?1", params![id, value])? == 0 {
        return Err(AppError::NotFound);
    }
    Ok(())
}

/// Sets or clears the Metasploit lock. The host must belong to the engagement.
pub fn set_msf_host(conn: &Connection, id: &str, host_id: Option<&str>) -> AppResult<Engagement> {
    check_scope(conn, id, host_id)?;
    conn.execute("UPDATE engagements SET msf_host_id = ?2, updated_at = ?3 WHERE id = ?1", params![id, host_id, now_ms()])?;
    get(conn, id)
}

/// Turns "Clear terminal history on every lock" on or off for the engagement (terminal spec §6, SR-5 and SR-7).
pub fn set_clear_terminal_on_lock(conn: &Connection, id: &str, on: bool) -> AppResult<Engagement> {
    if conn.execute("UPDATE engagements SET clear_terminal_on_lock = ?2, updated_at = ?3 WHERE id = ?1", params![id, on, now_ms()])? == 0 {
        return Err(AppError::NotFound);
    }
    get(conn, id)
}

/// The engagements set to clear terminal history on every lock: whose sessions a lock wipes.
pub fn clearing_on_lock(conn: &Connection) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(concat!("SELECT id FROM engagements WHERE ", clears_on_lock!(), " = 1"))?;
    let ids = stmt.query_map([], |r| r.get(0))?.collect::<rusqlite::Result<Vec<String>>>()?;
    Ok(ids)
}

/// Turns Capture on or off for the engagement (terminal spec §7).
pub fn set_capture(conn: &Connection, id: &str, on: bool) -> AppResult<Engagement> {
    if conn.execute("UPDATE engagements SET capture_on = ?2, updated_at = ?3 WHERE id = ?1", params![id, on, now_ms()])? == 0 {
        return Err(AppError::NotFound);
    }
    get(conn, id)
}

/// Pauses or resumes an exam sim's timebox. Pausing an already paused timebox, or resuming a running
/// one, changes nothing. Only a started exam-sim timebox can pause.
pub fn set_timebox_paused(conn: &Connection, id: &str, paused: bool) -> AppResult<Engagement> {
    let e = get(conn, id)?;
    let now = now_ms();
    if paused {
        if e.timebox_paused_at.is_some() {
            return Ok(e);
        }
        match (e.kind.as_str(), e.timebox_start, e.timebox_minutes) {
            ("exam-sim", Some(start), Some(_)) if start <= now => {}
            _ => return Err(AppError::validation("timeboxPaused", "only a started exam-sim timebox can pause")),
        }
        conn.execute("UPDATE engagements SET timebox_paused_at = ?2, updated_at = ?2 WHERE id = ?1", params![id, now])?;
    } else {
        let Some(at) = e.timebox_paused_at else { return Ok(e) };
        conn.execute(
            "UPDATE engagements SET timebox_paused_ms = timebox_paused_ms + ?2, timebox_paused_at = NULL, updated_at = ?3 WHERE id = ?1",
            params![id, (now - at).max(0), now],
        )?;
    }
    get(conn, id)
}

/// Per-engagement host and flag progress. `flags_total` is 2 per host (local + proof).
#[derive(Debug, Clone, Default, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Progress {
    pub hosts_total: i64,
    pub hosts_rooted: i64,
    pub flags_found: i64,
    pub flags_total: i64,
}

/// Exam sims count the AD set (every host whose effective `ad_set` is on) as ONE target and ONE
/// flag, the proof.txt on the DC; every other host keeps its local + proof pair.
fn exam_sim_progress(conn: &Connection) -> AppResult<std::collections::HashMap<String, Progress>> {
    let sql = format!(
        "SELECT h.engagement_id, {ad} AS ad,
           EXISTS(SELECT 1 FROM log_entry_hosts lh JOIN log_entries l ON l.id = lh.entry_id
                  WHERE lh.host_id = h.id AND l.engagement_id = h.engagement_id AND l.kind = 'flag' AND json_extract(l.content, '$.flagKind') = 'local'),
           EXISTS(SELECT 1 FROM log_entry_hosts lh JOIN log_entries l ON l.id = lh.entry_id
                  WHERE lh.host_id = h.id AND l.engagement_id = h.engagement_id AND l.kind = 'flag' AND json_extract(l.content, '$.flagKind') = 'proof')
         FROM hosts h JOIN engagements e ON e.id = h.engagement_id WHERE e.kind = 'exam-sim'",
        ad = crate::hosts::ad_effective_sql("h")
    );
    let mut st = conn.prepare(&sql)?;
    let rows = st
        .query_map([], |r| {
            Ok((r.get::<_, String>(0)?, r.get::<_, i64>(1)? != 0, r.get::<_, i64>(2)? != 0, r.get::<_, i64>(3)? != 0))
        })?
        .collect::<Result<Vec<_>, _>>()?;
    let mut out: std::collections::HashMap<String, Progress> = std::collections::HashMap::new();
    let mut ad_proof: std::collections::HashMap<String, bool> = std::collections::HashMap::new();
    for (eid, ad, local, proof) in rows {
        if ad {
            *ad_proof.entry(eid).or_default() |= proof;
        } else {
            let p = out.entry(eid).or_default();
            p.hosts_total += 1;
            p.flags_total += 2;
            p.hosts_rooted += proof as i64;
            p.flags_found += local as i64 + proof as i64;
        }
    }
    for (eid, proof) in ad_proof {
        let p = out.entry(eid).or_default();
        p.hosts_total += 1;
        p.flags_total += 1;
        p.hosts_rooted += proof as i64;
        p.flags_found += proof as i64;
    }
    Ok(out)
}

pub fn progress_all(conn: &Connection) -> AppResult<std::collections::HashMap<String, Progress>> {
    let mut out = std::collections::HashMap::new();
    let mut st = conn.prepare(
        "SELECT e.id,
           (SELECT COUNT(*) FROM hosts h WHERE h.engagement_id = e.id),
           (SELECT COUNT(DISTINCT lh.host_id) FROM log_entry_hosts lh JOIN log_entries l ON l.id = lh.entry_id
              WHERE l.engagement_id = e.id AND l.kind = 'flag' AND json_extract(l.content, '$.flagKind') = 'proof'),
           (SELECT COUNT(*) FROM (SELECT DISTINCT lh.host_id, json_extract(l.content, '$.flagKind')
              FROM log_entry_hosts lh JOIN log_entries l ON l.id = lh.entry_id
              WHERE l.engagement_id = e.id AND l.kind = 'flag'))
         FROM engagements e",
    )?;
    let rows = st.query_map([], |r| {
        let total: i64 = r.get(1)?;
        Ok((
            r.get::<_, String>(0)?,
            Progress { hosts_total: total, hosts_rooted: r.get(2)?, flags_found: r.get(3)?, flags_total: total * 2 },
        ))
    })?;
    for row in rows {
        let (id, p) = row?;
        out.insert(id, p);
    }
    // Exam sims: the AD set counts once. An exam sim with no hosts keeps its zero row from above.
    out.extend(exam_sim_progress(conn)?);
    Ok(out)
}

pub fn set_status(conn: &Connection, id: &str, status: &str) -> AppResult<Engagement> {
    if !matches!(status, "active" | "archived") {
        return Err(AppError::validation("status", "status must be active or archived"));
    }
    let n = conn.execute("UPDATE engagements SET status=?2, updated_at=?3 WHERE id=?1", params![id, status, now_ms()])?;
    if n == 0 {
        return Err(AppError::NotFound);
    }
    get(conn, id)
}

pub fn delete(conn: &Connection, id: &str) -> AppResult<()> {
    delete_by_id(conn, "engagements", id)
}

/// The name of the folder in home that new engagement folders go in. On macOS it is `Raven.noindex`, because a
/// `*.noindex` name above the files is the one thing that keeps Spotlight out on current macOS (RAV-154). Linux has
/// no Spotlight, so it is `Raven`.
#[cfg(target_os = "macos")]
const FOLDER_ROOT: &str = "Raven.noindex";
#[cfg(not(target_os = "macos"))]
const FOLDER_ROOT: &str = "Raven";

/// Where engagement folders went before RAV-154. An engagement keeps the folder stored on it, so those made there stay
/// there; nothing is ever moved.
const LEGACY_FOLDER_ROOT: &str = "Raven";

pub fn home() -> AppResult<PathBuf> {
    std::env::var_os("HOME")
        .filter(|home| !home.is_empty())
        .map(PathBuf::from)
        .ok_or_else(|| AppError::Io("HOME is not set, so there is nowhere for the engagement folder".into()))
}

/// Where new engagement folders go: `~/Raven.noindex` on macOS, `~/Raven` on Linux.
pub fn folder_root() -> AppResult<PathBuf> {
    Ok(home()?.join(FOLDER_ROOT))
}

/// Every root an engagement folder may be in, for the launch-time Time Machine sweep: the one new folders go in, and on
/// macOS the `~/Raven` that older ones are still in.
pub fn folder_roots() -> AppResult<Vec<PathBuf>> {
    let home = home()?;
    let mut roots = vec![home.join(FOLDER_ROOT)];
    if FOLDER_ROOT != LEGACY_FOLDER_ROOT {
        roots.push(home.join(LEGACY_FOLDER_ROOT));
    }
    Ok(roots)
}

/// The engagement folder: an ordinary, unencrypted directory where the engagement's sessions start (GLOSSARY).
///
/// The first call picks `<root>/<slug of the engagement's name>` (`pick`) and stores it on the engagement, so a later
/// rename never moves it. Every call creates the directory if it is missing, readable only by its owner, and says
/// whether it did: a folder just made still needs keeping out of backups (`folder_protection::protect`).
pub fn folder(conn: &Connection, root: &Path, engagement_id: &str) -> AppResult<(PathBuf, bool)> {
    let (folder, stored) = pick(conn, root, engagement_id)?;
    if !stored {
        conn.execute(
            "UPDATE engagements SET folder = ?1 WHERE id = ?2",
            params![folder.to_string_lossy(), engagement_id],
        )?;
    }
    let created = create_private_dir(&folder)?;
    Ok((folder, created))
}

/// The engagement folder as engagement settings show it (RAV-108). Changes nothing: before the first session there is
/// no folder yet, so it is the one `folder` would pick now.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct EngagementFolder {
    pub path: String,
    /// `path` with the home folder written `~`.
    pub display: String,
    /// True until the engagement's first session stores the folder: `path` is where it will be.
    pub planned: bool,
    /// Stored, but not on disk now: a close-out deleted it (RAV-119), or the owner did. The next session makes it again.
    pub missing: bool,
}

pub fn folder_info(conn: &Connection, root: &Path, home: &Path, engagement_id: &str) -> AppResult<EngagementFolder> {
    let (path, stored) = pick(conn, root, engagement_id)?;
    let missing = stored && !path.is_dir();
    Ok(EngagementFolder { path: path.to_string_lossy().into_owned(), display: display_path(&path, home), planned: !stored, missing })
}

/// `path` with the home folder written `~`, as the engagement folder is shown.
pub fn display_path(path: &Path, home: &Path) -> String {
    match path.strip_prefix(home) {
        Ok(rest) if home.is_absolute() => Path::new("~").join(rest).to_string_lossy().into_owned(),
        _ => path.to_string_lossy().into_owned(),
    }
}

/// The folder stored on the engagement by its first session, or `None` when no session has opened yet. Unlike
/// `folder`, it never picks or creates one.
pub fn stored_folder(conn: &Connection, engagement_id: &str) -> AppResult<Option<PathBuf>> {
    let folder: Option<Option<String>> = conn
        .query_row("SELECT folder FROM engagements WHERE id = ?1", [engagement_id], |r| r.get(0))
        .optional()?;
    let Some(folder) = folder else { return Err(AppError::NotFound) };
    Ok(folder.map(PathBuf::from))
}

/// The engagement's stored folder and `true`, or else the one it would get now and `false`:
/// `<root>/<slug>`, adding `-2`, `-3`, … while that name is another engagement's in this vault or already on disk
/// (another vault's, or a deleted engagement's left behind).
fn pick(conn: &Connection, root: &Path, engagement_id: &str) -> AppResult<(PathBuf, bool)> {
    let row: Option<(String, Option<String>)> = conn
        .query_row("SELECT name, folder FROM engagements WHERE id = ?1", [engagement_id], |r| {
            Ok((r.get(0)?, r.get(1)?))
        })
        .optional()?;
    let Some((name, folder)) = row else { return Err(AppError::NotFound) };
    if let Some(folder) = folder {
        return Ok((PathBuf::from(folder), true));
    }
    let base = slug(&name);
    let mut n = 1;
    loop {
        let candidate = root.join(if n == 1 { base.clone() } else { format!("{base}-{n}") });
        let taken: bool = conn.query_row(
            "SELECT EXISTS (SELECT 1 FROM engagements WHERE folder = ?1 AND id <> ?2)",
            params![candidate.to_string_lossy(), engagement_id],
            |r| r.get(0),
        )?;
        // The root is shared by every vault (dev, overhaul, release), and a deleted engagement's folder stays:
        // a folder on disk may hold another engagement's files.
        if !taken && !candidate.exists() {
            return Ok((candidate, false));
        }
        n += 1;
    }
}

/// Whether it made the directory.
fn create_private_dir(dir: &Path) -> AppResult<bool> {
    // An existing folder keeps whatever permissions its owner gave it.
    if dir.is_dir() {
        return Ok(false);
    }
    std::fs::create_dir_all(dir).map_err(|e| AppError::Io(format!("could not create {}: {e}", dir.display())))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        std::fs::set_permissions(dir, std::fs::Permissions::from_mode(0o700))
            .map_err(|e| AppError::Io(format!("could not restrict {}: {e}", dir.display())))?;
    }
    Ok(true)
}

/// A folder name from an engagement name: lowercase ASCII letters and digits, anything else one `-`, at most 48
/// characters. A name with none of those is `engagement`.
pub fn slug(name: &str) -> String {
    let mut out = String::new();
    for c in name.chars() {
        if c.is_ascii_alphanumeric() {
            out.push(c.to_ascii_lowercase());
        } else if !out.is_empty() && !out.ends_with('-') {
            out.push('-');
        }
        if out.len() >= 48 {
            break;
        }
    }
    let out = out.trim_end_matches('-');
    if out.is_empty() { "engagement".into() } else { out.into() }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::error::AppError;
    use crate::paths::DataPaths;
    use crate::vault::Vault;

    fn unlocked() -> (tempfile::TempDir, Vault) {
        let dir = tempfile::tempdir().unwrap();
        let mut v = Vault::new(DataPaths::for_root(dir.path().to_path_buf()));
        v.create_for_test("correct horse battery").unwrap();
        (dir, v)
    }

    fn input(name: &str, kind: &str) -> EngagementInput {
        EngagementInput {
            name: name.into(),
            kind: kind.into(),
            client: None,
            sub_label: None,
            scope_cidrs: vec![],
            domain: None,
            starts_at: None,
            ends_at: None,
            timebox_start: None,
            timebox_minutes: None,
        }
    }

    fn field(r: AppResult<Engagement>) -> String {
        match r {
            Err(AppError::Validation { field, .. }) => field,
            o => panic!("expected validation, got {o:?}"),
        }
    }

    #[test]
    fn create_and_list_engagement() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let mut i = input("  PEN-200 mock  ", "exam-sim");
        i.scope_cidrs = vec!["10.0.0.0/24".into()];
        i.timebox_minutes = Some(1440);
        let e = create(c, i).unwrap();
        assert_eq!(e.name, "PEN-200 mock");
        assert_eq!(e.status, "active");
        assert_eq!(e.id.len(), 36);
        assert_eq!(e.created_at, e.updated_at);
        assert_eq!(e.last_activity_at, None);
        assert_eq!(e.last_ran_on, None);
        assert_eq!(e.timebox_minutes, Some(1440));
        let all = list(c).unwrap();
        assert_eq!(all, vec![e.clone()]);
        assert_eq!(get(c, &e.id).unwrap(), e);
        let j = serde_json::to_value(&e).unwrap();
        assert_eq!(j["scopeCidrs"][0], "10.0.0.0/24");
        assert!(j.get("subLabel").is_some() && j.get("lastActivityAt").is_some());
    }

    #[test]
    fn clear_on_lock_defaults_by_kind_and_survives_an_update() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let client = create(c, input("Acme", "client")).unwrap();
        let exam = create(c, input("OSCP A", "exam-sim")).unwrap();
        let lab = create(c, input("Forge", "lab")).unwrap();
        assert!(client.clear_terminal_on_lock);
        assert!(!exam.clear_terminal_on_lock);
        assert!(!lab.clear_terminal_on_lock);
        assert_eq!(clearing_on_lock(c).unwrap(), [client.id.clone()]);

        assert!(set_clear_terminal_on_lock(c, &lab.id, true).unwrap().clear_terminal_on_lock);
        assert!(!set_clear_terminal_on_lock(c, &client.id, false).unwrap().clear_terminal_on_lock);
        assert!(!update(c, &client.id, input("Acme", "client")).unwrap().clear_terminal_on_lock, "an edit keeps the setting");
        assert_eq!(clearing_on_lock(c).unwrap(), [lab.id.clone()]);
        assert!(matches!(set_clear_terminal_on_lock(c, "nope", true), Err(AppError::NotFound)));
        // NULL reads as the kind's default.
        c.execute("UPDATE engagements SET clear_terminal_on_lock = NULL WHERE id IN (?1, ?2)", [&client.id, &exam.id]).unwrap();
        assert!(get(c, &client.id).unwrap().clear_terminal_on_lock);
        assert!(!get(c, &exam.id).unwrap().clear_terminal_on_lock);
        let mut ids = clearing_on_lock(c).unwrap();
        ids.sort();
        let mut want = vec![client.id, lab.id];
        want.sort();
        assert_eq!(ids, want);
    }

    #[test]
    fn capture_is_on_by_default_and_survives_an_update() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = create(c, input("forge", "lab")).unwrap();
        assert!(e.capture_on);
        assert!(!set_capture(c, &e.id, false).unwrap().capture_on);
        assert!(!update(c, &e.id, input("forge", "lab")).unwrap().capture_on, "an edit keeps the setting");
        assert!(set_capture(c, &e.id, true).unwrap().capture_on);
        assert!(matches!(set_capture(c, "nope", true), Err(AppError::NotFound)));
        // The column is nullable (the overhaul rule): no value reads as on.
        c.execute("UPDATE engagements SET capture_on = NULL WHERE id = ?1", [&e.id]).unwrap();
        assert!(get(c, &e.id).unwrap().capture_on);
    }

    #[test]
    fn timebox_pause_and_resume_accumulate() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let mut i = input("sim", "exam-sim");
        i.timebox_start = Some(now_ms() - 60_000);
        i.timebox_minutes = Some(1425);
        let e = create(c, i.clone()).unwrap();
        assert_eq!((e.timebox_paused_ms, e.timebox_paused_at), (0, None));
        // Resuming a running timebox changes nothing.
        assert_eq!(set_timebox_paused(c, &e.id, false).unwrap().timebox_paused_at, None);
        let p = set_timebox_paused(c, &e.id, true).unwrap();
        let at = p.timebox_paused_at.expect("paused");
        // Pausing twice keeps the first pause's start.
        assert_eq!(set_timebox_paused(c, &e.id, true).unwrap().timebox_paused_at, Some(at));
        // Pretend the pause began 10 minutes ago.
        c.execute("UPDATE engagements SET timebox_paused_at = ?2 WHERE id = ?1", params![e.id, at - 600_000]).unwrap();
        let r = set_timebox_paused(c, &e.id, false).unwrap();
        assert_eq!(r.timebox_paused_at, None);
        assert!(r.timebox_paused_ms >= 600_000 && r.timebox_paused_ms < 660_000, "{}", r.timebox_paused_ms);
        // Editing the engagement keeps the paused total; clearing the timebox resets it.
        assert_eq!(update(c, &e.id, i.clone()).unwrap().timebox_paused_ms, r.timebox_paused_ms);
        set_timebox_paused(c, &e.id, true).unwrap();
        let mut cleared = i.clone();
        cleared.timebox_start = None;
        let u = update(c, &e.id, cleared).unwrap();
        assert_eq!((u.timebox_paused_ms, u.timebox_paused_at), (0, None));
    }

    #[test]
    fn timebox_pause_needs_a_started_exam_sim_timebox() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let lab = create(c, input("lab", "lab")).unwrap();
        assert_eq!(field(set_timebox_paused(c, &lab.id, true)), "timeboxPaused");
        let mut i = input("sim", "exam-sim");
        i.timebox_minutes = Some(1425);
        let not_started = create(c, i.clone()).unwrap();
        assert_eq!(field(set_timebox_paused(c, &not_started.id, true)), "timeboxPaused");
        i.timebox_start = Some(now_ms() + 3_600_000);
        let future = create(c, i).unwrap();
        assert_eq!(field(set_timebox_paused(c, &future.id, true)), "timeboxPaused");
        assert!(matches!(set_timebox_paused(c, "nope", true), Err(AppError::NotFound)));
    }

    #[test]
    fn create_rejects_invalid_cidr() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        for bad in ["10.0.0.0/33", "10.0.0/24", "300.1.1.1", "a.b.c.d", "10.0.0.1/", "10.0.0.1/-1", "010.0.0.1", "10.0.0.0/08", "10.0.0.0/ 24", "256.0.0.1"] {
            let mut i = input("x", "lab");
            i.scope_cidrs = vec![bad.into()];
            assert_eq!(field(create(c, i)), "scopeCidrs", "{bad}");
        }
        let mut i = input("x", "lab");
        i.scope_cidrs = vec!["10.0.0.0/24".into(), "10.0.0.5".into(), " 10.0.0.1".into(), "0.0.0.0/0".into()];
        let e = create(c, i).unwrap();
        assert_eq!(e.scope_cidrs[2], "10.0.0.1");
    }

    #[test]
    fn create_validates_name_dates_kind() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        assert_eq!(field(create(c, input("   ", "lab"))), "name");
        assert_eq!(field(create(c, input(&"a".repeat(121), "lab"))), "name");
        assert!(create(c, input(&"a".repeat(120), "lab")).is_ok());
        assert_eq!(field(create(c, input("x", "weird"))), "kind");
        let mut i = input("x", "lab");
        i.starts_at = Some(10);
        i.ends_at = Some(9);
        assert_eq!(field(create(c, i)), "endsAt");
        for m in [0, 4321] {
            let mut i = input("x", "exam-sim");
            i.timebox_minutes = Some(m);
            assert_eq!(field(create(c, i)), "timeboxMinutes");
        }
    }

    #[test]
    fn timebox_dropped_for_non_exam_kinds() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let mut i = input("lab", "lab");
        i.timebox_minutes = Some(60);
        i.timebox_start = Some(5);
        let e = create(c, i).unwrap();
        assert_eq!((e.timebox_minutes, e.timebox_start), (None, None));
        assert_eq!(get(c, &e.id).unwrap().timebox_minutes, None);
    }

    #[test]
    fn update_changes_fields_and_updated_at() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = create(c, input("a", "lab")).unwrap();
        c.execute("UPDATE engagements SET updated_at = 1, created_at = 1", []).unwrap();
        let mut i = input("b", "client");
        i.client = Some("Acme".into());
        let u = update(c, &e.id, i).unwrap();
        assert_eq!((u.name.as_str(), u.kind.as_str()), ("b", "client"));
        assert_eq!(u.client.as_deref(), Some("Acme"));
        assert_eq!(u.created_at, 1);
        assert!(u.updated_at > 1);
        assert_eq!(update(c, "nope", input("z", "lab")), Err(AppError::NotFound));
    }

    #[test]
    fn deleted_host_stays_deleted_on_engagement_save() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let mut i = input("a", "lab");
        i.scope_cidrs = vec!["10.0.0.5".into(), "10.0.0.0/24".into()];
        let e = create(c, i.clone()).unwrap();
        let hosts = crate::hosts::list(c, &e.id).unwrap();
        assert_eq!(hosts.len(), 1, "create syncs every single-IP scope entry");
        crate::hosts::delete(c, &hosts[0].id).unwrap();
        // Saving again with the same scope (say, a rename) must not bring the deleted host back.
        i.name = "renamed".into();
        update(c, &e.id, i.clone()).unwrap();
        assert!(crate::hosts::list(c, &e.id).unwrap().is_empty());
        // A newly added IP still becomes a host.
        i.scope_cidrs.push("10.0.0.6/32".into());
        update(c, &e.id, i).unwrap();
        let ips: Vec<_> = crate::hosts::list(c, &e.id).unwrap().into_iter().filter_map(|h| h.ip).collect();
        assert_eq!(ips, ["10.0.0.6"]);
    }

    #[test]
    fn list_orders_active_first() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let a = create(c, input("a", "lab")).unwrap();
        let b = create(c, input("b", "lab")).unwrap();
        let d = create(c, input("d", "lab")).unwrap();
        c.execute("UPDATE engagements SET updated_at = 100 WHERE id = ?1", [&a.id]).unwrap();
        c.execute("UPDATE engagements SET updated_at = 200 WHERE id = ?1", [&b.id]).unwrap();
        c.execute("UPDATE engagements SET updated_at = 300 WHERE id = ?1", [&d.id]).unwrap();
        c.execute("UPDATE engagements SET last_activity_at = 400 WHERE id = ?1", [&a.id]).unwrap();
        set_status(c, &d.id, "archived").unwrap();
        let names: Vec<String> = list(c).unwrap().into_iter().map(|e| e.name).collect();
        assert_eq!(names, ["a", "b", "d"]);
        match set_status(c, &a.id, "bogus") {
            Err(AppError::Validation { field, .. }) => assert_eq!(field, "status"),
            o => panic!("{o:?}"),
        }
        assert_eq!(set_status(c, "nope", "active"), Err(AppError::NotFound));
    }

    #[test]
    fn delete_missing_is_not_found() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        assert_eq!(delete(c, "nope"), Err(AppError::NotFound));
        let e = create(c, input("a", "lab")).unwrap();
        delete(c, &e.id).unwrap();
        assert_eq!(get(c, &e.id), Err(AppError::NotFound));
    }

    #[test]
    fn last_ran_on_round_trips() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = create(c, input("a", "lab")).unwrap();
        set_last_ran_on(c, &e.id, Some("Mac")).unwrap();
        let g = get(c, &e.id).unwrap();
        assert_eq!(g.last_ran_on.as_deref(), Some("Mac"));
        assert_eq!(serde_json::to_value(&g).unwrap()["lastRanOn"], "Mac");
        set_last_ran_on(c, &e.id, None).unwrap();
        assert_eq!(get(c, &e.id).unwrap().last_ran_on, None);
        assert_eq!(set_last_ran_on(c, "nope", None), Err(AppError::NotFound));
    }

    #[test]
    fn msf_lock_set_clear_and_foreign_host_rejected() {
        use crate::hosts::{self, HostInput};
        let dir = tempfile::tempdir().unwrap();
        let mut v = crate::vault::Vault::new(crate::paths::DataPaths::for_root(dir.path().to_path_buf()));
        v.create_for_test("correct horse battery").unwrap();
        let c = v.conn().unwrap();
        let mk = || EngagementInput {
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
        };
        let hin = |ip: &str| HostInput { name: ip.into(), ip: Some(ip.into()), os: None, access: None, dual_homed: None, ad_set: None };
        let e = create(c, mk()).unwrap();
        let e2 = create(c, mk()).unwrap();
        assert_eq!(e.msf_host_id, None);
        let h = hosts::create(c, &e.id, hin("10.0.0.5")).unwrap();
        let foreign = hosts::create(c, &e2.id, hin("10.0.0.5")).unwrap();
        assert_eq!(set_msf_host(c, &e.id, Some(&h.id)).unwrap().msf_host_id.as_deref(), Some(h.id.as_str()));
        assert_eq!(get(c, &e.id).unwrap().msf_host_id.as_deref(), Some(h.id.as_str()));
        assert_eq!(set_msf_host(c, &e.id, Some(&foreign.id)), Err(AppError::NotFound));
        assert_eq!(set_msf_host(c, &e.id, Some("nope")), Err(AppError::NotFound));
        assert_eq!(get(c, &e.id).unwrap().msf_host_id.as_deref(), Some(h.id.as_str()));
        assert_eq!(set_msf_host(c, &e.id, None).unwrap().msf_host_id, None);
        assert_eq!(set_msf_host(c, "nope", None), Err(AppError::NotFound));
        assert!(serde_json::to_value(&e).unwrap().get("msfHostId").is_some());
    }

    fn prog_fixture(kind: &str) -> (tempfile::TempDir, crate::vault::Vault, String) {
        use crate::hosts::{self, HostInput};
        let dir = tempfile::tempdir().unwrap();
        let mut v = crate::vault::Vault::new(crate::paths::DataPaths::for_root(dir.path().to_path_buf()));
        v.create_for_test("correct horse battery").unwrap();
        let c = v.conn().unwrap();
        let e = create(
            c,
            EngagementInput {
                name: "x".into(),
                kind: kind.into(),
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
        .unwrap();
        let mk = |name: &str, ip: &str, ad: Option<bool>| {
            let h = hosts::create(
                c,
                &e.id,
                HostInput { name: name.into(), ip: Some(ip.into()), os: None, access: None, dual_homed: None, ad_set: Some(ad) },
            )
            .unwrap();
            h.id
        };
        let s1 = mk("s1", "10.0.0.1", None);
        mk("s2", "10.0.0.2", None);
        mk("s3", "10.0.0.3", None);
        let dc = mk("dc", "10.0.0.10", None);
        mk("c1", "10.0.0.11", Some(true));
        mk("c2", "10.0.0.12", Some(true));
        for (i, p) in [88, 389].iter().enumerate() {
            c.execute(
                "INSERT INTO services (id,host_id,port,protocol,state,created_at,updated_at) VALUES (?1,?2,?3,'tcp','open',1,1)",
                params![format!("sv{i}"), dc, p],
            )
            .unwrap();
        }
        let flag = |id: &str, host: &str, kind: &str| {
            c.execute(
                "INSERT INTO log_entries (id,engagement_id,kind,title,content,at,created_at,updated_at) VALUES (?1,?2,'flag','f',?3,1,1,1)",
                params![id, e.id, format!(r#"{{"flagKind":"{kind}"}}"#)],
            )
            .unwrap();
            c.execute("INSERT INTO log_entry_hosts (entry_id,host_id) VALUES (?1,?2)", params![id, host]).unwrap();
        };
        flag("f1", &s1, "local");
        flag("f2", &s1, "proof");
        flag("f3", &dc, "proof");
        (dir, v, e.id)
    }

    #[test]
    fn exam_sim_progress_counts_ad_set_once() {
        let (_d, v, id) = prog_fixture("exam-sim");
        let p = &progress_all(v.conn().unwrap()).unwrap()[&id];
        assert_eq!((p.hosts_total, p.hosts_rooted, p.flags_found, p.flags_total), (4, 2, 3, 7));
    }

    #[test]
    fn lab_progress_unchanged() {
        let (_d, v, id) = prog_fixture("lab");
        let p = &progress_all(v.conn().unwrap()).unwrap()[&id];
        assert_eq!((p.hosts_total, p.hosts_rooted, p.flags_found, p.flags_total), (6, 2, 3, 12));
    }

    #[test]
    fn exam_sim_progress_edge_cases() {
        use crate::hosts;
        let (_d, v, id) = prog_fixture("exam-sim");
        let c = v.conn().unwrap();
        let ids: std::collections::HashMap<String, String> = hosts::list(c, &id)
            .unwrap()
            .into_iter()
            .map(|h| (h.name, h.id))
            .collect();
        let flag = |eid: &str, host: &str, kind: &str| {
            c.execute(
                "INSERT INTO log_entries (id,engagement_id,kind,title,content,at,created_at,updated_at) VALUES (?1,?2,'flag','f',?3,1,1,1)",
                params![eid, id, format!(r#"{{"flagKind":"{kind}"}}"#)],
            )
            .unwrap();
            c.execute("INSERT INTO log_entry_hosts (entry_id,host_id) VALUES (?1,?2)", params![eid, host]).unwrap();
        };
        let get = |c: &Connection| {
            let p = progress_all(c).unwrap()[&id].clone();
            (p.hosts_total, p.hosts_rooted, p.flags_found, p.flags_total)
        };
        // fixture baseline (4,2,3,7); a local.txt on an AD client does not count
        flag("x1", &ids["c1"], "local");
        assert_eq!(get(c), (4, 2, 3, 7));
        // a proof on an AD client with the DC proof already found still counts the AD set once
        flag("x2", &ids["c1"], "proof");
        flag("x3", &ids["c2"], "proof");
        assert_eq!(get(c), (4, 2, 3, 7));
        // duplicate proofs on a standalone count once
        flag("x4", &ids["s1"], "proof");
        flag("x5", &ids["s1"], "proof");
        assert_eq!(get(c), (4, 2, 3, 7));
        // a proof on a client alone counts as the one AD flag
        c.execute("DELETE FROM log_entries WHERE id IN ('f3','x2','x3')", []).unwrap();
        assert_eq!(get(c), (4, 1, 2, 7));
        c.execute("UPDATE hosts SET ad_set = 1 WHERE name = 'c1'", []).unwrap();
        flag("x6", &ids["c1"], "proof");
        assert_eq!(get(c), (4, 2, 3, 7));
        // only AD hosts: (1, p, p, 1)
        c.execute("UPDATE hosts SET ad_set = 1", []).unwrap();
        assert_eq!(get(c), (1, 1, 1, 1));
        c.execute("DELETE FROM log_entries", []).unwrap();
        assert_eq!(get(c), (1, 0, 0, 1));
        // an exam sim with no hosts
        let empty = create(
            c,
            EngagementInput {
                name: "e".into(),
                kind: "exam-sim".into(),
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
        .unwrap();
        let p = &progress_all(c).unwrap()[&empty.id];
        assert_eq!((p.hosts_total, p.hosts_rooted, p.flags_found, p.flags_total), (0, 0, 0, 0));
    }

    /// A migrated in-memory database, for the engagement-folder tests.
    fn conn() -> Connection {
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch("PRAGMA foreign_keys = ON").unwrap();
        crate::migrations::migrate(&mut c, &mut |_, _| Ok(())).unwrap();
        c
    }

    fn eng(c: &Connection, name: &str) -> String {
        create(c, input(name, "lab")).unwrap().id
    }

    #[test]
    fn slugs_are_plain_folder_names() {
        assert_eq!(slug("OSCP Exam Sim #2"), "oscp-exam-sim-2");
        assert_eq!(slug("  Forge / HTB  "), "forge-htb");
        assert_eq!(slug("ÆØÅ"), "engagement");
        assert_eq!(slug(&"x".repeat(80)).len(), 48);
    }

    #[test]
    fn the_folder_is_picked_once_kept_through_renames_and_never_shared() {
        let c = conn();
        let root = tempfile::tempdir().unwrap();
        let a = eng(&c, "Forge");
        let b = eng(&c, "forge");
        let (fa, made_a) = folder(&c, root.path(), &a).unwrap();
        let (fb, _) = folder(&c, root.path(), &b).unwrap();
        assert!(made_a, "made on the first call");
        assert_eq!(folder(&c, root.path(), &a).unwrap(), (fa.clone(), false), "already there on the next");
        assert_eq!(fa, root.path().join("forge"));
        assert_eq!(fb, root.path().join("forge-2"));
        assert!(fa.is_dir() && fb.is_dir());
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(std::fs::metadata(&fa).unwrap().permissions().mode() & 0o777, 0o700);
        }

        c.execute("UPDATE engagements SET name = 'Renamed' WHERE id = ?1", [&a]).unwrap();
        std::fs::remove_dir(&fa).unwrap();
        assert_eq!(folder(&c, root.path(), &a).unwrap(), (fa.clone(), true), "kept after a rename, and made again");
        assert!(fa.is_dir(), "created again when missing");
    }

    #[test]
    fn settings_show_the_planned_folder_until_the_first_session_stores_it() {
        let c = conn();
        let home = tempfile::tempdir().unwrap();
        let root = home.path().join("Raven");
        let a = eng(&c, "Forge");
        let planned = folder_info(&c, &root, home.path(), &a).unwrap();
        assert_eq!(
            planned,
            EngagementFolder {
                path: root.join("forge").to_string_lossy().into_owned(),
                display: "~/Raven/forge".into(),
                planned: true,
                missing: false,
            }
        );
        assert!(!root.exists(), "looking makes nothing");
        let stored: Option<String> = c.query_row("SELECT folder FROM engagements WHERE id = ?1", [&a], |r| r.get(0)).unwrap();
        assert_eq!(stored, None, "and stores nothing");

        let (fa, _) = folder(&c, &root, &a).unwrap();
        c.execute("UPDATE engagements SET name = 'Renamed' WHERE id = ?1", [&a]).unwrap();
        let shown = folder_info(&c, &root, home.path(), &a).unwrap();
        assert_eq!((shown.path, shown.planned), (fa.to_string_lossy().into_owned(), false), "the stored folder, through a rename");
        std::fs::remove_dir(&fa).unwrap();
        assert!(folder_info(&c, &root, home.path(), &a).unwrap().missing, "stored, and gone from disk (RAV-119)");

        // Planned the way `folder` picks: past a name another engagement holds.
        let b = eng(&c, "forge");
        assert_eq!(folder_info(&c, &root, home.path(), &b).unwrap().display, "~/Raven/forge-2");
        // Outside home, the full path.
        let elsewhere = tempfile::tempdir().unwrap();
        let shown = folder_info(&c, elsewhere.path(), home.path(), &b).unwrap();
        assert_eq!(shown.display, shown.path);
    }

    #[test]
    fn a_folder_already_on_disk_is_never_reused() {
        let c = conn();
        let root = tempfile::tempdir().unwrap();
        // Left by another vault, or by an engagement deleted since.
        std::fs::create_dir_all(root.path().join("forge")).unwrap();
        std::fs::write(root.path().join("forge").join("loot.txt"), "not this engagement's").unwrap();
        let a = eng(&c, "Forge");
        assert_eq!(folder(&c, root.path(), &a).unwrap(), (root.path().join("forge-2"), true));
    }

    #[test]
    fn a_stored_folder_wins_over_a_new_root() {
        // An engagement whose folder was made in `~/Raven` before RAV-154 keeps it after the root moves.
        let c = conn();
        let old_root = tempfile::tempdir().unwrap();
        let new_root = tempfile::tempdir().unwrap();
        let a = eng(&c, "Forge");
        let (fa, _) = folder(&c, old_root.path(), &a).unwrap();
        std::fs::write(fa.join("loot.txt"), "kept").unwrap();
        assert_eq!(folder(&c, new_root.path(), &a).unwrap(), (fa.clone(), false));
        assert!(fa.join("loot.txt").is_file(), "nothing moved");
        assert!(!new_root.path().join("forge").exists(), "nothing made in the new root");
        let b = eng(&c, "Gamma");
        assert_eq!(folder(&c, new_root.path(), &b).unwrap(), (new_root.path().join("gamma"), true));
    }

    #[test]
    #[cfg(target_os = "macos")]
    fn on_macos_new_folders_go_where_spotlight_never_looks() {
        let home = PathBuf::from(std::env::var_os("HOME").unwrap());
        assert_eq!(folder_root().unwrap(), home.join("Raven.noindex"));
        assert_eq!(folder_roots().unwrap(), vec![home.join("Raven.noindex"), home.join("Raven")]);
    }

    #[test]
    #[cfg(not(target_os = "macos"))]
    fn on_linux_the_root_stays_raven() {
        let home = PathBuf::from(std::env::var_os("HOME").unwrap());
        assert_eq!(folder_root().unwrap(), home.join("Raven"));
        assert_eq!(folder_roots().unwrap(), vec![home.join("Raven")]);
    }

    #[test]
    fn no_folder_for_an_unknown_engagement() {
        let c = conn();
        let root = tempfile::tempdir().unwrap();
        assert_eq!(folder(&c, root.path(), "nope"), Err(AppError::NotFound));
    }
}
