interface D1Statement {
    bind(...values: unknown[]): D1Statement;
    first<T = Record<string, unknown>>(): Promise<T | null>;
    all?<T = Record<string, unknown>>(): Promise<{ results?: T[] }>;
    run(): Promise<{ meta?: { changes?: number } }>;
}

interface D1Database {
    prepare(query: string): D1Statement;
}

interface Env {
    DB: D1Database;
    TELEGRAM_BOT_TOKEN: string;
    TELEGRAM_WEBHOOK_SECRET: string;
    TELEGRAM_INSTANCE_CONFIG_JSON: string;
    TELEGRAM_GATEWAY_PROVISIONING_SECRET?: string;
    TELEGRAM_GATEWAY_INSTANCE_ENCRYPTION_KEY?: string;
}

type DeliveryMode = "callback" | "pull";

const DELIVERY_MODES: readonly DeliveryMode[] = ["callback", "pull"];

type InstanceConfig = {
    callbackUrl: string | null;
    secret: string;
    secretHash?: string;
    deliveryMode: DeliveryMode;
};

type LinkRow = {
    token_hash: string;
    instance_key: string;
    callback_url: string;
    expires_at: number;
    used_at: number | null;
};

type CompletionRow = {
    completion_id: string;
    instance_key: string;
    token_hash: string;
    chat_id: string | null;
    username: string | null;
    display_name: string | null;
    completed_at: number;
    expires_at: number;
    acknowledged_at: number | null;
};

type TelegramMessage = {
    chat?: { id?: number | string; type?: string };
    text?: string;
    from?: { username?: string; first_name?: string; last_name?: string };
};

type TelegramUpdate = {
    update_id?: number;
    message?: TelegramMessage;
};

const MAX_LINK_TTL_SECONDS = 15 * 60;
const MAX_TELEGRAM_TEXT_LENGTH = 4096;
const MAX_PULL_LIMIT = 50;
const DEFAULT_PULL_LIMIT = 20;
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{32,256}$/;
const INSTANCE_PATTERN = /^[A-Za-z0-9._-]{1,128}$/;
const CHAT_ID_PATTERN = /^-?\d{1,20}$/;

function json(body: unknown, status = 200): Response {
    return Response.json(body, {
        status,
        headers: {
            "Cache-Control": "no-store",
            "X-Content-Type-Options": "nosniff",
        },
    });
}

function nowSeconds(): number {
    return Math.floor(Date.now() / 1000);
}

function parseDeliveryMode(value: unknown): DeliveryMode | null {
    const candidate = String(value ?? "").trim();
    if (!candidate) return "callback";
    return (DELIVERY_MODES as readonly string[]).includes(candidate) ? candidate as DeliveryMode : null;
}

function safeJson(value: string | undefined): Record<string, InstanceConfig> {
    if (!value) return {};
    try {
        const parsed = JSON.parse(value) as unknown;
        if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
        const result: Record<string, InstanceConfig> = {};
        for (const [key, raw] of Object.entries(parsed as Record<string, unknown>)) {
            if (!INSTANCE_PATTERN.test(key) || !raw || typeof raw !== "object") continue;
            const candidate = raw as Record<string, unknown>;
            if (typeof candidate.callbackUrl !== "string" || typeof candidate.secret !== "string" || candidate.secret.length < 16) continue;
            result[key] = {
                callbackUrl: candidate.callbackUrl,
                secret: candidate.secret,
                deliveryMode: parseDeliveryMode(candidate.deliveryMode) ?? "callback",
            };
        }
        return result;
    } catch {
        return {};
    }
}

function base64Encode(bytes: Uint8Array): string {
    let binary = "";
    for (const byte of bytes) binary += String.fromCharCode(byte);
    return btoa(binary);
}

function base64Decode(value: string): Uint8Array {
    const binary = atob(value);
    return Uint8Array.from(binary, (character) => character.charCodeAt(0));
}

type InstanceCryptoUsage = "encrypt" | "decrypt";

