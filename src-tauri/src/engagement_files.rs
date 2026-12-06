//! Engagement close-out (RAV-119, terminal spec SR-6): when an engagement is archived, the files its tools wrote to the
//! engagement folder move into the vault, encrypted, and the folder is deleted. Archived engagements list their stored
//! files and export them back to a folder the owner picks.
//!
//! The order is what keeps it safe. Every file is copied into the vault inside one transaction, in chunks, hashed as it
//! is read from disk; each stored file is then read back and checked against that hash, and the folder is scanned again
//! to be sure nothing changed meanwhile. Only once that has committed is the folder deleted. Any failure before then
//! rolls the vault back and leaves the folder as it was.
//!
//! What moves: every regular file under the folder, at its path relative to it. A symlink is never followed: it is
//! stored by its target path alone. Files over `MAX_FILE_BYTES` and anything that is neither a file nor a symlink
//! (a socket, a FIFO) are not moved; they are listed for the owner, who decides whether to keep the folder.

use crate::db::{self, now_ms};
use crate::engagements;
use crate::error::{AppError, AppResult};
use crate::vault::to_hex;
use blake2::Blake2b;
use blake2::digest::Digest;
use blake2::digest::consts::U32;
use rusqlite::{params, Connection, OptionalExtension};
use serde::Serialize;
use std::collections::HashSet;
use std::fs::{self, File};
use std::sync::Mutex;
use std::io::{Read, Write};
use std::path::{Component, Path, PathBuf};

/// Files bigger than this aren't moved into the vault (RAV-119, decisions taken).
pub const MAX_FILE_BYTES: u64 = 200 * 1024 * 1024;
/// Over this much in all, the prompt says so before moving.
pub const LARGE_TOTAL_BYTES: u64 = 1024 * 1024 * 1024;
/// A stored file's contents are kept in chunks of this size, so no file is ever held whole in memory.
const CHUNK_BYTES: usize = 1024 * 1024;

type Hasher = Blake2b<U32>;

/// One thing found in the engagement folder that will move into the vault.
#[derive(Debug, Clone, PartialEq)]
struct Entry {
    /// Relative to the folder, `/`-separated.
    path: String,
    abs: PathBuf,
    kind: EntryKind,
}

#[derive(Debug, Clone, PartialEq)]
enum EntryKind {
    /// `modified` is compared when the folder is scanned again, to catch a file rewritten at the same size.
    File { size: u64, modified: Option<std::time::SystemTime> },
    Symlink { target: String },
}

/// Something in the folder that won't move, and why.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Skipped {
    pub path: String,
    pub size: u64,
    pub reason: SkipReason,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum SkipReason {
    /// Over `MAX_FILE_BYTES`.
    TooLarge,
    /// Neither a file nor a symlink: a socket, a FIFO, a device.
    NotAFile,
    /// Its name isn't valid UTF-8, so it can't be stored by name.
    Name,
}

#[derive(Debug, Default, Clone, PartialEq)]
struct Scan {
    entries: Vec<Entry>,
    skipped: Vec<Skipped>,
}

impl Scan {
    fn bytes(&self) -> u64 {
        self.entries.iter().map(|e| if let EntryKind::File { size, .. } = e.kind { size } else { 0 }).sum()
    }
}

/// What archiving would offer: the folder and what's in it, and the open sessions that block the move.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseOutPlan {
    /// `None` when there is nothing to offer: no session ever stored a folder, it's gone from disk, or it's empty.
    pub folder: Option<FolderContents>,
    /// The engagement's open terminal sessions, oldest first. While there are any, the move is refused.
    pub open_sessions: Vec<OpenSession>,
}

/// One of the engagement's open terminal sessions, as the close-out prompt lists it (RAV-238): what its terminal tab
/// is called, and whether a command is running in it.
#[derive(Debug, Clone, PartialEq, Eq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct OpenSession {
    pub id: String,
    /// The host it is pinned to; `None` for the engagement alone.
    pub host_name: Option<String>,
    /// The shell, as a path.
    pub shell: String,
    /// How long the command its shell is running has run, in seconds; `None` at a prompt.
    pub running_secs: Option<u64>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct FolderContents {
    pub path: String,
    /// `path` with the home folder written `~`.
    pub display: String,
    /// Files and symlinks that would move.
    pub files: usize,
    /// Their size in bytes, symlinks counting nothing.
    pub bytes: u64,
    /// True when `bytes` is over `LARGE_TOTAL_BYTES`: the prompt says so.
    pub large: bool,
    /// What won't move, and why.
    pub skipped: Vec<Skipped>,
    /// Paths already stored in the vault for this engagement, from an earlier close-out. While there are any, the move
    /// is refused: Raven never replaces a stored file.
    pub already_stored: Vec<String>,
}

/// After Move and delete.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct CloseOutResult {
    pub engagement: engagements::Engagement,
    pub stored: usize,
    pub bytes: u64,
    /// Set when everything is safely in the vault but the folder couldn't be deleted, in whole or in part.
    pub folder_error: Option<String>,
}

