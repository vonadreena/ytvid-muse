import { decryptSecret, encryptSecret } from "@ytvid-muse/shared";
import type { Db } from "@ytvid-muse/shared/db/client";
import { refreshAccessToken } from "../../../api/src/providers/google-oauth.ts";
import type { CredentialFacade } from "./muse-transport.ts";

export interface DbCredentialFacadeOptions {
    db: Db;
    clientId?: string;
    clientSecret?: string;
    fetchImpl?: typeof fetch;
    now?: () => Date;
}

interface TokenRow {
    accessCiphertext: string;
    refreshCiphertext: string | null;
    expiresAt: Date | string | null;
}

/**
 * Resolve a connection reference to a live Google access token. Expired tokens
 * are refreshed once and re-encrypted; a missing or revoked connection fails
 * closed instead of falling back to another account.
 */
export function createDbCredentialFacade(options: DbCredentialFacadeOptions): CredentialFacade {
    const clientId = options.clientId ?? process.env.GOOGLE_CLIENT_ID ?? "";
    const clientSecret = options.clientSecret ?? process.env.GOOGLE_CLIENT_SECRET ?? "";
    const now = options.now ?? (() => new Date());

    async function tokenRow(connectionRef: string): Promise<TokenRow | null> {
        const rows = await options.db.query<TokenRow>(
            `SELECT access_token_ciphertext AS "accessCiphertext",
                    refresh_token_ciphertext AS "refreshCiphertext",
                    expires_at AS "expiresAt"
             FROM google_oauth_tokens WHERE connection_ref = $1`,
            [connectionRef],
        );
        return rows[0] ?? null;
    }

    return {
        async authorize({ connectionRef }) {
            const row = await tokenRow(connectionRef);
            if (!row) throw new Error("GOOGLE_NOT_CONNECTED: no secure Google credential exists for this connection");
            const expires = row.expiresAt ? new Date(row.expiresAt).getTime() : 0;
            let access = decryptSecret(row.accessCiphertext);
            if (expires < now().getTime() + 60_000) {
                if (!row.refreshCiphertext || !clientId || !clientSecret) {
                    throw new Error("GOOGLE_NEEDS_REAUTH: the Google grant expired and cannot be refreshed");
                }
                const refreshed = await refreshAccessToken({
                    refreshToken: decryptSecret(row.refreshCiphertext),
                    clientId,
                    clientSecret,
                    fetchImpl: options.fetchImpl,
                });
                access = refreshed.access_token;
                const nextExpiry = new Date(now().getTime() + (refreshed.expires_in ?? 3600) * 1000);
                await options.db.query(
                    `UPDATE google_oauth_tokens
                     SET access_token_ciphertext = $2, expires_at = $3, updated_at = now()
                     WHERE connection_ref = $1`,
                    [connectionRef, encryptSecret(access), nextExpiry.toISOString()],
                );
            }
            return { header: "authorization", value: `Bearer ${access}` };
        },
    };
}
