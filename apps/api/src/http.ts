import type { FastifyReply } from "fastify";

export function sendError(
    reply: FastifyReply,
    status: number,
    code: string,
    message: string,
    details?: unknown,
) {
    return reply.code(status).send(details === undefined ? { code, message } : { code, message, details });
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
    return typeof value === "string" && UUID.test(value);
}

/** Read a non-empty trimmed string from an untrusted request body. */
export function readText(value: unknown): string {
    return typeof value === "string" ? value.trim() : "";
}

export function bodyOf(value: unknown): Record<string, unknown> {
    return typeof value === "object" && value !== null && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}
