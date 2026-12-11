import type { FastifyInstance } from "fastify";
import {
    isValidDriveFolderUrl,
    validateScheduleInput,
    validateYouTubeMetadata,
    type ScheduleInput,
} from "@ytvid-muse/shared";
import type { ApiContext } from "../context.ts";
import { bodyOf, isUuid, readText, sendError } from "../http.ts";

const VISIBILITIES: Record<string, true> = { public: true, unlisted: true, private: true };

const SCHEDULE_COLUMNS = `id,
    channel_id AS "channelId",
    drive_account_id AS "driveAccountId",
    name,
    folder_url AS "folderUrl",
    source_mode AS "sourceMode",
    title,
    description,
    tags,
    visibility,
    timezone,
    due_at AS "dueAt",
    recurrence,
    status,
    next_run_at AS "nextRunAt",
    created_at AS "createdAt",
    updated_at AS "updatedAt"`;

interface ScheduleRow {
    id: string;
    channelId: string;
    driveAccountId: string;
    name: string;
    folderUrl: string;
    sourceMode: string;
    title: string;
    description: string;
    tags: unknown;
    visibility: string;
    timezone: string;
    dueAt: Date | string;
    recurrence: unknown;
    status: string;
    nextRunAt: Date | string | null;
    createdAt: Date | string;
    updatedAt: Date | string;
}

interface ScheduleValues {
    name: string;
    channelId: string;
    driveAccountId: string;
    folderUrl: string;
    title: string;
    description: string;
    tags: string[];
    visibility: ScheduleInput["visibility"];
    timezone: string;
    dueAt: string;
    recurrence: NonNullable<ScheduleInput["recurrence"]>;
}

type ScheduleValidation =
    | { ok: true; values: ScheduleValues }
    | { ok: false; status: number; code: string; message: string; details?: unknown };

function asJson<T>(value: unknown, fallback: T): T {
    if (typeof value === "string") {
        try {
            return JSON.parse(value) as T;
        } catch {
            return fallback;
        }
    }
    return (value as T | null | undefined) ?? fallback;
}