/// A file stored in the vault.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct StoredFile {
    pub id: String,
    /// Relative to the engagement folder it came from, `/`-separated.
    pub path: String,
    /// `file` or `symlink`.
    pub kind: String,
    pub size: u64,
    pub link_target: Option<String>,
    pub stored_at: i64,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct ExportResult {
    /// Where the files went: the file itself for one, the folder made for all of them.
    pub path: String,
    pub written: usize,
    /// Stored paths not written because a folder above them is a symlink (a stored one, written earlier in the same
    /// export, or one already in the export folder) or a file. As bsdtar does, the rest are exported and these named,
    /// each with what is in the way. Exported on its own, each still goes straight into the picked folder.
    pub skipped: Vec<SkippedExport>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct SkippedExport {
    pub path: String,
    /// What is where a folder above it should be.
    pub blocked_by: Blocker,
}

#[derive(Debug, Clone, Copy, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub enum Blocker {
    Symlink,
    File,
}

/// The engagements being closed out right now. A close-out marks its engagement and counts its open sessions under one
/// lock, and a terminal session registers under the same lock unless its engagement is marked: so a session is either
/// counted, and the move refused, or refused itself until the close-out is over. Never both missed.
#[derive(Debug, Default)]
pub struct CloseOuts(Mutex<HashSet<String>>);

/// The mark a close-out holds; dropping it ends the close-out, done or failed.
#[derive(Debug)]
pub struct CloseOutMark<'a> {
    outs: &'a CloseOuts,
    engagement_id: String,
}

impl Drop for CloseOutMark<'_> {
    fn drop(&mut self) {
        self.outs.0.lock().unwrap_or_else(|e| e.into_inner()).remove(&self.engagement_id);
    }
}

impl CloseOuts {
    /// Marks the engagement as closing out and counts its open sessions with `count`, both under the lock.
    pub fn begin(&self, engagement_id: &str, count: impl FnOnce() -> usize) -> AppResult<(CloseOutMark<'_>, usize)> {
        let mut marked = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if !marked.insert(engagement_id.to_string()) {
            return Err(AppError::Conflict("This engagement's folder is already being moved into the vault.".into()));
        }
        let sessions = count();
        drop(marked);
        Ok((CloseOutMark { outs: self, engagement_id: engagement_id.to_string() }, sessions))
    }

    /// Runs `register` (a session joining the engagement) under the lock, unless the engagement is closing out.
    pub fn unless_closing<T>(&self, engagement_id: &str, register: impl FnOnce() -> AppResult<T>) -> AppResult<T> {
        let marked = self.0.lock().unwrap_or_else(|e| e.into_inner());
        if marked.contains(engagement_id) {
            return Err(AppError::Conflict(
                "Raven is moving this engagement's folder into the vault. Open a terminal once that's done.".into(),
            ));
        }
        register()
    }
}

/// What archiving `engagement_id` would offer, with the folder read from disk now.
pub fn plan(conn: &Connection, home: &Path, engagement_id: &str, open_sessions: Vec<OpenSession>) -> AppResult<CloseOutPlan> {
    let folder = match engagements::stored_folder(conn, engagement_id)? {
        Some(folder) if folder.is_dir() => folder,
        _ => return Ok(CloseOutPlan { folder: None, open_sessions }),
    };
    let scan = scan(&folder)?;
    if scan.entries.is_empty() && scan.skipped.is_empty() {
        return Ok(CloseOutPlan { folder: None, open_sessions });
    }
    let bytes = scan.bytes();
    Ok(CloseOutPlan {
        folder: Some(FolderContents {
            path: folder.to_string_lossy().into_owned(),
            display: engagements::display_path(&folder, home),
            files: scan.entries.len(),
            bytes,
            large: bytes > LARGE_TOTAL_BYTES,
            skipped: scan.skipped.clone(),
            already_stored: already_stored(conn, engagement_id, &scan)?,
        }),
        open_sessions,
    })
}

/// Move and delete: store every file of the engagement folder in the vault, verified, archive the engagement in the
/// same transaction, then delete the folder. Refused while a session of the engagement is open.
pub fn close_out(conn: &Connection, engagement_id: &str, open_sessions: usize) -> AppResult<CloseOutResult> {
    close_out_with(conn, engagement_id, open_sessions, &mut |_| Ok(()))
}

