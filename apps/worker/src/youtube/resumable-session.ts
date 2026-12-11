import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const IV_LENGTH = 12;
const TAG_LENGTH = 16;
const UPLOAD_SESSION_PREFIX = /^https:\/\/www\.googleapis\.com\/upload\/youtube\//;

function keyBuffer(masterKey = process.env.TOKENS_MASTER_KEY || ""): Buffer {
    if (!/^[a-fA-F0-9]{64}$/.test(masterKey)) {
        throw new Error("TOKENS_MASTER_KEY must be a 64-character hex string");
    }
    return Buffer.from(masterKey, "hex");
}

/** Encrypt a resumable-session URL before it is persisted in a checkpoint row. */
export function encryptResumableSessionUrl(url: string, masterKey?: string): string {
    if (!UPLOAD_SESSION_PREFIX.test(url)) {
        throw new Error("Invalid YouTube resumable session URL");
    }
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv("aes-256-gcm", keyBuffer(masterKey), iv);
    const encrypted = Buffer.concat([cipher.update(url, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}

/** Decrypt a persisted resumable-session URL for in-memory use only. */
export function decryptResumableSessionUrl(ciphertext: string, masterKey?: string): string {
    const bytes = Buffer.from(ciphertext, "base64");
    if (bytes.length <= IV_LENGTH + TAG_LENGTH) throw new Error("Invalid encrypted resumable session URL");
    const decipher = createDecipheriv("aes-256-gcm", keyBuffer(masterKey), bytes.subarray(0, IV_LENGTH));
    decipher.setAuthTag(bytes.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
    return Buffer.concat([
        decipher.update(bytes.subarray(IV_LENGTH + TAG_LENGTH)),
        decipher.final(),
    ]).toString("utf8");
}

/** Strip any resumable upload URL from text that may reach logs or job state. */
export function redactResumableSessionUrl(message: unknown): string {
    return String(message ?? "").replace(
        /https:\/\/www\.googleapis\.com\/upload\/youtube\/v3\/videos\?[^\s)]+/gi,
        "[REDACTED_UPLOAD_SESSION]",
    );
}
