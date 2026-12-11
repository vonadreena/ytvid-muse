/**
 * Muse space bridge: verified owner context + action dispatch.
 *
 * A Space server action never talks to the database. It forwards a signed
 * context token plus an action body over a local transport; this module verifies
 * the token, rejects replay, and hands the verified owner id to the runtime
 * dispatcher. Any `ownerId` inside the body is compared, never trusted.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";

export const BRIDGE_CONTRACT_VERSION = "muse.bridge.v1" as const;
export const BRIDGE_MAX_TOKEN_AGE_MS = 5 * 60_000;
export const BRIDGE_CLOCK_SKEW_MS = 60_000;

export const BRIDGE_ERROR = {
    UNAUTHORIZED: "BRIDGE_UNAUTHORIZED",
    OWNER_MISMATCH: "OWNER_MISMATCH",
    INVALID_REQUEST: "BRIDGE_INVALID_REQUEST",
    UNKNOWN_ACTION: "BRIDGE_UNKNOWN_ACTION",
    ACTION_FAILED: "BRIDGE_ACTION_FAILED",
} as const;
export type BridgeErrorCode = (typeof BRIDGE_ERROR)[keyof typeof BRIDGE_ERROR];

export interface MuseContext {
    ownerId: string;
    /** Epoch milliseconds when the local runtime minted the context. */
    issuedAt: number;
    nonce: string;
}

export interface BridgeRequestBody {
    /** Optional echo of the caller's owner; verified against the token. */
    ownerId?: unknown;
    action: string;
    input?: unknown;
}

export interface BridgeRequest {
    contextToken?: string;
    body: unknown;
}

export interface BridgeFailure {
    ok: false;
    status: number;
    error: { code: string; message: string; details?: unknown };
}

export interface BridgeSuccess {
    ok: true;
    data: unknown;
}

export type BridgeResponse = BridgeSuccess | BridgeFailure;

export interface BridgeDispatchInput {
    ownerId: string;
    action: string;
    input: unknown;
}

export type BridgeDispatcher = (input: BridgeDispatchInput) => Promise<unknown>;

export interface NonceReplayCache {
    has(nonce: string, now: number): boolean;
    remember(nonce: string, expiresAt: number, now: number): void;
}

export interface VerifyContextTokenOptions {
    secret: string | Buffer;
    maxAgeMs?: number;
    clockSkewMs?: number;
    now?: () => number;
    replayCache?: NonceReplayCache;
}

export type VerifiedContextToken =
    | { ok: true; ownerId: string; issuedAt: number; nonce: string }
    | { ok: false; code: string; message: string };

/** In-memory replay cache. Expired nonces are forgotten because stale tokens are rejected first. */
export function createNonceReplayCache(options: { maxEntries?: number } = {}): NonceReplayCache {
    const maxEntries = options.maxEntries ?? 10_000;
    const seen = new Map<string, number>();
    const prune = (now: number) => {
        for (const [nonce, expiresAt] of seen) {
            if (expiresAt <= now) seen.delete(nonce);
        }
        while (seen.size > maxEntries) {
            const oldest = seen.keys().next().value;
            if (oldest === undefined) break;
            seen.delete(oldest);
        }
    };
    return {
        has(nonce: string, now: number): boolean {
            const expiresAt = seen.get(nonce);
            if (expiresAt === undefined) return false;
            if (expiresAt <= now) {
                seen.delete(nonce);
                return false;
            }
            return true;
        },
        remember(nonce: string, expiresAt: number, now: number): void {
            prune(now);
            seen.set(nonce, expiresAt);
        },
    };
}

function signatureFor(secret: string | Buffer, payloadPart: string): string {
    return createHmac("sha256", secret).update(payloadPart).digest("base64url");
}

function safeEqualText(left: string, right: string): boolean {
    const a = Buffer.from(left);
    const b = Buffer.from(right);
    return a.length === b.length && timingSafeEqual(a, b);
}

/** Mint a context token. The workspace secret signs every field that is later verified. */
export function signContextToken(input: {
    secret: string | Buffer;
    ownerId: string;
    issuedAt?: number;
    nonce?: string;
}): string {
    const payload: MuseContext = {
        ownerId: input.ownerId,
        issuedAt: input.issuedAt ?? Date.now(),
        nonce: input.nonce ?? randomBytes(16).toString("base64url"),
    };
    const payloadPart = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    return `${payloadPart}.${signatureFor(input.secret, payloadPart)}`;
}

