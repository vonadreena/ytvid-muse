const MAX_FIELD_LENGTH = 200;

/** Strip anything that could leak a secret, token, or chat identifier. */
function sanitize(value: unknown, maxLength = MAX_FIELD_LENGTH): string {
    return String(value ?? "")
        .replace(/https?:\/\/[^\s)]+/gi, (url) => (/^(https?:\/\/)?[^ ]*drive\.google\.com/i.test(url) ? "[link]" : url))
        .replace(/\bhttps:\/\/www\.googleapis\.com\/[^\s)]*/gi, "[REDACTED_UPLOAD_SESSION]")
        .replace(/\b(authorization)\s*:\s*(?:bearer\s+)?[^\s,;]+/gi, "$1: [REDACTED]")
        .replace(/\b(bearer)\s+[^\s,;]+/gi, "$1 [REDACTED]")
        .replace(/\b(token|secret|password|cookie|chat_id|chatId)\b\s*(?:[:=]\s*|\s+)[^\s,;]+/gi, "$1=[REDACTED]")
        .replace(/[\r\n]+/g, " ")
        .trim()
        .slice(0, maxLength);
}

function deepLink(baseUrl: string, scheduleId: string): string {
    return `${baseUrl.replace(/\/$/, "")}/schedules/${encodeURIComponent(scheduleId)}`;
}

export interface UploadSuccessPayload {
    scheduleId: string;
    scheduleName: string;
    title: string;
    videoId: string;
    videoUrl: string;
}

export interface ScheduleFailurePayload {
    scheduleId: string;
    scheduleName: string;
    errorCode: string;
    errorMessage: string;
}

export interface FormatOptions {
    /** Base URL of the Muse UI, used for the schedule deep link. */
    baseUrl: string;
}

/** Render the redacted, owner-scoped text for one outbox event. */
export function formatNotification(
    kind: "upload_success" | "schedule_failure" | "test",
    payload: Record<string, unknown>,
    options: FormatOptions,
): string {
    if (kind === "upload_success") {
        const title = sanitize(payload.title ?? payload.scheduleName ?? "Video");
        const url = sanitize(payload.videoUrl ?? "", 500);
        const link = deepLink(options.baseUrl, sanitize(payload.scheduleId ?? "", 100));
        return [
            "✅ Upload berhasil",
            `Judul: ${title}`,
            url ? `Tonton: ${url}` : "",
            `Jadwal: ${link}`,
        ].filter(Boolean).join("\n");
    }
    if (kind === "schedule_failure") {
        const name = sanitize(payload.scheduleName ?? "Schedule");
        const code = sanitize(payload.errorCode ?? "UNKNOWN");
        const message = sanitize(payload.errorMessage ?? "No actionable detail was recorded.");
        const link = deepLink(options.baseUrl, sanitize(payload.scheduleId ?? "", 100));
        return [
            "⚠️ Jadwal gagal",
            `Jadwal: ${name}`,
            `Alasan (${code}): ${message}`,
            `Buka: ${link}`,
        ].join("\n");
    }
    return [`Muse test notification`, `Jadwal: ${deepLink(options.baseUrl, "test")}`].join("\n");
}

export { sanitize as sanitizeNotificationText };
