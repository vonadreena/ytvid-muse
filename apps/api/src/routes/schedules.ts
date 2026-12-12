import type { FastifyInstance } from "fastify";
import {
    isValidDriveFolderUrl,
    recurringConfigSchema,
    singleVideoSourceConfigSchema,
    validateScheduleInput,
    validateYouTubeMetadata,
    type SingleVideoSourceConfig,
} from "@ytvid-muse/shared";
import type { RecurringConfig } from "@ytvid-muse/shared";
import type { ApiContext } from "../context.ts";
import { bodyOf, isUuid, readText, sendError } from "../http.ts";

const VISIBILITIES: Record<string, true> = { public: true, unlisted: true, private: true };

const SCHEDULE_COLUMNS = `id,
    channel_id AS "channelId",
    drive_account_id AS "driveAccountId",
    name,
    folder_url AS "folderUrl",
    source_mode AS "sourceMode",
    source_config AS "sourceConfig",
    title,
    description,
    tags,
    visibility,
    timezone,
    due_at AS "dueAt",
    recurrence,
    status,
    next_run_at AS "nextRunAt",
    yt_category_id AS "ytCategoryId",
    yt_made_for_kids AS "ytMadeForKids",
    yt_ai_generated AS "ytAiGenerated",
    yt_playlist_name AS "ytPlaylistName",
    publish_mode AS "publishMode",
    recurring_config AS "recurringConfig",
    upload_strategy AS "uploadStrategy",
    completed_run_count AS "completedRunCount",
    created_at AS "createdAt",
    updated_at AS "updatedAt"`;

type LegacyRecurrence = { kind: "none" } | { kind: "daily"; time: string } | { kind: "weekly"; weekday: number; time: string };

