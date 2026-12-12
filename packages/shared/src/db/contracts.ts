/**
 * Contract types for the focused schema in `migrations/0001_init.sql`.
 * Plain TypeScript keeps the runtime dependency closure small; the SQL file is
 * the single source of truth for columns and constraints.
 */

export interface Owner { id: string; displayName: string | null; createdAt: Date }
export interface CredentialConfig {
    id: string;
    ownerId: string;
    provider: "google_youtube" | "google_drive" | "telegram";
    label: string;
    connectionRef: string | null;
    status: "incomplete" | "connected" | "needs_reauth" | "revoked";
    createdAt: Date;
    updatedAt: Date;
}
export interface GoogleConnection {
    id: string;
    ownerId: string;
    credentialId: string;
    provider: "google_youtube" | "google_drive";
    providerAccountId: string;
    displayName: string | null;
    status: "connected" | "needs_reauth" | "revoked";
    createdAt: Date;
    updatedAt: Date;
}
export interface DriveAccount {
    id: string;
    ownerId: string;
    connectionId: string;
    label: string;
    status: "connected" | "needs_reauth" | "revoked";
    createdAt: Date;
    updatedAt: Date;
}
export interface Channel {
    id: string;
    ownerId: string;
    connectionId: string;
    youtubeChannelId: string;
    title: string;
    status: "CONNECTED" | "NEEDS_REAUTH" | "DISCONNECTED";
    createdAt: Date;
    updatedAt: Date;
}
export interface ScheduleRow {
    id: string;
    ownerId: string;
    channelId: string;
    driveAccountId: string;
    name: string;
    folderUrl: string;
    sourceMode: "single_video";
    title: string;
    description: string;
    tags: string[];
    visibility: "public" | "unlisted" | "private";
    timezone: string;
    dueAt: Date;
    recurrence: { kind: "none" } | { kind: "daily"; time: string } | { kind: "weekly"; weekday: number; time: string };
    status: "active" | "paused" | "completed" | "failed";
    nextRunAt: Date | null;
    createdAt: Date;
    updatedAt: Date;
}
export interface Occurrence {
    id: string;
    scheduleId: string;
    ownerId: string;
    dueAt: Date;
    status: "pending" | "claimed" | "downloading" | "uploading" | "finalizing" | "completed" | "failed" | "cancelled" | "outcome_unknown";
    attempt: number;
    claimedBy: string | null;
    claimedAt: Date | null;
    leaseUntil: Date | null;
    videoId: string | null;
    errorCode: string | null;
    errorMessage: string | null;
    createdAt: Date;
    updatedAt: Date;
}
export interface Reservation { id: string; occurrenceId: string; fileId: string; fileName: string; reservedAt: Date; releasedAt: Date | null }
export interface UploadCheckpoint {
    occurrenceId: string;
    encryptedSessionUrl: string;
    fileSizeBytes: number;
    confirmedOffset: number;
    fileFingerprint: string;
    metadataFingerprint: string;
    updatedAt: Date;
}
export interface TelegramBinding {
    id: string;
    ownerId: string;
    instanceKey: string;
    chatId: string;
    username: string | null;
    displayName: string | null;
    notificationsEnabled: boolean;
    linkedAt: Date;
    updatedAt: Date;
}
export interface TelegramLinkRequest { id: string; ownerId: string; instanceKey: string; tokenHash: string; expiresAt: Date; usedAt: Date | null; createdAt: Date }
export interface NotificationOutboxRow {
    id: string;
    ownerId: string;
    occurrenceId: string | null;
    kind: "upload_success" | "schedule_failure" | "test";
    payload: Record<string, unknown>;
    status: "pending" | "delivered" | "failed";
    attempts: number;
    nextAttemptAt: Date;
    deliveredAt: Date | null;
    lastError: string | null;
    createdAt: Date;
}

/** Full compatibility projections; legacy route projections above remain valid. */
export interface CredentialConfiguration extends CredentialConfig {
    clientIdEncrypted: string | null;
    clientSecretEncrypted: string | null;
    isActive: boolean;
    isDefault: boolean;
    maxChannels: number;
}
export interface GrantVerification {
    grantVerifiedAt: Date | null;
    grantedScopes: string[];
    authorizingEmail: string | null;
}
export interface VerifiedGoogleConnection extends GoogleConnection, GrantVerification {
    connectionRef: string | null;
}
export interface CompatibleScheduleRow extends ScheduleRow {
    sourceConfig: import('../validators/schedule.ts').SingleVideoSourceConfig | null;
    ytCategoryId: string | null;
    ytMadeForKids: boolean | null;
    ytAiGenerated: boolean | null;
    ytPlaylistName: string | null;
    publishMode: 'one_time' | 'recurring' | null;
    recurringConfig: import('../utils/recurring.ts').RecurringConfig | null;
    uploadStrategy: 'immediate' | 'before_publish' | null;
    completedRunCount: number;
}
export interface TelegramNotificationPreferences {
    ownerId: string;
    enabled: boolean;
    threshold: number;
    categories: Array<'video' | 'thumbnail' | 'title' | 'description'>;
    scheduleFailedEnabled: boolean;
    uploadSucceededEnabled: boolean;
    updatedAt: Date;
}
