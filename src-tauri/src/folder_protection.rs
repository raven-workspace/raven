//! The engagement folder's two cheap protections (RAV-118, SR-6 in docs/specs/terminal.md). The folder is outside the
//! vault's encryption, so Raven:
//!
//! - **checks full-disk encryption** (FileVault on macOS, dm-crypt under the home folder on Linux) at launch and when
//!   an engagement folder is first made, for Settings to warn when it is off or can't be told. It never blocks anything.
//! - **keeps each engagement folder out of Time Machine** on macOS, when it is made and, for folders already there, at
//!   launch. Linux has no Time Machine, and Kali's default desktop (Xfce) runs no file indexer, so there is nothing to
//!   do there.
//!
//! Spotlight is kept out by the root's name instead (RAV-154): new engagement folders go in `~/Raven.noindex` on macOS
//! (`engagements::folder_root`), because on macOS 27 a `.metadata_never_index` file no longer stops indexing and a
//! `*.noindex` name above the files does. Folders made in `~/Raven` before that stay there, still indexed.
//!
//! Every command here is a fixed program with fixed arguments and a path Raven picked: nothing from the page reaches a
//! command line. Nothing here needs admin rights.

use crate::error::{AppError, AppResult};
use serde::Serialize;
use std::ffi::{OsStr, OsString};
use std::path::{Path, PathBuf};
use std::sync::Mutex;

/// Whether the disk holding the home folder is encrypted. `Unknown` when the check can't tell: never a guess at `On`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize)]
#[serde(rename_all = "lowercase")]
pub enum DiskEncryption {
    On,
    Off,
    Unknown,
}

/// The last check's result, for Settings: filled at launch, refreshed when an engagement folder is made.
#[derive(Default)]
pub struct DiskEncryptionState(Mutex<Option<DiskEncryption>>);

impl DiskEncryptionState {
    /// Runs the check and keeps its result.
    pub fn refresh(&self) -> DiskEncryption {
        let state = disk_encryption();
        *self.0.lock().unwrap_or_else(|e| e.into_inner()) = Some(state);
        state
    }

    /// The kept result, or a fresh check if there is none yet.
    pub fn get(&self) -> DiskEncryption {
        let kept = *self.0.lock().unwrap_or_else(|e| e.into_inner());
        kept.unwrap_or_else(|| self.refresh())
    }
}

/// This machine's full-disk encryption state.
pub fn disk_encryption() -> DiskEncryption {
    #[cfg(target_os = "macos")]
    {
        // `fdesetup status` needs no admin rights.
        match std::process::Command::new("/usr/bin/fdesetup").arg("status").output() {
            Ok(out) if out.status.success() => from_fdesetup(&String::from_utf8_lossy(&out.stdout)),
            _ => DiskEncryption::Unknown,
        }
    }
    #[cfg(target_os = "linux")]
    {
        let Some(home) = std::env::var_os("HOME").filter(|h| !h.is_empty()) else { return DiskEncryption::Unknown };
        let Ok(mountinfo) = std::fs::read_to_string("/proc/self/mountinfo") else { return DiskEncryption::Unknown };
        from_home(&mountinfo, Path::new(&home), Path::new("/sys"), Path::new("/"))
    }
    #[cfg(not(any(target_os = "macos", target_os = "linux")))]
    {
        DiskEncryption::Unknown
    }
}

/// `fdesetup status` output: "FileVault is On." or "FileVault is Off.". While FileVault is still encrypting or
/// decrypting, part of the disk is plaintext, and anything else is a wording this doesn't know: both are `Unknown`.
fn from_fdesetup(stdout: &str) -> DiskEncryption {
    let mut lines = stdout.lines().map(str::trim).filter(|l| !l.is_empty());
    let first = lines.next().unwrap_or("");
    let busy = stdout.contains("in progress");
    if first.starts_with("FileVault is On") && !busy {
        DiskEncryption::On
    } else if first.starts_with("FileVault is Off") && !busy {
        DiskEncryption::Off
    } else {
        DiskEncryption::Unknown
    }
}

