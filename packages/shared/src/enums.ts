/** Erasable shared enums for the focused Muse runtime. */

export const SOURCE_MODE = { SINGLE_VIDEO: "single_video" } as const;
export type SourceMode = (typeof SOURCE_MODE)[keyof typeof SOURCE_MODE];

export const CHANNEL_STATUS = {
    CONNECTED: "CONNECTED",
    NEEDS_REAUTH: "NEEDS_REAUTH",
    DISCONNECTED: "DISCONNECTED",
} as const;
export type ChannelStatus = (typeof CHANNEL_STATUS)[keyof typeof CHANNEL_STATUS];

export const OCCURRENCE_STATUS = {
    PENDING: "pending",
    CLAIMED: "claimed",
    DOWNLOADING: "downloading",
    UPLOADING: "uploading",
    FINALIZING: "finalizing",
    COMPLETED: "completed",
    FAILED: "failed",
    CANCELLED: "cancelled",
    OUTCOME_UNKNOWN: "outcome_unknown",
} as const;
export type OccurrenceStatus = (typeof OCCURRENCE_STATUS)[keyof typeof OCCURRENCE_STATUS];

export const TERMINAL_OCCURRENCE_STATUS: ReadonlySet<string> = new Set([
    OCCURRENCE_STATUS.COMPLETED,
    OCCURRENCE_STATUS.FAILED,
    OCCURRENCE_STATUS.CANCELLED,
]);

export const PRIVACY_STATUS = {
    PUBLIC: "public",
    UNLISTED: "unlisted",
    PRIVATE: "private",
} as const;
export type PrivacyStatus = (typeof PRIVACY_STATUS)[keyof typeof PRIVACY_STATUS];

export const OUTBOX_STATUS = {
    PENDING: "pending",
    DELIVERED: "delivered",
    FAILED: "failed",
} as const;
export type OutboxStatus = (typeof OUTBOX_STATUS)[keyof typeof OUTBOX_STATUS];

export const YOUTUBE_TITLE_MAX_LENGTH = 100;
export const YOUTUBE_DESCRIPTION_MAX_LENGTH = 5000;
