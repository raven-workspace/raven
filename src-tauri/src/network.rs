//! Pivot network: tunnels (how traffic reaches a subnet) and hops (who we moved from and to).

use crate::db::{atomic, blank_to_none, check_in_engagement, check_scope, delete_by_id, now_ms};
use crate::engagements::{valid_cidr, valid_ipv4};
use crate::error::{AppError, AppResult};
use rusqlite::{params, Connection, OptionalExtension, Row};
use serde::{Deserialize, Serialize};

pub(crate) const MAX_SUBNETS: usize = 50;

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Tunnel {
    pub id: String,
    pub engagement_id: String,
    pub kind: String,
    pub via_host_id: String,
    pub subnets: Vec<String>,
    pub callback_ip: String,
    pub status: String,
    pub notes: Option<String>,
    pub created_at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct TunnelInput {
    pub kind: String,
    pub via_host_id: String,
    #[serde(default)]
    pub subnets: Vec<String>,
    #[serde(default)]
    pub callback_ip: String,
    pub status: String,
    #[serde(default)]
    pub notes: Option<String>,
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Hop {
    pub id: String,
    pub engagement_id: String,
    pub from_host_id: Option<String>,
    pub to_host_id: String,
    pub via: String,
    pub log_entry_id: Option<String>,
    pub at: i64,
    pub updated_at: i64,
}

#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct HopInput {
    #[serde(default)]
    pub from_host_id: Option<String>,
    pub to_host_id: String,
    pub via: String,
    #[serde(default)]
    pub log_entry_id: Option<String>,
    #[serde(default)]
    pub at: Option<i64>,
}

struct CleanTunnel {
    kind: String,
    via: String,
    subnets: Vec<String>,
    callback_ip: String,
    status: String,
    notes: Option<String>,
}

fn clean_tunnel(conn: &Connection, engagement_id: &str, i: TunnelInput) -> AppResult<CleanTunnel> {
    if !matches!(i.kind.as_str(), "ligolo" | "chisel" | "ssh" | "socks" | "other") {
        return Err(AppError::validation("kind", "kind must be ligolo, chisel, ssh, socks or other"));
    }
    if !matches!(i.status.as_str(), "up" | "down") {
        return Err(AppError::validation("status", "status must be up or down"));
    }
    let subnets: Vec<String> = i.subnets.iter().map(|s| s.trim().to_string()).collect();
    if subnets.len() > MAX_SUBNETS {
        return Err(AppError::validation("subnets", "too many subnets"));
    }
    if let Some(bad) = subnets.iter().find(|s| !valid_cidr(s)) {
        return Err(AppError::validation("subnets", format!("invalid IPv4 CIDR: {bad}")));
    }
    let callback_ip = i.callback_ip.trim().to_string();
    if !callback_ip.is_empty() && !valid_ipv4(&callback_ip) {
        return Err(AppError::validation("callbackIp", "must be a single IPv4 address"));
    }
    check_scope(conn, engagement_id, Some(&i.via_host_id))?;
    let notes = blank_to_none(i.notes.as_deref());
    Ok(CleanTunnel { kind: i.kind, via: i.via_host_id, subnets, callback_ip, status: i.status, notes })
}

const TUNNEL_COLS: &str = "id, engagement_id, kind, via_host_id, subnets, callback_ip, status, notes, created_at, updated_at";

fn tunnel_row(r: &Row) -> rusqlite::Result<Tunnel> {
    let subnets: String = r.get(4)?;
    Ok(Tunnel {
        id: r.get(0)?,
        engagement_id: r.get(1)?,
        kind: r.get(2)?,
        via_host_id: r.get(3)?,
        subnets: serde_json::from_str(&subnets).unwrap_or_default(),
        callback_ip: r.get(5)?,
        status: r.get(6)?,
        notes: r.get(7)?,
        created_at: r.get(8)?,
        updated_at: r.get(9)?,
    })
}

fn tunnel_get(conn: &Connection, id: &str) -> AppResult<Tunnel> {
    conn.query_row(&format!("SELECT {TUNNEL_COLS} FROM tunnels WHERE id = ?1"), [id], tunnel_row).optional()?.ok_or(AppError::NotFound)
}

pub fn tunnels_list(conn: &Connection, engagement_id: &str) -> AppResult<Vec<Tunnel>> {
    let mut st = conn.prepare(&format!("SELECT {TUNNEL_COLS} FROM tunnels WHERE engagement_id = ?1 ORDER BY created_at, rowid"))?;
    let rows = st.query_map([engagement_id], tunnel_row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn tunnel_create(conn: &Connection, engagement_id: &str, input: TunnelInput) -> AppResult<Tunnel> {
    check_scope(conn, engagement_id, None)?;
    let c = clean_tunnel(conn, engagement_id, input)?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_ms();
    conn.execute(
        "INSERT INTO tunnels (id, engagement_id, kind, via_host_id, subnets, callback_ip, status, notes, created_at, updated_at) \
         VALUES (?1,?2,?3,?4,?5,?6,?7,?8,?9,?9)",
        params![id, engagement_id, c.kind, c.via, serde_json::to_string(&c.subnets)?, c.callback_ip, c.status, c.notes, now],
    )?;
    tunnel_get(conn, &id)
}

pub fn tunnel_update(conn: &Connection, id: &str, input: TunnelInput) -> AppResult<Tunnel> {
    let current = tunnel_get(conn, id)?;
    let c = clean_tunnel(conn, &current.engagement_id, input)?;
    conn.execute(
        "UPDATE tunnels SET kind=?2, via_host_id=?3, subnets=?4, callback_ip=?5, status=?6, notes=?7, updated_at=?8 WHERE id=?1",
        params![id, c.kind, c.via, serde_json::to_string(&c.subnets)?, c.callback_ip, c.status, c.notes, now_ms()],
    )?;
    tunnel_get(conn, id)
}

pub fn tunnel_delete(conn: &Connection, id: &str) -> AppResult<()> {
    delete_by_id(conn, "tunnels", id)
}

struct CleanHop {
    from: Option<String>,
    to: String,
    via: String,
    log_entry_id: Option<String>,
    at: Option<i64>,
}

fn clean_hop(conn: &Connection, engagement_id: &str, i: HopInput) -> AppResult<CleanHop> {
    let via = i.via.trim().to_string();
    if via.is_empty() {
        return Err(AppError::validation("via", "via must not be blank"));
    }
    if i.from_host_id.as_deref() == Some(i.to_host_id.as_str()) {
        return Err(AppError::validation("toHostId", "a hop must go to a different host"));
    }
    check_scope(conn, engagement_id, Some(&i.to_host_id))?;
    if let Some(f) = &i.from_host_id {
        check_scope(conn, engagement_id, Some(f))?;
    }
    if let Some(l) = &i.log_entry_id {
        check_in_engagement(conn, "log_entries", engagement_id, l)?;
    }
    Ok(CleanHop { from: i.from_host_id, to: i.to_host_id, via, log_entry_id: i.log_entry_id, at: i.at })
}

const HOP_COLS: &str = "id, engagement_id, from_host_id, to_host_id, via, log_entry_id, at, updated_at";

fn hop_row(r: &Row) -> rusqlite::Result<Hop> {
    Ok(Hop {
        id: r.get(0)?,
        engagement_id: r.get(1)?,
        from_host_id: r.get(2)?,
        to_host_id: r.get(3)?,
        via: r.get(4)?,
        log_entry_id: r.get(5)?,
        at: r.get(6)?,
        updated_at: r.get(7)?,
    })
}

fn hop_get(conn: &Connection, id: &str) -> AppResult<Hop> {
    conn.query_row(&format!("SELECT {HOP_COLS} FROM hops WHERE id = ?1"), [id], hop_row).optional()?.ok_or(AppError::NotFound)
}

pub fn hops_list(conn: &Connection, engagement_id: &str) -> AppResult<Vec<Hop>> {
    let mut st = conn.prepare(&format!("SELECT {HOP_COLS} FROM hops WHERE engagement_id = ?1 ORDER BY at, rowid"))?;
    let rows = st.query_map([engagement_id], hop_row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

pub fn hop_create(conn: &Connection, engagement_id: &str, input: HopInput) -> AppResult<Hop> {
    check_scope(conn, engagement_id, None)?;
    let c = clean_hop(conn, engagement_id, input)?;
    let id = uuid::Uuid::new_v4().to_string();
    let now = now_ms();
    conn.execute(
        "INSERT INTO hops (id, engagement_id, from_host_id, to_host_id, via, log_entry_id, at, updated_at) VALUES (?1,?2,?3,?4,?5,?6,?7,?8)",
        params![id, engagement_id, c.from, c.to, c.via, c.log_entry_id, c.at.unwrap_or(now), now],
    )?;
    hop_get(conn, &id)
}

pub fn hop_update(conn: &Connection, id: &str, input: HopInput) -> AppResult<Hop> {
    let current = hop_get(conn, id)?;
    let c = clean_hop(conn, &current.engagement_id, input)?;
    conn.execute(
        "UPDATE hops SET from_host_id=?2, to_host_id=?3, via=?4, log_entry_id=?5, at=?6, updated_at=?7 WHERE id=?1",
        params![id, c.from, c.to, c.via, c.log_entry_id, c.at.unwrap_or(current.at), now_ms()],
    )?;
    hop_get(conn, id)
}

pub fn hop_delete(conn: &Connection, id: &str) -> AppResult<()> {
    delete_by_id(conn, "hops", id)
}

#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct InterfaceDismissal {
    pub engagement_id: String,
    pub host_id: String,
    pub subnet: String,
    pub created_at: i64,
}

pub fn interface_dismissals_list(conn: &Connection, engagement_id: &str) -> AppResult<Vec<InterfaceDismissal>> {
    let mut st = conn.prepare(
        "SELECT engagement_id, host_id, subnet, created_at FROM interface_dismissals \
         WHERE engagement_id = ?1 ORDER BY created_at, rowid",
    )?;
    let rows = st
        .query_map([engagement_id], |r| {
            Ok(InterfaceDismissal { engagement_id: r.get(0)?, host_id: r.get(1)?, subnet: r.get(2)?, created_at: r.get(3)? })
        })?
        .collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

/// Remember that the user declined a tunnel nudge for this host and subnet. Dismissing twice is a no-op.
pub fn interface_dismiss(conn: &Connection, engagement_id: &str, host_id: &str, subnet: &str) -> AppResult<()> {
    check_scope(conn, engagement_id, Some(host_id))?;
    let subnet = subnet.trim();
    if !valid_cidr(subnet) {
        return Err(AppError::validation("subnet", format!("invalid IPv4 CIDR: {subnet}")));
    }
    conn.execute(
        "INSERT OR IGNORE INTO interface_dismissals (engagement_id, host_id, subnet, created_at) VALUES (?1,?2,?3,?4)",
        params![engagement_id, host_id, subnet, now_ms()],
    )?;
    Ok(())
}

/// The network segments a subnet or host can be set to (design spec §5.2), in trust order.
pub(crate) const SEGMENTS: [&str; 3] = ["public", "dmz", "internal"];
/// A subnet's name ("Servers") is at most this many characters.
const MAX_SUBNET_NAME: usize = 40;

/// A segment as given, trimmed; blank is none. Anything but the three segments is a validation error.
pub(crate) fn clean_segment(segment: Option<&str>) -> AppResult<Option<String>> {
    match blank_to_none(segment) {
        None => Ok(None),
        Some(s) if SEGMENTS.contains(&s.as_str()) => Ok(Some(s)),
        Some(_) => Err(AppError::validation("segment", "segment must be public, dmz or internal")),
    }
}

/// A subnet's stored segment: one of the three, or `none`, which clears what a wider range would give it.
fn clean_subnet_segment(segment: Option<&str>) -> AppResult<Option<String>> {
    match blank_to_none(segment) {
        Some(s) if s == "none" => Ok(Some(s)),
        _ => clean_segment(segment).map_err(|_| AppError::validation("segment", "segment must be public, dmz, internal or none")),
    }
}

/// What the user set on one subnet of the map: its segment and its name, and whether its suggested name was dismissed.
/// A subnet with none of them has no row.
#[derive(Debug, Clone, PartialEq, Serialize)]
#[serde(rename_all = "camelCase")]
pub struct Subnet {
    pub engagement_id: String,
    pub cidr: String,
    pub segment: Option<String>,
    pub name: Option<String>,
    /// When the name suggested from AD sites and subnets was dismissed (Unix ms); None when it wasn't, or a name has
    /// been set since.
    pub name_dismissed_at: Option<i64>,
    pub updated_at: i64,
}

/// A subnet's segment and name, both set at once; null or blank clears either.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct SubnetInput {
    #[serde(default)]
    pub segment: Option<String>,
    #[serde(default)]
    pub name: Option<String>,
}

const SUBNET_COLS: &str = "engagement_id, cidr, segment, name, name_dismissed_at, updated_at";

fn subnet_row(r: &Row) -> rusqlite::Result<Subnet> {
    Ok(Subnet {
        engagement_id: r.get(0)?,
        cidr: r.get(1)?,
        segment: r.get(2)?,
        name: r.get(3)?,
        name_dismissed_at: r.get(4)?,
        updated_at: r.get(5)?,
    })
}

pub fn subnets_list(conn: &Connection, engagement_id: &str) -> AppResult<Vec<Subnet>> {
    let mut st = conn.prepare(&format!("SELECT {SUBNET_COLS} FROM subnets WHERE engagement_id = ?1 ORDER BY cidr"))?;
    let rows = st.query_map([engagement_id], subnet_row)?.collect::<Result<Vec<_>, _>>()?;
    Ok(rows)
}

fn subnet_get(conn: &Connection, engagement_id: &str, cidr: &str) -> AppResult<Option<Subnet>> {
    Ok(conn
        .query_row(&format!("SELECT {SUBNET_COLS} FROM subnets WHERE engagement_id = ?1 AND cidr = ?2"), params![engagement_id, cidr], subnet_row)
        .optional()?)
}

/// A subnet's CIDR as given, trimmed; anything but an IPv4 CIDR with its prefix is a validation error.
fn clean_subnet_cidr(cidr: &str) -> AppResult<&str> {
    let cidr = cidr.trim();
    if !cidr.contains('/') || !valid_cidr(cidr) {
        return Err(AppError::validation("cidr", format!("invalid IPv4 CIDR: {cidr}")));
    }
    Ok(cidr)
}

/// Sets a subnet's segment and name. Setting a name ends a dismissed name suggestion. With neither, the subnet's row
/// goes and `None` comes back, unless it keeps a dismissed name suggestion: then the row stays with only that.
pub fn subnet_set(conn: &Connection, engagement_id: &str, cidr: &str, input: SubnetInput) -> AppResult<Option<Subnet>> {
    check_scope(conn, engagement_id, None)?;
    let cidr = clean_subnet_cidr(cidr)?;
    let segment = clean_subnet_segment(input.segment.as_deref())?;
    let name = blank_to_none(input.name.as_deref());
    if name.as_ref().is_some_and(|n| n.chars().count() > MAX_SUBNET_NAME) {
        return Err(AppError::validation("name", format!("name must be at most {MAX_SUBNET_NAME} characters")));
    }
    let now = now_ms();
    if segment.is_none() && name.is_none() {
        conn.execute(
            "DELETE FROM subnets WHERE engagement_id = ?1 AND cidr = ?2 AND name_dismissed_at IS NULL",
            params![engagement_id, cidr],
        )?;
        conn.execute(
            "UPDATE subnets SET segment = NULL, name = NULL, updated_at = ?3 WHERE engagement_id = ?1 AND cidr = ?2",
            params![engagement_id, cidr, now],
        )?;
        return subnet_get(conn, engagement_id, cidr);
    }
    conn.execute(
        "INSERT INTO subnets (engagement_id, cidr, segment, name, updated_at) VALUES (?1,?2,?3,?4,?5) \
         ON CONFLICT (engagement_id, cidr) DO UPDATE SET segment = excluded.segment, name = excluded.name, \
         name_dismissed_at = CASE WHEN excluded.name IS NULL THEN subnets.name_dismissed_at END, updated_at = excluded.updated_at",
        params![engagement_id, cidr, segment, name, now],
    )?;
    subnet_get(conn, engagement_id, cidr)
}

/// Dismisses the name suggested for a subnet from AD sites and subnets (design spec §5.2, Segment suggestions, source
/// 4): it isn't suggested again until a name is set by hand. Its segment and name stay as they are; dismissing twice
/// keeps the first time.
pub fn subnet_dismiss_name(conn: &Connection, engagement_id: &str, cidr: &str) -> AppResult<Subnet> {
    check_scope(conn, engagement_id, None)?;
    let cidr = clean_subnet_cidr(cidr)?;
    let now = now_ms();
    conn.execute(
        "INSERT INTO subnets (engagement_id, cidr, segment, name, name_dismissed_at, updated_at) VALUES (?1,?2,NULL,NULL,?3,?3) \
         ON CONFLICT (engagement_id, cidr) DO UPDATE SET name_dismissed_at = COALESCE(subnets.name_dismissed_at, excluded.name_dismissed_at), \
         updated_at = excluded.updated_at",
        params![engagement_id, cidr, now],
    )?;
    subnet_get(conn, engagement_id, cidr)?.ok_or(AppError::NotFound)
}

/// One host a NAT suggestion re-addresses (design spec §5.2, Segment suggestions, source 3): its private address from
/// its logged interfaces, and the public one it was reached on.
#[derive(Debug, Clone, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct NatReaddress {
    pub host_id: String,
    pub ip: String,
    pub published_ip: String,
}

/// Accepts a NAT suggestion as one change: the subnet goes in the DMZ under its name, and each host takes its private
/// address as its IP and the public one as its published address. Any failure leaves everything as it was.
pub fn nat_accept(conn: &Connection, engagement_id: &str, cidr: &str, name: Option<&str>, hosts: &[NatReaddress]) -> AppResult<Option<Subnet>> {
    let tx = atomic(conn)?;
    for h in hosts {
        check_scope(&tx, engagement_id, Some(&h.host_id))?;
        let ip = crate::hosts::single_ip(h.ip.trim()).ok_or_else(|| AppError::validation("ip", "must be a single IPv4 address"))?;
        let published = crate::hosts::single_ip(h.published_ip.trim())
            .ok_or_else(|| AppError::validation("publishedIp", "must be a single IPv4 address"))?;
        if crate::hosts::ip_taken(&tx, engagement_id, &ip, &h.host_id)? {
            return Err(AppError::validation("ip", crate::hosts::DUP_IP));
        }
        tx.execute(
            "UPDATE hosts SET ip=?2, published_ip=?3, updated_at=?4 WHERE id=?1",
            params![h.host_id, ip, published, now_ms()],
        )?;
    }
    let subnet = subnet_set(&tx, engagement_id, cidr, SubnetInput { segment: Some("dmz".into()), name: name.map(Into::into) })?;
    tx.commit()?;
    Ok(subnet)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::engagements::{self, EngagementInput};
    use crate::error::AppError;
    use crate::hosts::{self, HostInput};
    use crate::paths::DataPaths;
    use crate::vault::Vault;

    fn unlocked() -> (tempfile::TempDir, Vault) {
        let dir = tempfile::tempdir().unwrap();
        let mut v = Vault::new(DataPaths::for_root(dir.path().to_path_buf()));
        v.create_for_test("correct horse battery").unwrap();
        (dir, v)
    }

    fn eng(c: &rusqlite::Connection) -> String {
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

    fn host(c: &rusqlite::Connection, e: &str, ip: &str) -> String {
        hosts::create(c, e, HostInput { name: ip.into(), ip: Some(ip.into()), os: None, access: None, dual_homed: None, ad_set: None }).unwrap().id
    }

    fn field<T: std::fmt::Debug>(r: AppResult<T>) -> String {
        match r {
            Err(AppError::Validation { field, .. }) => field,
            o => panic!("expected validation, got {o:?}"),
        }
    }

    fn tin(via: &str, subnets: &[&str], cb: &str) -> TunnelInput {
        TunnelInput {
            kind: "ligolo".into(),
            via_host_id: via.into(),
            subnets: subnets.iter().map(|s| s.to_string()).collect(),
            callback_ip: cb.into(),
            status: "up".into(),
            notes: None,
        }
    }

    #[test]
    fn tunnel_validates_subnets_and_callback() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let h = host(c, &e, "10.0.0.5");
        assert_eq!(field(tunnel_create(c, &e, tin(&h, &["10.10.0.0/33"], ""))), "subnets");
        assert_eq!(field(tunnel_create(c, &e, tin(&h, &["nope"], ""))), "subnets");
        assert_eq!(field(tunnel_create(c, &e, tin(&h, &["10.10.0.0/24"], "10.10.0"))), "callbackIp");
        assert_eq!(field(tunnel_create(c, &e, tin(&h, &[], "10.10.0.0/24"))), "callbackIp");
        let mut bad = tin(&h, &[], "");
        bad.kind = "wireguard".into();
        assert_eq!(field(tunnel_create(c, &e, bad)), "kind");
        let mut bad = tin(&h, &[], "");
        bad.status = "sideways".into();
        assert_eq!(field(tunnel_create(c, &e, bad)), "status");
        let t = tunnel_create(c, &e, tin(&h, &[" 10.10.0.0/24 ", "10.60.0.5"], " 10.10.0.2 ")).unwrap();
        assert_eq!((t.subnets.clone(), t.callback_ip.as_str(), t.status.as_str()), (vec!["10.10.0.0/24".to_string(), "10.60.0.5".to_string()], "10.10.0.2", "up"));
        tunnel_create(c, &e, tin(&h, &[], "")).unwrap();
        assert_eq!(tunnels_list(c, &e).unwrap().len(), 2);
        let mut upd = tin(&h, &["10.10.66.0/24"], "");
        upd.status = "down".into();
        let u = tunnel_update(c, &t.id, upd).unwrap();
        assert_eq!((u.status.as_str(), u.subnets.clone()), ("down", vec!["10.10.66.0/24".to_string()]));
        // foreign host
        let e2 = eng(c);
        let h2 = host(c, &e2, "10.0.0.5");
        assert_eq!(tunnel_create(c, &e, tin(&h2, &[], "")), Err(AppError::NotFound));
        assert_eq!(tunnel_update(c, &t.id, tin(&h2, &[], "")), Err(AppError::NotFound));
        tunnel_delete(c, &t.id).unwrap();
        assert_eq!(tunnel_delete(c, &t.id), Err(AppError::NotFound));
        let j = serde_json::to_value(&u).unwrap();
        assert!(j.get("viaHostId").is_some() && j.get("callbackIp").is_some());
    }

    #[test]
    fn hop_rejects_self_hop_and_foreign_host() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let a = host(c, &e, "10.0.0.5");
        let b = host(c, &e, "10.0.0.6");
        let hin = |from: Option<&str>, to: &str, via: &str| HopInput {
            from_host_id: from.map(str::to_string),
            to_host_id: to.into(),
            via: via.into(),
            log_entry_id: None,
            at: None,
        };
        assert_eq!(field(hop_create(c, &e, hin(Some(&a), &a, "ssh"))), "toHostId");
        assert_eq!(field(hop_create(c, &e, hin(Some(&a), &b, "  "))), "via");
        let e2 = eng(c);
        let foreign = host(c, &e2, "10.0.0.5");
        assert_eq!(hop_create(c, &e, hin(Some(&foreign), &b, "ssh")), Err(AppError::NotFound));
        assert_eq!(hop_create(c, &e, hin(Some(&a), &foreign, "ssh")), Err(AppError::NotFound));
        let first = hop_create(c, &e, hin(None, &a, "initial access")).unwrap();
        assert_eq!((first.from_host_id, first.at > 0), (None, true));
        let h = hop_create(c, &e, hin(Some(&a), &b, " ssh key ")).unwrap();
        assert_eq!((h.via.as_str(), h.to_host_id.as_str()), ("ssh key", b.as_str()));
        assert_eq!(hops_list(c, &e).unwrap().len(), 2);
        assert_eq!(field(hop_update(c, &h.id, hin(Some(&b), &b, "x"))), "toHostId");
        let u = hop_update(c, &h.id, hin(Some(&a), &b, "psexec")).unwrap();
        assert_eq!(u.via, "psexec");
        hop_delete(c, &h.id).unwrap();
        assert_eq!(hop_delete(c, &h.id), Err(AppError::NotFound));
        assert_eq!(hops_list(c, &e).unwrap().len(), 1);
    }

    #[test]
    fn interface_dismissals_round_trip() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let a = host(c, &e, "10.0.0.5");
        interface_dismiss(c, &e, &a, "10.10.0.0/24").unwrap();
        let rows = interface_dismissals_list(c, &e).unwrap();
        assert_eq!(rows.len(), 1);
        assert_eq!((rows[0].host_id.as_str(), rows[0].subnet.as_str(), rows[0].created_at > 0), (a.as_str(), "10.10.0.0/24", true));
        interface_dismiss(c, &e, &a, "10.10.0.0/24").unwrap();
        assert_eq!(interface_dismissals_list(c, &e).unwrap().len(), 1);
        interface_dismiss(c, &e, &a, "10.20.0.0/24").unwrap();
        assert_eq!(interface_dismissals_list(c, &e).unwrap().len(), 2);
    }

    #[test]
    fn interface_dismiss_validates_host_and_subnet() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let a = host(c, &e, "10.0.0.5");
        let e2 = eng(c);
        let foreign = host(c, &e2, "10.0.0.5");
        assert_eq!(interface_dismiss(c, &e, &foreign, "10.10.0.0/24"), Err(AppError::NotFound));
        assert_eq!(interface_dismiss(c, &e, "missing", "10.10.0.0/24"), Err(AppError::NotFound));
        assert_eq!(field(interface_dismiss(c, &e, &a, "nope")), "subnet");
        assert!(interface_dismissals_list(c, &e).unwrap().is_empty());
        assert!(interface_dismissals_list(c, &e2).unwrap().is_empty());
    }

    #[test]
    fn deleting_a_host_removes_its_dismissals() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let a = host(c, &e, "10.0.0.5");
        interface_dismiss(c, &e, &a, "10.10.0.0/24").unwrap();
        hosts::delete(c, &a).unwrap();
        assert!(interface_dismissals_list(c, &e).unwrap().is_empty());
    }
    #[test]
    fn subnet_set_upserts_validates_and_clears() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let set = |cidr: &str, segment: Option<&str>, name: Option<&str>| {
            subnet_set(c, &e, cidr, SubnetInput { segment: segment.map(Into::into), name: name.map(Into::into) })
        };
        let s = set("10.0.10.0/24", Some("internal"), Some(" Servers ")).unwrap().unwrap();
        assert_eq!((s.segment.as_deref(), s.name.as_deref()), (Some("internal"), Some("Servers")));
        set("10.0.10.0/24", Some("dmz"), None).unwrap();
        set("10.0.20.0/24", None, Some("Workstations")).unwrap();
        let rows = subnets_list(c, &e).unwrap();
        assert_eq!(rows.len(), 2);
        assert_eq!((rows[0].cidr.as_str(), rows[0].segment.as_deref(), rows[0].name.as_deref()), ("10.0.10.0/24", Some("dmz"), None));
        assert_eq!(set("10.0.20.0/24", Some(""), Some("  ")).unwrap(), None);
        assert_eq!(subnets_list(c, &e).unwrap().len(), 1);
        assert_eq!(field(set("10.0.10.0/24", Some("guest"), None)), "segment");
        // `none` clears a wider range's segment for one subnet; a host can't take it.
        assert_eq!(set("10.0.30.0/24", Some("none"), None).unwrap().unwrap().segment.as_deref(), Some("none"));
        set("10.0.30.0/24", None, None).unwrap();
        assert_eq!(field(set("10.0.10.5", Some("dmz"), None)), "cidr");
        assert_eq!(field(set("10.0.10.0/33", Some("dmz"), None)), "cidr");
        assert_eq!(field(set("10.0.10.0/24", None, Some(&"x".repeat(41)))), "name");
        assert_eq!(subnet_set(c, "missing", "10.0.10.0/24", SubnetInput { segment: Some("dmz".into()), name: None }), Err(AppError::NotFound));
        let j = serde_json::to_value(&subnets_list(c, &e).unwrap()[0]).unwrap();
        assert!(j.get("engagementId").is_some() && j.get("updatedAt").is_some());
    }

    #[test]
    fn subnet_name_dismissal_sticks_until_a_name_is_set() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let set = |cidr: &str, segment: Option<&str>, name: Option<&str>| {
            subnet_set(c, &e, cidr, SubnetInput { segment: segment.map(Into::into), name: name.map(Into::into) })
        };
        // A dismissal alone keeps a row with no segment and no name, and changes neither.
        let s = subnet_dismiss_name(c, &e, " 10.0.20.0/24 ").unwrap();
        assert_eq!((s.cidr.as_str(), s.segment.as_deref(), s.name.as_deref(), s.name_dismissed_at.is_some()), ("10.0.20.0/24", None, None, true));
        let first = s.name_dismissed_at;
        assert_eq!(subnet_dismiss_name(c, &e, "10.0.20.0/24").unwrap().name_dismissed_at, first);
        // Setting a segment, or clearing both, keeps it; the row stays.
        let s = set("10.0.20.0/24", Some("none"), None).unwrap().unwrap();
        assert_eq!((s.segment.as_deref(), s.name_dismissed_at), (Some("none"), first));
        let s = set("10.0.20.0/24", None, None).unwrap().unwrap();
        assert_eq!((s.segment, s.name, s.name_dismissed_at), (None, None, first));
        // A name set ends it; with it cleared again, the row goes.
        assert_eq!(set("10.0.20.0/24", None, Some("Workstations")).unwrap().unwrap().name_dismissed_at, None);
        assert_eq!(set("10.0.20.0/24", None, None).unwrap(), None);
        assert!(subnets_list(c, &e).unwrap().is_empty());
        // On a set subnet it keeps the segment and the name.
        set("10.0.10.0/24", Some("internal"), Some("Servers")).unwrap();
        let s = subnet_dismiss_name(c, &e, "10.0.10.0/24").unwrap();
        assert_eq!((s.segment.as_deref(), s.name.as_deref(), s.name_dismissed_at.is_some()), (Some("internal"), Some("Servers"), true));
        assert_eq!(field(subnet_dismiss_name(c, &e, "10.0.10.5")), "cidr");
        assert_eq!(subnet_dismiss_name(c, "missing", "10.0.10.0/24"), Err(AppError::NotFound));
    }

    #[test]
    fn host_segment_sets_and_clears() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let h = host(c, &e, "10.10.11.75");
        assert_eq!(hosts::get(c, &h).unwrap().segment, None);
        assert_eq!(hosts::set_segment(c, &h, Some("dmz")).unwrap().segment.as_deref(), Some("dmz"));
        assert_eq!(hosts::list(c, &e).unwrap()[0].segment.as_deref(), Some("dmz"));
        assert_eq!(field(hosts::set_segment(c, &h, Some("edge"))), "segment");
        assert_eq!(field(hosts::set_segment(c, &h, Some("none"))), "segment");
        assert_eq!(hosts::set_segment(c, &h, None).unwrap().segment, None);
        assert_eq!(hosts::set_segment(c, "missing", Some("dmz")), Err(AppError::NotFound));
    }

    #[test]
    fn nat_accept_moves_hosts_and_sets_the_dmz_as_one_change() {
        let (_d, v) = unlocked();
        let c = v.conn().unwrap();
        let e = eng(c);
        let web = host(c, &e, "203.0.113.10");
        let other = host(c, &e, "172.20.10.20");
        let re = |id: &str, ip: &str| NatReaddress { host_id: id.into(), ip: ip.into(), published_ip: "203.0.113.10".into() };
        let s = nat_accept(c, &e, "172.20.10.0/24", Some("Edge"), &[re(&web, "172.20.10.10")]).unwrap().unwrap();
        assert_eq!((s.segment.as_deref(), s.name.as_deref()), (Some("dmz"), Some("Edge")));
        let h = hosts::get(c, &web).unwrap();
        assert_eq!((h.ip.as_deref(), h.published_ip.as_deref()), (Some("172.20.10.10"), Some("203.0.113.10")));

        // A taken address, a bad one or a host from elsewhere changes nothing: not the host, not the subnet.
        let fresh = host(c, &e, "198.51.100.7");
        assert_eq!(field(nat_accept(c, &e, "172.20.30.0/24", None, &[re(&fresh, "172.20.10.20")])), "ip");
        assert_eq!(field(nat_accept(c, &e, "172.20.30.0/24", None, &[re(&fresh, "nope")])), "ip");
        assert_eq!(nat_accept(c, &e, "172.20.30.0/24", None, &[re("missing", "172.20.30.5")]), Err(AppError::NotFound));
        assert_eq!(field(nat_accept(c, &e, "bad", None, &[re(&fresh, "172.20.30.5")])), "cidr");
        assert_eq!(hosts::get(c, &fresh).unwrap().ip.as_deref(), Some("198.51.100.7"));
        assert_eq!(hosts::get(c, &fresh).unwrap().published_ip, None);
        assert!(subnets_list(c, &e).unwrap().iter().all(|s| s.cidr != "172.20.30.0/24"));
        assert_eq!(hosts::get(c, &other).unwrap().ip.as_deref(), Some("172.20.10.20"));
    }
}
