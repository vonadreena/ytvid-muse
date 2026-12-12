import { decryptSecret, encryptSecret } from "@ytvid-muse/shared";
import type { Db } from "@ytvid-muse/shared/db/client";
import { refreshAccessToken } from "../../../api/src/providers/google-oauth.ts";
import { mapWorkerDriveRefreshCredentials } from "../google-drive/oauth-client.ts";
import { createMuseTransport, type CredentialFacade } from "./muse-transport.ts";

export type GoogleProvider = "google_drive" | "google_youtube";
export interface SelectedGoogleBinding {
    ownerId: string;
    scheduleId: string;
    provider: GoogleProvider;
    bindingId: string;
    credentialId: string;
    connectionId: string;
    connectionRef: string;
}
interface SelectedGrant extends SelectedGoogleBinding {
    accessCiphertext: string;
    refreshCiphertext: string | null;
    expiresAt: Date | string | null;
    clientIdEncrypted: string;
    clientSecretEncrypted: string;
    grantedScopes: unknown;
}
function fail(code: string): never { throw Object.assign(new Error(code), { code }); }

/** Storage adapter for reference credential-specific Drive refresh behavior. */
async function selectedGrant(db: Db, input: Pick<SelectedGoogleBinding, "ownerId" | "scheduleId" | "provider">): Promise<SelectedGrant> {
    const drive = input.provider === "google_drive";
    if (!drive && input.provider !== "google_youtube") fail("GOOGLE_PROVIDER_MISMATCH");
    // Every edge rechecks ownership/provider, including the token's owner. A
    // typed identifier or legacy connected badge is not grant verification.
    const rows = await db.query<SelectedGrant>(
        `SELECT s.id AS "scheduleId", s.owner_id AS "ownerId", g.provider,
                b.id AS "bindingId", c.id AS "credentialId", g.id AS "connectionId",
                g.connection_ref AS "connectionRef", g.granted_scopes AS "grantedScopes",
                t.access_token_ciphertext AS "accessCiphertext", t.refresh_token_ciphertext AS "refreshCiphertext",
                t.expires_at AS "expiresAt", c.client_id_encrypted AS "clientIdEncrypted",
                c.client_secret_encrypted AS "clientSecretEncrypted"
         FROM schedules s
         JOIN ${drive ? "drive_accounts" : "channels"} b ON b.id = s.${drive ? "drive_account_id" : "channel_id"} AND b.owner_id = s.owner_id
         JOIN google_connections g ON g.id = b.connection_id AND g.owner_id = s.owner_id AND g.provider = $3
         JOIN credential_configs c ON c.id = g.credential_id AND c.owner_id = s.owner_id AND c.provider = g.provider
         JOIN google_oauth_tokens t ON t.connection_ref = g.connection_ref AND t.owner_id = s.owner_id
         WHERE s.id = $1 AND s.owner_id = $2 AND s.source_mode = 'single_video'
           AND b.status = '${drive ? "connected" : "CONNECTED"}' AND g.status = 'connected'
           AND g.grant_verified_at IS NOT NULL AND c.is_active = true AND c.status = 'connected'
           AND c.client_id_encrypted IS NOT NULL AND c.client_secret_encrypted IS NOT NULL`,
        [input.scheduleId, input.ownerId, input.provider],
    );
    const row = rows[0];
    if (!row || rows.length !== 1) fail("GOOGLE_NOT_CONNECTED");
    const scopes = Array.isArray(row.grantedScopes) ? row.grantedScopes : [];
    const allowed = drive ? ["https://www.googleapis.com/auth/drive", "https://www.googleapis.com/auth/drive.readonly"]
        : ["https://www.googleapis.com/auth/youtube", "https://www.googleapis.com/auth/youtube.upload"];
    if (!allowed.some((scope) => scopes.includes(scope))) fail("GOOGLE_SCOPE_MISSING");
    return row;
}

export interface DbCredentialFacadeOptions {
    db: Db;
    binding: SelectedGoogleBinding;
    fetchImpl?: typeof fetch;
    now?: () => Date;
    refreshes?: Map<string, Promise<void>>;
}