function iso(value: Date | string): string {
    return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function toScheduleView(row: ScheduleRow) {
    return {
        id: row.id,
        channelId: row.channelId,
        driveAccountId: row.driveAccountId,
        name: row.name,
        folderUrl: row.folderUrl,
        sourceMode: row.sourceMode,
        title: row.title,
        description: row.description,
        tags: asJson<string[]>(row.tags, []),
        visibility: row.visibility,
        timezone: row.timezone,
        dueAt: row.dueAt,
        recurrence: asJson<ScheduleValues["recurrence"]>(row.recurrence, { kind: "none" }),
        status: row.status,
        nextRunAt: row.nextRunAt,
        createdAt: row.createdAt,
        updatedAt: row.updatedAt,
    };
}

function normalizeTags(value: unknown): string[] | null {
    if (value === undefined) return [];
    if (!Array.isArray(value)) return null;
    const seen = new Set<string>();
    const tags: string[] = [];
    for (const item of value) {
        if (typeof item !== "string") continue;
        const tag = item.trim();
        if (!tag) continue;
        const key = tag.toLocaleLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        tags.push(tag);
    }
    return tags;
}

function normalizeRecurrence(value: unknown): ScheduleValues["recurrence"] | null {
    if (value === undefined) return { kind: "none" };
    if (typeof value !== "object" || value === null || !("kind" in value)) return null;
    const time = "time" in value && typeof value.time === "string" ? value.time : "";
    if (value.kind === "none") return { kind: "none" };
    if (value.kind === "daily") return { kind: "daily", time };
    if (value.kind === "weekly") {
        const weekday = "weekday" in value && typeof value.weekday === "number" ? value.weekday : Number.NaN;
        return { kind: "weekly", weekday, time };
    }
    return null;
}

function validateScheduleValues(body: Record<string, unknown>, ownerId: string): ScheduleValidation {
    if (body.sourceMode !== "single_video") {
        return {
            ok: false,
            status: 422,
            code: "UNSUPPORTED_SOURCE_MODE",
            message: "Muse schedules exactly one source mode: single_video. multi_file and full_drive are not supported.",
        };
    }
    if (body.visibility === undefined) {
        return {
            ok: false,
            status: 422,
            code: "VALIDATION_ERROR",
            message: "visibility is required and must be explicit (public, unlisted, or private).",
        };
    }
    const visibilityRaw = body.visibility;
    if (typeof visibilityRaw !== "string" || VISIBILITIES[visibilityRaw] !== true) {
        return { ok: false, status: 422, code: "VALIDATION_ERROR", message: "visibility must be public, unlisted, or private." };
    }
    const visibility = visibilityRaw as ScheduleInput["visibility"];

    const title = typeof body.title === "string" ? body.title : "";
    const description = typeof body.description === "string" ? body.description : "";
    const problems = validateYouTubeMetadata({ title, description });
    if (problems.length > 0) {
        return {
            ok: false,
            status: 422,
            code: "INVALID_METADATA",
            message: problems.map((problem) => problem.message).join(" "),
            details: { problems },
        };
    }

    const folderUrl = readText(body.folderUrl);
    if (!folderUrl || !isValidDriveFolderUrl(folderUrl)) {
        return {
            ok: false,
            status: 422,
            code: "INVALID_FOLDER_URL",
            message: "folderUrl must be a canonical https://drive.google.com/drive/folders/<id> URL.",
        };
    }

    const tags = normalizeTags(body.tags);
    if (tags === null) {
        return { ok: false, status: 422, code: "VALIDATION_ERROR", message: "tags must be an array of strings." };
    }

    const recurrence = normalizeRecurrence(body.recurrence);
    if (recurrence === null) {
        return { ok: false, status: 422, code: "VALIDATION_ERROR", message: "recurrence.kind must be none, daily, or weekly." };
    }

    const dueAtRaw = body.dueAt;
    const dueAtMs = typeof dueAtRaw === "string" ? Date.parse(dueAtRaw) : Number.NaN;
    if (!Number.isFinite(dueAtMs)) {
        return { ok: false, status: 422, code: "VALIDATION_ERROR", message: "dueAt must be an ISO-8601 timestamp." };
    }

    const values: ScheduleValues = {
        name: readText(body.name) || title.trim(),
        channelId: readText(body.channelId),
        driveAccountId: readText(body.driveAccountId),
        folderUrl,
        title: title.trim(),
        description: description.trim(),
        tags,
        visibility,
        timezone: readText(body.timezone),
        dueAt: new Date(dueAtMs).toISOString(),
        recurrence,
    };
    const input: ScheduleInput = { ownerId, ...values, sourceMode: "single_video" };
    const errors = validateScheduleInput(input);
    if (errors.length > 0) {
        return { ok: false, status: 422, code: "VALIDATION_ERROR", message: errors.join(" "), details: { errors } };
    }
    return { ok: true, values };
}

async function ownedRefExists(
    context: ApiContext,
    ownerId: string,
    table: "channels" | "drive_accounts",
    id: string,
): Promise<boolean> {
    if (!isUuid(id)) return false;
    const rows = await context.db.query(`SELECT id FROM ${table} WHERE id = $1 AND owner_id = $2`, [id, ownerId]);
    return rows.length > 0;
}

export function registerScheduleRoutes(app: FastifyInstance, context: ApiContext): void {
    const { db } = context;

    app.get("/schedules", async (request, reply) => {
        const rows = await db.query<ScheduleRow>(
            `SELECT ${SCHEDULE_COLUMNS} FROM schedules WHERE owner_id = $1 ORDER BY created_at DESC, id ASC`,
            [request.museOwnerId],
        );
        return reply.send({ schedules: rows.map(toScheduleView) });
    });

    app.post("/schedules", async (request, reply) => {
        const ownerId = request.museOwnerId;
        const validation = validateScheduleValues(bodyOf(request.body), ownerId);
        if (!validation.ok) {
            return sendError(reply, validation.status, validation.code, validation.message, validation.details);
        }
        const values = validation.values;
        if (!(await ownedRefExists(context, ownerId, "channels", values.channelId))) {
            return sendError(reply, 404, "CHANNEL_NOT_FOUND", "Channel not found.");
        }
        if (!(await ownedRefExists(context, ownerId, "drive_accounts", values.driveAccountId))) {
            return sendError(reply, 404, "DRIVE_ACCOUNT_NOT_FOUND", "Drive account not found.");
        }
        const rows = await db.query<ScheduleRow>(
            `INSERT INTO schedules
                (owner_id, channel_id, drive_account_id, name, folder_url, source_mode, title, description, tags,
                 visibility, timezone, due_at, recurrence, status, next_run_at)
             VALUES ($1, $2, $3, $4, $5, 'single_video', $6, $7, $8::jsonb, $9, $10, $11, $12::jsonb, 'active', $11)
             RETURNING ${SCHEDULE_COLUMNS}`,
            [
                ownerId,
                values.channelId,
                values.driveAccountId,
                values.name,
                values.folderUrl,
                values.title,
                values.description,
                JSON.stringify(values.tags),
                values.visibility,
                values.timezone,
                values.dueAt,
                JSON.stringify(values.recurrence),
            ],
        );
        return reply.send(toScheduleView(rows[0]));
    });

    app.patch<{ Params: { id: string } }>("/schedules/:id", async (request, reply) => {
        const ownerId = request.museOwnerId;
        const { id } = request.params;
        if (!isUuid(id)) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
        const existing = await db.query<ScheduleRow>(
            `SELECT ${SCHEDULE_COLUMNS} FROM schedules WHERE id = $1 AND owner_id = $2`,
            [id, ownerId],
        );
        if (existing.length === 0) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");

        const current = toScheduleView(existing[0]);
        const body = bodyOf(request.body);
        const merged: Record<string, unknown> = {
            channelId: current.channelId,
            driveAccountId: current.driveAccountId,
            name: current.name,
            folderUrl: current.folderUrl,
            sourceMode: "single_video",
            title: current.title,
            description: current.description,
            tags: current.tags,
            visibility: current.visibility,
            timezone: current.timezone,
            dueAt: iso(current.dueAt),
            recurrence: current.recurrence,
        };
        for (const key of Object.keys(merged)) {
            if (body[key] !== undefined) merged[key] = body[key];
        }
        const validation = validateScheduleValues(merged, ownerId);
        if (!validation.ok) {
            return sendError(reply, validation.status, validation.code, validation.message, validation.details);
        }
        const values = validation.values;
        if (values.channelId !== current.channelId && !(await ownedRefExists(context, ownerId, "channels", values.channelId))) {
            return sendError(reply, 404, "CHANNEL_NOT_FOUND", "Channel not found.");
        }
        if (values.driveAccountId !== current.driveAccountId
            && !(await ownedRefExists(context, ownerId, "drive_accounts", values.driveAccountId))) {
            return sendError(reply, 404, "DRIVE_ACCOUNT_NOT_FOUND", "Drive account not found.");
        }
        const nextRunAt = current.status === "active" ? values.dueAt : null;
        const rows = await db.query<ScheduleRow>(
            `UPDATE schedules SET
                channel_id = $1, drive_account_id = $2, name = $3, folder_url = $4, title = $5, description = $6,
                tags = $7::jsonb, visibility = $8, timezone = $9, due_at = $10, recurrence = $11::jsonb,
                next_run_at = $12, updated_at = now()
             WHERE id = $13 AND owner_id = $14
             RETURNING ${SCHEDULE_COLUMNS}`,
            [
                values.channelId,
                values.driveAccountId,
                values.name,
                values.folderUrl,
                values.title,
                values.description,
                JSON.stringify(values.tags),
                values.visibility,
                values.timezone,
                values.dueAt,
                JSON.stringify(values.recurrence),
                nextRunAt,
                id,
                ownerId,
            ],
        );
        return reply.send(toScheduleView(rows[0]));
    });

    app.post<{ Params: { id: string } }>("/schedules/:id/pause", async (request, reply) => {
        const { id } = request.params;
        if (!isUuid(id)) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
        const rows = await db.query<ScheduleRow>(
            `UPDATE schedules SET status = 'paused', next_run_at = NULL, updated_at = now()
             WHERE id = $1 AND owner_id = $2
             RETURNING ${SCHEDULE_COLUMNS}`,
            [id, request.museOwnerId],
        );
        if (rows.length === 0) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
        return reply.send(toScheduleView(rows[0]));
    });

    app.post<{ Params: { id: string } }>("/schedules/:id/start", async (request, reply) => {
        const { id } = request.params;
        if (!isUuid(id)) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
        const rows = await db.query<ScheduleRow>(
            `UPDATE schedules SET status = 'active', next_run_at = due_at, updated_at = now()
             WHERE id = $1 AND owner_id = $2
             RETURNING ${SCHEDULE_COLUMNS}`,
            [id, request.museOwnerId],
        );
        if (rows.length === 0) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
        return reply.send(toScheduleView(rows[0]));
    });

    app.post<{ Params: { id: string } }>("/schedules/:id/cancel", async (request, reply) => {
        const ownerId = request.museOwnerId;
        const { id } = request.params;
        if (!isUuid(id)) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
        const rows = await db.query<ScheduleRow>(
            `UPDATE schedules SET status = 'completed', next_run_at = NULL, updated_at = now()
             WHERE id = $1 AND owner_id = $2
             RETURNING ${SCHEDULE_COLUMNS}`,
            [id, ownerId],
        );
        if (rows.length === 0) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
        await db.query(
            `UPDATE occurrences SET status = 'cancelled', updated_at = now()
             WHERE schedule_id = $1 AND owner_id = $2 AND status = 'pending'`,
            [id, ownerId],
        );
        return reply.send(toScheduleView(rows[0]));
    });
}
