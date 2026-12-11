import type { FastifyInstance } from "fastify";
import type { ApiContext } from "../context.ts";
import { bodyOf, isUuid, readText, sendError } from "../http.ts";

const CHANNEL_COLUMNS = `id, youtube_channel_id AS "youtubeChannelId", title, status`;

interface ChannelView {
    id: string;
    youtubeChannelId: string;
    title: string;
    status: string;
}

export function registerChannelRoutes(app: FastifyInstance, context: ApiContext): void {
    const { db } = context;

    app.get("/channels", async (request, reply) => {
        const rows = await db.query<ChannelView>(
            `SELECT ${CHANNEL_COLUMNS} FROM channels WHERE owner_id = $1 ORDER BY created_at ASC, id ASC`,
            [request.museOwnerId],
        );
        return reply.send({ channels: rows });
    });

    app.post("/channels", async (request, reply) => {
        const body = bodyOf(request.body);
        const youtubeChannelId = readText(body.youtubeChannelId);
        const title = readText(body.title);
        const credentialId = readText(body.credentialId);
        if (!youtubeChannelId) return sendError(reply, 422, "VALIDATION_ERROR", "youtubeChannelId is required.");
        if (!title) return sendError(reply, 422, "VALIDATION_ERROR", "title is required.");
        if (!isUuid(credentialId)) return sendError(reply, 404, "CREDENTIAL_NOT_FOUND", "Credential not found.");

        const credentials = await db.query<{ id: string; provider: string }>(
            `SELECT id, provider FROM credential_configs WHERE id = $1 AND owner_id = $2`,
            [credentialId, request.museOwnerId],
        );
        if (credentials.length === 0) {
            return sendError(reply, 404, "CREDENTIAL_NOT_FOUND", "Credential not found.");
        }
        if (credentials[0].provider !== "google_youtube") {
            return sendError(reply, 422, "CREDENTIAL_PROVIDER_MISMATCH", "Channels require a google_youtube credential.");
        }

        const connections = await db.query<{ id: string }>(
            `INSERT INTO google_connections (owner_id, credential_id, provider, provider_account_id, display_name)
             VALUES ($1, $2, 'google_youtube', $3, $4)
             ON CONFLICT (owner_id, provider, provider_account_id) DO UPDATE
             SET credential_id = EXCLUDED.credential_id,
                 display_name = EXCLUDED.display_name,
                 status = 'connected',
                 updated_at = now()
             RETURNING id`,
            [request.museOwnerId, credentialId, youtubeChannelId, title],
        );

        const rows = await db.query<ChannelView>(
            `INSERT INTO channels (owner_id, connection_id, youtube_channel_id, title, status)
             VALUES ($1, $2, $3, $4, 'CONNECTED')
             ON CONFLICT (owner_id, youtube_channel_id) DO UPDATE
             SET connection_id = EXCLUDED.connection_id,
                 title = EXCLUDED.title,
                 status = 'CONNECTED',
                 updated_at = now()
             RETURNING ${CHANNEL_COLUMNS}`,
            [request.museOwnerId, connections[0].id, youtubeChannelId, title],
        );
        return reply.send(rows[0]);
    });

    app.post<{ Params: { id: string } }>("/channels/:id/disconnect", async (request, reply) => {
        const { id } = request.params;
        if (!isUuid(id)) return sendError(reply, 404, "CHANNEL_NOT_FOUND", "Channel not found.");
        const rows = await db.query<ChannelView>(
            `UPDATE channels SET status = 'DISCONNECTED', updated_at = now()
             WHERE id = $1 AND owner_id = $2
             RETURNING ${CHANNEL_COLUMNS}`,
            [id, request.museOwnerId],
        );
        if (rows.length === 0) return sendError(reply, 404, "CHANNEL_NOT_FOUND", "Channel not found.");
        return reply.send(rows[0]);
    });
}
