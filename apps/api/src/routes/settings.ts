import type { FastifyInstance } from "fastify";
import type { ApiContext } from "../context.ts";
import { bodyOf, isUuid, readText, sendError } from "../http.ts";

const PROVIDERS: Record<string, true> = { google_youtube: true, google_drive: true, telegram: true };
const SETTINGS_FIELDS: Record<string, true> = { provider: true, label: true, ownerId: true };

interface CredentialView {
    id: string;
    provider: string;
    label: string;
    status: string;
}

/** Credential rows are projected so secret material can never leak through the API. */
const CREDENTIAL_COLUMNS = `id, provider, label, status`;

function pickCredential(row: unknown): CredentialView {
    const value = row as CredentialView;
    return { id: value.id, provider: value.provider, label: value.label, status: value.status };
}

function rejectUnlistedFields(body: Record<string, unknown>) {
    for (const key of Object.keys(body)) {
        if (SETTINGS_FIELDS[key] !== true) {
            return `Field "${key}" is not accepted here. Secrets stay inside the local Muse runtime.`;
        }
    }
    return null;
}

export function registerSettingsRoutes(app: FastifyInstance, context: ApiContext): void {
    const { db } = context;

    app.get("/settings/credentials", async (request, reply) => {
        const rows = await db.query(
            `SELECT ${CREDENTIAL_COLUMNS} FROM credential_configs WHERE owner_id = $1 ORDER BY created_at ASC, id ASC`,
            [request.museOwnerId],
        );
        return reply.send({ credentials: rows.map(pickCredential) });
    });

    app.post("/settings/credentials", async (request, reply) => {
        const body = bodyOf(request.body);
        const rejected = rejectUnlistedFields(body);
        if (rejected) return sendError(reply, 400, "SECRET_NOT_ACCEPTED", rejected);
        const provider = readText(body.provider);
        const label = readText(body.label);
        if (PROVIDERS[provider] !== true) {
            return sendError(reply, 422, "INVALID_PROVIDER", "provider must be google_youtube, google_drive, or telegram.");
        }
        if (!label) return sendError(reply, 422, "VALIDATION_ERROR", "label is required.");
        const rows = await db.query(
            `INSERT INTO credential_configs (owner_id, provider, label)
             VALUES ($1, $2, $3)
             ON CONFLICT (owner_id, provider, label) DO UPDATE SET updated_at = now()
             RETURNING ${CREDENTIAL_COLUMNS}`,
            [request.museOwnerId, provider, label],
        );
        return reply.send(pickCredential(rows[0]));
    });

    app.patch<{ Params: { id: string } }>("/settings/credentials/:id", async (request, reply) => {
        const { id } = request.params;
        if (!isUuid(id)) return sendError(reply, 404, "CREDENTIAL_NOT_FOUND", "Credential not found.");
        const body = bodyOf(request.body);
        const rejected = rejectUnlistedFields(body);
        if (rejected) return sendError(reply, 400, "SECRET_NOT_ACCEPTED", rejected);
        const label = readText(body.label);
        if (!label) return sendError(reply, 422, "VALIDATION_ERROR", "label is required.");
        const existing = await db.query<{ id: string; provider: string }>(
            `SELECT id, provider FROM credential_configs WHERE id = $1 AND owner_id = $2`,
            [id, request.museOwnerId],
        );
        if (existing.length === 0) return sendError(reply, 404, "CREDENTIAL_NOT_FOUND", "Credential not found.");
        const duplicate = await db.query(
            `SELECT id FROM credential_configs
             WHERE owner_id = $1 AND provider = $2 AND label = $3 AND id <> $4`,
            [request.museOwnerId, existing[0].provider, label, id],
        );
        if (duplicate.length > 0) return sendError(reply, 409, "DUPLICATE_LABEL", "Another credential already uses that label.");
        const rows = await db.query(
            `UPDATE credential_configs SET label = $1, updated_at = now()
             WHERE id = $2 AND owner_id = $3
             RETURNING ${CREDENTIAL_COLUMNS}`,
            [label, id, request.museOwnerId],
        );
        if (rows.length === 0) return sendError(reply, 404, "CREDENTIAL_NOT_FOUND", "Credential not found.");
        return reply.send(pickCredential(rows[0]));
    });
}
