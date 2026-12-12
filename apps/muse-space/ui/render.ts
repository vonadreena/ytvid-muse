/**
 * Semantic HTML for the three Muse menus. No rendering library, no inline
 * styles, no script, and no secret-bearing fields: credentials arrive already
 * labeled by the local runtime.
 */
import type {
    ChannelView,
    CredentialView,
    FieldProblem,
    MuseUiState,
    ScheduleView,
} from "./actions.ts";

const ESCAPES: Record<string, string> = {
    "&": "&amp;",
    "<": "&lt;",
    ">": "&gt;",
    '"': "&quot;",
    "'": "&#39;",
};

export function escapeHtml(value: unknown): string {
    return String(value ?? "").replace(/[&<>"']/g, (character) => ESCAPES[character]);
}

function idPart(value: string): string {
    return value.replace(/[^A-Za-z0-9_-]/g, "-");
}

function fieldError(problems: FieldProblem[], field: string): string {
    const problem = problems.find((candidate) => candidate.field === field);
    return problem ? `${problem.message} (${problem.code})` : "";
}

function credentialList(credentials: CredentialView[]): string {
    if (credentials.length === 0) return `<p class="empty">No credentials saved yet.</p>`;
    const items = credentials.map((credential) => `<li data-credential-id="${escapeHtml(credential.id)}">
                <span class="label">${escapeHtml(credential.label)}</span>
                <span class="provider">${escapeHtml(credential.provider)}</span>
                <span class="status">${escapeHtml(credential.status)}</span>
            </li>`).join("\n            ");
    return `<ul class="credential-list" aria-label="Saved credentials">\n            ${items}\n        </ul>`;
}

function youtubeCredentialOptions(credentials: CredentialView[]): string {
    return credentials
        .filter((credential) => credential.provider === "google_youtube")
        .map((credential) => `<option value="${escapeHtml(credential.id)}">${escapeHtml(credential.label)}</option>`)
        .join("");
}

function channelOptions(channels: ChannelView[]): string {
    return channels
        .map((channel) => `<option value="${escapeHtml(channel.id)}">${escapeHtml(channel.title)} (${escapeHtml(channel.status)})</option>`)
        .join("");
}

function channelList(channels: ChannelView[]): string {
    if (channels.length === 0) return `<p class="empty">No channels connected yet.</p>`;
    const items = channels.map((channel) => `<li data-channel-id="${escapeHtml(channel.id)}">
                <span class="title">${escapeHtml(channel.title)}</span>
                <span class="youtube-id">${escapeHtml(channel.youtubeChannelId)}</span>
                <span class="status">${escapeHtml(channel.status)}</span>
                <form data-action="channels.disconnect">
                    <input type="hidden" name="channelId" value="${escapeHtml(channel.id)}">
                    <button type="submit" aria-label="Disconnect ${escapeHtml(channel.title)}">Disconnect</button>
                </form>
            </li>`).join("\n            ");
    return `<ul class="channel-list" aria-label="Connected channels">\n            ${items}\n        </ul>`;
}

function editScheduleForm(schedule: ScheduleView): string {
    const prefix = `schedule-${idPart(schedule.id)}`;
    return `<details>
                <summary>Edit ${escapeHtml(schedule.title)}</summary>
                <form data-action="schedule.update">
                    <input type="hidden" name="id" value="${escapeHtml(schedule.id)}">
                    <label for="${prefix}-title">Title</label>
                    <input id="${prefix}-title" name="title" type="text" maxlength="100" value="${escapeHtml(schedule.title)}" required>
                    <label for="${prefix}-description">Description</label>
                    <textarea id="${prefix}-description" name="description" maxlength="5000">${escapeHtml(schedule.description ?? "")}</textarea>
                    <label for="${prefix}-visibility">Visibility</label>
                    <select id="${prefix}-visibility" name="visibility">
                        <option value="private"${schedule.visibility === "private" ? " selected" : ""}>Private</option>
                        <option value="unlisted"${schedule.visibility === "unlisted" ? " selected" : ""}>Unlisted</option>
                        <option value="public"${schedule.visibility === "public" ? " selected" : ""}>Public</option>
                    </select>
                    <label for="${prefix}-timezone">Timezone</label>
                    <input id="${prefix}-timezone" name="timezone" type="text" value="${escapeHtml(schedule.timezone ?? "")}" required>
                    <label for="${prefix}-folder-url">Drive folder URL</label>
                    <input id="${prefix}-folder-url" name="folderUrl" type="url" value="${escapeHtml(schedule.folderUrl ?? "")}" required>
                    <button type="submit">Save changes</button>
                </form>
            </details>`;
}

function scheduleList(schedules: ScheduleView[]): string {
    if (schedules.length === 0) return `<p class="empty">No schedules yet.</p>`;
    const items = schedules.map((schedule) => `<li data-schedule-id="${escapeHtml(schedule.id)}" data-status="${escapeHtml(schedule.status)}">
                <h3>${escapeHtml(schedule.title)}</h3>
                <p>Status: ${escapeHtml(schedule.status)}${schedule.timezone ? ` · ${escapeHtml(schedule.timezone)}` : ""}</p>
                <div class="schedule-actions">
                    <form data-action="schedule.pause">
                        <input type="hidden" name="id" value="${escapeHtml(schedule.id)}">
                        <button type="submit" aria-label="Pause ${escapeHtml(schedule.title)}">Pause</button>
                    </form>
                    <form data-action="schedule.start">
                        <input type="hidden" name="id" value="${escapeHtml(schedule.id)}">
                        <button type="submit" aria-label="Start ${escapeHtml(schedule.title)}">Start</button>
                    </form>
                </div>
                ${editScheduleForm(schedule)}
            </li>`).join("\n            ");
    return `<ul class="schedule-list" aria-label="Schedules">\n            ${items}\n        </ul>`;
}

function previewBlock(state: MuseUiState): string {
    const preview = state.schedule.preview;
    if (!preview) return "";
    if (preview.problems.length === 0) {
        return `<section id="schedule-preview" aria-live="polite" aria-labelledby="schedule-preview-heading">
            <h3 id="schedule-preview-heading">Source preview</h3>
            <p class="preview-clean">No source problems reported for this draft.</p>
        </section>`;
    }
    const items = preview.problems.map((problem) => `<li data-field="${escapeHtml(problem.field)}">
                    <span class="field">${escapeHtml(problem.field)}</span>: ${escapeHtml(problem.message)} (${escapeHtml(problem.code)})
                </li>`).join("\n                ");
    return `<section id="schedule-preview" aria-live="polite" aria-labelledby="schedule-preview-heading">
            <h3 id="schedule-preview-heading">Source preview</h3>
            <ul class="preview-problems">
                ${items}
            </ul>
        </section>`;
}

/** Host projects the existing signed overview response; no additional polling. */
export interface RuntimeSnapshot {
    api: boolean;
    database: boolean;
    redis: boolean;
    worker: boolean;
}

export function renderMuseUi(state: MuseUiState, runtime?: RuntimeSnapshot): string {
    const offline = state.connection !== undefined && state.connection.phase !== "ready";
    const neverLoaded = state.connection !== undefined && state.connection.lastVerifiedAt === null;
    const unavailable = '<p class="empty">Data belum dimuat: menunggu koneksi runtime terverifikasi.</p>';
    const banner = offline ? `<div class="ytvid-connection" role="status" aria-live="polite">
        <strong>Sedang memulihkan koneksi</strong>
        <p>${neverLoaded ? "Data belum dimuat. Status akun dan jadwal belum dapat diverifikasi." : `Data terakhir terverifikasi (kedaluwarsa): <time datetime="${new Date(state.connection!.lastVerifiedAt!).toISOString()}">${escapeHtml(new Date(state.connection!.lastVerifiedAt!).toISOString())}</time>.`}
        Perubahan dinonaktifkan sampai koneksi terverifikasi kembali.</p>
    </div>` : "";
    const problems = state.schedule.preview?.problems ?? [];
    const describedBy = (field: string) => `schedule-${field}-error`;
    const html = `<div class="ytvid-app" data-muse-ui="muse.actions.v1">
    <header class="ytvid-header" aria-label="Application header">
        <a class="ytvid-brand" href="#channels-menu"><span class="ytvid-brand-mark" aria-hidden="true">▶</span><span>YT Video<small>Uploader</small></span></a>
        <nav aria-label="Muse menus">
            <a class="ytvid-nav-item" href="#channels-menu"><span aria-hidden="true">◉</span>Channels</a>
            <a class="ytvid-nav-item" href="#schedule-menu"><span aria-hidden="true">▦</span>Schedules</a>
            <a class="ytvid-nav-item" href="#settings-menu"><span aria-hidden="true">⚙</span>Settings</a>
        </nav>
    </header>
    <main class="ytvid-content">
    <section id="settings-menu" aria-labelledby="settings-heading">
        <header class="ytvid-page-header"><div><p class="ytvid-eyebrow">Workspace</p><h2 id="settings-heading">Settings &amp; Integrations</h2><p>Manage credentials and connected services.</p></div></header>
        <div class="ytvid-integration-cards" aria-label="Integration overview">${[ ["google_youtube", "YouTube API"], ["google_drive", "Google Drive"], ["telegram", "Telegram Bot"] ].map(([provider, label]) => {
            const configured = state.settings.data.credentials.filter((item) => item.provider === provider);
            return `<article class="ytvid-integration-card"><h3>${label}</h3><p>${neverLoaded ? "Belum diverifikasi" : configured.length ? configured.map((item) => escapeHtml(item.status)).join(" · ") : "Not configured"}</p></article>`;
        }).join("")}</div>
        <p class="menu-error" id="settings-error" role="alert">${escapeHtml(state.settings.error ?? "")}</p>
        <form data-action="settings.create" aria-describedby="settings-error">
            <label for="settings-provider">Provider</label>
            <select id="settings-provider" name="provider" required>
                <option value="google_youtube">Google YouTube</option>
                <option value="google_drive">Google Drive</option>
                <option value="telegram">Telegram</option>
            </select>
            <label for="settings-label">Label</label>
            <input id="settings-label" name="label" type="text" required>
            <button type="submit">Save credential</button>
        </form>
        ${neverLoaded ? unavailable : credentialList(state.settings.data.credentials)}
    </section>

    <section id="channels-menu" aria-labelledby="channels-heading">
        <header class="ytvid-page-header"><div><p class="ytvid-eyebrow">Workspace</p><h2 id="channels-heading">Channels</h2><p>Manage your connected YouTube channels.</p></div><span class="ytvid-count">${neverLoaded ? "Belum dimuat" : `${state.channels.data.channels.length} channels`}</span></header>
        <p class="menu-error" id="channels-error" role="alert">${escapeHtml(state.channels.error ?? "")}</p>
        ${neverLoaded ? unavailable : channelList(state.channels.data.channels)}
        <details class="ytvid-editor"><summary>Add channel</summary>
        <form data-action="channels.add" aria-describedby="channels-error">
            <label for="channels-credential">YouTube credential</label>
            <select id="channels-credential" name="credentialId" required>
                ${youtubeCredentialOptions(state.settings.data.credentials)}
            </select>
            <label for="channels-youtube-id">YouTube channel id</label>
            <input id="channels-youtube-id" name="youtubeChannelId" type="text" required>
            <label for="channels-title">Channel title</label>
            <input id="channels-title" name="title" type="text" required>
            <button type="submit">Add or reconnect channel</button>
        </form>
        </details>
    </section>

    <section id="schedule-menu" aria-labelledby="schedule-heading">
        <header class="ytvid-page-header"><div><p class="ytvid-eyebrow">Workspace</p><h2 id="schedule-heading">Schedule</h2><p>Schedule finished videos from Google Drive.</p></div><span class="ytvid-count">${neverLoaded ? "Belum dimuat" : `${state.schedule.data.schedules.length} schedules`}</span></header>
        <p class="menu-error" id="schedule-error" role="alert">${escapeHtml(state.schedule.error ?? "")}</p>
        ${neverLoaded ? unavailable : scheduleList(state.schedule.data.schedules)}
        <details class="ytvid-editor"${problems.length ? " open" : ""}><summary>New schedule</summary>
        <form data-action="schedule.create" aria-describedby="schedule-error">
            <label for="schedule-name">Schedule name</label>
            <input id="schedule-name" name="name" type="text">
            <label for="schedule-channel">Channel</label>
            <select id="schedule-channel" name="channelId" required>
                ${channelOptions(state.channels.data.channels)}
            </select>
            <label for="schedule-drive-account">Drive account id</label>
            <input id="schedule-drive-account" name="driveAccountId" type="text" required aria-describedby="${describedBy("driveAccountId")}">
            <p class="field-error" id="${describedBy("driveAccountId")}" role="alert">${escapeHtml(fieldError(problems, "driveAccountId"))}</p>
            <label for="schedule-folder-url">Drive folder URL</label>
            <input id="schedule-folder-url" name="folderUrl" type="url" required aria-describedby="${describedBy("folderUrl")}">
            <p class="field-error" id="${describedBy("folderUrl")}" role="alert">${escapeHtml(fieldError(problems, "folderUrl"))}</p>
            <label for="schedule-source-mode">Source mode</label>
            <input id="schedule-source-mode" name="sourceMode" type="text" value="single_video" readonly aria-describedby="schedule-source-mode-note">
            <p id="schedule-source-mode-note">Only single-video folders are supported in Muse.</p>
            <label for="schedule-title">Title</label>
            <input id="schedule-title" name="title" type="text" maxlength="100" required aria-describedby="${describedBy("title")}">
            <p class="field-error" id="${describedBy("title")}" role="alert">${escapeHtml(fieldError(problems, "title"))}</p>
            <label for="schedule-description">Description</label>
            <textarea id="schedule-description" name="description" maxlength="5000" required aria-describedby="${describedBy("description")}"></textarea>
            <p class="field-error" id="${describedBy("description")}" role="alert">${escapeHtml(fieldError(problems, "description"))}</p>
            <label for="schedule-tags">Tags (comma separated)</label>
            <input id="schedule-tags" name="tags" type="text">
            <label for="schedule-visibility">Visibility</label>
            <select id="schedule-visibility" name="visibility" required aria-describedby="${describedBy("visibility")}">
                <option value="private">Private</option>
                <option value="unlisted">Unlisted</option>
                <option value="public">Public</option>
            </select>
            <p class="field-error" id="${describedBy("visibility")}" role="alert">${escapeHtml(fieldError(problems, "visibility"))}</p>
            <label for="schedule-timezone">Timezone</label>
            <input id="schedule-timezone" name="timezone" type="text" required aria-describedby="${describedBy("timezone")}">
            <p class="field-error" id="${describedBy("timezone")}" role="alert">${escapeHtml(fieldError(problems, "timezone"))}</p>
            <label for="schedule-due-at">First run</label>
            <input id="schedule-due-at" name="dueAt" type="datetime-local" required aria-describedby="${describedBy("dueAt")}">
            <p class="field-error" id="${describedBy("dueAt")}" role="alert">${escapeHtml(fieldError(problems, "dueAt"))}</p>
            <label for="schedule-recurrence-kind">Recurrence</label>
            <select id="schedule-recurrence-kind" name="recurrenceKind">
                <option value="none">Once</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
            </select>
            <label for="schedule-recurrence-time">Recurrence time (HH:mm)</label>
            <input id="schedule-recurrence-time" name="recurrenceTime" type="text" inputmode="numeric">
            <div class="form-actions">
                <button type="submit" name="intent" value="create">Create schedule</button>
                <button type="submit" name="intent" value="preview" data-action="schedule.preview">Preview source</button>
            </div>
        </form>
        ${neverLoaded ? "" : previewBlock(state)}
        </details>
    </section>
</main>
    <footer class="ytvid-runtime" aria-label="Local runtime">
        <strong>Runtime lokal</strong>
        <p>${state.connection?.phase === "ready" ? "Terhubung" : "Belum terverifikasi"}${state.connection?.lastVerifiedAt != null ? ` · Terakhir terverifikasi: <time datetime="${new Date(state.connection.lastVerifiedAt).toISOString()}">${escapeHtml(new Date(state.connection.lastVerifiedAt).toISOString())}</time>${offline ? " (kedaluwarsa)" : ""}` : ""}</p>
        <ul aria-label="Runtime components">${([ ["api", "API"], ["database", "PostgreSQL"], ["redis", "Redis"], ["worker", "Worker"] ] as const).map(([key, label]) => `<li>${label}: ${runtime && !neverLoaded ? `${runtime[key] ? "sehat" : "tidak tersedia"}${offline ? " (data terakhir, kedaluwarsa)" : ""}` : "belum diverifikasi"}</li>`).join("")}</ul>
        ${banner}
    </footer>
</div>`;
    // Each form owns a valid fieldset; navigation and details remain reachable.
    // Disabling controls changes neither their values nor their selected options.
    return html.replace(/(<form\b[^>]*>)/g, `$1<fieldset class="ytvid-form-fields"${offline ? " disabled" : ""}>`)
        .replace(/<\/form>/g, "</fieldset></form>");
}
