CREATE TABLE IF NOT EXISTS telegram_gateway_instances (
    instance_key TEXT PRIMARY KEY,
    callback_url TEXT NOT NULL,
    secret_hash TEXT NOT NULL,
    secret_ciphertext TEXT NOT NULL,
    created_at INTEGER NOT NULL,
    updated_at INTEGER NOT NULL,
    revoked_at INTEGER
);

CREATE INDEX IF NOT EXISTS idx_telegram_gateway_instances_active
    ON telegram_gateway_instances(revoked_at);