/// `close_out`, with `before_verify` run on the transaction after the copy and before the check: tests use it to fail
/// or corrupt a step part-way.
fn close_out_with(
    conn: &Connection,
    engagement_id: &str,
    open_sessions: usize,
    before_verify: &mut dyn FnMut(&Connection) -> AppResult<()>,
) -> AppResult<CloseOutResult> {
    if open_sessions > 0 {
        let sessions = if open_sessions == 1 {
            "open terminal session".to_string()
        } else {
            format!("{open_sessions} open terminal sessions")
        };
        return Err(AppError::Conflict(format!(
            "Close the engagement's {sessions} first: Raven won't move files a running tool may still be writing."
        )));
    }
    let Some(folder) = engagements::stored_folder(conn, engagement_id)?.filter(|f| f.is_dir()) else {
        return Err(AppError::Conflict("This engagement has no engagement folder to move.".into()));
    };
    let scan = scan(&folder)?;
    let clashes = already_stored(conn, engagement_id, &scan)?;
    if !clashes.is_empty() {
        return Err(AppError::Conflict(format!(
            "Already stored in the vault from an earlier close-out, so nothing was moved: {}.",
            clashes.join(", ")
        )));
    }

    let tx = db::atomic(conn)?;
    let mut stored = Vec::with_capacity(scan.entries.len());
    for entry in &scan.entries {
        stored.push(store(&*tx, engagement_id, entry).map_err(|e| failed(&entry.path, "copy it into the vault", e))?);
    }
    before_verify(&*tx)?;
    for (entry, (id, hash, size)) in scan.entries.iter().zip(&stored) {
        if let Some(hash) = hash {
            let (read_hash, read_size) = stored_hash(&*tx, id)?;
            if &read_hash != hash || read_size != *size {
                return Err(failed(&entry.path, "verify it in the vault", AppError::Db("its contents don't match".into())));
            }
        }
    }
    // Nothing may have come or changed while copying: a tool outside Raven could still be writing.
    if scan_again(&folder)? != scan {
        return Err(AppError::Conflict(
            "The engagement folder changed while Raven was moving it, so nothing was moved. Try again once nothing is writing to it.".into(),
        ));
    }
    let engagement = engagements::set_status(&*tx, engagement_id, "archived")?;
    tx.commit()?;

    let folder_error = fs::remove_dir_all(&folder)
        .err()
        .map(|e| format!("Every file is in the vault, but Raven couldn't delete {}: {e}", folder.display()));
    Ok(CloseOutResult { engagement, stored: scan.entries.len(), bytes: scan.bytes(), folder_error })
}

fn failed(path: &str, step: &str, e: AppError) -> AppError {
    let why = match e {
        AppError::Io(m) | AppError::Db(m) => m,
        other => other.to_string(),
    };
    AppError::Io(format!("Raven couldn't {step}: {path} ({why}). Nothing was moved or deleted."))
}

/// A scan taken again, for comparing: the same walk, so the same order.
fn scan_again(folder: &Path) -> AppResult<Scan> {
    scan(folder)
}

/// Stores one entry. Returns its id, its content hash (none for a symlink) and its size as read.
fn store(conn: &Connection, engagement_id: &str, entry: &Entry) -> AppResult<(String, Option<String>, u64)> {
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_ms();
    match &entry.kind {
        EntryKind::Symlink { target } => {
            conn.execute(
                "INSERT INTO engagement_files (id, engagement_id, path, kind, size, hash, link_target, stored_at) \
                 VALUES (?1, ?2, ?3, 'symlink', 0, NULL, ?4, ?5)",
                params![id, engagement_id, entry.path, target, now],
            )?;
            Ok((id, None, 0))
        }
        EntryKind::File { .. } => {
            conn.execute(
                "INSERT INTO engagement_files (id, engagement_id, path, kind, size, hash, link_target, stored_at) \
                 VALUES (?1, ?2, ?3, 'file', 0, NULL, NULL, ?4)",
                params![id, engagement_id, entry.path, now],
            )?;
            let mut file = File::open(&entry.abs).map_err(|e| AppError::Io(e.to_string()))?;
            let mut hasher = Hasher::new();
            let mut buf = vec![0u8; CHUNK_BYTES];
            let (mut size, mut seq) = (0u64, 0i64);
            loop {
                let n = read_full(&mut file, &mut buf)?;
                if n == 0 {
                    break;
                }
                size += n as u64;
                if size > MAX_FILE_BYTES {
                    return Err(AppError::Io(format!("it grew past {} MiB while Raven read it", MAX_FILE_BYTES >> 20)));
                }
                hasher.update(&buf[..n]);
                conn.execute(
                    "INSERT INTO engagement_file_chunks (file_id, seq, data) VALUES (?1, ?2, ?3)",
                    params![id, seq, &buf[..n]],
                )?;
                seq += 1;
            }
            let hash = to_hex(&hasher.finalize());
            conn.execute("UPDATE engagement_files SET size = ?2, hash = ?3 WHERE id = ?1", params![id, size as i64, hash])?;
            Ok((id, Some(hash), size))
        }
    }
}

/// Fills `buf` unless the file ends first; the number of bytes read.
fn read_full(file: &mut File, buf: &mut [u8]) -> AppResult<usize> {
    let mut n = 0;
    while n < buf.len() {
        match file.read(&mut buf[n..]) {
            Ok(0) => break,
            Ok(k) => n += k,
            Err(e) if e.kind() == std::io::ErrorKind::Interrupted => {}
            Err(e) => return Err(AppError::Io(e.to_string())),
        }
    }
    Ok(n)
}

