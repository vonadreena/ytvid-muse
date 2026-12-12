import assert from "node:assert/strict";
import test from "node:test";
import {
    parseCredentialType,
    selectCredentialForService,
    type CredentialCandidate,
} from "../../apps/api/src/lib/google-credential-policy.ts";

const youtube: CredentialCandidate = {
    id: "youtube-1",
    credentialType: "youtube",
    isActive: true,
    isDefault: true,
};
const drive: CredentialCandidate = {
    id: "drive-1",
    credentialType: "drive",
    isActive: true,
    isDefault: true,
};

test("legacy and explicit credential types are normalized safely", () => {
    assert.equal(parseCredentialType(undefined), "youtube");
    assert.equal(parseCredentialType("youtube"), "youtube");
    assert.equal(parseCredentialType("drive"), "drive");
    assert.throws(() => parseCredentialType("gmail"), /Credential type/);
});

test("service selection never crosses credential types", () => {
    assert.equal(selectCredentialForService([drive, youtube], "youtube")?.id, youtube.id);
    assert.equal(selectCredentialForService([youtube, drive], "drive")?.id, drive.id);
});

test("selection uses one active credential or the unique default and fails closed when ambiguous", () => {
    assert.equal(selectCredentialForService([{ ...drive, isDefault: false }], "drive")?.id, drive.id);
    assert.equal(selectCredentialForService([
        { ...drive, id: "drive-a", isDefault: false },
        { ...drive, id: "drive-b", isDefault: true },
    ], "drive")?.id, "drive-b");
    assert.equal(selectCredentialForService([
        { ...drive, id: "drive-a", isDefault: false },
        { ...drive, id: "drive-b", isDefault: false },
    ], "drive"), null);
    assert.equal(selectCredentialForService([{ ...drive, isActive: false }], "drive"), null);
});

test("duplicate defaults fail closed instead of choosing by row order", () => {
    assert.equal(selectCredentialForService([
        { ...drive, id: "drive-a" },
        { ...drive, id: "drive-b" },
    ], "drive"), null);
});
