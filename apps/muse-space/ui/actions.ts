/**
 * Versioned, framework-free action layer for the Muse space UI.
 * Actions are bridge bodies: the local runtime injects the verified owner.
 */
import type { BridgeRequest, BridgeResponse } from "../bridge.ts";
import type { ConnectionStatus } from "./connection.ts";

export const MUSE_ACTION_CONTRACT_VERSION = "muse.actions.v1" as const;

export type MuseActionName =
    | "settings.list"
    | "settings.create"
    | "settings.connect"
    | "settings.connectionStatus"
    | "channels.list"
    | "channels.add"
    | "channels.disconnect"
    | "schedule.list"
    | "schedule.details"
    | "schedule.create"
    | "schedule.update"
    | "schedule.pause"
    | "schedule.start"
    | "schedule.cancel"
    | "schedule.preview"
    | "drive.list";

export interface MuseAction {
    version: typeof MUSE_ACTION_CONTRACT_VERSION;
    action: MuseActionName;
    input: Record<string, unknown>;
}

export type CredentialProvider = "google_youtube" | "google_drive" | "telegram";

export interface ScheduleDraft {
    channelId: string;
    driveAccountId: string;
    folderUrl: string;
    sourceMode: "single_video";
    title: string;
    description: string;
    tags?: string[];
    visibility: "public" | "unlisted" | "private";
    timezone: string;
    dueAt: string;
    recurrence?: { kind: "none" } | { kind: "daily"; time: string } | { kind: "weekly"; weekday: number; time: string };
    name?: string;
    sourceConfig?: {
        videoSourceMode: "single_video";
        fullDrive: { folderUrl: string; driveAccountId: string };
    };
    ytTags?: string[];
    ytVisibility?: "public" | "unlisted" | "private";
    ytCategoryId?: string;
    ytMadeForKids?: boolean;
    ytAiGenerated?: boolean;
    ytPlaylistName?: string;
    publishAt?: string;
    publishMode?: "one_time" | "recurring";
    recurringConfig?: {
        frequency: "daily" | "weekly" | "custom";
        intervalHours?: number;
        weekdays?: number[];
        timeSlot: string;
        endMode: "never" | "after_count" | "until_date";
        endValue?: number | string;
    };
    uploadStrategy?: "immediate" | "before_publish";
}

function action(name: MuseActionName, input: object = {}): MuseAction {
    return { version: MUSE_ACTION_CONTRACT_VERSION, action: name, input: input as Record<string, unknown> };
}

export function settingsList(): MuseAction {
    return action("settings.list");
}

export function settingsCreate(input: { provider: CredentialProvider; label: string }): MuseAction {
    return action("settings.create", input);
}

export function settingsConnect(input: { credentialId: string }): MuseAction {
    return action("settings.connect", input);
}

export function settingsConnectionStatus(input: { credentialId: string; sessionId: string }): MuseAction {
    return action("settings.connectionStatus", input);
}

export function driveList(): MuseAction {
    return action("drive.list");
}

export function scheduleList(): MuseAction {
    return action("schedule.list");
}

export function scheduleDetails(input: { id: string }): MuseAction {
    return action("schedule.details", input);
}

export function channelsList(): MuseAction {
    return action("channels.list");
}

export function channelsAdd(input: { youtubeChannelId: string; title: string; credentialId: string }): MuseAction {
    return action("channels.add", input);
}

export function channelsDisconnect(input: { channelId: string }): MuseAction {
    return action("channels.disconnect", input);
}

export function scheduleCreate(input: ScheduleDraft): MuseAction {
    return action("schedule.create", input);
}

export function scheduleUpdate(input: { id: string } & Partial<ScheduleDraft>): MuseAction {
    return action("schedule.update", input);
}

export function schedulePause(input: { id: string }): MuseAction {
    return action("schedule.pause", input);
}

export function scheduleStart(input: { id: string }): MuseAction {
    return action("schedule.start", input);
}

export function scheduleCancel(input: { id: string }): MuseAction {
    return action("schedule.cancel", input);
}

export function schedulePreview(input: ScheduleDraft): MuseAction {
    return action("schedule.preview", input);
}

export interface ActionError {
    code: string;
    message: string;
    /** User-facing next step; never a fabricated success. */
    actionable: string;
    details?: unknown;
}

export type ActionOutcome =
    | { ok: true; action: MuseAction; data: unknown }
    | { ok: false; action: MuseAction; status: number; error: ActionError };

export type BridgeHandle = (request: BridgeRequest) => Promise<BridgeResponse>;

export interface ActionClient {
    run(action: MuseAction): Promise<ActionOutcome>;
}

