-- Additive pull-delivery support.
--
-- Existing instances keep callback delivery and their callback URL because
-- delivery_mode defaults to 'callback'. Pull instances may leave callback_url
-- empty (the column stays NOT NULL for legacy SQLite compatibility).
ALTER TABLE telegram_gateway_instances ADD COLUMN delivery_mode TEXT NOT NULL DEFAULT 'callback';

-- One completion per consumed one-time link. Only the hashed link identity is
-- persisted; raw link tokens never reach storage. Expiry is inherited from the
-- link registration so an expired link can never produce a usable completion.
CREATE TABLE IF NOT EXISTS telegram_link_completions (
    completion_id TEXT PRIMARY KEY,
    instance_key TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE,
    chat_id TEXT,
    username TEXT,
    display_name TEXT,
    completed_at INTEGER NOT NULL,
    expires_at INTEGER NOT NULL,
    acknowledged_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_telegram_link_completions_pending
    ON telegram_link_completions(instance_key, acknowledged_at, expires_at);

CREATE INDEX IF NOT EXISTS idx_telegram_link_completions_expiry
    ON telegram_link_completions(expires_at);