/** Resolve the selected binding for every request; never read global credentials. */
export function createDbCredentialFacade(options: DbCredentialFacadeOptions): CredentialFacade {
    const now = options.now ?? (() => new Date());
    const refreshes = options.refreshes ?? new Map<string, Promise<void>>();
    const expected = options.binding;
    async function current(): Promise<SelectedGrant> {
        const row = await selectedGrant(options.db, expected);
        if (["bindingId", "credentialId", "connectionId", "connectionRef"].some((key) => row[key as keyof SelectedGoogleBinding] !== expected[key as keyof SelectedGoogleBinding])) fail("GOOGLE_BINDING_CHANGED");
        return row;
    }
    async function refresh(row: SelectedGrant): Promise<void> {
        if (!row.refreshCiphertext) fail("GOOGLE_NEEDS_REAUTH");
        let tokens;
        try {
            tokens = await refreshAccessToken({
                refreshToken: decryptSecret(row.refreshCiphertext),
                clientId: decryptSecret(row.clientIdEncrypted), clientSecret: decryptSecret(row.clientSecretEncrypted),
                fetchImpl: options.fetchImpl,
            });
        } catch (error) {
            // Preserve revoked-versus-transient refresh handling; never switch accounts.
            if (error instanceof Error && /HTTP (400|401)\b/.test(error.message)) {
                await options.db.query("UPDATE google_connections SET status = 'needs_reauth', updated_at = now() WHERE id = $1 AND owner_id = $2", [expected.connectionId, expected.ownerId]);
                fail("GOOGLE_NEEDS_REAUTH");
            }
            fail("GOOGLE_REFRESH_UNAVAILABLE");
        }
        const mapped = mapWorkerDriveRefreshCredentials({
            access_token: tokens.access_token, refresh_token: tokens.refresh_token,
            expiry_date: now().getTime() + (tokens.expires_in ?? 3600) * 1000,
        });
        await current(); // Revoke/rebind while refreshing wins before persistence.
        const updated = await options.db.query(
            `UPDATE google_oauth_tokens t SET access_token_ciphertext = $3,
                 refresh_token_ciphertext = COALESCE($4, refresh_token_ciphertext), expires_at = $5, updated_at = now()
             WHERE t.connection_ref = $1 AND t.owner_id = $2 AND t.access_token_ciphertext = $6
               AND EXISTS (SELECT 1 FROM google_connections g JOIN credential_configs c ON c.id=g.credential_id AND c.owner_id=g.owner_id
                 WHERE g.id=$7 AND g.owner_id=$2 AND g.connection_ref=$1 AND g.status='connected'
                   AND g.grant_verified_at IS NOT NULL AND c.is_active=true)
             RETURNING t.connection_ref`,
            [expected.connectionRef, expected.ownerId, encryptSecret(mapped.access_token!), mapped.refresh_token ? encryptSecret(mapped.refresh_token) : null,
                new Date(mapped.expiry_date!).toISOString(), row.accessCiphertext, expected.connectionId],
        );
        if (updated.length !== 1) fail("GOOGLE_BINDING_CHANGED");
    }
    return {
        async authorize({ connectionRef, url }) {
            if (connectionRef !== expected.connectionRef) fail("GOOGLE_BINDING_CHANGED");
            const parsed = new URL(url);
            const allowedPath = expected.provider === "google_drive" ? /^\/drive\/v3\// : /^\/(?:upload\/)?youtube\/v3\//;
            if (parsed.protocol !== "https:" || !["www.googleapis.com", "googleapis.com", "youtube.googleapis.com"].includes(parsed.hostname)
                || parsed.username || parsed.password || !allowedPath.test(parsed.pathname)) fail("GOOGLE_PROVIDER_MISMATCH");
            let row = await current();
            const expires = row.expiresAt ? new Date(row.expiresAt).getTime() : 0;
            if (!Number.isFinite(expires) || expires < now().getTime() + 60_000) {
                const key = `${expected.ownerId}:${expected.connectionId}`;
                let pending = refreshes.get(key);
                if (!pending) {
                    pending = refresh(row); refreshes.set(key, pending);
                    void pending.finally(() => { if (refreshes.get(key) === pending) refreshes.delete(key); }).catch(() => undefined);
                }
                await pending;
                row = await current();
            }
            return { header: "authorization", value: `Bearer ${decryptSecret(row.accessCiphertext)}` };
        },
    };
}

/** Connect-after-start is visible without restarting the worker. */
export function createSelectedAccountResolver(options: { db: Db; fetchImpl?: typeof fetch; now?: () => Date }) {
    const refreshes = new Map<string, Promise<void>>();
    return async (input: { ownerId: string; scheduleId: string }) => {
        const make = async (provider: GoogleProvider) => {
            const row = await selectedGrant(options.db, { ...input, provider });
            // Copy identity only, never a stale token or credential configuration.
            const binding: SelectedGoogleBinding = { ...input, provider, bindingId: row.bindingId, credentialId: row.credentialId, connectionId: row.connectionId, connectionRef: row.connectionRef };
            return createMuseTransport({ connectionRef: binding.connectionRef,
                credentials: createDbCredentialFacade({ ...options, binding, refreshes }), fetchImpl: options.fetchImpl });
        };
        return { driveTransport: await make("google_drive"), youtubeTransport: await make("google_youtube") };
    };
}
