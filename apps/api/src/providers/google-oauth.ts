/**
 * Google OAuth for a private single-user installation.
 *
 * The private runtime owns the OAuth client. Consent is brokered by the
 * existing `auth.nganuin.com` service when configured, so a browser does not
 * need to reach the guest loopback. Direct loopback consent remains supported
 * for a local installation. Codes and tokens never reach the Space, logs, or
 * the repository; tokens are encrypted at rest and keyed by the credential.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import type { ApiContext } from "../context.ts";
import { decryptSecret, encryptSecret } from "@ytvid-muse/shared";
import { bodyOf, sendError } from "../http.ts";

export const GOOGLE_SCOPES = [
    "openid",
    "email",
    "profile",
    "https://www.googleapis.com/auth/youtube",
    "https://www.googleapis.com/auth/youtube.upload",
    "https://www.googleapis.com/auth/drive.readonly",
].join(" ");

const GOOGLE_AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const GOOGLE_USERINFO_URL = "https://www.googleapis.com/oauth2/v2/userinfo";
const YOUTUBE_CHANNELS_URL = "https://www.googleapis.com/youtube/v3/channels?part=snippet&mine=true";
const STATE_TTL_MS = 10 * 60_000;
const DEFAULT_BROKER_URL = "https://auth.nganuin.com";
const BROKER_CALLBACK_PATH: Record<BrokerProvider, string> = {
    youtube: "/channels/auth/google/callback",
    drive: "/drive/auth/google/callback",
};

type BrokerProvider = "youtube" | "drive";
type CredentialProvider = "google_youtube" | "google_drive";

interface OAuthState {
    ownerId: string;
    credentialId: string;
    provider?: BrokerProvider;
    exp: number;
    nonce: string;
}

interface ClientConfig {
    clientId: string;
    clientSecret: string;
    provider: BrokerProvider;
}

function stateSecret(): string {
    return process.env.MUSE_BRIDGE_SECRET || "";
}

export function signState(state: OAuthState): string {
    const payload = Buffer.from(JSON.stringify(state), "utf8").toString("base64url");
    const signature = createHmac("sha256", stateSecret()).update(payload).digest("base64url");
    return `${payload}.${signature}`;
}

export function verifyState(context: ApiContext, value: string | undefined, now = Date.now()): OAuthState | null {
    if (!value) return null;
    const [payload, signature] = value.split(".");
    if (!payload || !signature) return null;
    const expected = createHmac("sha256", stateSecret()).update(payload).digest("base64url");
    const left = Buffer.from(signature);
    const right = Buffer.from(expected);
    if (left.length !== right.length || !timingSafeEqual(left, right)) return null;
    try {
        const state = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as OAuthState;
        if (!state.ownerId || !state.credentialId || state.exp < now) return null;
        if (state.provider !== undefined && state.provider !== "youtube" && state.provider !== "drive") return null;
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

function brokerConfig(): { url: string; apiKey: string; installationId: string } | null {
    const apiKey = process.env.GOOGLE_OAUTH_BROKER_API_KEY || "";
    const installationId = process.env.GOOGLE_OAUTH_INSTALLATION_ID || "";
    if (!apiKey || !/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(installationId)) return null;
    return {
        url: (process.env.GOOGLE_OAUTH_BROKER_URL || DEFAULT_BROKER_URL).replace(/\/$/, ""),
        apiKey,
        installationId,
    };
}

function brokerRedirectUri(provider: BrokerProvider): string {
    const origin = (process.env.GOOGLE_OAUTH_BROKER_URL || DEFAULT_BROKER_URL).replace(/\/$/, "");
    return `${origin}${BROKER_CALLBACK_PATH[provider]}`;
}

function directRedirectUri(request: FastifyRequest): string {
    return process.env.GOOGLE_REDIRECT_URI
        || `http://127.0.0.1:${process.env.YTVID_MUSE_API_PORT || 4321}/oauth/google/callback`;
}

async function createBrokerSession(input: {
    provider: BrokerProvider;
    localState: string;
    googleAuthUrl: string;
    returnUrl: string;
}): Promise<{ authorizationUrl: string; sessionId: string }> {
    const config = brokerConfig();
    if (!config) throw new Error("OAuth broker is not configured");
    const response = await fetch(`${config.url}/api/oauth/sessions`, {
        method: "POST",
        headers: { authorization: `Bearer ${config.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
            installationId: config.installationId,
            provider: input.provider,
            localState: input.localState,
            googleAuthUrl: input.googleAuthUrl,
            returnUrl: input.returnUrl,
        }),
        signal: AbortSignal.timeout(15_000),
    });
    const body = (await response.json().catch(() => null)) as { authorizationUrl?: string; sessionId?: string } | null;
    if (!response.ok || !body?.authorizationUrl || !body.sessionId) {
        throw new Error(`OAuth broker session creation failed with HTTP ${response.status}`);
    }
    return { authorizationUrl: body.authorizationUrl, sessionId: body.sessionId };
}

type BrokerConsumeResult = {
    status?: "pending" | "completed" | "failed" | "consumed";
    code?: string;
    error?: string;
    provider?: BrokerProvider;
    localState?: string;
};

async function consumeBrokerSession(sessionId: string): Promise<BrokerConsumeResult> {
    const config = brokerConfig();
    if (!config) return { error: "broker_not_configured" };
    if (!/^[0-9a-f-]{36}$/i.test(sessionId)) return { error: "invalid_session" };
    const response = await fetch(`${config.url}/api/oauth/sessions/${sessionId}/consume`, {
        method: "POST",
        headers: { authorization: `Bearer ${config.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({ installationId: config.installationId, nonce: randomBytes(8).toString("hex") }),
        signal: AbortSignal.timeout(15_000),
    });
    const body = (await response.json().catch(() => ({}))) as BrokerConsumeResult;
    if (response.status === 409) return { status: "pending" };
    if (!response.ok) return { error: body.error || `broker_http_${response.status}` };
    return body;
}

function credentialProvider(provider: BrokerProvider): CredentialProvider {
    return provider === "youtube" ? "google_youtube" : "google_drive";
}

function brokerProvider(provider: string): BrokerProvider | null {
    if (provider === "google_youtube") return "youtube";
    if (provider === "google_drive") return "drive";
    return null;
}

async function clientConfigFor(
    context: ApiContext,
    ownerId: string,
    credentialId: string,
): Promise<{ config: ClientConfig; provider: BrokerProvider } | { error: "CREDENTIAL_NOT_FOUND" | "GOOGLE_NOT_CONFIGURED" | "TOKENS_KEY_NOT_CONFIGURED" }> {
    const rows = await context.db.query<{
        provider: string;
        clientIdEncrypted: string | null;
        clientSecretEncrypted: string | null;
    }>(
        `SELECT provider, client_id_encrypted AS "clientIdEncrypted", client_secret_encrypted AS "clientSecretEncrypted"
         FROM credential_configs WHERE id = $1 AND owner_id = $2`,
        [credentialId, ownerId],
    );
    const row = rows[0];
    if (!row) return { error: "CREDENTIAL_NOT_FOUND" };
    const provider = brokerProvider(row.provider);
    if (!provider) return { error: "CREDENTIAL_NOT_FOUND" };

    let clientId = "";
    let clientSecret = "";
    if (row.clientIdEncrypted && row.clientSecretEncrypted) {
        try {
            clientId = decryptSecret(row.clientIdEncrypted);
            clientSecret = decryptSecret(row.clientSecretEncrypted);
        } catch {
            return { error: "TOKENS_KEY_NOT_CONFIGURED" };
        }
    }
    if (!clientId) clientId = (process.env.GOOGLE_CLIENT_ID || "").trim();
    if (!clientSecret) clientSecret = (process.env.GOOGLE_CLIENT_SECRET || "").trim();
    if (!clientId || !clientSecret) return { error: "GOOGLE_NOT_CONFIGURED" };

    if (!row.clientIdEncrypted || !row.clientSecretEncrypted) {
        try {
            await context.db.query(
                `UPDATE credential_configs SET client_id_encrypted = $3, client_secret_encrypted = $4, updated_at = now()
                 WHERE id = $1 AND owner_id = $2`,
                [credentialId, ownerId, encryptSecret(clientId), encryptSecret(clientSecret)],
            );
        } catch {
            return { error: "TOKENS_KEY_NOT_CONFIGURED" };
        }
    }
    return { config: { clientId, clientSecret, provider }, provider };
}

async function markStateUsed(ownerId: string, credentialId: string, nonce: string): Promise<boolean> {
    return true;
}

async function fetchJson(url: string, accessToken: string): Promise<Record<string, unknown>> {
    const response = await fetch(url, {
        headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
        redirect: "error",
        signal: AbortSignal.timeout(15_000),
    });
    const body = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(`Google identity request failed with HTTP ${response.status}`);
    return typeof body === "object" && body !== null ? body as Record<string, unknown> : {};
}

interface BoundConnection {
    credentialId: string;
    provider: CredentialProvider;
    connectionId: string;
    youtubeChannelId?: string;
    channelId?: string;
    driveAccountId?: string;
    authorizingEmail: string | null;
    displayName: string | null;
}

async function bindGoogleIdentity(
    context: ApiContext,
    input: {
        ownerId: string;
        credentialId: string;
        provider: BrokerProvider;
        tokens: GoogleTokenResponse;
    },
): Promise<BoundConnection> {
    const { db } = context;
    const accessToken = input.tokens.access_token;
    const userinfo = await fetchJson(GOOGLE_USERINFO_URL, accessToken);
    const email = typeof userinfo.email === "string" ? userinfo.email : null;
    const displayName = typeof userinfo.name === "string" ? userinfo.name : email;
    const scopes = (input.tokens.scope || GOOGLE_SCOPES).split(/\s+/).filter(Boolean);

    let providerAccountId = String(userinfo.id || email || "");
    let channelId: string | undefined;
    let youtubeChannelId: string | undefined;
    let channelTitle: string | null = null;
    if (input.provider === "youtube") {
        const channels = await fetchJson(YOUTUBE_CHANNELS_URL, accessToken);
        const items = Array.isArray(channels.items) ? channels.items : [];
        const first = items[0] as { id?: unknown; snippet?: { title?: unknown } } | undefined;
        youtubeChannelId = typeof first?.id === "string" ? first.id : "";
        channelTitle = typeof first?.snippet?.title === "string" ? first.snippet.title : null;
        if (!youtubeChannelId) throw Object.assign(new Error("YOUTUBE_CHANNEL_NOT_FOUND"), { code: "YOUTUBE_CHANNEL_NOT_FOUND" });
        providerAccountId = youtubeChannelId;
    }
    if (!providerAccountId) throw Object.assign(new Error("GOOGLE_ACCOUNT_NOT_FOUND"), { code: "GOOGLE_ACCOUNT_NOT_FOUND" });

    const provider = credentialProvider(input.provider);
    const connectionRef = input.credentialId;
    const expiresAt = new Date(Date.now() + (input.tokens.expires_in ?? 3600) * 1000);

    await db.query(
        `INSERT INTO google_oauth_tokens (connection_ref, owner_id, access_token_ciphertext, refresh_token_ciphertext, expires_at)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (connection_ref) DO UPDATE SET
             owner_id = EXCLUDED.owner_id,
             access_token_ciphertext = EXCLUDED.access_token_ciphertext,
             refresh_token_ciphertext = COALESCE(EXCLUDED.refresh_token_ciphertext, google_oauth_tokens.refresh_token_ciphertext),
             expires_at = EXCLUDED.expires_at,
             updated_at = now()`,
        [
            connectionRef,
            input.ownerId,
            encryptSecret(input.tokens.access_token),
            input.tokens.refresh_token ? encryptSecret(input.tokens.refresh_token) : null,
            expiresAt.toISOString(),
        ],
    );

    const connectionRows = await db.query<{ id: string }>(
        `INSERT INTO google_connections
            (owner_id, credential_id, provider, provider_account_id, display_name, status, connection_ref,
             grant_verified_at, granted_scopes, authorizing_email)
         VALUES ($1, $2, $3, $4, $5, 'connected', $6, now(), $7::jsonb, $8)
         ON CONFLICT (owner_id, provider, provider_account_id) DO UPDATE SET
             credential_id = EXCLUDED.credential_id,
             display_name = EXCLUDED.display_name,
             status = 'connected',
             connection_ref = EXCLUDED.connection_ref,
             grant_verified_at = now(),
             granted_scopes = EXCLUDED.granted_scopes,
             authorizing_email = EXCLUDED.authorizing_email,
             updated_at = now()
         RETURNING id`,
        [
            input.ownerId,
            input.credentialId,
            provider,
            providerAccountId,
            channelTitle || displayName,
            connectionRef,
            JSON.stringify(scopes),
            email,
        ],
    );
    const connectionId = connectionRows[0].id;

    if (input.provider === "youtube") {
        const channelRows = await db.query<{ id: string }>(
            `INSERT INTO channels (owner_id, connection_id, youtube_channel_id, title, status, authorizing_email)
             VALUES ($1, $2, $3, $4, 'CONNECTED', $5)
             ON CONFLICT (owner_id, youtube_channel_id) DO UPDATE SET
                 connection_id = EXCLUDED.connection_id,
                 title = EXCLUDED.title,
                 status = 'CONNECTED',
                 authorizing_email = EXCLUDED.authorizing_email,
                 updated_at = now()
             RETURNING id`,
            [input.ownerId, connectionId, youtubeChannelId, channelTitle || youtubeChannelId, email],
        );
        channelId = channelRows[0].id;
    } else {
        const driveRows = await db.query<{ id: string }>(
            `INSERT INTO drive_accounts (owner_id, connection_id, label, status, account_email)
             VALUES ($1, $2, $3, 'connected', $4)
             ON CONFLICT (owner_id, connection_id) DO UPDATE SET
                 label = EXCLUDED.label, status = 'connected', account_email = EXCLUDED.account_email, updated_at = now()
             RETURNING id`,
            [input.ownerId, connectionId, email || displayName || "Google Drive", email],
        );
        channelId = driveRows[0].id;
    }

    await db.query(
        `UPDATE credential_configs SET status = 'connected', connection_ref = $3, updated_at = now()
         WHERE id = $1 AND owner_id = $2`,
        [input.credentialId, input.ownerId, connectionRef],
    );

    return {
        credentialId: input.credentialId,
        provider,
        connectionId,
        ...(youtubeChannelId ? { youtubeChannelId } : {}),
        ...(channelId ? { channelId } : {}),
        ...(input.provider === "drive" && channelId ? { driveAccountId: channelId } : {}),
        authorizingEmail: email,
        displayName: channelTitle || displayName,
    };
}

const activeBrokerPolls = new Set<string>();

function sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
        const timer = setTimeout(resolve, ms);
        timer.unref?.();
    });
}

async function pollBrokerConsent(context: ApiContext, input: {
    ownerId: string;
    credentialId: string;
    provider: BrokerProvider;
    sessionId: string;
    nonce: string;
}): Promise<void> {
    if (activeBrokerPolls.has(input.sessionId)) return;
    activeBrokerPolls.add(input.sessionId);
    try {
        for (let attempt = 0; attempt < 200; attempt += 1) {
            await sleep(3_000);
            const result = await consumeBrokerSession(input.sessionId);
            if (result.status === "pending") continue;
            if (result.error) return;
            if (!result.code) return;
            if (result.provider !== input.provider || result.localState !== input.nonce) return;
            const consumed = await consumePendingState(context, input);
            if (!consumed.ok) return;
            try {
                await completeConsent(context, {
                    ...input,
                    code: result.code,
                    redirectUri: brokerRedirectUri(input.provider),
                });
            } catch {
                // The credential stays incomplete; the UI reports the actionable state.
            }
            return;
        }
    } finally {
        activeBrokerPolls.delete(input.sessionId);
    }
}

async function completeConsent(
    context: ApiContext,
    input: { ownerId: string; credentialId: string; provider: BrokerProvider; code: string; redirectUri: string },
): Promise<BoundConnection> {
    const configResult = await clientConfigFor(context, input.ownerId, input.credentialId);
    if ("error" in configResult) throw Object.assign(new Error(configResult.error), { code: configResult.error });
    if (configResult.provider !== input.provider) throw Object.assign(new Error("OAUTH_PROVIDER_MISMATCH"), { code: "OAUTH_PROVIDER_MISMATCH" });
    const tokens = await exchangeCode({
        code: input.code,
        clientId: configResult.config.clientId,
        clientSecret: configResult.config.clientSecret,
        redirectUri: input.redirectUri,
    });
    return await bindGoogleIdentity(context, {
        ownerId: input.ownerId,
        credentialId: input.credentialId,
        provider: input.provider,
        tokens,
    });
}

async function consumePendingState(
    context: ApiContext,
    input: { ownerId: string; credentialId: string; nonce: string; provider: BrokerProvider },
): Promise<{ ok: true } | { ok: false; reason: string }> {
    const rows = await context.db.query(
        `UPDATE oauth_pending_states SET used_at = now()
         WHERE owner_id = $1 AND credential_id = $2 AND nonce = $3 AND provider = $4
           AND used_at IS NULL AND expires_at > now()
         RETURNING id`,
        [input.ownerId, input.credentialId, input.nonce, input.provider],
    );
    return rows.length === 1 ? { ok: true } : { ok: false, reason: "OAUTH_STATE_INVALID" };
}

function html(reply: FastifyReply, status: number, message: string) {
    return reply.code(status).type("text/html").send(`<!doctype html><meta charset="utf-8"><title>ytvid Muse</title><p>${message}</p>`);
}

function failureCode(error: unknown): string {
    const code = (error as { code?: unknown })?.code;
    return typeof code === "string" ? code : "GOOGLE_CONSENT_FAILED";
}

export function registerGoogleOAuthRoutes(app: FastifyInstance, context: ApiContext): void {
    const { db } = context;

    app.get<{ Querystring: { credentialId?: string } }>("/oauth/google/start", async (request, reply) => {
        const credentialId = String(request.query.credentialId || "");
        if (!credentialId) return sendError(reply, 422, "VALIDATION_ERROR", "credentialId is required.");
        const configResult = await clientConfigFor(context, request.museOwnerId, credentialId);
        if ("error" in configResult) {
            const messages: Record<string, string> = {
                CREDENTIAL_NOT_FOUND: "Credential not found.",
                GOOGLE_NOT_CONFIGURED: "Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in the private runtime environment.",
                TOKENS_KEY_NOT_CONFIGURED: "TOKENS_MASTER_KEY is missing or invalid in the private runtime environment.",
            };
            return sendError(reply, configResult.error === "CREDENTIAL_NOT_FOUND" ? 404 : 503, configResult.error, messages[configResult.error] ?? configResult.error);
        }
        const provider = configResult.provider;
        const nonce = randomBytes(32).toString("base64url");
        const state = signState({
            ownerId: request.museOwnerId,
            credentialId,
            provider,
            exp: Date.now() + STATE_TTL_MS,
            nonce,
        });
        const redirectUri = brokerConfig() ? brokerRedirectUri(provider) : directRedirectUri(request);
        const url = new URL(GOOGLE_AUTH_URL);
        url.searchParams.set("client_id", configResult.config.clientId);
        url.searchParams.set("redirect_uri", redirectUri);
        url.searchParams.set("response_type", "code");
        url.searchParams.set("scope", GOOGLE_SCOPES);
        url.searchParams.set("access_type", "offline");
        url.searchParams.set("prompt", "consent");
        url.searchParams.set("include_granted_scopes", "true");
        url.searchParams.set("state", state);

        const pending = await db.query<{ id: string }>(
            `INSERT INTO oauth_pending_states (owner_id, credential_id, provider, nonce, expires_at)
             VALUES ($1, $2, $3, $4, $5) RETURNING id`,
            [request.museOwnerId, credentialId, provider, nonce, new Date(Date.now() + STATE_TTL_MS).toISOString()],
        );
        const pendingId = pending[0].id;

        const broker = brokerConfig();
        if (broker) {
            try {
                const session = await createBrokerSession({
                    provider,
                    localState: nonce,
                    googleAuthUrl: url.toString(),
                    returnUrl: directRedirectUri(request).replace(/\/oauth\/google\/callback$/, BROKER_CALLBACK_PATH[provider]),
                });
                await db.query(`UPDATE oauth_pending_states SET session_id = $2 WHERE id = $1`, [pendingId, session.sessionId]);
                // Complete the binding even if the user's browser cannot reach the
                // guest loopback after Google's redirect. The broker stores the
                // one-time code, so polling is authoritative and no code is copied.
                void pollBrokerConsent(context, {
                    ownerId: request.museOwnerId,
                    credentialId,
                    provider,
                    sessionId: session.sessionId,
                    nonce,
                });
                return reply.send({
                    mode: "broker",
                    provider,
                    sessionId: session.sessionId,
                    url: session.authorizationUrl,
                    expiresAt: new Date(Date.now() + STATE_TTL_MS).toISOString(),
                });
            } catch {
                await db.query(`DELETE FROM oauth_pending_states WHERE id = $1`, [pendingId]);
                return sendError(reply, 503, "OAUTH_BROKER_UNAVAILABLE", "The OAuth broker is unavailable. Configure the private broker URL/API key or use a reachable direct redirect.");
            }
        }
        return reply.send({
            mode: "direct",
            provider,
            url: url.toString(),
            expiresAt: new Date(Date.now() + STATE_TTL_MS).toISOString(),
        });
    });

    app.get<{ Querystring: { credentialId?: string; sessionId?: string } }>("/oauth/google/status", async (request, reply) => {
        const credentialId = String(request.query.credentialId || "");
        const sessionId = String(request.query.sessionId || "");
        if (!credentialId || !sessionId) {
            return sendError(reply, 422, "VALIDATION_ERROR", "credentialId and sessionId are required.");
        }
        const pending = await db.query<{ nonce: string; provider: BrokerProvider }>(
            `SELECT nonce, provider FROM oauth_pending_states
             WHERE owner_id = $1 AND credential_id = $2 AND session_id = $3 AND used_at IS NULL AND expires_at > now()
             ORDER BY created_at DESC LIMIT 1`,
            [request.museOwnerId, credentialId, sessionId],
        );
        if (pending.length === 0) return sendError(reply, 409, "OAUTH_STATE_INVALID", "This consent request expired. Start Google connection again.");
        const state = pending[0];
        const result = await consumeBrokerSession(sessionId);
        if (result.status === "pending") return reply.send({ status: "pending" });
        if (result.error) return sendError(reply, 502, "OAUTH_BROKER_FAILED", "Google consent did not complete. Start the connection again.");
        if (!result.code) return sendError(reply, 502, "OAUTH_BROKER_FAILED", "Google consent did not return a code.");
        if (result.provider !== state.provider || result.localState !== state.nonce) {
            return sendError(reply, 409, "OAUTH_BINDING_MISMATCH", "The consent result does not belong to this request.");
        }
        const consumed = await consumePendingState(context, {
            ownerId: request.museOwnerId,
            credentialId,
            nonce: state.nonce,
            provider: state.provider,
        });
        if (!consumed.ok) return sendError(reply, 409, "OAUTH_STATE_INVALID", "This consent request was already used.");
        try {
            const bound = await completeConsent(context, {
                ownerId: request.museOwnerId,
                credentialId,
                provider: state.provider,
                code: result.code,
                redirectUri: brokerRedirectUri(state.provider),
            });
            return reply.send({ status: "connected", ...bound });
        } catch (error) {
            const code = failureCode(error);
            const messages: Record<string, string> = {
                YOUTUBE_CHANNEL_NOT_FOUND: "This Google account has no YouTube channel. Select or create a channel, then connect again.",
                GOOGLE_ACCOUNT_NOT_FOUND: "Google did not return an account identity.",
                OAUTH_PROVIDER_MISMATCH: "The selected credential does not match this provider.",
            };
            return sendError(reply, code === "YOUTUBE_CHANNEL_NOT_FOUND" ? 422 : 502, code, messages[code] ?? "Google consent failed. Start the connection again.");
        }
    });

    async function callback(request: FastifyRequest<{ Querystring: { code?: string; state?: string; error?: string; brokerSession?: string } }>, reply: FastifyReply) {
        if (request.query.error) return html(reply, 400, "Google consent was cancelled. Return to Muse and try again.");
        if (request.query.brokerSession) {
            return html(reply, 200, "Google consent finished. You can close this tab and return to Muse.");
        }
        const state = verifyState(context, request.query.state);
        if (!state || !state.provider || !request.query.code) {
            return html(reply, 400, "This consent result is invalid, expired, or was already used.");
        }
        const consumed = await consumePendingState(context, {
            ownerId: state.ownerId,
            credentialId: state.credentialId,
            nonce: state.nonce,
            provider: state.provider,
        });
        if (!consumed.ok) return html(reply, 400, "This consent result was already used. Start the connection again.");
        try {
            await completeConsent(context, {
                ownerId: state.ownerId,
                credentialId: state.credentialId,
                provider: state.provider,
                code: request.query.code,
                redirectUri: directRedirectUri(request),
            });
            return html(reply, 200, "Google connected. You can close this tab and return to Muse.");
        } catch (error) {
            const code = failureCode(error);
            return html(reply, code === "YOUTUBE_CHANNEL_NOT_FOUND" ? 422 : 502,
                code === "YOUTUBE_CHANNEL_NOT_FOUND"
                    ? "This Google account has no YouTube channel."
                    : "Google did not complete the connection. Return to Muse and try again.");
        }
    }

    app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/oauth/google/callback", callback as never);
    app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/channels/auth/google/callback", callback as never);
    app.get<{ Querystring: { code?: string; state?: string; error?: string } }>("/drive/auth/google/callback", callback as never);
}

export { bodyOf };
