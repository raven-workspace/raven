-- RAV-119: engagement close-out (docs/specs/terminal.md SR-6). When an engagement is archived, the files its tools wrote
-- to the engagement folder can move into the vault, encrypted, and the folder is deleted. Additive only (CONTRIBUTING,
-- overhaul rule): two new tables. Separate from Log attachments, which take only images up to 25 MiB.
--
-- engagement_files: one row per stored file, at its path relative to the engagement folder ('/'-separated). A symlink
-- is never followed: it is stored by its target path alone, with no content. `hash` is the BLAKE2b-256 of the file's
-- contents, in hex, taken as it was read from disk and checked against the stored chunks before the folder goes.
CREATE TABLE engagement_files (
  id TEXT PRIMARY KEY,
  engagement_id TEXT NOT NULL REFERENCES engagements(id) ON DELETE CASCADE,
  path TEXT NOT NULL,
  kind TEXT NOT NULL CHECK (kind IN ('file', 'symlink')),
  size INTEGER NOT NULL,
  hash TEXT,
  link_target TEXT,
  stored_at INTEGER NOT NULL,
  UNIQUE (engagement_id, path)
);

-- A stored file's contents, in chunks of at most 1 MiB, so moving or exporting a file never holds all of it in memory.
CREATE TABLE engagement_file_chunks (
  file_id TEXT NOT NULL REFERENCES engagement_files(id) ON DELETE CASCADE,
  seq INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (file_id, seq)
);