/** Verify signature, expiry, and nonce replay. Never trusts the payload's own claims. */
export function verifyContextToken(token: string | undefined, options: VerifyContextTokenOptions): VerifiedContextToken {
    const maxAgeMs = options.maxAgeMs ?? BRIDGE_MAX_TOKEN_AGE_MS;
    const clockSkewMs = options.clockSkewMs ?? BRIDGE_CLOCK_SKEW_MS;
    const now = options.now?.() ?? Date.now();
    if (!token || typeof token !== "string") {
        return { ok: false, code: BRIDGE_ERROR.UNAUTHORIZED, message: "A Muse context token is required." };
    }
    const parts = token.split(".");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
        return { ok: false, code: BRIDGE_ERROR.UNAUTHORIZED, message: "Muse context token is malformed." };
    }
    const [payloadPart, signature] = parts;
    if (!safeEqualText(signature, signatureFor(options.secret, payloadPart))) {
        return { ok: false, code: BRIDGE_ERROR.UNAUTHORIZED, message: "Muse context token signature is not valid." };
    }
    let payload: unknown;
    try {
        payload = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8"));
    } catch {
        return { ok: false, code: BRIDGE_ERROR.UNAUTHORIZED, message: "Muse context token payload is not readable." };
    }
    if (typeof payload !== "object" || payload === null) {
        return { ok: false, code: BRIDGE_ERROR.UNAUTHORIZED, message: "Muse context token payload is not readable." };
    }
    const { ownerId, issuedAt, nonce } = payload as Partial<MuseContext>;
    if (typeof ownerId !== "string" || !ownerId.trim()
        || typeof issuedAt !== "number" || !Number.isFinite(issuedAt)
        || typeof nonce !== "string" || !nonce.trim()) {
        return { ok: false, code: BRIDGE_ERROR.UNAUTHORIZED, message: "Muse context token is incomplete." };
    }
    if (issuedAt - now > clockSkewMs) {
        return { ok: false, code: BRIDGE_ERROR.UNAUTHORIZED, message: "Muse context token is not valid yet." };
    }
    if (now - issuedAt > maxAgeMs) {
        return { ok: false, code: BRIDGE_ERROR.UNAUTHORIZED, message: "Muse context token has expired. Reopen Muse and try again." };
    }
    const cache = options.replayCache;
    if (cache?.has(nonce, now)) {
        return { ok: false, code: BRIDGE_ERROR.UNAUTHORIZED, message: "Muse context token was already used." };
    }
    cache?.remember(nonce, issuedAt + maxAgeMs, now);
    return { ok: true, ownerId, issuedAt, nonce };
}

/** Error a dispatcher may throw to carry a stable code and HTTP-like status. */
export class BridgeDispatchError extends Error {
    code: string;
    status: number;
    details?: unknown;

    constructor(code: string, message: string, options: { status?: number; details?: unknown } = {}) {
        super(message);
        this.name = "BridgeDispatchError";
        this.code = code;
        this.status = options.status ?? 400;
        this.details = options.details;
    }
}

function failure(status: number, code: string, message: string, details?: unknown): BridgeFailure {
    return { ok: false, status, error: details === undefined ? { code, message } : { code, message, details } };
}

const ACTION_NAME = /^[a-z][a-z0-9]*(?:[._][a-z0-9]+)*$/i;

export interface BridgeHandlerOptions {
    secret: string | Buffer;
    dispatch: BridgeDispatcher;
    now?: () => number;
    maxAgeMs?: number;
    clockSkewMs?: number;
    replayCache?: NonceReplayCache;
}

export type BridgeHandler = (request: BridgeRequest) => Promise<BridgeResponse>;

/**
 * Build the local runtime handler. The returned function is transport-agnostic;
 * a Unix-domain socket server frames `BridgeRequest` JSON into it.
 */
export function createBridgeHandler(options: BridgeHandlerOptions): BridgeHandler {
    const replayCache = options.replayCache ?? createNonceReplayCache();
    return async function handle(request: BridgeRequest): Promise<BridgeResponse> {
        const verified = verifyContextToken(request.contextToken, {
            secret: options.secret,
            now: options.now,
            maxAgeMs: options.maxAgeMs,
            clockSkewMs: options.clockSkewMs,
            replayCache,
        });
        if (!verified.ok) return failure(401, verified.code, verified.message);

        const body = request.body as Partial<BridgeRequestBody> | null | undefined;
        if (typeof body !== "object" || body === null || Array.isArray(body)
            || typeof body.action !== "string" || !ACTION_NAME.test(body.action)) {
            return failure(400, BRIDGE_ERROR.INVALID_REQUEST, "Bridge body must be an object with a dotted action name.");
        }
        if (body.ownerId !== undefined && body.ownerId !== verified.ownerId) {
            return failure(
                403,
                BRIDGE_ERROR.OWNER_MISMATCH,
                "The request body names a different owner than the verified Muse context.",
            );
        }
        try {
            const data = await options.dispatch({
                ownerId: verified.ownerId,
                action: body.action,
                input: body.input,
            });
            return { ok: true, data };
        } catch (error) {
            if (error instanceof BridgeDispatchError) {
                return failure(error.status, error.code, error.message, error.details);
            }
            const message = error instanceof Error ? error.message : "The Muse runtime failed to complete the action.";
            return failure(500, BRIDGE_ERROR.ACTION_FAILED, message);
        }
    };
}

/** The socket-like seam the Space server action depends on. */
export interface BridgeTransport {
    send(request: BridgeRequest): Promise<BridgeResponse>;
}

/** In-process transport used by tests and the prototype; a UDS client implements the same shape. */
export function createInProcessTransport(handle: BridgeHandler): BridgeTransport {
    return { send: (request) => handle(request) };
}