const ACTIONABLE: Record<string, (message: string) => string> = {
    BRIDGE_UNAUTHORIZED: () => "Muse could not verify this session. Reopen the Muse desktop app and try again.",
    OWNER_MISMATCH: () => "This action targets a different owner. Reload the Muse session and retry.",
    BRIDGE_INVALID_REQUEST: () => "The Muse runtime rejected the action shape. Reload Muse and retry.",
    BRIDGE_UNKNOWN_ACTION: (message) => `This Muse version does not support the action. ${message}`,
    UNSUPPORTED_SOURCE_MODE: () => "Muse supports single-video folders only. Choose a folder that contains one video.",
    INVALID_FOLDER_URL: () => "Use a Google Drive folder link that starts with https://drive.google.com/drive/folders/.",
    INVALID_METADATA: (message) => `Fix the source metadata: ${message}`,
    VALIDATION_ERROR: (message) => `Check the form: ${message}`,
    SECRET_NOT_ACCEPTED: () => "Secrets are never sent through Muse forms. Configure credentials in the Muse desktop app.",
    CREDENTIAL_NOT_FOUND: () => "That credential is not connected to this Muse owner. Add it in Settings.",
    CREDENTIAL_PROVIDER_MISMATCH: (message) => `Choose a matching credential: ${message}`,
    CHANNEL_NOT_FOUND: () => "That channel is not connected to this Muse owner. Reconnect it in Channels.",
    DRIVE_ACCOUNT_NOT_FOUND: () => "That Drive account is not connected to this Muse owner. Reconnect it in Settings.",
    SCHEDULE_NOT_FOUND: () => "That schedule no longer exists. Refresh the schedule list.",
    TELEGRAM_NOT_LINKED: () => "Link Telegram first, then change notification settings.",
    TELEGRAM_NOT_CONFIGURED: () => "Telegram is not configured for this Muse instance. Set TELEGRAM_BOT_USERNAME and restart.",
};

export function actionableMessage(code: string, message: string): string {
    if (Object.hasOwn(ACTIONABLE, code)) return ACTIONABLE[code](message);
    return message ? `${message} (${code})` : `Muse could not complete the action (${code}).`;
}

/**
 * The client only ever supplies the context token; it never supplies an owner.
 * A failed response stays a failure and carries the actionable next step.
 */
export function createActionClient(options: { handle: BridgeHandle; contextToken: string }): ActionClient {
    return {
        async run(requested) {
            const response = await options.handle({
                contextToken: options.contextToken,
                body: { action: requested.action, input: requested.input },
            });
            if (response.ok) return { ok: true, action: requested, data: response.data };
            return {
                ok: false,
                action: requested,
                status: response.status,
                error: {
                    code: response.error.code,
                    message: response.error.message,
                    actionable: actionableMessage(response.error.code, response.error.message),
                    details: response.error.details,
                },
            };
        },
    };
}

export interface CredentialView {
    id: string;
    provider: string;
    label: string;
    status: string;
}

export interface ChannelView {
    id: string;
    youtubeChannelId: string;
    title: string;
    status: string;
}

export interface ScheduleView {
    id: string;
    channelId?: string;
    title: string;
    description?: string;
    folderUrl?: string;
    status: string;
    visibility?: string;
    timezone?: string;
    dueAt?: string;
    nextRunAt?: string | null;
}

export interface FieldProblem {
    field: string;
    code: string;
    message: string;
}

export type LoadStatus = "idle" | "loading" | "ready" | "error";

export interface MenuState<T> {
    status: LoadStatus;
    error: string | null;
    data: T;
}

export interface ScheduleMenuState extends MenuState<{ schedules: ScheduleView[] }> {
    preview: { problems: FieldProblem[] } | null;
    previewStatus: LoadStatus;
}

export interface MuseUiState {
    /** Optional for existing hosts; only verified readiness enables mutations. */
    connection?: ConnectionStatus;
    settings: MenuState<{ credentials: CredentialView[] }>;
    channels: MenuState<{ channels: ChannelView[] }>;
    schedule: ScheduleMenuState;
}

export function createInitialState(): MuseUiState {
    return {
        settings: { status: "idle", error: null, data: { credentials: [] } },
        channels: { status: "idle", error: null, data: { channels: [] } },
        schedule: {
            status: "idle",
            error: null,
            data: { schedules: [] },
            preview: null,
            previewStatus: "idle",
        },
    };
}

function collection(value: unknown, key: string): unknown[] {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return [];
    const candidate = (value as Record<string, unknown>)[key];
    return Array.isArray(candidate) ? candidate : [];
}

function textField(value: unknown, key: string): string {
    if (typeof value !== "object" || value === null || Array.isArray(value)) return "";
    const candidate = (value as Record<string, unknown>)[key];
    return typeof candidate === "string" ? candidate : "";
}

function asCredential(value: unknown): CredentialView | null {
    const id = textField(value, "id");
    if (!id) return null;
    return {
        id,
        provider: textField(value, "provider"),
        label: textField(value, "label"),
        status: textField(value, "status"),
    };
}

function asChannel(value: unknown): ChannelView | null {
    const id = textField(value, "id");
    if (!id) return null;
    return {
        id,
        youtubeChannelId: textField(value, "youtubeChannelId"),
        title: textField(value, "title"),
        status: textField(value, "status"),
    };
}

