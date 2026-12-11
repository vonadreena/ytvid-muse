import assert from "node:assert/strict";
import test from "node:test";
import {
    actionableMessage,
    beginAction,
    channelsAdd,
    channelsDisconnect,
    createActionClient,
    createInitialState,
    reduceAction,
    scheduleCreate,
    schedulePause,
    schedulePreview,
    scheduleStart,
    scheduleUpdate,
    settingsCreate,
    settingsList,
    type ActionOutcome,
    type MuseAction,
    type ScheduleDraft,
} from "../../apps/muse-space/ui/actions.ts";
import { renderMuseUi } from "../../apps/muse-space/ui/render.ts";
import type { BridgeRequest, BridgeResponse } from "../../apps/muse-space/bridge.ts";

const DRAFT: ScheduleDraft = {
    channelId: "channel-1",
    driveAccountId: "drive-1",
    folderUrl: "https://drive.google.com/drive/folders/Folder_1",
    sourceMode: "single_video",
    title: "Morning upload",
    description: "A single synthetic video.",
    tags: ["muse"],
    visibility: "private",
    timezone: "Asia/Jakarta",
    dueAt: "2026-12-12T09:00:00.000Z",
    recurrence: { kind: "daily", time: "09:00" },
};

test("every action creator emits the versioned bridge body shape", () => {
    const actions: MuseAction[] = [
        settingsList(),
        settingsCreate({ provider: "google_drive", label: "Drive" }),
        channelsAdd({ youtubeChannelId: "UC-1", title: "One", credentialId: "cred-1" }),
        channelsDisconnect({ channelId: "channel-1" }),
        scheduleCreate(DRAFT),
        scheduleUpdate({ id: "schedule-1", title: "Updated" }),
        schedulePause({ id: "schedule-1" }),
        scheduleStart({ id: "schedule-1" }),
        schedulePreview(DRAFT),
    ];
    for (const created of actions) {
        assert.equal(created.version, "muse.actions.v1");
        assert.match(created.action, /^(settings|channels|schedule)\.[a-z]+$/);
        assert.equal(typeof created.input, "object");
        assert.equal("ownerId" in created.input, false);
    }
    assert.deepEqual(settingsList(), { version: "muse.actions.v1", action: "settings.list", input: {} });
    assert.deepEqual(scheduleCreate(DRAFT).input, DRAFT);
    assert.equal(scheduleCreate(DRAFT).input.sourceMode, "single_video");
    assert.deepEqual(schedulePause({ id: "s1" }).input, { id: "s1" });
});

test("the action client sends the documented bridge request without an owner id", async () => {
    const requests: BridgeRequest[] = [];
    const client = createActionClient({
        contextToken: "context-token-sentinel",
        handle: async (request) => {
            requests.push(request);
            return { ok: true, data: { credentials: [] } };
        },
    });
    const outcome = await client.run(settingsList());
    assert.deepEqual(requests, [{
        contextToken: "context-token-sentinel",
        body: { action: "settings.list", input: {} },
    }]);
    assert.equal(requests[0].body && typeof requests[0].body === "object" && "ownerId" in requests[0].body, false);
    assert.equal(outcome.ok, true);
});

test("preview problems are stored and rendered next to their fields", async () => {
    const client = createActionClient({
        contextToken: "token",
        handle: async (request): Promise<BridgeResponse> => {
            const body = request.body as { action: string };
            if (body.action !== "schedule.preview") return { ok: true, data: {} };
            return {
                ok: true,
                data: {
                    problems: [
                        { field: "title", code: "TITLE_TOO_LONG", message: "Title exceeds 100 characters." },
                        { field: "folderUrl", code: "INVALID_FOLDER_URL", message: "Use a Drive folder URL." },
                    ],
                },
            };
        },
    });
    let state = createInitialState();
    state = beginAction(state, schedulePreview(DRAFT));
    state = reduceAction(state, await client.run(schedulePreview(DRAFT)));
    assert.equal(state.schedule.previewStatus, "ready");
    assert.deepEqual(state.schedule.preview?.problems.map((problem) => problem.field), ["title", "folderUrl"]);
    const html = renderMuseUi(state);
    assert.match(html, /id="schedule-title-error" role="alert">Title exceeds 100 characters\./);
    assert.match(html, /id="schedule-folderUrl-error" role="alert">Use a Drive folder URL\./);
});

test("runtime errors become actionable messages and never fabricate success", async () => {
    const response: BridgeResponse = {
        ok: false,
        status: 422,
        error: { code: "UNSUPPORTED_SOURCE_MODE", message: "multi_file is not supported." },
    };
    const client = createActionClient({ contextToken: "token", handle: async () => response });
    const outcome = await client.run(scheduleCreate(DRAFT));
    assert.equal(outcome.ok, false);
    if (outcome.ok) return;
    assert.match(outcome.error.actionable, /single-video folders only/);
    const state = reduceAction(createInitialState(), outcome);
    assert.equal(state.schedule.status, "error");
    assert.equal(state.schedule.data.schedules.length, 0);
    assert.match(state.schedule.error ?? "", /single-video folders only/);
    const html = renderMuseUi(state);
    assert.match(html, /single-video folders only/);
    assert.doesNotMatch(html, /created successfully/i);
    assert.match(actionableMessage("BRIDGE_UNAUTHORIZED", "bad token"), /Reopen the Muse desktop app/);
});

test("the rendered HTML has three labeled menus, no analytics, and no secret fields", () => {
    let state = createInitialState();
    const credential: ActionOutcome = {
        ok: true,
        action: settingsCreate({ provider: "google_drive", label: "Drive" }),
        data: { id: "cred-1", provider: "google_drive", label: "Drive", status: "incomplete" },
    };
    state = reduceAction(state, credential);
    const html = renderMuseUi(state);
    for (const menu of ["settings-menu", "channels-menu", "schedule-menu"]) {
        assert.ok(html.includes(`id="${menu}"`), `missing ${menu}`);
    }
    assert.ok(html.includes('aria-labelledby="settings-heading"'));
    assert.ok(html.includes('aria-labelledby="channels-heading"'));
    assert.ok(html.includes('aria-labelledby="schedule-heading"'));
    assert.ok(html.includes('<label for="settings-provider">Provider</label>'));
    assert.ok(html.includes('<label for="channels-youtube-id">YouTube channel id</label>'));
    assert.ok(html.includes('<label for="schedule-title">Title</label>'));
    assert.ok(html.includes('maxlength="100"'));
    assert.ok(html.includes('maxlength="5000"'));
    assert.ok(html.includes('value="single_video"'));
    assert.equal(html.includes("analytics"), false);
    assert.equal(html.includes("style="), false);
    assert.equal(/type="password"/.test(html), false);
    assert.equal(/name="(secret|token|access[_-]?token|refresh[_-]?token)"/i.test(html), false);
    assert.ok(html.includes("Drive"));
});

test("a context token used by the client never reaches rendered state or HTML", async () => {
    const client = createActionClient({
        contextToken: "context-token-sentinel",
        handle: async () => ({ ok: true, data: { credentials: [] } }),
    });
    const state = reduceAction(createInitialState(), await client.run(settingsList()));
    const html = renderMuseUi(state);
    assert.equal(html.includes("context-token-sentinel"), false);
    assert.equal(JSON.stringify(state).includes("context-token-sentinel"), false);
});
