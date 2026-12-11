import { OCCURRENCE_STATUS, PRIVACY_STATUS, type OccurrenceStatus, type PrivacyStatus } from "./enums.ts";

export interface ScheduleInput {
    ownerId: string;
    channelId: string;
    driveAccountId: string;
    folderUrl: string;
    sourceMode: string;
    title: string;
    description: string;
    tags?: string[];
    visibility: PrivacyStatus;
    timezone: string;
    dueAt: string;
    recurrence?: { kind: "none" } | { kind: "daily"; time: string } | { kind: "weekly"; weekday: number; time: string };
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d$/;

function isValidTimezone(timezone: string): boolean {
    try {
        new Intl.DateTimeFormat("en-US", { timeZone: timezone });
        return true;
    } catch {
        return false;
    }
}

/** Structural validation only; title/description limits are enforced by date helpers and the API. */
export function validateScheduleInput(input: ScheduleInput): string[] {
    const errors: string[] = [];
    if (input.sourceMode !== "single_video") errors.push(`sourceMode must be single_video (got ${JSON.stringify(input.sourceMode)})`);
    for (const field of ["ownerId", "channelId", "driveAccountId"] as const) {
        if (!input[field]?.trim()) errors.push(`${field} is required`);
    }
    if (!Object.values(PRIVACY_STATUS).includes(input.visibility)) errors.push("visibility must be public, unlisted, or private");
    if (!isValidTimezone(input.timezone)) errors.push(`Unknown IANA timezone: ${input.timezone}`);
    const due = Date.parse(input.dueAt);
    if (!Number.isFinite(due)) errors.push("dueAt must be an ISO-8601 timestamp");
    if (input.recurrence?.kind === "daily" && !TIME.test(input.recurrence.time)) errors.push("recurrence.time must be HH:mm");
    if (input.recurrence?.kind === "weekly" && (!TIME.test(input.recurrence.time) || !Number.isInteger(input.recurrence.weekday) || input.recurrence.weekday < 0 || input.recurrence.weekday > 6)) {
        errors.push("recurrence.weekday must be 0-6 and recurrence.time HH:mm");
    }
    return errors;
}

/** Due times are computed from the persisted timezone, never the host zone. */
export function zonedWallClock(instant: Date, timezone: string): { year: number; month: number; day: number; hour: number; minute: number; weekday: number } {
    const parts = new Intl.DateTimeFormat("en-CA", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        hourCycle: "h23",
    }).formatToParts(instant);
    const pick = (type: string) => Number(parts.find((part) => part.type === type)?.value);
    const year = pick("year");
    const month = pick("month");
    const day = pick("day");
    // 0 = Sunday, matching the recurrence contract.
    const weekday = new Date(Date.UTC(year, month - 1, day)).getUTCDay();
    return { year, month, day, hour: pick("hour"), minute: pick("minute"), weekday };
}

/** Milliseconds a timezone is offset from UTC at the given instant. */
function zoneOffsetMs(instant: Date, timezone: string): number {
    const wall = zonedWallClock(instant, timezone);
    const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
    return asUtc - Math.floor(instant.getTime() / 60_000) * 60_000;
}

/** Convert a wall-clock time in `timezone` to its UTC instant. */
export function zonedTimeToUtc(parts: { year: number; month: number; day: number; hour: number; minute: number }, timezone: string): Date {
    const naive = Date.UTC(parts.year, parts.month - 1, parts.day, parts.hour, parts.minute);
    let candidate = naive - zoneOffsetMs(new Date(naive), timezone);
    candidate = naive - zoneOffsetMs(new Date(candidate), timezone);
    return new Date(candidate);
}

/** Next recurrence due strictly after `after`, in the schedule's timezone. */
export function nextRecurrenceDue(input: { dueAt: Date; timezone: string; recurrence: ScheduleInput["recurrence"]; after: Date }): Date | null {
    if (!input.recurrence || input.recurrence.kind === "none") return null;
    if (input.recurrence.kind !== "daily" && input.recurrence.kind !== "weekly") return null;
    if (typeof input.recurrence.time !== "string" || !/^([01]\d|2[0-3]):[0-5]\d$/.test(input.recurrence.time)) return null;
    const [hour, minute] = input.recurrence.time.split(":").map(Number);
    let cursor = new Date(Math.max(input.dueAt.getTime(), input.after.getTime()));
    for (let step = 0; step <= 8; step += 1) {
        const wall = zonedWallClock(new Date(cursor.getTime() + step * 86_400_000), input.timezone);
        const due = zonedTimeToUtc({ ...wall, hour, minute }, input.timezone);
        if (due.getTime() > input.after.getTime() && (input.recurrence.kind === "daily" || wall.weekday === input.recurrence.weekday)) {
            return due;
        }
    }
    return null;
}

export const NON_TERMINAL: readonly OccurrenceStatus[] = [
    OCCURRENCE_STATUS.PENDING,
    OCCURRENCE_STATUS.CLAIMED,
    OCCURRENCE_STATUS.DOWNLOADING,
    OCCURRENCE_STATUS.UPLOADING,
    OCCURRENCE_STATUS.FINALIZING,
];