function asSchedule(value: unknown): ScheduleView | null {
    const id = textField(value, "id");
    if (!id) return null;
    const view: ScheduleView = {
        id,
        title: textField(value, "title"),
        status: textField(value, "status"),
    };
    for (const key of ["channelId", "description", "folderUrl", "visibility", "timezone", "dueAt"] as const) {
        const field = textField(value, key);
        if (field) view[key] = field;
    }
    if (typeof value === "object" && value !== null && !Array.isArray(value) && "nextRunAt" in value) {
        view.nextRunAt = typeof value.nextRunAt === "string" ? value.nextRunAt : null;
    }
    return view;
}

function mapItems<T>(items: unknown[], convert: (item: unknown) => T | null): T[] {
    const result: T[] = [];
    for (const item of items) {
        const converted = convert(item);
        if (converted) result.push(converted);
    }
    return result;
}

export function extractFieldProblems(data: unknown): FieldProblem[] {
    return mapItems(collection(data, "problems"), (item) => {
        const field = textField(item, "field");
        if (!field) return null;
        return {
            field,
            code: textField(item, "code") || "SOURCE_PROBLEM",
            message: textField(item, "message") || "The source needs attention.",
        };
    });
}

function upsertById<T extends { id: string }>(items: T[], next: T): T[] {
    const index = items.findIndex((item) => item.id === next.id);
    if (index === -1) return [...items, next];
    return items.map((item, position) => (position === index ? next : item));
}

function errorState<T>(state: MenuState<T>, outcome: Extract<ActionOutcome, { ok: false }>): MenuState<T> {
    return { ...state, status: "error", error: outcome.error.actionable };
}

export function reduceSettings(
    state: MuseUiState["settings"],
    outcome: ActionOutcome,
): MuseUiState["settings"] {
    if (!outcome.ok) return errorState(state, outcome);
    if (outcome.action.action === "settings.list") {
        return {
            status: "ready",
            error: null,
            data: { credentials: mapItems(collection(outcome.data, "credentials"), asCredential) },
        };
    }
    if (outcome.action.action === "settings.create") {
        const created = asCredential(outcome.data);
        if (!created) return state;
        return {
            status: "ready",
            error: null,
            data: { credentials: upsertById(state.data.credentials, created) },
        };
    }
    return state;
}

export function reduceChannels(
    state: MuseUiState["channels"],
    outcome: ActionOutcome,
): MuseUiState["channels"] {
    if (!outcome.ok) return errorState(state, outcome);
    if (outcome.action.action === "channels.list") {
        return {
            status: "ready",
            error: null,
            data: { channels: mapItems(collection(outcome.data, "channels"), asChannel) },
        };
    }
    if (outcome.action.action === "channels.add") {
        const added = asChannel(outcome.data);
        if (!added) return state;
        return { status: "ready", error: null, data: { channels: upsertById(state.data.channels, added) } };
    }
    if (outcome.action.action === "channels.disconnect") {
        const updated = asChannel(outcome.data);
        if (!updated) return state;
        return { status: "ready", error: null, data: { channels: upsertById(state.data.channels, updated) } };
    }
    return state;
}

export function reduceSchedule(
    state: ScheduleMenuState,
    outcome: ActionOutcome,
): ScheduleMenuState {
    if (!outcome.ok) {
        const failed = errorState(state, outcome);
        return outcome.action.action === "schedule.preview"
            ? { ...failed, preview: null, previewStatus: "error" }
            : { ...failed, preview: state.preview, previewStatus: state.previewStatus };
    }
    if (outcome.action.action === "schedule.preview") {
        return {
            ...state,
            error: null,
            preview: { problems: extractFieldProblems(outcome.data) },
            previewStatus: "ready",
        };
    }
    if (outcome.action.action === "schedule.create" || outcome.action.action === "schedule.update") {
        const schedule = asSchedule(outcome.data);
        if (!schedule) return state;
        return {
            ...state,
            status: "ready",
            error: null,
            data: { schedules: upsertById(state.data.schedules, schedule) },
        };
    }
    if (outcome.action.action === "schedule.pause" || outcome.action.action === "schedule.start") {
        const schedule = asSchedule(outcome.data);
        if (!schedule) return state;
        return { ...state, status: "ready", error: null, data: { schedules: upsertById(state.data.schedules, schedule) } };
    }
    return state;
}

export function reduceAction(state: MuseUiState, outcome: ActionOutcome): MuseUiState {
    if (outcome.action.action.startsWith("settings.")) {
        return { ...state, settings: reduceSettings(state.settings, outcome) };
    }
    if (outcome.action.action.startsWith("channels.")) {
        return { ...state, channels: reduceChannels(state.channels, outcome) };
    }
    return { ...state, schedule: reduceSchedule(state.schedule, outcome) };
}

export function beginAction(state: MuseUiState, requested: MuseAction): MuseUiState {
    const loading = { status: "loading" as const, error: null };
    if (requested.action.startsWith("settings.")) return { ...state, settings: { ...state.settings, ...loading } };
    if (requested.action.startsWith("channels.")) return { ...state, channels: { ...state.channels, ...loading } };
    return {
        ...state,
        schedule: requested.action === "schedule.preview"
            ? { ...state.schedule, previewStatus: "loading", error: null }
            : { ...state.schedule, ...loading },
    };
}
