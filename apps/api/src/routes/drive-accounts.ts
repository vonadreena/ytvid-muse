import type { FastifyInstance } from "fastify";
import type { ApiContext } from "../context.ts";
import { bodyOf, isUuid, readText, sendError } from "../http.ts";

const ACCOUNT_COLUMNS = `d.id, d.label, d.status, g.provider_account_id AS "providerAccountId"`;

interface DriveAccountView {
    id: string;
    label: string;
    status: string;
    providerAccountId: string;
}

export function registerDriveAccountRoutes(app: FastifyInstance, context: ApiContext): void {
    const { db } = context;

    app.get("/drive-accounts", async (request, reply) => {
        const rows = await db.query<DriveAccountView>(
            `SELECT ${ACCOUNT_COLUMNS}
             FROM drive_accounts d JOIN google_connections g ON g.id = d.connection_id
             WHERE d.owner_id = $1 ORDER BY d.created_at ASC, d.id ASC`,
            [request.museOwnerId],
        );
        return reply.send({ driveAccounts: rows });
    });

    app.post("/drive-accounts", async (request, reply) => {
        const body = bodyOf(request.body);
        const credentialId = readText(body.credentialId);
        const label = readText(body.label);
        const providerAccountId = readText(body.providerAccountId);
        if (!isUuid(credentialId)) return sendError(reply, 404, "CREDENTIAL_NOT_FOUND", "Credential not found.");
        if (!label) return sendError(reply, 422, "VALIDATION_ERROR", "label is required.");
        if (!providerAccountId) return sendError(reply, 422, "VALIDATION_ERROR", "providerAccountId is required.");

        const credentials = await db.query<{ id: string; provider: string }>(
            `SELECT id, provider FROM credential_configs WHERE id = $1 AND owner_id = $2`,
            [credentialId, request.museOwnerId],
        );
        if (credentials.length === 0) return sendError(reply, 404, "CREDENTIAL_NOT_FOUND", "Credential not found.");
        if (credentials[0].provider !== "google_drive") {
            return sendError(reply, 422, "CREDENTIAL_PROVIDER_MISMATCH", "Drive accounts require a google_drive credential.");
        }

        const connections = await db.query<{ id: string }>(
            `INSERT INTO google_connections (owner_id, credential_id, provider, provider_account_id, display_name)
             VALUES ($1, $2, 'google_drive', $3, $4)
             ON CONFLICT (owner_id, provider, provider_account_id) DO UPDATE
             SET credential_id = EXCLUDED.credential_id, display_name = EXCLUDED.display_name,
                 status = 'connected', updated_at = now()
             RETURNING id`,
            [request.museOwnerId, credentialId, providerAccountId, label],
        );

        const rows = await db.query<DriveAccountView>(
            `WITH upserted AS (
                 INSERT INTO drive_accounts (owner_id, connection_id, label, status)
                 VALUES ($1, $2, $3, 'connected')
                 ON CONFLICT (owner_id, connection_id) DO UPDATE SET label = EXCLUDED.label, updated_at = now()
                 RETURNING id, label, status, connection_id
             )
             SELECT u.id, u.label, u.status, g.provider_account_id AS "providerAccountId"
             FROM upserted u JOIN google_connections g ON g.id = u.connection_id`,
            [request.museOwnerId, connections[0].id, label],
        );
        return reply.send(rows[0]);
    });

    app.post<{ Params: { id: string } }>("/drive-accounts/:id/disconnect", async (request, reply) => {
        const { id } = request.params;
        if (!isUuid(id)) return sendError(reply, 404, "DRIVE_ACCOUNT_NOT_FOUND", "Drive account not found.");
        const rows = await db.query(
            `UPDATE drive_accounts SET status = 'revoked', updated_at = now()
             WHERE id = $1 AND owner_id = $2 RETURNING id`,
            [id, request.museOwnerId],
        );
        if (rows.length === 0) return sendError(reply, 404, "DRIVE_ACCOUNT_NOT_FOUND", "Drive account not found.");
        return reply.send({ ok: true });
    });
}
