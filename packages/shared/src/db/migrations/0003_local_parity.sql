-- Existing-install compatibility only. No legacy row, grant, due time or
-- checkpoint is rewritten. Nullable schedule additions identify legacy payloads.
-- All status columns remain text; no PostgreSQL enum addition is needed.
CREATE TABLE IF NOT EXISTS muse_schema_migrations (
    version text PRIMARY KEY,
    sha256 text NOT NULL,
    applied_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE credential_configs
    ADD COLUMN IF NOT EXISTS client_id_encrypted text,
    ADD COLUMN IF NOT EXISTS client_secret_encrypted text,
    ADD COLUMN IF NOT EXISTS is_active boolean NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS is_default boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS max_channels integer NOT NULL DEFAULT 5 CHECK (max_channels >= 1);
CREATE UNIQUE INDEX IF NOT EXISTS credential_configs_owner_provider_default_idx
    ON credential_configs (owner_id, provider) WHERE is_default;

ALTER TABLE google_connections
    ADD COLUMN IF NOT EXISTS grant_verified_at timestamptz,
    ADD COLUMN IF NOT EXISTS granted_scopes jsonb NOT NULL DEFAULT '[]'::jsonb,
    ADD COLUMN IF NOT EXISTS authorizing_email text;
ALTER TABLE channels ADD COLUMN IF NOT EXISTS authorizing_email text;
ALTER TABLE drive_accounts ADD COLUMN IF NOT EXISTS account_email text;

ALTER TABLE schedules
    ADD COLUMN IF NOT EXISTS source_config jsonb,
    ADD COLUMN IF NOT EXISTS yt_category_id text,
    ADD COLUMN IF NOT EXISTS yt_made_for_kids boolean,
    ADD COLUMN IF NOT EXISTS yt_ai_generated boolean,
    ADD COLUMN IF NOT EXISTS yt_playlist_name text,
    ADD COLUMN IF NOT EXISTS publish_mode text CHECK (publish_mode IN ('one_time', 'recurring')),
    ADD COLUMN IF NOT EXISTS recurring_config jsonb,
    ADD COLUMN IF NOT EXISTS upload_strategy text CHECK (upload_strategy IN ('immediate', 'before_publish')),
    ADD COLUMN IF NOT EXISTS completed_run_count integer NOT NULL DEFAULT 0 CHECK (completed_run_count >= 0);

CREATE TABLE IF NOT EXISTS telegram_notification_preferences (
    owner_id text PRIMARY KEY REFERENCES muse_owners(id) ON DELETE CASCADE,
    enabled boolean NOT NULL DEFAULT true,
    threshold integer NOT NULL DEFAULT 1 CHECK (threshold >= 0),
    categories jsonb NOT NULL DEFAULT '["video","thumbnail","title","description"]'::jsonb,
    schedule_failed_enabled boolean NOT NULL DEFAULT true,
    upload_succeeded_enabled boolean NOT NULL DEFAULT false,
    updated_at timestamptz NOT NULL DEFAULT now()
);