interface ScheduleRow {
    id: string;
    channelId: string;
    driveAccountId: string;
    name: string;
    folderUrl: string;
    sourceMode: string;
    sourceConfig: unknown;
    title: string;
    description: string;
    tags: unknown;
    visibility: string;
    timezone: string;
    dueAt: Date | string;
    recurrence: unknown;
    status: string;
    nextRunAt: Date | string | null;
    ytCategoryId: string | null;
    ytMadeForKids: boolean | null;
    ytAiGenerated: boolean | null;
    ytPlaylistName: string | null;
    publishMode: string | null;
    recurringConfig: unknown;
    uploadStrategy: string | null;
    completedRunCount: number | null;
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
    visibility: "public" | "unlisted" | "private";
    timezone: string;
    dueAt: string;
    sourceConfig: SingleVideoSourceConfig | null;
    legacyRecurrence: LegacyRecurrence;
    ytCategoryId: string;
    ytMadeForKids: boolean;
    ytAiGenerated: boolean;
    ytPlaylistName: string | null;
    publishMode: "one_time" | "recurring";
    recurringConfig: RecurringConfig | null;
    uploadStrategy: "immediate" | "before_publish";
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
        sourceConfig: asJson<SingleVideoSourceConfig | null>(row.sourceConfig, null),
        title: row.title,
        description: row.description,
        tags: asJson<string[]>(row.tags, []),
        visibility: row.visibility,
        timezone: row.timezone,
        dueAt: row.dueAt,
        recurrence: asJson<LegacyRecurrence>(row.recurrence, { kind: "none" }),
        status: row.status,
        nextRunAt: row.nextRunAt,
        ytCategoryId: row.ytCategoryId,
        ytMadeForKids: row.ytMadeForKids,
        ytAiGenerated: row.ytAiGenerated,
        ytPlaylistName: row.ytPlaylistName,
        publishMode: row.publishMode,
        recurringConfig: asJson<RecurringConfig | null>(row.recurringConfig, null),
        uploadStrategy: row.uploadStrategy,
        completedRunCount: row.completedRunCount ?? 0,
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

function normalizeRecurrence(value: unknown): LegacyRecurrence | null {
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

function legacyRecurrenceOf(config: RecurringConfig | null): LegacyRecurrence {
    if (!config || config.frequency === "custom") return { kind: "none" };
    if (config.frequency === "daily") return { kind: "daily", time: config.timeSlot };
    const weekday = Array.isArray(config.weekdays) && config.weekdays.length > 0 ? config.weekdays[0] : 0;
    return { kind: "weekly", weekday, time: config.timeSlot };
}

function validateParityOptions(body: Record<string, unknown>): { ok: true } | { ok: false; message: string } {
    if (body.ytCategoryId !== undefined && (typeof body.ytCategoryId !== "string" || !/^\d{1,3}$/.test(body.ytCategoryId))) {
        return { ok: false, message: "ytCategoryId must be a YouTube category id." };
    }
    if (body.ytPlaylistName !== undefined && body.ytPlaylistName !== null
        && (typeof body.ytPlaylistName !== "string" || body.ytPlaylistName.length > 150)) {
        return { ok: false, message: "ytPlaylistName must be at most 150 characters." };
    }
    if (body.publishMode !== undefined && body.publishMode !== "one_time" && body.publishMode !== "recurring") {
        return { ok: false, message: "publishMode must be one_time or recurring." };
    }
    if (body.uploadStrategy !== undefined && body.uploadStrategy !== "immediate" && body.uploadStrategy !== "before_publish") {
        return { ok: false, message: "uploadStrategy must be immediate or before_publish." };
    }
    if (body.sourceConfig !== undefined && body.sourceConfig !== null) {
        const parsed = singleVideoSourceConfigSchema.safeParse(body.sourceConfig);
        if (!parsed.success) return { ok: false, message: "sourceConfig must describe one single_video Drive folder." };
    }
    if (body.recurringConfig !== undefined && body.recurringConfig !== null) {
        const parsed = recurringConfigSchema.safeParse(body.recurringConfig);
        if (!parsed.success) return { ok: false, message: "recurringConfig is invalid." };
    }
    return { ok: true };
}

function validateScheduleValues(body: Record<string, unknown>, ownerId: string): ScheduleValidation {
    const parity = validateParityOptions(body);
    if (!parity.ok) return { ok: false, status: 422, code: "VALIDATION_ERROR", message: parity.message };
    const sourceConfig = body.sourceConfig === undefined || body.sourceConfig === null
        ? null
        : (singleVideoSourceConfigSchema.parse(body.sourceConfig) as SingleVideoSourceConfig);
    const sourceMode = body.sourceMode ?? sourceConfig?.videoSourceMode;
    if (sourceMode !== "single_video") {
        return {
            ok: false,
            status: 422,
            code: "UNSUPPORTED_SOURCE_MODE",
            message: "Muse schedules exactly one source mode: single_video. multi_file and full_drive are not supported.",
        };
    }
    const visibilityRaw = body.visibility ?? body.ytVisibility;
    if (visibilityRaw === undefined) {
        return {
            ok: false,
            status: 422,
            code: "VALIDATION_ERROR",
            message: "visibility is required and must be explicit (public, unlisted, or private).",
        };
    }
    if (typeof visibilityRaw !== "string" || VISIBILITIES[visibilityRaw] !== true) {
        return { ok: false, status: 422, code: "VALIDATION_ERROR", message: "visibility must be public, unlisted, or private." };
    }
    const visibility = visibilityRaw as ScheduleValues["visibility"];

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

    const folderUrl = readText(sourceConfig?.fullDrive.folderUrl) || readText(body.folderUrl);
    if (!folderUrl || !isValidDriveFolderUrl(folderUrl)) {
        return {
            ok: false,
            status: 422,
            code: "INVALID_FOLDER_URL",
            message: "folderUrl must be a canonical https://drive.google.com/drive/folders/<id> URL.",
        };
    }

    const tagsRaw = body.ytTags ?? body.tags;
    const tags = normalizeTags(tagsRaw);
    if (tags === null) {
        return { ok: false, status: 422, code: "VALIDATION_ERROR", message: "tags must be an array of strings." };
    }

    let publishMode: ScheduleValues["publishMode"] = body.publishMode === "recurring" ? "recurring" : "one_time";
    let recurringConfig: RecurringConfig | null = null;
    if (body.publishMode === "recurring" || (body.recurringConfig !== undefined && body.recurringConfig !== null)) {
        const parsed = recurringConfigSchema.safeParse(body.recurringConfig ?? {
            frequency: "daily",
            timeSlot: "08:00",
            endMode: "never",
        });
        if (!parsed.success) {
            return { ok: false, status: 422, code: "VALIDATION_ERROR", message: "recurringConfig is invalid." };
        }
        recurringConfig = parsed.data;
        publishMode = "recurring";
    }

    let legacyRecurrence: LegacyRecurrence;
    if (recurringConfig) {
        legacyRecurrence = legacyRecurrenceOf(recurringConfig);
    } else {
        legacyRecurrence = normalizeRecurrence(body.recurrence) ?? { kind: "none" };
    }

    const dueAtRaw = body.publishAt ?? body.dueAt;
    const dueAtMs = typeof dueAtRaw === "string" ? Date.parse(dueAtRaw) : Number.NaN;
    if (!Number.isFinite(dueAtMs)) {
        return { ok: false, status: 422, code: "VALIDATION_ERROR", message: "publishAt/dueAt must be an ISO-8601 timestamp." };
    }

    const values: ScheduleValues = {
        name: readText(body.name) || title.trim(),
        channelId: readText(body.channelId),
        driveAccountId: readText(sourceConfig?.fullDrive.driveAccountId) || readText(body.driveAccountId),
        folderUrl,
        title: title.trim(),
        description: description.trim(),
        tags,
        visibility,
        timezone: readText(body.timezone),
        dueAt: new Date(dueAtMs).toISOString(),
        sourceConfig,
        legacyRecurrence,
        ytCategoryId: typeof body.ytCategoryId === "string" && body.ytCategoryId ? body.ytCategoryId : "22",
        ytMadeForKids: body.ytMadeForKids === true,
        ytAiGenerated: body.ytAiGenerated === true,
        ytPlaylistName: typeof body.ytPlaylistName === "string" && body.ytPlaylistName.trim() ? body.ytPlaylistName.trim() : null,
        publishMode,
        recurringConfig,
        uploadStrategy: body.uploadStrategy === "before_publish" ? "before_publish" : "immediate",
    };
    if (!isUuid(values.channelId)) {
        return { ok: false, status: 422, code: "VALIDATION_ERROR", message: "channelId is required." };
    }
    if (!isUuid(values.driveAccountId)) {
        return { ok: false, status: 422, code: "VALIDATION_ERROR", message: "driveAccountId is required." };
    }
    const input = {
        ownerId,
        channelId: values.channelId,
        driveAccountId: values.driveAccountId,
        folderUrl: values.folderUrl,
        sourceMode: "single_video",
        title: values.title,
        description: values.description,
        tags: values.tags,
        visibility: values.visibility,
        timezone: values.timezone,
        dueAt: values.dueAt,
        recurrence: values.legacyRecurrence,
    };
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

    app.get<{ Querystring: { search?: string; status?: string; limit?: string; offset?: string } }>("/schedules", async (request, reply) => {
        const ownerId = request.museOwnerId;
        const search = readText(request.query.search);
        const status = readText(request.query.status);
        const limit = Math.min(Math.max(Number(request.query.limit) || 100, 1), 200);
        const offset = Math.max(Number(request.query.offset) || 0, 0);
        const clauses = ["owner_id = $1"];
        const params: unknown[] = [ownerId];
        if (search) {
            params.push(`%${search.replace(/[%_]/g, "\$&")}%`);
            clauses.push(`(name ILIKE $${params.length} OR title ILIKE $${params.length} OR description ILIKE $${params.length})`);
        }
        if (status && ["active", "paused", "completed", "failed"].includes(status)) {
            params.push(status);
            clauses.push(`status = $${params.length}`);
        }
        const count = await db.query<{ total: number }>(`SELECT count(*)::int AS total FROM schedules WHERE ${clauses.join(" AND ")}`, params);
        params.push(limit, offset);
        const rows = await db.query<ScheduleRow>(
            `SELECT ${SCHEDULE_COLUMNS} FROM schedules WHERE ${clauses.join(" AND ")}
             ORDER BY created_at DESC, id ASC LIMIT $${params.length - 1} OFFSET $${params.length}`,
            params,
        );
        return reply.send({ schedules: rows.map(toScheduleView), total: count[0]?.total ?? 0, limit, offset });
    });

    app.get<{ Params: { id: string } }>("/schedules/:id", async (request, reply) => {
        const { id } = request.params;
        if (!isUuid(id)) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
        const rows = await db.query<ScheduleRow>(
            `SELECT ${SCHEDULE_COLUMNS} FROM schedules WHERE id = $1 AND owner_id = $2`,
            [id, request.museOwnerId],
        );
        if (rows.length === 0) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
        const occurrences = await db.query(
            `SELECT id, due_at AS "dueAt", status, attempt, video_id AS "videoId",
                    error_code AS "errorCode", error_message AS "errorMessage", updated_at AS "updatedAt"
             FROM occurrences WHERE schedule_id = $1 AND owner_id = $2 ORDER BY due_at DESC LIMIT 20`,
            [id, request.museOwnerId],
        );
        return reply.send({ ...toScheduleView(rows[0]), occurrences });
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
                (owner_id, channel_id, drive_account_id, name, folder_url, source_mode, source_config,
                 title, description, tags, visibility, timezone, due_at, recurrence, status, next_run_at,
                 yt_category_id, yt_made_for_kids, yt_ai_generated, yt_playlist_name, publish_mode,
                 recurring_config, upload_strategy)
             VALUES ($1, $2, $3, $4, $5, 'single_video', $6::jsonb, $7, $8, $9::jsonb, $10, $11, $12, $13::jsonb,
                     'active', $12, $14, $15, $16, $17, $18, $19::jsonb, $20)
             RETURNING ${SCHEDULE_COLUMNS}`,
            [
                ownerId,
                values.channelId,
                values.driveAccountId,
                values.name,
                values.folderUrl,
                values.sourceConfig ? JSON.stringify(values.sourceConfig) : null,
                values.title,
                values.description,
                JSON.stringify(values.tags),
                values.visibility,
                values.timezone,
                values.dueAt,
                JSON.stringify(values.legacyRecurrence),
                values.ytCategoryId,
                values.ytMadeForKids,
                values.ytAiGenerated,
                values.ytPlaylistName,
                values.publishMode,
                values.recurringConfig ? JSON.stringify(values.recurringConfig) : null,
                values.uploadStrategy,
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
            sourceConfig: current.sourceConfig,
            title: current.title,
            description: current.description,
            tags: current.tags,
            ytTags: current.tags,
            visibility: current.visibility,
            ytVisibility: current.visibility,
            timezone: current.timezone,
            dueAt: iso(current.dueAt),
            publishAt: iso(current.dueAt),
            recurrence: current.recurrence,
            ytCategoryId: current.ytCategoryId,
            ytMadeForKids: current.ytMadeForKids,
            ytAiGenerated: current.ytAiGenerated,
            ytPlaylistName: current.ytPlaylistName,
            publishMode: current.publishMode,
            recurringConfig: current.recurringConfig,
            uploadStrategy: current.uploadStrategy,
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
        // Metadata-only edits never reset a consumed due time.
        const dueUnchanged = values.dueAt === iso(current.dueAt)
            && JSON.stringify(values.legacyRecurrence) === JSON.stringify(current.recurrence);
        const nextRunAt = current.status === "active" ? (dueUnchanged ? current.nextRunAt : values.dueAt) : null;
        const rows = await db.query<ScheduleRow>(
            `UPDATE schedules SET
                channel_id = $1, drive_account_id = $2, name = $3, folder_url = $4, source_config = $5::jsonb,
                title = $6, description = $7, tags = $8::jsonb, visibility = $9, timezone = $10,
                due_at = $11, recurrence = $12::jsonb, next_run_at = $13, yt_category_id = $14,
                yt_made_for_kids = $15, yt_ai_generated = $16, yt_playlist_name = $17, publish_mode = $18,
                recurring_config = $19::jsonb, upload_strategy = $20, updated_at = now()
             WHERE id = $21 AND owner_id = $22
             RETURNING ${SCHEDULE_COLUMNS}`,
            [
                values.channelId,
                values.driveAccountId,
                values.name,
                values.folderUrl,
                values.sourceConfig ? JSON.stringify(values.sourceConfig) : null,
                values.title,
                values.description,
                JSON.stringify(values.tags),
                values.visibility,
                values.timezone,
                values.dueAt,
                JSON.stringify(values.legacyRecurrence),
                nextRunAt,
                values.ytCategoryId,
                values.ytMadeForKids,
                values.ytAiGenerated,
                values.ytPlaylistName,
                values.publishMode,
                values.recurringConfig ? JSON.stringify(values.recurringConfig) : null,
                values.uploadStrategy,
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

    app.post<{ Params: { id: string } }>("/schedules/:id/upload-now", async (request, reply) => {
        const ownerId = request.museOwnerId;
        const { id } = request.params;
        if (!isUuid(id)) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
        const schedule = await db.query<ScheduleRow>(
            `SELECT ${SCHEDULE_COLUMNS} FROM schedules WHERE id = $1 AND owner_id = $2`,
            [id, ownerId],
        );
        if (schedule.length === 0) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
        const pending = await db.query<{ id: string }>(
            `SELECT id FROM occurrences WHERE schedule_id = $1 AND owner_id = $2 AND status = 'pending' LIMIT 1`,
            [id, ownerId],
        );
        if (pending.length > 0) {
            return reply.send({ queued: true, occurrenceId: pending[0].id, created: false });
        }
        const rows = await db.query<{ id: string }>(
            `INSERT INTO occurrences (schedule_id, owner_id, due_at, status)
             VALUES ($1, $2, $3, 'pending')
             RETURNING id`,
            [id, ownerId, new Date(context.now()).toISOString()],
        );
        return reply.send({ queued: true, occurrenceId: rows[0].id, created: true });
    });

    app.post<{ Params: { id: string } }>("/schedules/:id/retry", async (request, reply) => {
        const ownerId = request.museOwnerId;
        const { id } = request.params;
        if (!isUuid(id)) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
        const failed = await db.query<{ id: string }>(
            `SELECT id FROM occurrences WHERE schedule_id = $1 AND owner_id = $2 AND status = 'failed'
             ORDER BY due_at DESC LIMIT 1`,
            [id, ownerId],
        );
        if (failed.length === 0) return sendError(reply, 409, "NO_FAILED_OCCURRENCE", "There is no failed occurrence to retry.");
        await db.query(
            `UPDATE occurrences SET status = 'pending', claimed_by = NULL, claimed_at = NULL, lease_until = NULL,
                error_code = NULL, error_message = NULL, updated_at = now()
             WHERE id = $1 AND owner_id = $2`,
            [failed[0].id, ownerId],
        );
        return reply.send({ queued: true, occurrenceId: failed[0].id });
    });

    app.delete<{ Params: { id: string } }>("/schedules/:id", async (request, reply) => {
        const ownerId = request.museOwnerId;
        const { id } = request.params;
        if (!isUuid(id)) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
        const active = await db.query(
            `SELECT id FROM occurrences WHERE schedule_id = $1 AND owner_id = $2
             AND status IN ('claimed', 'downloading', 'uploading', 'finalizing') LIMIT 1`,
            [id, ownerId],
        );
        if (active.length > 0) return sendError(reply, 409, "SCHEDULE_BUSY", "An upload is running; stop it after it finishes before deleting.");
        const rows = await db.query(
            `DELETE FROM schedules WHERE id = $1 AND owner_id = $2 RETURNING id`,
            [id, ownerId],
        );
        if (rows.length === 0) return sendError(reply, 404, "SCHEDULE_NOT_FOUND", "Schedule not found.");
        return reply.send({ deleted: true });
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