/// The hash and size of a stored file's chunks, read back from the vault.
fn stored_hash(conn: &Connection, file_id: &str) -> AppResult<(String, u64)> {
    let mut hasher = Hasher::new();
    let mut size = 0u64;
    for_each_chunk(conn, file_id, |data| {
        hasher.update(data);
        size += data.len() as u64;
        Ok(())
    })?;
    Ok((to_hex(&hasher.finalize()), size))
}

/// Calls `f` with each chunk of a stored file in order, one chunk in memory at a time.
fn for_each_chunk(conn: &Connection, file_id: &str, mut f: impl FnMut(&[u8]) -> AppResult<()>) -> AppResult<()> {
    let mut st = conn.prepare("SELECT data FROM engagement_file_chunks WHERE file_id = ?1 ORDER BY seq")?;
    let mut rows = st.query([file_id])?;
    while let Some(row) = rows.next()? {
        let data = row.get_ref(0)?.as_blob().map_err(|e| AppError::Db(e.to_string()))?;
        f(data)?;
    }
    Ok(())
}

/// The scanned paths already stored for the engagement.
fn already_stored(conn: &Connection, engagement_id: &str, scan: &Scan) -> AppResult<Vec<String>> {
    let mut st = conn.prepare("SELECT EXISTS (SELECT 1 FROM engagement_files WHERE engagement_id = ?1 AND path = ?2)")?;
    let mut out = Vec::new();
    for entry in &scan.entries {
        if st.query_row(params![engagement_id, entry.path], |r| r.get::<_, bool>(0))? {
            out.push(entry.path.clone());
        }
    }
    Ok(out)
}

/// Everything under `folder`, sorted by path. Symlinks are read, never followed.
fn scan(folder: &Path) -> AppResult<Scan> {
    let mut out = Scan::default();
    walk(folder, "", &mut out)?;
    out.entries.sort_by(|a, b| a.path.cmp(&b.path));
    out.skipped.sort_by(|a, b| a.path.cmp(&b.path));
    Ok(out)
}

fn walk(dir: &Path, prefix: &str, out: &mut Scan) -> AppResult<()> {
    let read = fs::read_dir(dir).map_err(|e| AppError::Io(format!("Raven couldn't read {}: {e}", dir.display())))?;
    for item in read {
        let item = item.map_err(|e| AppError::Io(format!("Raven couldn't read {}: {e}", dir.display())))?;
        let abs = item.path();
        let name = item.file_name();
        let meta = fs::symlink_metadata(&abs).map_err(|e| AppError::Io(format!("Raven couldn't read {}: {e}", abs.display())))?;
        let Some(name) = name.to_str() else {
            let path = format!("{prefix}{}", name.to_string_lossy());
            out.skipped.push(Skipped { path, size: meta.len(), reason: SkipReason::Name });
            continue;
        };
        let path = format!("{prefix}{name}");
        let kind = meta.file_type();
        if kind.is_dir() {
            walk(&abs, &format!("{path}/"), out)?;
        } else if kind.is_symlink() {
            let target = fs::read_link(&abs).map_err(|e| AppError::Io(format!("Raven couldn't read {}: {e}", abs.display())))?;
            match target.to_str() {
                Some(target) => out.entries.push(Entry { path, abs, kind: EntryKind::Symlink { target: target.into() } }),
                None => out.skipped.push(Skipped { path, size: 0, reason: SkipReason::Name }),
            }
        } else if kind.is_file() {
            let size = meta.len();
            if size > MAX_FILE_BYTES {
                out.skipped.push(Skipped { path, size, reason: SkipReason::TooLarge });
            } else {
                out.entries.push(Entry { path, abs, kind: EntryKind::File { size, modified: meta.modified().ok() } });
            }
        } else {
            out.skipped.push(Skipped { path, size: 0, reason: SkipReason::NotAFile });
        }
    }
    Ok(())
}

/// The engagement's stored files, by path.
pub fn list(conn: &Connection, engagement_id: &str) -> AppResult<Vec<StoredFile>> {
    let mut st = conn.prepare(
        "SELECT id, path, kind, size, link_target, stored_at FROM engagement_files WHERE engagement_id = ?1 ORDER BY path",
    )?;
    let rows = st.query_map([engagement_id], |r| {
        Ok(StoredFile {
            id: r.get(0)?,
            path: r.get(1)?,
            kind: r.get(2)?,
            size: r.get::<_, i64>(3)? as u64,
            link_target: r.get(4)?,
            stored_at: r.get(5)?,
        })
    })?;
    Ok(rows.collect::<Result<_, _>>()?)
}

