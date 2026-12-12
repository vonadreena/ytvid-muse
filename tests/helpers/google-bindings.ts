/** Portable, synthetic selected-account graph; never reads host credentials. */
import { randomUUID } from "node:crypto";
import { encryptSecret } from "../../packages/shared/src/crypto.ts";
import type { Db } from "../../packages/shared/src/db/client.ts";
import type { SelectedGoogleBinding, GoogleProvider } from "../../apps/worker/src/providers/db-credentials.ts";

export async function seedGoogleSchedule(db: Db, ownerId: string, label: string) {
    await db.query("INSERT INTO muse_owners (id) VALUES ($1) ON CONFLICT DO NOTHING", [ownerId]);
    const refs: Partial<Record<GoogleProvider, Omit<SelectedGoogleBinding, "scheduleId">>> = {};
    for (const provider of ["google_drive", "google_youtube"] as const) {
        const credentialId = randomUUID(), connectionId = randomUUID(), bindingId = randomUUID();
        const connectionRef = `${label}-${provider}-ref`;
        await db.query(`INSERT INTO credential_configs (id, owner_id, provider, label, status, client_id_encrypted, client_secret_encrypted)
            VALUES ($1,$2,$3,$4,'connected',$5,$6)`,
        [credentialId, ownerId, provider, label, encryptSecret(`${label}-${provider}-client`), encryptSecret(`${label}-${provider}-secret`)]);
        await db.query(`INSERT INTO google_oauth_tokens (connection_ref, owner_id, access_token_ciphertext, refresh_token_ciphertext, expires_at)
            VALUES ($1,$2,$3,$4,'2099-01-01T00:00:00Z')`,
        [connectionRef, ownerId, encryptSecret(`${label}-${provider}-access`), encryptSecret(`${label}-${provider}-refresh`)]);
        const scope = provider === "google_drive" ? "https://www.googleapis.com/auth/drive.readonly" : "https://www.googleapis.com/auth/youtube.upload";
        await db.query(`INSERT INTO google_connections (id, owner_id, credential_id, provider, provider_account_id, status, grant_verified_at, granted_scopes, connection_ref)
            VALUES ($1,$2,$3,$4,$5,'connected',now(),$6::jsonb,$7)`,
        [connectionId, ownerId, credentialId, provider, `${label}-${provider}-account`, JSON.stringify([scope]), connectionRef]);
        if (provider === "google_drive") await db.query("INSERT INTO drive_accounts (id, owner_id, connection_id, label) VALUES ($1,$2,$3,$4)", [bindingId, ownerId, connectionId, label]);
        else await db.query("INSERT INTO channels (id, owner_id, connection_id, youtube_channel_id, title) VALUES ($1,$2,$3,$4,$5)", [bindingId, ownerId, connectionId, `${label}-channel`, label]);
        refs[provider] = { ownerId, provider, bindingId, connectionId, credentialId, connectionRef };
    }
    const scheduleId = randomUUID();
    await db.query(`INSERT INTO schedules (id, owner_id, channel_id, drive_account_id, name, folder_url, source_mode, title, description, visibility, timezone, due_at, recurrence)
        VALUES ($1,$2,$3,$4,$5,'https://drive.google.com/drive/folders/synthetic','single_video','Synthetic','Synthetic','private','UTC','2030-01-01T00:00:00Z','{"kind":"none"}')`,
    [scheduleId, ownerId, refs.google_youtube!.bindingId, refs.google_drive!.bindingId, label]);
    return { ownerId, scheduleId, drive: { ...refs.google_drive!, scheduleId }, youtube: { ...refs.google_youtube!, scheduleId } };
}
