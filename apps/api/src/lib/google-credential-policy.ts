export const CREDENTIAL_TYPES = ["youtube", "drive"] as const;
export type CredentialType = typeof CREDENTIAL_TYPES[number];

export type CredentialCandidate = {
    id: string;
    credentialType: CredentialType;
    isActive: boolean;
    isDefault: boolean;
};

export function parseCredentialType(value: unknown): CredentialType {
    if (value === undefined || value === null || value === "") return "youtube";
    if (value === "youtube" || value === "drive") return value;
    throw new Error("Credential type must be youtube or drive");
}

/** Select only within a service. Row order is never used to resolve ambiguity. */
export function selectCredentialForService<T extends CredentialCandidate>(
    candidates: readonly T[],
    service: CredentialType,
): T | null {
    const eligible = candidates.filter((candidate) =>
        candidate.credentialType === service && candidate.isActive,
    );
    if (eligible.length === 1) return eligible[0];
    const defaults = eligible.filter((candidate) => candidate.isDefault);
    return defaults.length === 1 ? defaults[0] : null;
}
