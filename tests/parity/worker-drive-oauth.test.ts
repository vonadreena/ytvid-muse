import assert from "node:assert/strict";
import test from "node:test";
import { mapWorkerDriveRefreshCredentials } from "../../apps/worker/src/google-drive/oauth-client.ts";

test("preserves Google's rotated Drive refresh token in the worker adapter", () => {
    assert.deepEqual(
        mapWorkerDriveRefreshCredentials({
            access_token: "access-new",
            refresh_token: "refresh-rotated",
            expiry_date: 1_800_000_000_000,
        }),
        {
            access_token: "access-new",
            refresh_token: "refresh-rotated",
            expiry_date: 1_800_000_000_000,
        },
    );
});

test("does not invent or overwrite absent optional token fields", () => {
    assert.deepEqual(
        mapWorkerDriveRefreshCredentials({ access_token: "access-new" }),
        { access_token: "access-new" },
    );
});