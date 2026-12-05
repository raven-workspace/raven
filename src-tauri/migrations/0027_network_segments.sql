-- RAV-243: network segments (design spec §5.2). A subnet can be set to a segment (Public, DMZ or Internal) and renamed
-- ("Servers"); one host can be set to a segment on its own, leaving its subnet's box for the segment's. Additive only
-- (CONTRIBUTING, overhaul rule): one new table and one nullable column.
--
-- subnets: what the user set on one subnet of the map, keyed by its CIDR as the map draws it (the tunnel subnet that
-- holds a host, else its /24). A row with neither a segment nor a name is never kept. A public subnet with no row is
-- Public without one: that rule lives in the app, not here. A segment of 'none' clears what a wider range (a scope
-- label on a /16) would give the subnet, leaving it to the Public rule.
CREATE TABLE subnets (
  engagement_id TEXT NOT NULL REFERENCES engagements(id) ON DELETE CASCADE,
  cidr TEXT NOT NULL,
  segment TEXT CHECK (segment IN ('public', 'dmz', 'internal', 'none')),
  name TEXT,
  updated_at INTEGER NOT NULL,
  PRIMARY KEY (engagement_id, cidr)
);

-- hosts.segment: a segment set on this host alone; NULL follows its subnet.
ALTER TABLE hosts ADD COLUMN segment TEXT CHECK (segment IN ('public', 'dmz', 'internal'));
