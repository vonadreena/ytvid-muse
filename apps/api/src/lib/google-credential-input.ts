// Extracted reference OAuth input sanitizers; no provider or database imports.
export function sanitizeGoogleClientId(value: string): string {
    return (value || "")
        .trim()
        .replace(/^https?:\/\//i, "")
        .replace(/\/+$/, "");
}

export function sanitizeGoogleClientSecret(value: string): string {
    return (value || "").trim();
}

