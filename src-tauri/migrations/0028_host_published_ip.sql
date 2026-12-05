-- RAV-244: a host's published address (design spec §5.2): the public IPv4 address the host is published on (NAT), shown
-- after its IP on the network map. Additive only (CONTRIBUTING, overhaul rule): one nullable column.
--
-- hosts.published_ip: one IPv4 address, bare; NULL when none is known. The app validates it, as it does hosts.ip.
ALTER TABLE hosts ADD COLUMN published_ip TEXT;