async function instanceCryptoKey(env: Env, usage: InstanceCryptoUsage): Promise<CryptoKey> {
    const configured = String(env.TELEGRAM_GATEWAY_INSTANCE_ENCRYPTION_KEY || "");
    if (configured.length < 32) throw new Error("Telegram instance encryption key is not configured");
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(configured));
    return crypto.subtle.importKey("raw", digest, { name: "AES-GCM" }, false, [usage]);
}

async function encryptInstanceSecret(env: Env, secret: string): Promise<string> {
    const iv = crypto.getRandomValues(new Uint8Array(12));
    const key = await instanceCryptoKey(env, "encrypt");
    const ciphertext = new Uint8Array(await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(secret)));
    const combined = new Uint8Array(iv.length + ciphertext.length);
    combined.set(iv, 0);
    combined.set(ciphertext, iv.length);
    return base64Encode(combined);
}

async function decryptInstanceSecret(env: Env, ciphertext: string): Promise<string> {
    const combined = base64Decode(ciphertext);
    if (combined.length <= 12) throw new Error("Invalid Telegram instance secret ciphertext");
    const key = await instanceCryptoKey(env, "decrypt");
    const plaintext = await crypto.subtle.decrypt({ name: "AES-GCM", iv: combined.slice(0, 12) }, key, combined.slice(12));
    return new TextDecoder().decode(plaintext);
}

async function instanceConfig(env: Env, instanceKey: string): Promise<InstanceConfig | null> {
    let dynamic: { callback_url: string | null; secret_hash: string; secret_ciphertext: string; revoked_at: number | null; delivery_mode: string | null } | null = null;
    try {
        // Include revoked rows so a revoked dynamic instance cannot resurrect a
        // same-key legacy/static tenant through the rollback fallback below.
        dynamic = await env.DB.prepare(`SELECT callback_url, secret_hash, secret_ciphertext, revoked_at, delivery_mode
            FROM telegram_gateway_instances
            WHERE instance_key = ? LIMIT 1`).bind(instanceKey).first<{
            callback_url: string | null;
            secret_hash: string;
            secret_ciphertext: string;
            revoked_at: number | null;
            delivery_mode: string | null;
        }>();
    } catch (error) {
        // Keep static configuration only while the dynamic table is genuinely
        // absent during migration. Other D1 failures must fail closed instead
        // of silently routing through a legacy tenant.
        const message = error instanceof Error ? error.message : String(error);
        if (/no such table|no such column|does not exist/i.test(message)) {
            return safeJson(env.TELEGRAM_INSTANCE_CONFIG_JSON)[instanceKey] || null;
        }
        throw error;
    }
    if (dynamic) {
        if (dynamic.revoked_at !== null || !dynamic.secret_hash || !dynamic.secret_ciphertext) return null;
        const deliveryMode = parseDeliveryMode(dynamic.delivery_mode) ?? "callback";
        const callbackUrl = dynamic.callback_url ? dynamic.callback_url : null;
        if (deliveryMode === "callback" && !callbackUrl) return null;
        try {
            return {
                callbackUrl,
                secret: await decryptInstanceSecret(env, dynamic.secret_ciphertext),
                secretHash: dynamic.secret_hash,
                deliveryMode,
            };
        } catch {
            // A present dynamic record must fail closed; do not fall back to a stale static tenant.
            return null;
        }
    }
    return safeJson(env.TELEGRAM_INSTANCE_CONFIG_JSON)[instanceKey] || null;
}

function hasConfiguredBotToken(env: Env): boolean {
    return typeof env.TELEGRAM_BOT_TOKEN === "string" && env.TELEGRAM_BOT_TOKEN.trim().length > 0;
}

function validCallbackUrl(value: string): URL | null {
    try {
        const url = new URL(value);
        const isLoopback = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
        if (url.username || url.password || url.hash) return null;
        if (url.protocol !== "https:" && !(url.protocol === "http:" && isLoopback)) return null;
        return url;
    } catch {
        return null;
    }
}