/// [`from_sysfs`] for `home` with its symlinks resolved first: mount points are real paths, so a home reached through a
/// link (`/home` → `/data/home`) would otherwise match the mount the link sits on, not the one its files are on. A home
/// that can't be resolved is `Unknown`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn from_home(mountinfo: &str, home: &Path, sys: &Path, root: &Path) -> DiskEncryption {
    match std::fs::canonicalize(home) {
        Ok(home) => from_sysfs(mountinfo, &home, sys, root),
        Err(_) => DiskEncryption::Unknown,
    }
}

/// Whether the filesystem holding `home` (a path with no symlinks in it) sits on a dm-crypt (LUKS) device, read from
/// `/proc/self/mountinfo` and sysfs. `sys` is sysfs's mount point and `root` the filesystem root that device paths
/// resolve against (both fixed outside tests).
///
/// The mount is the one with the longest mount point above `home`. Its device is found by number
/// (`<sys>/dev/block/<major>:<minor>`) or, for a filesystem with an anonymous device number such as btrfs, by its
/// source path (`/dev/mapper/…`). The device is encrypted if it, or any device under it (LVM on LUKS), is a dm-crypt
/// target. A mount with no block device under it (tmpfs, ZFS, NFS, an overlay) is `Unknown`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn from_sysfs(mountinfo: &str, home: &Path, sys: &Path, root: &Path) -> DiskEncryption {
    let Some((dev, source)) = mount_of(mountinfo, home) else { return DiskEncryption::Unknown };
    let by_number = std::fs::read_link(sys.join("dev/block").join(dev)).ok().and_then(|p| p.file_name().map(OsString::from));
    let by_source = || {
        let source = source.strip_prefix('/')?;
        let device = std::fs::canonicalize(root.join(source)).ok()?;
        device.file_name().map(OsString::from)
    };
    let Some(name) = by_number.or_else(by_source) else { return DiskEncryption::Unknown };
    match on_dm_crypt(sys, &name, 0) {
        Some(true) => DiskEncryption::On,
        Some(false) => DiskEncryption::Off,
        None => DiskEncryption::Unknown,
    }
}

/// The `major:minor` and source of the mount holding `path`: the longest mount point that is `path` or above it.
/// Mountinfo lines are `id parent major:minor root mountpoint options [optional…] - fstype source superoptions`.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn mount_of<'a>(mountinfo: &'a str, path: &Path) -> Option<(&'a str, &'a str)> {
    let mut best: Option<(usize, &str, &str)> = None;
    for line in mountinfo.lines() {
        let fields: Vec<&str> = line.split(' ').collect();
        let Some(dash) = fields.iter().position(|f| *f == "-") else { continue };
        let (Some(dev), Some(point), Some(source)) = (fields.get(2), fields.get(4), fields.get(dash + 2)) else { continue };
        // Mountinfo escapes a space in a path as `\040`.
        let point = point.replace("\\040", " ");
        if path.starts_with(&point) && best.is_none_or(|(len, _, _)| point.len() >= len) {
            best = Some((point.len(), dev, source));
        }
    }
    best.map(|(_, dev, source)| (dev, source))
}

/// Whether block device `name` (`dm-0`, `sda2`) is, or sits on, a dm-crypt target; `None` if sysfs doesn't know it.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
fn on_dm_crypt(sys: &Path, name: &OsStr, depth: u8) -> Option<bool> {
    let dir = sys.join("class/block").join(name);
    if !dir.exists() || depth > 8 {
        return None;
    }
    // A device-mapper device's uuid names its target: `CRYPT-LUKS2-…` for LUKS, `LVM-…` for a logical volume.
    if std::fs::read_to_string(dir.join("dm/uuid")).is_ok_and(|uuid| uuid.starts_with("CRYPT-")) {
        return Some(true);
    }
    let Ok(slaves) = std::fs::read_dir(dir.join("slaves")) else { return Some(false) };
    let mut known = Some(false);
    for slave in slaves.flatten() {
        match on_dm_crypt(sys, &slave.file_name(), depth + 1) {
            Some(true) => return Some(true),
            None => known = None,
            Some(false) => {}
        }
    }
    known
}

