import type { FastifyReply, FastifyRequest } from "fastify";
import {
    createNonceReplayCache,
    verifyContextToken,
    type NonceReplayCache,
} from "../../muse-space/bridge.ts";

export const MUSE_CONTEXT_HEADER = "x-muse-context";

declare module "fastify" {
    interface FastifyRequest {
        /** Verified owner id; set only by the Muse auth preHandler. */
        museOwnerId: string;
    }
}

export interface MuseAuthOptions {
    secret: string | Buffer;
    now?: () => number;
    maxAgeMs?: number;
    replayCache?: NonceReplayCache;
    /** Ensures the verified owner exists before owner-scoped writes. */
    ensureOwner?: (ownerId: string) => Promise<void>;
}

export type MusePreHandler = (request: FastifyRequest, reply: FastifyReply) => Promise<void>;

function headerValue(request: FastifyRequest): string | undefined {
    const direct = request.headers[MUSE_CONTEXT_HEADER];
    if (typeof direct === "string" && direct) return direct;
    const authorization = request.headers.authorization;
    if (typeof authorization === "string" && authorization.startsWith("Bearer ")) {
        return authorization.slice("Bearer ".length);
    }
    return undefined;
}

/**
 * Verify the Muse context token before any route runs. The body's own owner id
 * is only ever compared with the signed identity; it never establishes identity.
 */
export function createMuseAuth(options: MuseAuthOptions): MusePreHandler {
    const replayCache = options.replayCache ?? createNonceReplayCache();
    return async function museAuth(request, reply) {
        const verified = verifyContextToken(headerValue(request), {
            secret: options.secret,
            now: options.now,
            maxAgeMs: options.maxAgeMs,
            replayCache,
        });
        if (!verified.ok) {
            await reply.code(401).send({ code: verified.code, message: verified.message });
            return;
        }
        const body = request.body;
        if (typeof body === "object" && body !== null && !Array.isArray(body)
            && "ownerId" in body && body.ownerId !== undefined && body.ownerId !== verified.ownerId) {
            await reply.code(403).send({
                code: "OWNER_MISMATCH",
                message: "The request body names a different owner than the verified Muse context.",
            });
            return;
        }
        request.museOwnerId = verified.ownerId;
        await options.ensureOwner?.(verified.ownerId);
    };
}
