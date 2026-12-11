/**
 * Google OAuth loopback consent for a private single-user installation.
 * State is signed with the workspace bridge secret, tokens are encrypted with
 * TOKENS_MASTER_KEY, and no token ever reaches the UI, logs, or the repository.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiContext } from "../context.ts";
import { encryptSecret } from "@ytvid-muse/shared";
import { bodyOf, sendError } from "../http.ts";

export const GOOGLE_SCOPES = [
    "https://www.googleapis.com/auth/drive.readonly",
    "https://www.googleapis.com/auth/youtube.upload",
].join(" ");

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const STATE_TTL_MS = 10 * 60_000;

interface OAuthState {
    ownerId: string;
    credentialId: string;
    exp: number;
    nonce: string;
}

function stateSecret(context: ApiContext): string {
    return process.env.MUSE_BRIDGE_SECRET || "";
}

function signState(context: ApiContext, state: OAuthState): string {
    const payload = Buffer.from(JSON.stringify(state), "utf8").toString("base64url");
    const signature = createHmac("sha256", stateSecret(context)).update(payload).digest("base64url");
    return `${payload}.${signature}`;
}

export function verifyState(context: ApiContext, value: string | undefined, now = Date.now()): OAuthState | null {
    if (!value) return null;
    const [payload, signature] = value.split(".");
    if (!payload || !signature) return null;
    const expected = createHmac("sha256", stateSecret(context)).update(payload).digest("base64url");
    const left = Buffer.from(signature);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
    try {
        const state = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as OAuthState;
        if (!state.ownerId || !state.credentialId || state.exp < now) return null;
        return state;
    } catch {
        return null;
    }
}

export interface GoogleTokenResponse {
    access_token: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
    token_type?: string;
}

export async function exchangeCode(input: {
    code: string;
    clientId: string;
    clientSecret: string;
    redirectUri: string;
    fetchImpl?: typeof fetch;
}): Promise<GoogleTokenResponse> {
    const fetchImpl = input.fetchImpl || fetch;
    const response = await fetchImpl(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            code: input.code,
            client_id: input.clientId,
            client_secret: input.clientSecret,
            redirect_uri: input.redirectUri,
            grant_type: "authorization_code",
        }),
        signal: AbortSignal.timeout(15_000),
    });
    const payload = (await response.json().catch(() => null)) as GoogleTokenResponse | { error?: string } | null;
    if (!response.ok || !payload || !("access_token" in payload) || !payload.access_token) {
        throw new Error(`Google token exchange failed with HTTP ${response.status}`);
    }
    return payload;
}

export async function refreshAccessToken(input: {
    refreshToken: string;
    clientId: string;
    clientSecret: string;
    fetchImpl?: typeof fetch;
}): Promise<GoogleTokenResponse> {
    const fetchImpl = input.fetchImpl || fetch;
    const response = await fetchImpl(GOOGLE_TOKEN_URL, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            refresh_token: input.refreshToken,
            client_id: input.clientId,
            client_secret: input.clientSecret,
            grant_type: "refresh_token",
        }),
        signal: AbortSignal.timeout(15_000),
    });
    const payload = (await response.json().catch(() => null)) as GoogleTokenResponse | { error?: string } | null;
    if (!response.ok || !payload || !("access_token" in payload) || !payload.access_token) {
        throw new Error(`Google token refresh failed with HTTP ${response.status}`);
    }
    return payload;
}

function redirectUri(request: FastifyRequest): string {
    return process.env.GOOGLE_REDIRECT_URI || `http://127.0.0.1:${process.env.YTVID_MUSE_API_PORT || 4321}/oauth/google/callback`;
}

export function registerGoogleOAuthRoutes(app: FastifyInstance, context: ApiContext): void {
    const { db } = context;

    app.get<{ Querystring: { credentialId?: string } }>("/oauth/google/start", async (request, reply) => {
        const credentialId = String(request.query.credentialId || "");
        const credential = await db.query<{ id: string; provider: string }>(
            `SELECT id, provider FROM credential_configs WHERE id = $1 AND owner_id = $2`,
            [credentialId, request.museOwnerId],
        );
        if (credential.length === 0) return sendError(reply, 404, "CREDENTIAL_NOT_FOUND", "Credential not found.");
        const clientId = process.env.GOOGLE_CLIENT_ID || "";
        if (!clientId) return sendError(reply, 503, "GOOGLE_NOT_CONFIGURED", "GOOGLE_CLIENT_ID is not configured in the private environment.");
        await db.query(`UPDATE credential_configs SET connection_ref = id, updated_at = now() WHERE id = $1 AND owner_id = $2`, [credentialId, request.museOwnerId]);
        const state = signState(context, {
            ownerId: request.museOwnerId,
            credentialId,
            exp: Date.now() + STATE_TTL_MS,
            nonce: randomBytes(12).toString("base64url"),
        });
        const url = new URL(GOOGLE_AUTH_URL);
        url.searchParams.set("client_id", clientId);
        url.searchParams.set("redirect_uri", redirectUri(request));
        url.searchParams.set("response_type", "code");
        url.searchParams.set("scope", GOOGLE_SCOPES);
        url.searchParams.set("access_type", "offline");
        url.searchParams.set("prompt", "consent");
        url.searchParams.set("state", state);
        return reply.send({ url: url.toString() });
    });

    app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/oauth/google/callback", async (request, reply) => {
        if (request.query.error) {
            return reply.code(400).type("text/html").send("<p>Google consent was cancelled. Return to Muse and try again.</p>");
        }
        const state = verifyState(context, request.query.state);
        if (!state || !request.query.code) {
            return reply.code(400).type("text/html").send("<p>This consent result is invalid, expired, or was already used.</p>");
        }
        const credential = await db.query<{ id: string }>(
            `SELECT id FROM credential_configs WHERE id = $1 AND owner_id = $2`,
            [state.credentialId, state.ownerId],
        );
        if (credential.length === 0) {
            return reply.code(400).type("text/html").send("<p>The connection request does not belong to this owner.</p>");
        }
        const clientId = process.env.GOOGLE_CLIENT_ID || "";
        const clientSecret = process.env.GOOGLE_CLIENT_SECRET || "";
        if (!clientId || !clientSecret) {
            return reply.code(503).type("text/html").send("<p>Google OAuth is not configured on this installation.</p>");
        }
        try {
            const tokens = await exchangeCode({
                code: request.query.code,
                clientId,
                clientSecret,
                redirectUri: redirectUri(request),
            });
            const expiresAt = new Date(Date.now() + (tokens.expires_in ?? 3600) * 1000);
            await db.query(
                `INSERT INTO google_oauth_tokens (connection_ref, owner_id, access_token_ciphertext, refresh_token_ciphertext, expires_at)
                 VALUES ($1, $2, $3, $4, $5)
                 ON CONFLICT (connection_ref) DO UPDATE SET
                     owner_id = EXCLUDED.owner_id,
                     access_token_ciphertext = EXCLUDED.access_token_ciphertext,
                     refresh_token_ciphertext = COALESCE(EXCLUDED.refresh_token_ciphertext, google_oauth_tokens.refresh_token_ciphertext),
                     expires_at = EXCLUDED.expires_at,
                     updated_at = now()`,
                [state.credentialId, state.ownerId, encryptSecret(tokens.access_token), tokens.refresh_token ? encryptSecret(tokens.refresh_token) : null, expiresAt.toISOString()],
            );
            await db.query(
                `UPDATE credential_configs SET status = 'connected', connection_ref = $1, updated_at = now() WHERE id = $1`,
                [state.credentialId],
            );
            return reply.type("text/html").send("<p>Google connected. You can close this tab and return to Muse.</p>");
        } catch {
            return reply.code(502).type("text/html").send("<p>Google did not complete the connection. Return to Muse and try again.</p>");
        }
    });
}

export { bodyOf };