async function constantTimeEqual(left: string, right: string): Promise<boolean> {
    const encoder = new TextEncoder();
    const [leftDigest, rightDigest] = await Promise.all([
        crypto.subtle.digest("SHA-256", encoder.encode(left)),
        crypto.subtle.digest("SHA-256", encoder.encode(right)),
    ]);
    const leftBytes = new Uint8Array(leftDigest);
    const rightBytes = new Uint8Array(rightDigest);
    let difference = leftBytes.length ^ rightBytes.length;
    for (let index = 0; index < leftBytes.length; index += 1) difference |= leftBytes[index] ^ rightBytes[index];
    return difference === 0;
}

async function hashToken(value: string): Promise<string> {
    const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
    return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, "0")).join("");
}

async function authenticateInstance(request: Request, env: Env, instanceKey: string): Promise<InstanceConfig | null> {
    if (!INSTANCE_PATTERN.test(instanceKey)) return null;
    let config: InstanceConfig | null;
    try {
        config = await instanceConfig(env, instanceKey);
    } catch {
        // Registry lookup failures must fail closed at the route boundary.
        return null;
    }
    if (!config) return null;
    const supplied = request.headers.get("x-telegram-gateway-secret") || "";
    if (config.secretHash) return await constantTimeEqual(await hashToken(supplied), config.secretHash) ? config : null;
    return await constantTimeEqual(supplied, config.secret) ? config : null;
}

async function authenticateProvisioning(request: Request, env: Env): Promise<boolean> {
    const expected = String(env.TELEGRAM_GATEWAY_PROVISIONING_SECRET || "");
    const supplied = request.headers.get("x-telegram-gateway-provisioning-secret") || "";
    return Boolean(expected) && await constantTimeEqual(supplied, expected);
}

let botIdentityCache: { token: string; username: string; expiresAt: number } | null = null;

async function resolveBotUsername(env: Env): Promise<string> {
    const token = String(env.TELEGRAM_BOT_TOKEN || "");
    if (!token) throw new Error("Telegram bot token is not configured");
    if (botIdentityCache && botIdentityCache.token === token && botIdentityCache.expiresAt > Date.now()) {
        return botIdentityCache.username;
    }
    const identity = await telegramRequest<{ username?: string }>(env, "getMe", {});
    const username = String(identity?.username || "").replace(/^@/, "").trim();
    if (!username) throw new Error("Telegram bot username is unavailable");
    botIdentityCache = { token, username, expiresAt: Date.now() + 5 * 60_000 };
    return username;
}

async function verifyInstanceControlPlane(env: Env): Promise<{ botUsername: string }> {
    const botUsername = await resolveBotUsername(env);

    try {
        await env.DB.prepare("SELECT 1 FROM telegram_gateway_instances LIMIT 1").first();
    } catch {
        throw new Error("Instance registry is unavailable");
    }

    try {
        const probe = crypto.randomUUID();
        const ciphertext = await encryptInstanceSecret(env, probe);
        const roundtrip = await decryptInstanceSecret(env, ciphertext);
        if (roundtrip !== probe) throw new Error("roundtrip mismatch");
    } catch {
        throw new Error("Instance secret encryption is unavailable");
    }

    return { botUsername };
}

async function verifyInstances(request: Request, env: Env): Promise<Response> {
    if (!await authenticateProvisioning(request, env)) return json({ error: "Unauthorized" }, 401);
    try {
        const { botUsername } = await verifyInstanceControlPlane(env);
        return json({
            ok: true,
            service: "telegram-gateway-cloudflare",
            botUsername,
            supportsInstances: true,
            supportsPullLinks: true,
            deliveryModes: [...DELIVERY_MODES],
            instanceRegistryReady: true,
        });
    } catch (error) {
        const reason = error instanceof Error ? error.message : "Gateway instance control plane is not ready";
        return json({ error: "Gateway instance control plane is not ready", reason }, 503);
    }
}

