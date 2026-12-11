CREATE TABLE IF NOT EXISTS telegram_link_registrations (
    token_hash TEXT PRIMARY KEY,
    instance_key TEXT NOT NULL,
    callback_url TEXT NOT NULL,
    expires_at INTEGER NOT NULL,
    created_at INTEGER NOT NULL,
    used_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_telegram_link_registrations_expiry
    ON telegram_link_registrations(expires_at);

CREATE INDEX IF NOT EXISTS idx_telegram_link_registrations_instance
    ON telegram_link_registrations(instance_key);

CREATE TABLE IF NOT EXISTS telegram_update_events (
    update_id INTEGER PRIMARY KEY,
    status TEXT NOT NULL CHECK (status IN ('processing', 'completed')),
    claimed_at INTEGER NOT NULL,
    processed_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_telegram_update_events_processed
    ON telegram_update_events(processed_at);

CREATE INDEX IF NOT EXISTS idx_telegram_update_events_claimed
    ON telegram_update_events(claimed_at);
