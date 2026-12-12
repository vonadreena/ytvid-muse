-- One OAuth application may authorize multiple accounts. Bind each verified
-- connection to its own token reference; never infer this from a global default
-- or backfill identifier-only legacy connections with a grant.
ALTER TABLE google_connections ADD COLUMN IF NOT EXISTS connection_ref text;
