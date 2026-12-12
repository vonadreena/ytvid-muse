-- Additive OAuth handoff state. A pending state is single-use and only binds
-- the requesting owner, credential, and provider. No token or code is stored.
CREATE TABLE IF NOT EXISTS oauth_pending_states (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id text NOT NULL REFERENCES muse_owners(id) ON DELETE CASCADE,
    credential_id uuid NOT NULL REFERENCES credential_configs(id) ON DELETE CASCADE,
    provider text NOT NULL CHECK (provider IN ('youtube', 'drive')),
    nonce text NOT NULL UNIQUE,
    session_id text,
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS oauth_pending_states_owner_credential_idx
    ON oauth_pending_states (owner_id, credential_id, created_at DESC);
