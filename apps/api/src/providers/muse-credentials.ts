import type { Db } from "@ytvid-muse/shared/db/client";

export interface CredentialReferenceInput {
    ownerId: string;
    provider: "google_youtube" | "google_drive" | "telegram";
    label: string;
    connectionRef: string;
}

export interface CredentialView {
    id: string;
    provider: string;
    label: string;
    status: string;
}

const FORBIDDEN_FIELD = /(secret|token|password|authorization|code|refresh)/i;

/** Reject any attempt to persist provider secrets through the reference API. */
export function assertNoSecretFields(input: Record<string, unknown>): void {
    const offending = Object.keys(input).filter((key) => FORBIDDEN_FIELD.test(key));
    if (offending.length > 0) {
        throw new Error(`SECRET_NOT_ACCEPTED: ${offending.join(", ")} must be captured by Muse's secure credential setup, not stored in the application`);
    }
}

export function credentialView(row: { id: string; provider: string; label: string; status: string }): CredentialView {
    return { id: row.id, provider: row.provider, label: row.label, status: row.status };
}

/**
 * Store provider labels and opaque connection references only. Secrets and
 * grants remain in Muse's credential facility; this table never holds them, and
 * the API never returns a connection reference.
 */
export async function registerCredentialReference(db: Db, input: CredentialReferenceInput): Promise<CredentialView> {
    if (!input.connectionRef.trim()) throw new Error("CONNECTION_REF_REQUIRED: secure setup must provide an opaque connection reference");
    const rows = await db.query<CredentialView>(
        `INSERT INTO credential_configs (owner_id, provider, label, connection_ref, status)
         VALUES ($1, $2, $3, $4, 'connected')
         ON CONFLICT (owner_id, provider, label) DO UPDATE SET
             connection_ref = EXCLUDED.connection_ref,
             status = CASE WHEN credential_configs.status = 'revoked' THEN 'connected' ELSE credential_configs.status END,
             updated_at = now()
         RETURNING id, provider, label, status`,
        [input.ownerId, input.provider, input.label.trim(), input.connectionRef],
    );
    return credentialView(rows[0]);
}

export async function markCredentialRevoked(db: Db, ownerId: string, credentialId: string): Promise<boolean> {
    const rows = await db.query(
        `UPDATE credential_configs SET status = 'revoked', updated_at = now(), connection_ref = NULL
         WHERE id = $1 AND owner_id = $2 RETURNING id`,
        [credentialId, ownerId],
    );
    return rows.length > 0;
}

/** A transport may only use a reference that belongs to the requesting owner. */
export async function resolveConnectionReference(db: Db, ownerId: string, credentialId: string): Promise<string | null> {
    const rows = await db.query<{ connectionRef: string | null; status: string }>(
        `SELECT connection_ref AS "connectionRef", status FROM credential_configs WHERE id = $1 AND owner_id = $2`,
        [credentialId, ownerId],
    );
    const row = rows[0];
    return row && row.status === "connected" ? row.connectionRef : null;
}
