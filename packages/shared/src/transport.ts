/**
 * Provider transport seam. The Muse credential facility resolves an opaque
 * connection reference into a per-request surrogate; this interface never
 * carries raw tokens, so implementations may be swapped (live Muse transport,
 * synthetic test double) without touching upload or download logic.
 */

export interface ProviderRequest {
    method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
    url: string;
    headers?: Record<string, string>;
    body?: Uint8Array | string;
    signal?: AbortSignal;
}

export interface ProviderResponse {
    status: number;
    headers: Record<string, string>;
    /** Parsed JSON when `content-type` is JSON, otherwise text. */
    body: unknown;
}

/** One owner-bound connection: authorize requests for exactly these scopes. */
export interface ProviderTransport {
    /** Opaque, non-secret connection reference established by secure setup. */
    readonly connectionRef: string;
    request(request: ProviderRequest): Promise<ProviderResponse>;
    /** Open a bounded byte-range read of an external file. */
    openByteStream(input: { fileId: string; offset: number; length: number }): Promise<AsyncIterable<Uint8Array> | Uint8Array>;
}

export class ProviderTransportError extends Error {
    readonly code: "UNAUTHORIZED" | "NEEDS_REAUTH" | "NOT_FOUND" | "FORBIDDEN" | "PROVIDER_ERROR";
    readonly status?: number;

    constructor(code: ProviderTransportError["code"], message: string, status?: number) {
        super(message);
        this.name = "ProviderTransportError";
        this.code = code;
        this.status = status;
    }
}

/** Map a provider HTTP status onto an actionable transport error. */
export function toProviderTransportError(status: number, message: string): ProviderTransportError {
    if (status === 401) return new ProviderTransportError("UNAUTHORIZED", message, status);
    if (status === 403) return new ProviderTransportError("FORBIDDEN", message, status);
    if (status === 404) return new ProviderTransportError("NOT_FOUND", message, status);
    return new ProviderTransportError("PROVIDER_ERROR", message, status);
}
