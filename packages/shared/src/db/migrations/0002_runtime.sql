-- Additive runtime observability; existing installs apply this after 0001.
CREATE TABLE IF NOT EXISTS runtime_heartbeats (
    id text PRIMARY KEY,
    worker_id text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS google_oauth_tokens (
    connection_ref text PRIMARY KEY,
    owner_id text NOT NULL REFERENCES muse_owners(id) ON DELETE CASCADE,
    access_token_ciphertext text NOT NULL,
    refresh_token_ciphertext text,
    expires_at timestamptz,
    updated_at timestamptz NOT NULL DEFAULT now()
);