async function telegramRequest<T>(env: Env, method: string, body: Record<string, unknown>): Promise<T> {
    if (!hasConfiguredBotToken(env)) throw new Error("Telegram bot token is not configured");
    const response = await fetch(`https://api.telegram.org/bot${encodeURIComponent(env.TELEGRAM_BOT_TOKEN)}/${method}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(10_000),
    });
    const payload = await response.json().catch(() => null) as { ok?: boolean; result?: T; description?: string } | null;
    if (!response.ok || !payload?.ok) throw new Error(`Telegram ${method} failed with HTTP ${response.status}`);
    return payload.result as T;
}

async function sendMessage(env: Env, chatId: string, text: string): Promise<void> {
    await telegramRequest(env, "sendMessage", { chat_id: chatId, text, parse_mode: "MarkdownV2" });
}

async function sendPlainMessage(env: Env, chatId: string, text: string): Promise<void> {
    await telegramRequest(env, "sendMessage", { chat_id: chatId, text });
}

async function sendMessageBestEffort(env: Env, chatId: string, text: string): Promise<void> {
    try {
        await sendPlainMessage(env, chatId, text);
    } catch {
        // A response message must not cause Telegram to retry an already handled update.
    }
}

async function claimUpdate(env: Env, updateId: number): Promise<boolean> {
    const now = nowSeconds();
    const inserted = await env.DB.prepare(`INSERT OR IGNORE INTO telegram_update_events
        (update_id, status, claimed_at, processed_at) VALUES (?, 'processing', ?, NULL)`)
        .bind(updateId, now).run();
    if ((inserted.meta?.changes || 0) === 1) return true;

    const existing = await env.DB.prepare("SELECT status, claimed_at FROM telegram_update_events WHERE update_id = ? LIMIT 1")
        .bind(updateId).first<{ status: string; claimed_at: number }>();
    if (!existing || existing.status === "completed") return false;
    if (existing.claimed_at >= now - 60) return false;

    const reclaimed = await env.DB.prepare(`UPDATE telegram_update_events
        SET status = 'processing', claimed_at = ?, processed_at = NULL
        WHERE update_id = ? AND status = 'processing' AND claimed_at < ?`)
        .bind(now, updateId, now - 60).run();
    return (reclaimed.meta?.changes || 0) === 1;
}

async function completeUpdate(env: Env, updateId: number): Promise<void> {
    await env.DB.prepare(`UPDATE telegram_update_events
        SET status = 'completed', processed_at = ? WHERE update_id = ? AND status = 'processing'`)
        .bind(nowSeconds(), updateId).run();
    await env.DB.prepare("DELETE FROM telegram_update_events WHERE processed_at < ?")
        .bind(nowSeconds() - 7 * 24 * 60 * 60).run();
}

async function releaseUpdate(env: Env, updateId: number): Promise<void> {
    await env.DB.prepare("DELETE FROM telegram_update_events WHERE update_id = ? AND status = 'processing'")
        .bind(updateId).run();
}

async function consumeLink(env: Env, row: LinkRow): Promise<void> {
    await env.DB.prepare("UPDATE telegram_link_registrations SET used_at = ? WHERE token_hash = ? AND used_at IS NULL")
        .bind(nowSeconds(), row.token_hash).run();
}

async function persistCompletion(env: Env, instanceKey: string, row: LinkRow, chatId: string, message: TelegramMessage): Promise<void> {
    const username = message.from?.username || null;
    const displayName = [message.from?.first_name, message.from?.last_name].filter(Boolean).join(" ") || null;
    await env.DB.prepare(`INSERT OR IGNORE INTO telegram_link_completions
        (completion_id, instance_key, token_hash, chat_id, username, display_name, completed_at, expires_at, acknowledged_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL)`)
        .bind(crypto.randomUUID(), instanceKey, row.token_hash, chatId, username, displayName, nowSeconds(), row.expires_at).run();
}

function startLinkToken(message: TelegramMessage): { chatId: string; token: string } | null {
    if (message.chat?.type && message.chat.type !== "private") return null;
    const chatId = String(message.chat?.id ?? "").trim();
    const text = typeof message.text === "string" ? message.text : "";
    const match = text.match(/^\/start(?:@[^\s]+)?\s+([A-Za-z0-9_-]{32,256})$/);
    if (!match || !CHAT_ID_PATTERN.test(chatId)) return null;
    return { chatId, token: match[1] };
}

async function forwardStartMessage(env: Env, message: TelegramMessage): Promise<void> {
    const start = startLinkToken(message);
    if (!start) return;
    const { chatId, token } = start;
    const tokenHash = await hashToken(token);
    const row = await env.DB.prepare(`SELECT token_hash, instance_key, callback_url, expires_at, used_at
        FROM telegram_link_registrations WHERE token_hash = ? LIMIT 1`).bind(tokenHash).first<LinkRow>();
    const now = nowSeconds();

    if (!row || row.used_at !== null || row.expires_at <= now) {
        await sendMessageBestEffort(env, chatId, "Link Telegram tidak valid atau sudah kedaluwarsa. Buat link baru dari YTVid.");
        return;
    }

    const config = await instanceConfig(env, row.instance_key);
    if (!config) throw new Error("Telegram instance configuration is invalid");

    if (config.deliveryMode === "pull") {
        // Persist the verified Start result before consuming the link so a
        // transient failure can be retried by Telegram. The INSERT is keyed on
        // the hashed link identity, so a replayed update can never create a
        // second completion record for the same one-time link.
        await persistCompletion(env, row.instance_key, row, chatId, message);
        await consumeLink(env, row);
        await sendMessageBestEffort(env, chatId, "✅ Telegram berhasil terhubung ke akun YTVid ini.");
        return;
    }

    const callbackUrl = validCallbackUrl(row.callback_url);
    if (!callbackUrl || config.callbackUrl !== row.callback_url) throw new Error("Telegram instance callback configuration is invalid");

    let response: Response;
    try {
        response = await fetch(callbackUrl.toString(), {
            method: "POST",
            headers: {
                "content-type": "application/json",
                "x-telegram-gateway-secret": config.secret,
            },
            body: JSON.stringify({
                token,
                instanceKey: row.instance_key,
                chatId,
                username: message.from?.username || null,
                displayName: [message.from?.first_name, message.from?.last_name].filter(Boolean).join(" ") || null,
            }),
            signal: AbortSignal.timeout(10_000),
        });
    } catch {
        throw new Error("Telegram callback request failed");
    }

    if (!response.ok) {
        if (response.status >= 500) throw new Error(`Telegram callback returned HTTP ${response.status}`);
        const payload = await response.json().catch(() => null) as { code?: string; error?: string } | null;
        if (response.status === 409 || payload?.code === "TELEGRAM_CHAT_ALREADY_LINKED") {
            // The link is valid, but this Telegram chat belongs to another
            // YTVid account. Do not consume the one-time registration here:
            // consuming it would hide the ownership conflict and prevent the
            // user from recovering after the other account disconnects it.
            await sendMessageBestEffort(env, chatId, "⚠️ Chat Telegram ini sudah terhubung ke akun YTVid lain. Putuskan koneksi Telegram dari akun tersebut terlebih dahulu, lalu buat link baru dari akun yang ingin dipakai.");
            return;
        }
        await consumeLink(env, row);
        await sendMessageBestEffort(env, chatId, "Link Telegram tidak valid atau sudah kedaluwarsa. Buat link baru dari YTVid.");
        return;
    }

    await consumeLink(env, row);
    await sendMessageBestEffort(env, chatId, "✅ Telegram berhasil terhubung ke akun YTVid ini.");
}

async function webhook(request: Request, env: Env): Promise<Response> {
    const suppliedSecret = request.headers.get("x-telegram-bot-api-secret-token") || "";
    if (!env.TELEGRAM_WEBHOOK_SECRET || !await constantTimeEqual(suppliedSecret, env.TELEGRAM_WEBHOOK_SECRET)) {
        return json({ error: "Unauthorized" }, 401);
    }

    let update: TelegramUpdate;
    try {
        update = await request.json() as TelegramUpdate;
    } catch {
        return json({ error: "Invalid JSON" }, 400);
    }

    const updateId = Number(update.update_id);
    if (!Number.isSafeInteger(updateId) || updateId < 0) return json({ ok: true });
    if (!await claimUpdate(env, updateId)) return json({ ok: true, duplicate: true });

    try {
        await forwardStartMessage(env, update.message || {});
        await completeUpdate(env, updateId);
        return json({ ok: true });
    } catch {
        // A 5xx tells Telegram to retry without consuming the one-time link.
        await releaseUpdate(env, updateId);
        return json({ error: "Temporary gateway failure" }, 500);
    }
}

async function registerLink(request: Request, env: Env): Promise<Response> {
    let body: Record<string, unknown>;
    try {
        body = await request.json() as Record<string, unknown>;
    } catch {
        return json({ error: "Invalid JSON" }, 400);
    }

    const instanceKey = String(body.instanceKey || "").trim();
    const config = await authenticateInstance(request, env, instanceKey);
    if (!config) return json({ error: "Unauthorized" }, 401);

    const token = String(body.token || "").trim();
    const callbackUrl = String(body.callbackUrl || "").trim();
    const expiresAt = Date.parse(String(body.expiresAt || ""));
    const maxExpiry = Date.now() + MAX_LINK_TTL_SECONDS * 1000;
    const validExpiry = Number.isFinite(expiresAt) && expiresAt > Date.now() && expiresAt <= maxExpiry;
    const validToken = TOKEN_PATTERN.test(token) && validExpiry;

    if (config.deliveryMode === "pull") {
        // Pull instances have no inbound callback; accept an empty callback URL
        // and ignore any registered one.
        if (!validToken) return json({ error: "Invalid or expired link registration" }, 400);
        await storeLink(env, instanceKey, token, "", expiresAt);
        return json({ ok: true });
    }

    const parsedCallback = validCallbackUrl(callbackUrl);
    if (!validToken || !parsedCallback || config.callbackUrl !== callbackUrl) {
        return json({ error: "Invalid or expired link registration" }, 400);
    }
    await storeLink(env, instanceKey, token, callbackUrl, expiresAt);
    return json({ ok: true });
}

async function storeLink(env: Env, instanceKey: string, token: string, callbackUrl: string, expiresAt: number): Promise<void> {
    const tokenHash = await hashToken(token);
    await env.DB.prepare(`INSERT INTO telegram_link_registrations
        (token_hash, instance_key, callback_url, expires_at, created_at, used_at)
        VALUES (?, ?, ?, ?, ?, NULL)
        ON CONFLICT(token_hash) DO UPDATE SET instance_key = excluded.instance_key,
        callback_url = excluded.callback_url, expires_at = excluded.expires_at,
        created_at = excluded.created_at, used_at = NULL`)
        .bind(tokenHash, instanceKey, callbackUrl, Math.floor(expiresAt / 1000), nowSeconds()).run();
}

async function provisionInstance(request: Request, env: Env): Promise<Response> {
    if (!await authenticateProvisioning(request, env)) return json({ error: "Unauthorized" }, 401);
    let body: Record<string, unknown>;
    try {
        body = await request.json() as Record<string, unknown>;
    } catch {
        return json({ error: "Invalid JSON" }, 400);
    }
    const instanceKey = String(body.instanceKey || "").trim();
    const callbackUrl = String(body.callbackUrl || "").trim();
    const secret = String(body.secret || "").trim();
    const deliveryMode = parseDeliveryMode(body.deliveryMode === undefined ? "callback" : body.deliveryMode);
    if (!deliveryMode || !INSTANCE_PATTERN.test(instanceKey) || !/^.{32,256}$/.test(secret)) {
        return json({ error: "Invalid instance registration" }, 400);
    }
    if (deliveryMode === "callback" && !validCallbackUrl(callbackUrl)) {
        return json({ error: "Invalid instance registration" }, 400);
    }
    if (deliveryMode === "pull" && callbackUrl && !validCallbackUrl(callbackUrl)) {
        return json({ error: "Invalid instance registration" }, 400);
    }
    const storedCallbackUrl = deliveryMode === "callback" ? callbackUrl : (callbackUrl ? callbackUrl : "");
    const now = nowSeconds();
    try {
        await env.DB.prepare(`INSERT INTO telegram_gateway_instances
            (instance_key, callback_url, secret_hash, secret_ciphertext, created_at, updated_at, revoked_at, delivery_mode)
            VALUES (?, ?, ?, ?, ?, ?, NULL, ?)
            ON CONFLICT(instance_key) DO UPDATE SET callback_url = excluded.callback_url,
            secret_hash = excluded.secret_hash, secret_ciphertext = excluded.secret_ciphertext,
            updated_at = excluded.updated_at, delivery_mode = excluded.delivery_mode, revoked_at = NULL`)
            .bind(instanceKey, storedCallbackUrl, await hashToken(secret), await encryptInstanceSecret(env, secret), now, now, deliveryMode).run();
        return json({ ok: true, instanceKey, deliveryMode, callbackUrl: storedCallbackUrl || null });
    } catch {
        return json({ error: "Gateway instance provisioning is not configured" }, 503);
    }
}

async function revokeInstance(request: Request, env: Env): Promise<Response> {
    if (!await authenticateProvisioning(request, env)) return json({ error: "Unauthorized" }, 401);
    let body: Record<string, unknown>;
    try {
        body = await request.json() as Record<string, unknown>;
    } catch {
        return json({ error: "Invalid JSON" }, 400);
    }
    const instanceKey = String(body.instanceKey || "").trim();
    if (!INSTANCE_PATTERN.test(instanceKey)) return json({ error: "Invalid instance key" }, 400);
    await env.DB.prepare("UPDATE telegram_gateway_instances SET revoked_at = ?, updated_at = ? WHERE instance_key = ?")
        .bind(nowSeconds(), nowSeconds(), instanceKey).run();
    await env.DB.prepare("DELETE FROM telegram_link_registrations WHERE instance_key = ? AND used_at IS NULL")
        .bind(instanceKey).run();
    await env.DB.prepare("DELETE FROM telegram_link_completions WHERE instance_key = ? AND acknowledged_at IS NULL")
        .bind(instanceKey).run();
    return json({ ok: true, instanceKey });
}

async function pullCompletions(request: Request, env: Env): Promise<Response> {
    let body: Record<string, unknown>;
    try {
        body = await request.json() as Record<string, unknown>;
    } catch {
        return json({ error: "Invalid JSON" }, 400);
    }
    const instanceKey = String(body.instanceKey || "").trim();
    if (!await authenticateInstance(request, env, instanceKey)) return json({ error: "Unauthorized" }, 401);

    const requestedLimit = Number(body.limit ?? DEFAULT_PULL_LIMIT);
    const limit = Number.isFinite(requestedLimit)
        ? Math.min(Math.max(Math.floor(requestedLimit), 1), MAX_PULL_LIMIT)
        : DEFAULT_PULL_LIMIT;

    const statement = env.DB.prepare(`SELECT completion_id, token_hash, chat_id, username, display_name, completed_at, expires_at
        FROM telegram_link_completions
        WHERE instance_key = ? AND acknowledged_at IS NULL AND expires_at > ?
        ORDER BY completed_at ASC LIMIT ?`).bind(instanceKey, nowSeconds(), limit);
    const result = statement.all
        ? await statement.all<CompletionRow>()
        : { results: [] as CompletionRow[] };
    const rows = result.results || [];
    return json({
        ok: true,
        completions: rows.map((row) => ({
            completionId: row.completion_id,
            linkHash: row.token_hash,
            chatId: row.chat_id || undefined,
            username: row.username || undefined,
            displayName: row.display_name || undefined,
            completedAt: new Date(row.completed_at * 1000).toISOString(),
            expiresAt: new Date(row.expires_at * 1000).toISOString(),
        })),
    });
}

async function acknowledgeCompletion(request: Request, env: Env): Promise<Response> {
    let body: Record<string, unknown>;
    try {
        body = await request.json() as Record<string, unknown>;
    } catch {
        return json({ error: "Invalid JSON" }, 400);
    }
    const instanceKey = String(body.instanceKey || "").trim();
    if (!await authenticateInstance(request, env, instanceKey)) return json({ error: "Unauthorized" }, 401);

    const completionId = String(body.completionId || "").trim();
    if (!completionId) return json({ error: "Invalid completion" }, 400);

    const updated = await env.DB.prepare(`UPDATE telegram_link_completions
        SET acknowledged_at = ?
        WHERE completion_id = ? AND instance_key = ? AND acknowledged_at IS NULL`)
        .bind(nowSeconds(), completionId, instanceKey).run();
    if ((updated.meta?.changes || 0) === 1) return json({ ok: true });

    const owned = await env.DB.prepare(`SELECT completion_id FROM telegram_link_completions
        WHERE completion_id = ? AND instance_key = ? LIMIT 1`)
        .bind(completionId, instanceKey).first<{ completion_id: string }>();
    // Repeat acknowledgements are safe; unknown or foreign completions are
    // indistinguishable from each other.
    if (owned) return json({ ok: true });
    return json({ error: "Completion not found" }, 404);
}

async function sendNotification(request: Request, env: Env): Promise<Response> {
    let body: Record<string, unknown>;
    try {
        body = await request.json() as Record<string, unknown>;
    } catch {
        return json({ error: "Invalid JSON" }, 400);
    }

    const instanceKey = String(body.instanceKey || "").trim();
    if (!await authenticateInstance(request, env, instanceKey)) return json({ error: "Unauthorized" }, 401);
    const chatId = String(body.chatId || "").trim();
    const text = String(body.text || "");
    if (!CHAT_ID_PATTERN.test(chatId) || !text || text.length > MAX_TELEGRAM_TEXT_LENGTH) return json({ error: "Invalid chatId or text" }, 400);

    try {
        await sendMessage(env, chatId, text);
        return json({ ok: true });
    } catch {
        return json({ error: "Telegram delivery failed" }, 502);
    }
}

export default {
    async fetch(request: Request, env: Env): Promise<Response> {
        const url = new URL(request.url);
        if (request.method === "GET" && url.pathname === "/health") {
            return json({
                ok: true,
                service: "telegram-gateway-cloudflare",
                botConfigured: hasConfiguredBotToken(env),
                supportsPullLinks: true,
            });
        }
        if (request.method === "POST" && url.pathname === "/webhook") return webhook(request, env);
        if (request.method === "POST" && url.pathname === "/links") return registerLink(request, env);
        if (request.method === "POST" && url.pathname === "/instances/provision") return provisionInstance(request, env);
        if (request.method === "POST" && url.pathname === "/instances/verify") return verifyInstances(request, env);
        if (request.method === "POST" && url.pathname === "/instances/revoke") return revokeInstance(request, env);
        if (request.method === "POST" && url.pathname === "/link-completions/pull") return pullCompletions(request, env);
        if (request.method === "POST" && url.pathname === "/link-completions/ack") return acknowledgeCompletion(request, env);
        if (request.method === "POST" && url.pathname === "/send") return sendNotification(request, env);
        return json({ error: "Not found" }, 404);
    },
};

export { constantTimeEqual, hashToken, validCallbackUrl };