/// Keeps a just-made engagement folder out of backups.
pub fn protect(dir: &Path) -> AppResult<()> {
    exclude_from_backups(dir)
}

/// What [`protect_existing`] did: the folders it protected, and those that failed, with why.
#[derive(Debug, Default)]
pub struct Protected {
    pub done: Vec<PathBuf>,
    pub failed: Vec<(PathBuf, AppError)>,
}

/// At launch: protects every folder already in `root` (`engagements::folder_roots`) that isn't yet. That is every vault's engagement
/// folders (dev, overhaul and release share the root) and those a deleted engagement left behind. A folder that already
/// has its exclusion is skipped, since `tmutil` can take seconds a folder. One failure doesn't stop the rest.
pub fn protect_existing(root: &Path) -> Protected {
    let mut out = Protected::default();
    let Ok(entries) = std::fs::read_dir(root) else { return out };
    for entry in entries.flatten() {
        let path = entry.path();
        let hidden = entry.file_name().to_string_lossy().starts_with('.');
        // `file_type` doesn't follow symlinks: a link in the root may point anywhere, so it is left alone.
        if hidden || !entry.file_type().is_ok_and(|t| t.is_dir()) || is_protected(&path) {
            continue;
        }
        match protect(&path) {
            Ok(()) => out.done.push(path),
            Err(e) => out.failed.push((path, e)),
        }
    }
    out
}

/// The attribute a sticky Time Machine exclusion sets on the folder.
#[cfg(target_os = "macos")]
const BACKUP_EXCLUDE_ATTR: &str = "com.apple.metadata:com_apple_backup_excludeItem";

/// Whether `dir` already carries the sticky Time Machine exclusion. Read from the folder's attribute (`xattr -p`, fast),
/// not `tmutil isexcluded`, which is slow and also says yes for a folder skipped only because a parent is.
#[cfg(target_os = "macos")]
fn is_protected(dir: &Path) -> bool {
    std::process::Command::new("/usr/bin/xattr")
        .args(["-p", BACKUP_EXCLUDE_ATTR])
        .arg(dir)
        .output()
        .is_ok_and(|out| out.status.success())
}

/// Linux has nothing to protect a folder from, so nothing is ever left to do.
#[cfg(not(target_os = "macos"))]
fn is_protected(_dir: &Path) -> bool {
    true
}

/// macOS: a sticky Time Machine exclusion (`tmutil addexclusion` without `-p`): an attribute on the folder itself, so it
/// moves with the folder and needs no admin rights. Setting it again on a folder that has it changes nothing. It is set
/// even on a folder Time Machine already skips for another reason (a parent excluded in its settings), since that
/// reason doesn't move with the folder.
#[cfg(target_os = "macos")]
fn exclude_from_backups(dir: &Path) -> AppResult<()> {
    let out = std::process::Command::new("/usr/bin/tmutil")
        .arg("addexclusion")
        .arg(dir)
        .output()
        .map_err(|e| AppError::Io(format!("could not run tmutil: {e}")))?;
    if !out.status.success() {
        return Err(AppError::Io(format!(
            "tmutil addexclusion failed for {}: {}",
            dir.display(),
            String::from_utf8_lossy(&out.stderr).trim()
        )));
    }
    Ok(())
}

