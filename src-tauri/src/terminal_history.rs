//! What the built-in terminal keeps in the vault (docs/specs/terminal.md §5.3): each engagement's typed command
//! lines. The engagement folder is in `engagements`.
//!
//! Sessions write no history file (SR-4). Every command line a Raven session runs (never its output) is stored here,
//! encrypted with the rest of the vault, and a new session in the same engagement is preloaded with it.
//!
//! Needs no terminal feature, so it is checked on every build.

use crate::db::now_ms;
use crate::error::AppResult;
use rusqlite::{Connection, params};

/// How many of an engagement's command lines a new session is preloaded with: the most recent ones.
pub const PRELOAD_LIMIT: usize = 10_000;

/// Store one command line typed in a session of `engagement_id`. Blank lines are not stored.
pub fn record(conn: &Connection, engagement_id: &str, command: &str) -> AppResult<()> {
    if command.trim().is_empty() {
        return Ok(());
    }
    conn.execute(
        "INSERT INTO terminal_commands (engagement_id, command, created_at) VALUES (?1, ?2, ?3)",
        params![engagement_id, command, now_ms()],
    )?;
    Ok(())
}

/// The engagement's most recent `limit` command lines, oldest first, as a shell's history wants them.
pub fn recent(conn: &Connection, engagement_id: &str, limit: usize) -> AppResult<Vec<String>> {
    let mut stmt = conn.prepare(
        "SELECT command FROM (SELECT id, command FROM terminal_commands WHERE engagement_id = ?1 \
         ORDER BY id DESC LIMIT ?2) ORDER BY id",
    )?;
    let limit = i64::try_from(limit).unwrap_or(i64::MAX);
    let rows = stmt.query_map(params![engagement_id, limit], |r| r.get(0))?;
    Ok(rows.collect::<Result<_, _>>()?)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engagements::{self, EngagementInput};
    use crate::migrations;

    fn open() -> Connection {
        let mut c = Connection::open_in_memory().unwrap();
        c.execute_batch("PRAGMA foreign_keys = ON").unwrap();
        migrations::migrate(&mut c, &mut |_, _| Ok(())).unwrap();
        c
    }

    fn eng(c: &Connection, name: &str) -> String {
        engagements::create(
            c,
            EngagementInput {
                name: name.into(),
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

    #[test]
    fn records_command_lines_per_engagement_oldest_first() {
        let c = open();
        let a = eng(&c, "a");
        let b = eng(&c, "b");
        record(&c, &a, "nmap -sV 192.0.2.5").unwrap();
        record(&c, &b, "id").unwrap();
        record(&c, &a, "   ").unwrap();
        record(&c, &a, "gobuster dir -u http://$RHOST").unwrap();
        assert_eq!(recent(&c, &a, 100).unwrap(), ["nmap -sV 192.0.2.5", "gobuster dir -u http://$RHOST"]);
        assert_eq!(recent(&c, &b, 100).unwrap(), ["id"]);
    }

    #[test]
    fn preload_keeps_the_most_recent_commands() {
        let c = open();
        let a = eng(&c, "a");
        for n in 1..=5 {
            record(&c, &a, &format!("echo {n}")).unwrap();
        }
        assert_eq!(recent(&c, &a, 2).unwrap(), ["echo 4", "echo 5"]);
    }

    #[test]
    fn deleting_the_engagement_deletes_its_history() {
        let c = open();
        let a = eng(&c, "a");
        record(&c, &a, "whoami").unwrap();
        engagements::delete(&c, &a).unwrap();
        let n: i64 = c.query_row("SELECT count(*) FROM terminal_commands", [], |r| r.get(0)).unwrap();
        assert_eq!(n, 0);
    }

}
