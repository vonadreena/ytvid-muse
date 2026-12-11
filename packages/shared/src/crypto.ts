import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const IV_LENGTH = 12;
const TAG_LENGTH = 16;

function keyBuffer(masterKey: string): Buffer {
    if (!/^[a-fA-F0-9]{64}$/.test(masterKey)) {
        throw new Error("TOKENS_MASTER_KEY must be a 64-character hex string");
    }
    return Buffer.from(masterKey, "hex");
}

/** Encrypt a short secret (OAuth token, session URL) for private persistence. */
export function encryptSecret(plaintext: string, masterKey = process.env.TOKENS_MASTER_KEY || ""): string {
    const iv = randomBytes(IV_LENGTH);
    const cipher = createCipheriv("aes-256-gcm", keyBuffer(masterKey), iv);
    const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
    return Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString("base64");
}

/** Decrypt a secret produced by `encryptSecret`; tampering fails closed. */
export function decryptSecret(ciphertext: string, masterKey = process.env.TOKENS_MASTER_KEY || ""): string {
    const bytes = Buffer.from(ciphertext, "base64");
    if (bytes.length <= IV_LENGTH + TAG_LENGTH) throw new Error("Invalid encrypted secret");
    const decipher = createDecipheriv("aes-256-gcm", keyBuffer(masterKey), bytes.subarray(0, IV_LENGTH));
    decipher.setAuthTag(bytes.subarray(IV_LENGTH, IV_LENGTH + TAG_LENGTH));
    return Buffer.concat([
        decipher.update(bytes.subarray(IV_LENGTH + TAG_LENGTH)),
        decipher.final(),
    ]).toString("utf8");
}
