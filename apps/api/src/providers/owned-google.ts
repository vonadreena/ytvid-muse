import type { Db } from "@ytvid-muse/shared/db/client";
import { decryptSecret, encryptSecret, ProviderTransportError } from "@ytvid-muse/shared";
import { refreshAccessToken } from "./google-oauth.ts";
import { createMuseTransport } from "../../../worker/src/providers/muse-transport.ts";

interface OwnedBindingRow {
    ownerId: string;
    bindingId: string;
    provider: "google_drive" | "google_youtube";
    connectionId: string;
    connectionRef: string;
    credentialId: string;
    accessCiphertext: string;
    refreshCiphertext: string | null;
    expiresAt: Date | string | null;
    clientIdEncrypted: string;
    clientSecretEncrypted: string;
    grantedScopes: unknown;
}

function fail(code: string): never {
    throw Object.assign(new Error(code), { code });
}

async function loadBinding(db: Db, input: {
    ownerId: string;
    provider: "google_drive" | "google_youtube";
    driveAccountId?: string;
    channelId?: string;
}): Promise<OwnedBindingRow> {
    const drive = input.provider === "google_drive";
    if (drive === !input.driveAccountId) fail(drive ? "DRIVE_ACCOUNT_NOT_FOUND" : "CHANNEL_NOT_FOUND");
    const rows = await db.query<OwnedBindingRow>(
        `SELECT s.owner_id AS "ownerId", s.binding_id AS "bindingId", g.provider,
                g.id AS "connectionId", g.connection_ref AS "connectionRef",
                c.id AS "credentialId", c.client_id_encrypted AS "clientIdEncrypted",
                c.client_secret_encrypted AS "clientSecretEncrypted",
                t.access_token_ciphertext AS "accessCiphertext",
                t.refresh_token_ciphertext AS "refreshCiphertext",
                t.expires_at AS "expiresAt", g.granted_scopes AS "grantedScopes"
         FROM (
             SELECT d.id AS binding_id, d.owner_id, d.connection_id
             FROM drive_accounts d WHERE d.id = $2::uuid
             UNION ALL
             SELECT ch.id AS binding_id, ch.owner_id, ch.connection_id
             FROM channels ch WHERE ch.id = $3::uuid
         ) s
         JOIN google_connections g ON g.id = s.connection_id AND g.owner_id = s.owner_id AND g.provider = $1
         JOIN credential_configs c ON c.id = g.credential_id AND c.owner_id = s.owner_id AND c.provider = g.provider
         JOIN google_oauth_tokens t ON t.connection_ref = g.connection_ref AND t.owner_id = s.owner_id
         WHERE s.owner_id = $4
           AND s.binding_id = CASE WHEN $1 = 'google_drive' THEN $2::uuid ELSE $3::uuid END
           AND g.status = 'connected' AND g.grant_verified_at IS NOT NULL
           AND c.is_active = true AND c.status = 'connected'
           AND c.client_id_encrypted IS NOT NULL AND c.client_secret_encrypted IS NOT NULL`,
        [input.provider, input.driveAccountId ?? null, input.channelId ?? null, input.ownerId],
    );
    const row = rows[0];
    if (!row) fail(drive ? "DRIVE_ACCOUNT_NOT_FOUND" : "CHANNEL_NOT_FOUND");
    const scopes = Array.isArray(row.grantedScopes) ? row.grantedScopes : [];
    const required = drive
        ? ["https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/drive.readonly"]
        : ["https://www.googleapis.com/auth/youtube", "https://www.googleapis.com/auth/youtube.upload"];
    if (!required.some((scope) => scopes.includes(scope))) fail("GOOGLE_SCOPE_MISSING");
    return row;
}

export interface OwnedGoogleTransportOptions {
    db: Db;
    ownerId: string;
    provider: "google_drive" | "google_youtube";
    driveAccountId?: string;
    channelId?: string;
    fetchImpl?: typeof fetch;
    now?: () => Date;
}

/**
 * Build a provider transport for an owned Drive account/channel. The grant,
 * credential, token, owner, and provider are rechecked on every authorized
 * request; a typed identifier never creates access by itself.
 */
export async function createOwnedGoogleTransport(options: OwnedGoogleTransportOptions) {
    const now = options.now ?? (() => new Date());
    const fetchImpl = options.fetchImpl ?? fetch;
    const initial = await loadBinding(options.db, options);
    const expected = {
        ownerId: options.ownerId,
        provider: options.provider,
        driveAccountId: options.driveAccountId,
        channelId: options.channelId,
        connectionId: initial.connectionId,
        connectionRef: initial.connectionRef,
        credentialId: initial.credentialId,
    };

    return createMuseTransport({
        connectionRef: initial.connectionRef,
        fetchImpl,
        credentials: {
            async authorize({ connectionRef, url }) {
                if (connectionRef !== expected.connectionRef) fail("GOOGLE_BINDING_CHANGED");
                const parsed = new URL(url);
                const allowedPath = expected.provider === "google_drive"
                    ? /^\/drive\/v3\//
                    : /^\/(?:upload\/)?youtube\/v3\//;
                if (parsed.protocol !== "https:"
                    || !["www.googleapis.com", "googleapis.com", "youtube.googleapis.com"].includes(parsed.hostname)
                    || parsed.username || parsed.password
                    || !allowedPath.test(parsed.pathname)) {
                    throw new ProviderTransportError("PROVIDER_ERROR", "Provider URL is not allowed");
                }
                let row = await loadBinding(options.db, options);
                if (row.connectionId !== expected.connectionId || row.credentialId !== expected.credentialId) {
                    fail("GOOGLE_BINDING_CHANGED");
                }
                const expires = row.expiresAt ? new Date(row.expiresAt).getTime() : 0;
                if (!Number.isFinite(expires) || expires < now().getTime() + 60_000) {
                    if (!row.refreshCiphertext) fail("GOOGLE_NEEDS_REAUTH");
                    const refreshed = await refreshAccessToken({
                        refreshToken: decryptSecret(row.refreshCiphertext),
                        clientId: decryptSecret(row.clientIdEncrypted),
                        clientSecret: decryptSecret(row.clientSecretEncrypted),
                        fetchImpl,
                    });
                    const updated = await options.db.query(
                        `UPDATE google_oauth_tokens SET
                            access_token_ciphertext = $3,
                            refresh_token_ciphertext = COALESCE($4, refresh_token_ciphertext),
                            expires_at = $5, updated_at = now()
                         WHERE connection_ref = $1 AND owner_id = $2
                           AND access_token_ciphertext = $6
                           AND EXISTS (
                             SELECT 1 FROM google_connections g
                             JOIN credential_configs c ON c.id = g.credential_id AND c.owner_id = g.owner_id
                             WHERE g.id = $7 AND g.owner_id = $2 AND g.connection_ref = $1
                               AND g.status = 'connected' AND g.grant_verified_at IS NOT NULL AND c.is_active = true
                           )
                         RETURNING connection_ref`,
                        [
                            row.connectionRef,
                            expected.ownerId,
                            encryptSecret(refreshed.access_token),
                            refreshed.refresh_token ? encryptSecret(refreshed.refresh_token) : null,
                            new Date(now().getTime() + (refreshed.expires_in ?? 3600) * 1000).toISOString(),
                            row.accessCiphertext,
                            row.connectionId,
                        ],
                    );
                    if (updated.length !== 1) fail("GOOGLE_BINDING_CHANGED");
                    row = await loadBinding(options.db, options);
                }
                return { header: "authorization", value: `Bearer ${decryptSecret(row.accessCiphertext)}` };
            },
        },
    });
}