/// Writes stored files to `dest`, a folder the owner picked. One file (`ids` of one) goes in as `dest/<its name>`;
/// several, or all of them (`ids` `None`), go in a new folder `dest/<engagement folder's name>`, keeping their
/// relative paths. Nothing already on disk is ever overwritten, and each file is checked against its hash as written.
pub fn export(conn: &Connection, engagement_id: &str, ids: Option<&[String]>, dest: &Path) -> AppResult<ExportResult> {
    if !dest.is_dir() {
        return Err(AppError::validation("folder", "pick a folder to export into"));
    }
    let all = list(conn, engagement_id)?;
    let files: Vec<&StoredFile> = match ids {
        None => all.iter().collect(),
        Some(ids) => {
            let picked: Vec<&StoredFile> = all.iter().filter(|f| ids.contains(&f.id)).collect();
            if picked.len() != ids.len() {
                return Err(AppError::NotFound);
            }
            picked
        }
    };
    if files.is_empty() {
        return Err(AppError::NotFound);
    }
    let (root, targets): (PathBuf, Vec<PathBuf>) = if let [one] = files.as_slice() {
        let name = safe_relative(&one.path)?.file_name().map(PathBuf::from).ok_or(AppError::NotFound)?;
        let target = dest.join(name);
        (target.clone(), vec![target])
    } else {
        let root = free_name(dest, &export_folder_name(conn, engagement_id)?);
        let targets = files.iter().map(|f| Ok(root.join(safe_relative(&f.path)?))).collect::<AppResult<Vec<_>>>()?;
        (root, targets)
    };
    for target in &targets {
        if fs::symlink_metadata(target).is_ok() {
            return Err(AppError::Conflict(format!("{} already exists, so nothing was exported.", target.display())));
        }
    }
    // In path order, so a stored symlink is written before anything stored under its name, which is then skipped
    // rather than written through it: bsdtar's "Cannot extract through symlink", entry by entry.
    let mut skipped = Vec::new();
    for (file, target) in files.iter().zip(&targets) {
        if let Some(parent) = target.parent() {
            if let Some(blocked_by) = make_dirs_within(dest, parent)? {
                skipped.push(SkippedExport { path: file.path.clone(), blocked_by });
                continue;
            }
        }
        write_one(conn, file, target)?;
    }
    Ok(ExportResult { path: root.to_string_lossy().into_owned(), written: files.len() - skipped.len(), skipped })
}

/// Makes `dir` and the folders above it, up to `dest`, one at a time. Unlike `create_dir_all` it never follows a link:
/// What is in the way when one of them is already there as a symlink, or as a file, so nothing may be written below it.
fn make_dirs_within(dest: &Path, dir: &Path) -> AppResult<Option<Blocker>> {
    let rest = dir.strip_prefix(dest).map_err(|_| AppError::Io(format!("{} isn't inside the export folder", dir.display())))?;
    let mut at = dest.to_path_buf();
    for part in rest.components() {
        at.push(part);
        match fs::symlink_metadata(&at) {
            Ok(meta) if meta.is_dir() => {}
            Ok(meta) if meta.file_type().is_symlink() => return Ok(Some(Blocker::Symlink)),
            Ok(_) => return Ok(Some(Blocker::File)),
            Err(_) => fs::create_dir(&at).map_err(|e| AppError::Io(format!("Raven couldn't create {}: {e}", at.display())))?,
        }
    }
    Ok(None)
}

/// The name of the folder an export of all files goes in: the engagement folder's own name, or the engagement's slug.
fn export_folder_name(conn: &Connection, engagement_id: &str) -> AppResult<String> {
    let stored = engagements::stored_folder(conn, engagement_id)?;
    if let Some(name) = stored.as_deref().and_then(Path::file_name).and_then(|n| n.to_str()) {
        return Ok(name.to_string());
    }
    Ok(engagements::slug(&engagements::get(conn, engagement_id)?.name))
}

/// `dest/name`, or `dest/name-2`, `-3`, … while that is taken.
fn free_name(dest: &Path, name: &str) -> PathBuf {
    let mut n = 1;
    loop {
        let candidate = dest.join(if n == 1 { name.to_string() } else { format!("{name}-{n}") });
        if fs::symlink_metadata(&candidate).is_err() {
            return candidate;
        }
        n += 1;
    }
}

/// A stored path as a relative path with plain names only: nothing in the vault can write outside the export folder.
fn safe_relative(path: &str) -> AppResult<PathBuf> {
    let p = Path::new(path);
    if path.is_empty() || !p.components().all(|c| matches!(c, Component::Normal(_))) {
        return Err(AppError::Db(format!("stored path {path:?} isn't a plain relative path")));
    }
    Ok(p.to_path_buf())
}

