import test from "node:test";
import assert from "node:assert/strict";
import { driveAccountBlocksCredentialDeletion } from "../../apps/api/src/lib/credential-deletion.ts";

test("disconnected Drive account rows do not block credential deletion", () => {
    assert.equal(driveAccountBlocksCredentialDeletion("DISCONNECTED"), false);
});

test("connected and reauth-required Drive account rows block credential deletion", () => {
    assert.equal(driveAccountBlocksCredentialDeletion("CONNECTED"), true);
    assert.equal(driveAccountBlocksCredentialDeletion("NEEDS_REAUTH"), true);
});