#[cfg(not(target_os = "macos"))]
fn exclude_from_backups(_dir: &Path) -> AppResult<()> {
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn filevault_on_off_and_anything_else() {
        assert_eq!(from_fdesetup("FileVault is On.\n"), DiskEncryption::On);
        assert_eq!(from_fdesetup("FileVault is Off.\n"), DiskEncryption::Off);
        // Off until the restart that turns it on: nothing is encrypted yet.
        assert_eq!(from_fdesetup("FileVault is Off, but will be enabled after the next restart.\n"), DiskEncryption::Off);
        assert_eq!(
            from_fdesetup("FileVault is On.\nEncryption in progress: Percent completed = 41.2\n"),
            DiskEncryption::Unknown,
            "part of the disk is still plaintext"
        );
        assert_eq!(from_fdesetup("FileVault is On.\nDecryption in progress: Percent completed = 8.0\n"), DiskEncryption::Unknown);
        assert_eq!(from_fdesetup(""), DiskEncryption::Unknown);
        assert_eq!(from_fdesetup("Error: something new\n"), DiskEncryption::Unknown);
    }

    #[test]
    fn the_result_reaches_the_page_as_a_lowercase_word() {
        let words: Vec<String> = [DiskEncryption::On, DiskEncryption::Off, DiskEncryption::Unknown]
            .iter()
            .map(|s| serde_json::to_string(s).unwrap())
            .collect();
        assert_eq!(words, [r#""on""#, r#""off""#, r#""unknown""#]);
    }

    #[test]
    fn the_kept_result_is_the_last_check() {
        let state = DiskEncryptionState::default();
        let checked = state.refresh();
        assert_eq!(state.get(), checked);
        assert_eq!(DiskEncryptionState::default().get(), disk_encryption(), "an empty state checks");
    }

    const MOUNTINFO: &str = "\
22 1 259:2 / / rw,relatime shared:1 - ext4 /dev/nvme0n1p2 rw
30 22 0:26 / /tmp rw shared:5 - tmpfs tmpfs rw
31 22 254:1 / /home rw,relatime shared:6 - ext4 /dev/mapper/home rw
40 22 0:44 / /srv/my\\040data rw - zfs tank/data rw
";

    #[test]
    fn the_home_folder_s_mount_is_the_longest_one_above_it() {
        assert_eq!(mount_of(MOUNTINFO, Path::new("/home/kali")), Some(("254:1", "/dev/mapper/home")));
        assert_eq!(mount_of(MOUNTINFO, Path::new("/root")), Some(("259:2", "/dev/nvme0n1p2")));
        assert_eq!(mount_of(MOUNTINFO, Path::new("/srv/my data/u")), Some(("0:44", "tank/data")));
        // `/homework` is not under `/home`.
        assert_eq!(mount_of(MOUNTINFO, Path::new("/homework")), Some(("259:2", "/dev/nvme0n1p2")));
        assert_eq!(mount_of("", Path::new("/home/kali")), None);
    }

    /// A fake sysfs: each `(name, dm uuid, slaves, major:minor)` is a block device.
    fn sysfs(devices: &[(&str, Option<&str>, &[&str], &str)]) -> tempfile::TempDir {
        let sys = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(sys.path().join("dev/block")).unwrap();
        for (name, uuid, slaves, dev) in devices {
            let dir = sys.path().join("class/block").join(name);
            std::fs::create_dir_all(dir.join("slaves")).unwrap();
            if let Some(uuid) = uuid {
                std::fs::create_dir_all(dir.join("dm")).unwrap();
                std::fs::write(dir.join("dm/uuid"), format!("{uuid}\n")).unwrap();
            }
            for slave in *slaves {
                std::fs::write(dir.join("slaves").join(slave), "").unwrap();
            }
            #[cfg(unix)]
            std::os::unix::fs::symlink(format!("../../devices/virtual/block/{name}"), sys.path().join("dev/block").join(dev)).unwrap();
        }
        sys
    }

    fn mountinfo(dev: &str, source: &str) -> String {
        format!("22 1 0:20 / / rw - ext4 /dev/sda1 rw\n31 22 {dev} / /home rw - ext4 {source} rw\n")
    }

    #[cfg(unix)]
    #[test]
    fn luks_under_the_home_folder_is_on() {
        let sys = sysfs(&[("dm-0", Some("CRYPT-LUKS2-0123abcd-luks-home"), &["nvme0n1p3"], "254:0"), ("nvme0n1p3", None, &[], "259:3")]);
        let home = Path::new("/home/kali");
        assert_eq!(from_sysfs(&mountinfo("254:0", "/dev/mapper/luks-home"), home, sys.path(), sys.path()), DiskEncryption::On);
    }

    #[cfg(unix)]
    #[test]
    fn lvm_on_luks_is_on() {
        // Kali's installer's "encrypted LVM": the root logical volume sits on the LUKS device.
        let sys = sysfs(&[
            ("dm-1", Some("LVM-abcdefgh"), &["dm-0"], "254:1"),
            ("dm-0", Some("CRYPT-LUKS2-0123abcd-sda5_crypt"), &["sda5"], "254:0"),
            ("sda5", None, &[], "8:5"),
        ]);
        let home = Path::new("/home/kali");
        assert_eq!(from_sysfs(&mountinfo("254:1", "/dev/mapper/kali--vg-root"), home, sys.path(), sys.path()), DiskEncryption::On);
    }

    #[cfg(unix)]
    #[test]
    fn a_plain_partition_or_plain_lvm_is_off() {
        let sys = sysfs(&[("dm-1", Some("LVM-abcdefgh"), &["sda5"], "254:1"), ("sda5", None, &[], "8:5")]);
        let home = Path::new("/home/kali");
        assert_eq!(from_sysfs(&mountinfo("8:5", "/dev/sda5"), home, sys.path(), sys.path()), DiskEncryption::Off);
        assert_eq!(from_sysfs(&mountinfo("254:1", "/dev/mapper/kali--vg-root"), home, sys.path(), sys.path()), DiskEncryption::Off);
    }

    #[cfg(unix)]
    #[test]
    fn btrfs_s_anonymous_device_is_found_by_its_source() {
        let sys = sysfs(&[("dm-0", Some("CRYPT-LUKS2-0123abcd-luks"), &["sda2"], "254:0"), ("sda2", None, &[], "8:2")]);
        // `<root>/dev/mapper/luks` links to the device node, as udev makes it.
        let root = tempfile::tempdir().unwrap();
        std::fs::create_dir_all(root.path().join("dev/mapper")).unwrap();
        std::fs::write(root.path().join("dev/dm-0"), "").unwrap();
        std::os::unix::fs::symlink("../dm-0", root.path().join("dev/mapper/luks")).unwrap();
        let home = Path::new("/home/kali");
        assert_eq!(from_sysfs(&mountinfo("0:35", "/dev/mapper/luks"), home, sys.path(), root.path()), DiskEncryption::On);
    }

    #[cfg(unix)]
    #[test]
    fn no_block_device_or_no_mount_is_unknown() {
        let sys = sysfs(&[("sda5", None, &[], "8:5")]);
        let home = Path::new("/home/kali");
        // ZFS, tmpfs, NFS: no block device to look at.
        assert_eq!(from_sysfs(&mountinfo("0:44", "rpool/home"), home, sys.path(), sys.path()), DiskEncryption::Unknown);
        assert_eq!(from_sysfs(&mountinfo("0:30", "tmpfs"), home, sys.path(), sys.path()), DiskEncryption::Unknown);
        assert_eq!(from_sysfs("", home, sys.path(), sys.path()), DiskEncryption::Unknown);
        // A device sysfs doesn't know.
        assert_eq!(from_sysfs(&mountinfo("8:9", "/dev/sdz9"), home, sys.path(), sys.path()), DiskEncryption::Unknown);
    }

    #[cfg(unix)]
    #[test]
    fn a_device_under_it_that_sysfs_doesn_t_know_makes_it_unknown() {
        let sys = sysfs(&[("dm-1", Some("LVM-abcdefgh"), &["sdq1"], "254:1")]);
        let home = Path::new("/home/kali");
        assert_eq!(from_sysfs(&mountinfo("254:1", "/dev/mapper/vg-home"), home, sys.path(), sys.path()), DiskEncryption::Unknown);
    }

    /// `/home` a link to a plain partition, under a root on LUKS: the home's files are on the plain one.
    #[cfg(unix)]
    #[test]
    fn a_symlinked_home_is_checked_where_its_files_are() {
        let sys = sysfs(&[
            ("dm-0", Some("CRYPT-LUKS2-0123abcd-root"), &["sda1"], "254:0"),
            ("sda1", None, &[], "8:1"),
            ("sdb1", None, &[], "8:17"),
        ]);
        let disk = tempfile::tempdir().unwrap();
        let disk = std::fs::canonicalize(disk.path()).unwrap();
        std::fs::create_dir_all(disk.join("data/home/kali")).unwrap();
        std::os::unix::fs::symlink(disk.join("data/home"), disk.join("home")).unwrap();
        let mountinfo = format!(
            "22 1 254:0 / / rw - ext4 /dev/mapper/root rw\n40 22 8:17 / {} rw - ext4 /dev/sdb1 rw\n",
            disk.join("data").display()
        );
        let home = disk.join("home/kali");
        assert_eq!(from_home(&mountinfo, &home, sys.path(), sys.path()), DiskEncryption::Off);
        // Read as written, the same home matches the LUKS root: the guess this rules out.
        assert_eq!(from_sysfs(&mountinfo, &home, sys.path(), sys.path()), DiskEncryption::On);
        assert_eq!(from_home(&mountinfo, &disk.join("gone"), sys.path(), sys.path()), DiskEncryption::Unknown);
    }

    /// CI's Linux runners: an unencrypted disk with sysfs mounted, so the real check must say Off, not Unknown. Run
    /// only where CI says so, since a developer's own machine may well be encrypted.
    #[cfg(target_os = "linux")]
    #[test]
    fn ci_runner_s_disk_is_off() {
        if std::env::var_os("GITHUB_ACTIONS").is_none() {
            return;
        }
        assert_eq!(disk_encryption(), DiskEncryption::Off);
    }

    /// Whether `dir` carries Time Machine's sticky exclusion. Not `tmutil isexcluded`: the temporary folders these
    /// tests use are under `$TMPDIR`, which Time Machine already skips.
    #[cfg(target_os = "macos")]
    fn sticky_excluded(dir: &Path) -> bool {
        is_protected(dir)
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn a_folder_made_here_is_excluded_from_time_machine() {
        let dir = tempfile::tempdir().unwrap();
        let folder = dir.path().join("forge");
        std::fs::create_dir(&folder).unwrap();
        assert!(!sticky_excluded(&folder));
        protect(&folder).unwrap();
        assert!(sticky_excluded(&folder));
        protect(&folder).unwrap();
        assert!(sticky_excluded(&folder), "a second call leaves it excluded");
    }

    #[cfg(target_os = "macos")]
    #[test]
    fn launch_protects_folders_already_there_and_skips_files_links_and_hidden_ones() {
        let root = tempfile::tempdir().unwrap();
        for name in ["forge", "lab-2", ".cache"] {
            std::fs::create_dir(root.path().join(name)).unwrap();
        }
        std::fs::write(root.path().join("notes.txt"), "").unwrap();
        let elsewhere = tempfile::tempdir().unwrap();
        std::os::unix::fs::symlink(elsewhere.path(), root.path().join("link")).unwrap();
        let first = protect_existing(root.path());
        assert!(first.failed.is_empty(), "{:?}", first.failed);
        let mut done = first.done;
        done.sort();
        assert_eq!(done, [root.path().join("forge"), root.path().join("lab-2")]);
        assert!(sticky_excluded(&root.path().join("forge")));
        assert!(sticky_excluded(&root.path().join("lab-2")));
        assert!(!sticky_excluded(&root.path().join(".cache")));
        assert!(!sticky_excluded(elsewhere.path()));

        // The next launch sends no folder to `tmutil` again; a folder made since is the only one it protects.
        std::fs::create_dir(root.path().join("new")).unwrap();
        let next = protect_existing(root.path());
        assert!(next.failed.is_empty(), "{:?}", next.failed);
        assert_eq!(next.done, [root.path().join("new")]);

        let missing = protect_existing(&root.path().join("missing"));
        assert!(missing.done.is_empty() && missing.failed.is_empty());
    }
}