fn write_one(conn: &Connection, file: &StoredFile, target: &Path) -> AppResult<()> {
    if file.kind == "symlink" {
        let link = file.link_target.as_deref().unwrap_or_default();
        return std::os::unix::fs::symlink(link, target)
            .map_err(|e| AppError::Io(format!("Raven couldn't write {}: {e}", target.display())));
    }
    let expected: Option<String> =
        conn.query_row("SELECT hash FROM engagement_files WHERE id = ?1", [&file.id], |r| r.get(0)).optional()?.flatten();
    let mut out = fs::OpenOptions::new()
        .write(true)
        .create_new(true)
        .open(target)
        .map_err(|e| AppError::Io(format!("Raven couldn't write {}: {e}", target.display())))?;
    let mut hasher = Hasher::new();
    let written = for_each_chunk(conn, &file.id, |data| {
        hasher.update(data);
        out.write_all(data).map_err(|e| AppError::Io(format!("Raven couldn't write {}: {e}", target.display())))
    })
    .and_then(|()| out.sync_all().map_err(|e| AppError::Io(format!("Raven couldn't write {}: {e}", target.display()))));
    let matches = expected.as_deref() == Some(to_hex(&hasher.finalize()).as_str());
    if written.is_err() || !matches {
        drop(out);
        let _ = fs::remove_file(target);
        written?;
        return Err(AppError::Db(format!("{} doesn't match what was stored, so it wasn't exported", file.path)));
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engagements::{create, EngagementInput};

    fn conn() -> Connection {
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch("PRAGMA foreign_keys = ON").unwrap();
        crate::migrations::migrate(&mut c, &mut |_, _| Ok(())).unwrap();
        c
    }

    /// An engagement whose stored folder is `root/forge`, filled with a few files.
    fn engagement_with_folder(c: &Connection, root: &Path) -> (String, PathBuf) {
        let input: EngagementInput = serde_json::from_value(serde_json::json!({
            "name": "Forge", "kind": "lab", "scopeCidrs": [],
        }))
        .unwrap();
        let id = create(c, input).unwrap().id;
        let (folder, _) = engagements::folder(c, root, &id).unwrap();
        fs::write(folder.join("nmap.txt"), b"22/tcp open ssh\n").unwrap();
        fs::create_dir_all(folder.join("loot/web")).unwrap();
        fs::write(folder.join("loot/web/index.html"), vec![7u8; CHUNK_BYTES * 2 + 5]).unwrap();
        std::os::unix::fs::symlink("/etc/passwd", folder.join("passwd")).unwrap();
        (id, folder)
    }

    fn stored_count(c: &Connection) -> (i64, i64) {
        let files = c.query_row("SELECT COUNT(*) FROM engagement_files", [], |r| r.get(0)).unwrap();
        let chunks = c.query_row("SELECT COUNT(*) FROM engagement_file_chunks", [], |r| r.get(0)).unwrap();
        (files, chunks)
    }

    #[test]
    fn the_plan_counts_what_moves_and_lists_what_wont() {
        let (c, root, home) = (conn(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (id, folder) = engagement_with_folder(&c, root.path());
        let sessions = vec![
            OpenSession { id: "s1".into(), host_name: None, shell: "/bin/zsh".into(), running_secs: None },
            OpenSession { id: "s2".into(), host_name: Some("forge".into()), shell: "/bin/zsh".into(), running_secs: Some(4320) },
        ];
        let p = plan(&c, home.path(), &id, sessions.clone()).unwrap();
        assert_eq!(p.open_sessions, sessions, "the sessions as given, in order");
        let f = p.folder.unwrap();
        assert_eq!((f.files, f.bytes, f.large), (3, 16 + (CHUNK_BYTES * 2 + 5) as u64, false));
        assert_eq!(f.path, folder.to_string_lossy());
        assert!(f.skipped.is_empty() && f.already_stored.is_empty());
    }

    #[test]
    fn no_plan_without_a_folder_or_with_an_empty_one() {
        let (c, root, home) = (conn(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let input: EngagementInput =
            serde_json::from_value(serde_json::json!({ "name": "Empty", "kind": "lab", "scopeCidrs": [] })).unwrap();
        let id = create(&c, input).unwrap().id;
        assert_eq!(plan(&c, home.path(), &id, vec![]).unwrap().folder, None, "no session ever stored one");
        let (folder, _) = engagements::folder(&c, root.path(), &id).unwrap();
        fs::create_dir_all(folder.join("empty/dirs")).unwrap();
        assert_eq!(plan(&c, home.path(), &id, vec![]).unwrap().folder, None, "only empty folders");
        fs::remove_dir_all(&folder).unwrap();
        assert_eq!(plan(&c, home.path(), &id, vec![]).unwrap().folder, None, "gone from disk");
    }

    #[test]
    fn move_and_delete_stores_every_file_readably_and_deletes_the_folder() {
        let (c, root, out) = (conn(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (id, folder) = engagement_with_folder(&c, root.path());
        let r = close_out(&c, &id, 0).unwrap();
        assert_eq!((r.stored, r.engagement.status.as_str(), r.folder_error), (3, "archived", None));
        assert!(!folder.exists(), "the folder is gone");

        let files = list(&c, &id).unwrap();
        let paths: Vec<_> = files.iter().map(|f| (f.path.as_str(), f.kind.as_str())).collect();
        assert_eq!(paths, vec![("loot/web/index.html", "file"), ("nmap.txt", "file"), ("passwd", "symlink")]);
        assert_eq!(files[2].link_target.as_deref(), Some("/etc/passwd"));
        assert_eq!(stored_count(&c).1, 4, "three chunks for the big file, one for the small");

        let all = export(&c, &id, None, out.path()).unwrap();
        assert_eq!((all.written, all.path.clone()), (3, out.path().join("forge").to_string_lossy().into_owned()));
        let back = Path::new(&all.path);
        assert_eq!(fs::read(back.join("nmap.txt")).unwrap(), b"22/tcp open ssh\n");
        assert_eq!(fs::read(back.join("loot/web/index.html")).unwrap(), vec![7u8; CHUNK_BYTES * 2 + 5]);
        assert_eq!(fs::read_link(back.join("passwd")).unwrap(), Path::new("/etc/passwd"));

        // One file goes in as itself; a second export of all of them gets a fresh folder, never overwriting.
        let one = export(&c, &id, Some(&[files[1].id.clone()]), out.path()).unwrap();
        assert_eq!((one.written, one.path), (1, out.path().join("nmap.txt").to_string_lossy().into_owned()));
        assert!(matches!(export(&c, &id, Some(&[files[1].id.clone()]), out.path()), Err(AppError::Conflict(_))));
        assert_eq!(export(&c, &id, None, out.path()).unwrap().path, out.path().join("forge-2").to_string_lossy());
    }

    #[test]
    fn a_failure_part_way_leaves_the_folder_untouched_and_nothing_stored() {
        let (c, root) = (conn(), tempfile::tempdir().unwrap());
        let (id, folder) = engagement_with_folder(&c, root.path());

        // A step fails after the copy, before the check.
        let r = close_out_with(&c, &id, 0, &mut |_| Err(AppError::Io("disk full".into())));
        assert_eq!(r, Err(AppError::Io("disk full".into())));
        assert_eq!(stored_count(&c), (0, 0));
        assert_eq!(engagements::get(&c, &id).unwrap().status, "active");
        assert!(folder.join("loot/web/index.html").exists() && folder.join("nmap.txt").exists());

        // A stored chunk doesn't match what was read: the check catches it.
        let r = close_out_with(&c, &id, 0, &mut |tx| {
            tx.execute("UPDATE engagement_file_chunks SET data = x'00' WHERE seq = 0", [])?;
            Ok(())
        });
        assert!(matches!(&r, Err(AppError::Io(m)) if m.contains("verify it in the vault")), "{r:?}");
        assert_eq!(stored_count(&c), (0, 0));
        assert!(folder.join("nmap.txt").exists());

        // A file that can't be read.
        use std::os::unix::fs::PermissionsExt;
        fs::set_permissions(folder.join("nmap.txt"), fs::Permissions::from_mode(0o000)).unwrap();
        let r = close_out(&c, &id, 0);
        fs::set_permissions(folder.join("nmap.txt"), fs::Permissions::from_mode(0o600)).unwrap();
        assert!(matches!(&r, Err(AppError::Io(m)) if m.contains("nmap.txt") && m.contains("Nothing was moved")), "{r:?}");
        assert_eq!(stored_count(&c), (0, 0));

        // A file that appears while copying.
        let new = folder.join("late.txt");
        let r = close_out_with(&c, &id, 0, &mut |_| fs::write(&new, b"x").map_err(|e| AppError::Io(e.to_string())));
        assert!(matches!(r, Err(AppError::Conflict(_))));
        assert_eq!(stored_count(&c), (0, 0));
        assert!(new.exists() && folder.join("nmap.txt").exists());
    }

    #[test]
    fn an_open_session_blocks_the_move() {
        let (c, root) = (conn(), tempfile::tempdir().unwrap());
        let (id, folder) = engagement_with_folder(&c, root.path());
        let r = close_out(&c, &id, 1);
        assert!(matches!(&r, Err(AppError::Conflict(m)) if m.contains("Close the engagement's open terminal session first")), "{r:?}");
        assert_eq!(stored_count(&c), (0, 0));
        assert!(folder.join("nmap.txt").exists());
        assert_eq!(engagements::get(&c, &id).unwrap().status, "active");
    }

    #[test]
    fn big_files_and_odd_entries_stay_behind_and_are_listed() {
        let (c, root, home) = (conn(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (id, folder) = engagement_with_folder(&c, root.path());
        let big = File::create(folder.join("memory.dmp")).unwrap();
        big.set_len(MAX_FILE_BYTES + 1).unwrap();
        let p = plan(&c, home.path(), &id, vec![]).unwrap().folder.unwrap();
        assert_eq!(p.files, 3);
        assert_eq!(p.skipped, vec![Skipped { path: "memory.dmp".into(), size: MAX_FILE_BYTES + 1, reason: SkipReason::TooLarge }]);
        // Move and delete moves the rest; the owner chose to let the big one go with the folder.
        let r = close_out(&c, &id, 0).unwrap();
        assert_eq!(r.stored, 3);
        assert!(!folder.exists());
    }

    #[test]
    fn a_path_already_stored_is_never_replaced() {
        let (c, root, home) = (conn(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (id, folder) = engagement_with_folder(&c, root.path());
        close_out(&c, &id, 0).unwrap();
        // Unarchived, a session makes the folder again, and a tool writes the same name.
        engagements::set_status(&c, &id, "active").unwrap();
        let (again, _) = engagements::folder(&c, root.path(), &id).unwrap();
        assert_eq!(again, folder);
        fs::write(folder.join("nmap.txt"), b"newer").unwrap();
        assert_eq!(plan(&c, home.path(), &id, vec![]).unwrap().folder.unwrap().already_stored, vec!["nmap.txt".to_string()]);
        assert!(matches!(close_out(&c, &id, 0), Err(AppError::Conflict(_))));
        assert_eq!(stored_count(&c).0, 3);
        assert_eq!(fs::read(folder.join("nmap.txt")).unwrap(), b"newer");
    }

    #[test]
    fn stored_paths_never_reach_outside_the_export_folder() {
        assert!(safe_relative("loot/a.txt").is_ok());
        for bad in ["", "../x", "/etc/passwd", "a/../../x", "./a"] {
            assert!(safe_relative(bad).is_err(), "{bad}");
        }
    }

    #[test]
    fn export_all_skips_what_would_go_through_a_symlink_and_writes_the_rest() {
        let (c, root, out, away) = (conn(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap(), tempfile::tempdir().unwrap());
        let (id, folder) = engagement_with_folder(&c, root.path());
        // A first close-out stores `loot` as a symlink; after unarchiving, a real `loot/x` is stored by a second one.
        fs::remove_dir_all(folder.join("loot")).unwrap();
        std::os::unix::fs::symlink(away.path(), folder.join("loot")).unwrap();
        close_out(&c, &id, 0).unwrap();
        engagements::set_status(&c, &id, "active").unwrap();
        let (folder, _) = engagements::folder(&c, root.path(), &id).unwrap();
        fs::create_dir_all(folder.join("loot")).unwrap();
        fs::write(folder.join("loot/x"), b"secret").unwrap();
        close_out(&c, &id, 0).unwrap();

        // As bsdtar: everything else is exported, the link included, and only `loot/x` is skipped and named.
        let r = export(&c, &id, None, out.path()).unwrap();
        assert_eq!((r.written, r.skipped.clone()), (3, vec![SkippedExport { path: "loot/x".into(), blocked_by: Blocker::Symlink }]));
        let back = out.path().join("forge");
        assert_eq!(fs::read(back.join("nmap.txt")).unwrap(), b"22/tcp open ssh\n");
        assert_eq!(fs::read_link(back.join("loot")).unwrap(), away.path());
        assert!(fs::read_link(back.join("passwd")).is_ok());
        assert!(fs::read_dir(away.path()).unwrap().next().is_none(), "nothing written where the link points");

        // A link already in the export folder is never followed either.
        let planted = out.path().join("planted");
        std::os::unix::fs::symlink(away.path(), &planted).unwrap();
        assert_eq!(make_dirs_within(out.path(), &planted.join("loot")).unwrap(), Some(Blocker::Symlink));
        // A file where a folder should be is named as a file.
        fs::write(out.path().join("plain"), b"").unwrap();
        assert_eq!(make_dirs_within(out.path(), &out.path().join("plain/sub")).unwrap(), Some(Blocker::File));
        assert!(fs::read_dir(away.path()).unwrap().next().is_none());
        // One file on its own goes in as itself, through no folder at all.
        let x = list(&c, &id).unwrap().into_iter().find(|f| f.path == "loot/x").unwrap();
        let one = export(&c, &id, Some(&[x.id]), out.path()).unwrap();
        assert_eq!((one.written, one.skipped.len()), (1, 0));
        assert_eq!(fs::read(out.path().join("x")).unwrap(), b"secret");
    }

    #[test]
    fn a_session_is_either_counted_by_the_close_out_or_refused_until_it_ends() {
        let outs = CloseOuts::default();
        let mut sessions = 0;
        // Registered before: counted, and the move is refused.
        outs.unless_closing("e1", || { sessions += 1; Ok(()) }).unwrap();
        let (mark, counted) = outs.begin("e1", || sessions).unwrap();
        assert_eq!(counted, 1);
        // During: refused; another engagement isn't affected; a second close-out of the same one is refused.
        assert!(matches!(outs.unless_closing("e1", || Ok(())), Err(AppError::Conflict(_))));
        assert!(outs.unless_closing("e2", || Ok(())).is_ok());
        assert!(matches!(outs.begin("e1", || 0), Err(AppError::Conflict(_))));
        // After, done or failed: sessions open again.
        drop(mark);
        assert!(outs.unless_closing("e1", || Ok(())).is_ok());
    }

    #[test]
    fn deleting_the_engagement_deletes_its_stored_files() {
        let (c, root) = (conn(), tempfile::tempdir().unwrap());
        let (id, _) = engagement_with_folder(&c, root.path());
        close_out(&c, &id, 0).unwrap();
        engagements::delete(&c, &id).unwrap();
        assert_eq!(stored_count(&c), (0, 0));
    }
}
