-- Initial focused Muse schema. Additive only; never rewritten in place.
CREATE TABLE IF NOT EXISTS muse_owners (
    id text PRIMARY KEY,
    display_name text,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS credential_configs (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id text NOT NULL REFERENCES muse_owners(id) ON DELETE CASCADE,
    provider text NOT NULL CHECK (provider IN ('google_youtube', 'google_drive', 'telegram')),
    label text NOT NULL,
    connection_ref text,
    status text NOT NULL DEFAULT 'incomplete' CHECK (status IN ('incomplete', 'connected', 'needs_reauth', 'revoked')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_id, provider, label)
);

CREATE TABLE IF NOT EXISTS google_connections (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id text NOT NULL REFERENCES muse_owners(id) ON DELETE CASCADE,
    credential_id uuid NOT NULL REFERENCES credential_configs(id) ON DELETE CASCADE,
    provider text NOT NULL CHECK (provider IN ('google_youtube', 'google_drive')),
    provider_account_id text NOT NULL,
    display_name text,
    status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'needs_reauth', 'revoked')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_id, provider, provider_account_id)
);

CREATE TABLE IF NOT EXISTS drive_accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id text NOT NULL REFERENCES muse_owners(id) ON DELETE CASCADE,
    connection_id uuid NOT NULL REFERENCES google_connections(id) ON DELETE CASCADE,
    label text NOT NULL,
    status text NOT NULL DEFAULT 'connected' CHECK (status IN ('connected', 'needs_reauth', 'revoked')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_id, connection_id)
);

CREATE TABLE IF NOT EXISTS channels (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id text NOT NULL REFERENCES muse_owners(id) ON DELETE CASCADE,
    connection_id uuid NOT NULL REFERENCES google_connections(id) ON DELETE CASCADE,
    youtube_channel_id text NOT NULL,
    title text NOT NULL,
    status text NOT NULL DEFAULT 'CONNECTED' CHECK (status IN ('CONNECTED', 'NEEDS_REAUTH', 'DISCONNECTED')),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_id, youtube_channel_id)
);

CREATE TABLE IF NOT EXISTS schedules (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id text NOT NULL REFERENCES muse_owners(id) ON DELETE CASCADE,
    channel_id uuid NOT NULL REFERENCES channels(id) ON DELETE RESTRICT,
    drive_account_id uuid NOT NULL REFERENCES drive_accounts(id) ON DELETE RESTRICT,
    name text NOT NULL,
    folder_url text NOT NULL,
    source_mode text NOT NULL CHECK (source_mode = 'single_video'),
    title text NOT NULL,
    description text NOT NULL,
    tags jsonb NOT NULL DEFAULT '[]'::jsonb,
    visibility text NOT NULL DEFAULT 'private' CHECK (visibility IN ('public', 'unlisted', 'private')),
    timezone text NOT NULL,
    due_at timestamptz NOT NULL,
    recurrence jsonb NOT NULL DEFAULT '{"kind":"none"}'::jsonb,
    status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'paused', 'completed', 'failed')),
    next_run_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS schedules_due_idx ON schedules (status, next_run_at);

CREATE TABLE IF NOT EXISTS occurrences (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    schedule_id uuid NOT NULL REFERENCES schedules(id) ON DELETE CASCADE,
    owner_id text NOT NULL REFERENCES muse_owners(id) ON DELETE CASCADE,
    due_at timestamptz NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'claimed', 'downloading', 'uploading', 'finalizing', 'completed', 'failed', 'cancelled', 'outcome_unknown')),
    attempt integer NOT NULL DEFAULT 0,
    claimed_by text,
    claimed_at timestamptz,
    lease_until timestamptz,
    video_id text,
    error_code text,
    error_message text,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (schedule_id, due_at)
);

CREATE INDEX IF NOT EXISTS occurrences_scan_idx ON occurrences (status, due_at);

CREATE TABLE IF NOT EXISTS reservations (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    occurrence_id uuid NOT NULL UNIQUE REFERENCES occurrences(id) ON DELETE CASCADE,
    file_id text NOT NULL,
    file_name text NOT NULL,
    reserved_at timestamptz NOT NULL DEFAULT now(),
    released_at timestamptz
);

CREATE TABLE IF NOT EXISTS upload_checkpoints (
    occurrence_id uuid PRIMARY KEY REFERENCES occurrences(id) ON DELETE CASCADE,
    encrypted_session_url text NOT NULL,
    file_size_bytes bigint NOT NULL,
    confirmed_offset bigint NOT NULL DEFAULT 0,
    file_fingerprint text NOT NULL,
    metadata_fingerprint text NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS telegram_bindings (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id text NOT NULL REFERENCES muse_owners(id) ON DELETE CASCADE,
    instance_key text NOT NULL,
    chat_id text NOT NULL,
    username text,
    display_name text,
    notifications_enabled boolean NOT NULL DEFAULT true,
    linked_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_id),
    UNIQUE (instance_key, chat_id)
);

CREATE TABLE IF NOT EXISTS telegram_link_requests (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id text NOT NULL REFERENCES muse_owners(id) ON DELETE CASCADE,
    instance_key text NOT NULL,
    token_hash text NOT NULL UNIQUE,
    expires_at timestamptz NOT NULL,
    used_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS notification_outbox (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    owner_id text NOT NULL REFERENCES muse_owners(id) ON DELETE CASCADE,
    occurrence_id uuid REFERENCES occurrences(id) ON DELETE SET NULL,
    kind text NOT NULL CHECK (kind IN ('upload_success', 'schedule_failure', 'test')),
    payload jsonb NOT NULL,
    status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'delivered', 'failed')),
    attempts integer NOT NULL DEFAULT 0,
    next_attempt_at timestamptz NOT NULL DEFAULT now(),
    delivered_at timestamptz,
    last_error text,
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS notification_outbox_due_idx ON notification_outbox (status, next_attempt_at);
