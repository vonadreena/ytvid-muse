import {
    ProviderTransportError,
    toProviderTransportError,
    type ProviderRequest,
    type ProviderResponse,
    type ProviderTransport,
} from "@ytvid-muse/shared";

/** Resolves an opaque connection reference into a short-lived request surrogate. */
export interface CredentialFacade {
    authorize(input: { connectionRef: string; url: string }): Promise<{ header: string; value: string }>;
}

export interface MuseTransportOptions {
    connectionRef: string;
    credentials: CredentialFacade;
    fetchImpl?: typeof fetch;
    /** Hard cap for a single streamed range read. */
    maxStreamBytes?: number;
}

const ALLOWED_HOSTS: Record<string, true> = { "www.googleapis.com": true, "googleapis.com": true, "youtube.googleapis.com": true };
const DEFAULT_MAX_STREAM_BYTES = 64 * 1024 * 1024;

function assertAllowedUrl(value: string): URL {
    let url: URL;
    try {
        url = new URL(value);
    } catch {
        throw new ProviderTransportError("PROVIDER_ERROR", "Provider URL is not an absolute URL");
    }
    if (url.protocol !== "https:" || url.username || url.password || ALLOWED_HOSTS[url.hostname] !== true) {
        throw new ProviderTransportError("PROVIDER_ERROR", `Provider URL host is not allowed: ${url.hostname}`);
    }
    return url;
}

/**
 * Google provider transport backed by Muse's credential facility. A surrogate is
 * obtained per request, attached only to an allow-listed HTTPS Google URL, and
 * never persisted or logged. Redirects are disabled so credentials cannot be
 * forwarded to another origin.
 */
export function createMuseTransport(options: MuseTransportOptions): ProviderTransport {
    const fetchImpl = options.fetchImpl || fetch;

    async function authorizedFetch(request: ProviderRequest): Promise<Response> {
        const url = assertAllowedUrl(request.url);
        const credential = await options.credentials.authorize({ connectionRef: options.connectionRef, url: url.toString() });
        const headers = new Headers(request.headers);
        headers.set(credential.header, credential.value);
        return fetchImpl(url, {
            method: request.method,
            headers,
            body: request.body,
            redirect: "error",
            signal: request.signal ?? AbortSignal.timeout(30_000),
        });
    }

    return {
        connectionRef: options.connectionRef,
        async request(request: ProviderRequest): Promise<ProviderResponse> {
            const response = await authorizedFetch(request);
            const text = await response.text();
            const contentType = response.headers.get("content-type") || "";
            let body: unknown = text;
            if (contentType.includes("application/json")) {
                try {
                    body = JSON.parse(text);
                } catch {
                    body = null;
                }
            }
            if (response.status >= 400) {
                const message = typeof body === "object" && body !== null && "error" in body
                    ? JSON.stringify(body.error)
                    : `provider responded with HTTP ${response.status}`;
                throw toProviderTransportError(response.status, message);
            }
            return {
                status: response.status,
                headers: Object.fromEntries(response.headers.entries()),
                body,
            };
        },
        async openByteStream(input: { fileId: string; offset: number; length: number }): Promise<Uint8Array> {
            const max = options.maxStreamBytes ?? DEFAULT_MAX_STREAM_BYTES;
            if (input.length <= 0 || input.length > max) {
                throw new ProviderTransportError("PROVIDER_ERROR", `Requested byte range ${input.length} exceeds the ${max}-byte stream bound`);
            }
            const response = await authorizedFetch({
                method: "GET",
                url: `https://www.googleapis.com/drive/v3/files/${encodeURIComponent(input.fileId)}?alt=media`,
                headers: { Range: `bytes=${input.offset}-${input.offset + input.length - 1}` },
            });
            if (response.status !== 200 && response.status !== 206) {
                throw toProviderTransportError(response.status, `Drive media download failed with HTTP ${response.status}`);
            }
            const declared = Number(response.headers.get("content-length") || 0);
            if (declared > max) throw new ProviderTransportError("PROVIDER_ERROR", "Provider returned more bytes than the requested bound");
            const buffer = new Uint8Array(await response.arrayBuffer());
            if (buffer.byteLength > max) throw new ProviderTransportError("PROVIDER_ERROR", "Provider returned more bytes than the requested bound");
            return buffer;
        },
    };
}
