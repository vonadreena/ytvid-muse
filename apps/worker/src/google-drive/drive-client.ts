import {
    ProviderTransportError,
    toProviderTransportError,
    type ProviderRequest,
    type ProviderResponse,
    type ProviderTransport,
} from "@ytvid-muse/shared";

/** Drive file metadata subset needed by the single-video source pipeline. */
export interface DriveFileMetadata {
    id: string;
    name: string;
    mimeType: string;
    size?: string;
    md5Checksum?: string;
    parents?: string[];
    shortcutDetails?: { targetId?: string };
}

export interface DriveChildrenPage {
    files: DriveFileMetadata[];
    nextPageToken?: string;
}

/** Minimal Drive v3 surface: metadata listing plus bounded byte-range reads. */
export interface DriveClient {
    listChildren(parentId: string, pageToken?: string): Promise<DriveChildrenPage>;
    getFile(fileId: string): Promise<DriveFileMetadata>;
    openStream(fileId: string, offset: number, length: number): Promise<AsyncIterable<Uint8Array>>;
}

const DRIVE_FILES_URL = "https://www.googleapis.com/drive/v3/files";
const FILE_FIELDS = "id,name,mimeType,size,md5Checksum,parents,shortcutDetails";

/** Narrow an unknown JSON value to a string-keyed record without asserting a shape. */
function asRecord(value: unknown): Record<string, unknown> {
    return value !== null && typeof value === "object" && !Array.isArray(value)
        ? (value as Record<string, unknown>)
        : {};
}

function bodyMessage(body: unknown): string {
    if (typeof body === "string" && body.trim()) return body.trim().slice(0, 300);
    const record = asRecord(body);
    const error = asRecord(record.error);
    if (typeof error.message === "string" && error.message.trim()) return error.message.trim().slice(0, 300);
    if (typeof record.message === "string" && record.message.trim()) return record.message.trim().slice(0, 300);
    return "Google Drive request failed";
}

async function callTransport(transport: ProviderTransport, request: ProviderRequest): Promise<ProviderResponse> {
    let response: ProviderResponse;
    try {
        response = await transport.request(request);
    } catch (error) {
        if (error instanceof ProviderTransportError) throw error;
        if (request.signal?.aborted) throw error;
        throw toProviderTransportError(0, error instanceof Error ? error.message : String(error));
    }
    if (response.status >= 400) {
        throw toProviderTransportError(response.status, bodyMessage(response.body));
    }
    return response;
}

function asFile(value: unknown): DriveFileMetadata {
    const record = asRecord(value);
    const file: DriveFileMetadata = {
        id: String(record.id ?? ""),
        name: String(record.name ?? ""),
        mimeType: String(record.mimeType ?? ""),
    };
    if (record.size !== undefined && record.size !== null) file.size = String(record.size);
    if (typeof record.md5Checksum === "string") file.md5Checksum = record.md5Checksum;
    if (Array.isArray(record.parents)) file.parents = record.parents.map(String);
    const shortcut = asRecord(record.shortcutDetails);
    if (typeof shortcut.targetId === "string") file.shortcutDetails = { targetId: shortcut.targetId };
    return file;
}

function singleChunk(bytes: Uint8Array): AsyncIterable<Uint8Array> {
    return (async function* () {
        yield bytes;
    })();
}

/** Build a Drive client over the owner-bound provider transport. */
export function createDriveClient(transport: ProviderTransport): DriveClient {
    return {
        async listChildren(parentId, pageToken) {
            const query = `'${parentId.replace(/'/g, "\\'")}' in parents and trashed = false`;
            const params = new URLSearchParams({
                q: query,
                fields: `nextPageToken,files(${FILE_FIELDS})`,
                pageSize: "1000",
                supportsAllDrives: "true",
                includeItemsFromAllDrives: "true",
            });
            if (pageToken) params.set("pageToken", pageToken);
            const response = await callTransport(transport, {
                method: "GET",
                url: `${DRIVE_FILES_URL}?${params.toString()}`,
            });
            const body = asRecord(response.body);
            const page: DriveChildrenPage = {
                files: Array.isArray(body.files) ? body.files.map(asFile) : [],
            };
            if (typeof body.nextPageToken === "string" && body.nextPageToken) {
                page.nextPageToken = body.nextPageToken;
            }
            return page;
        },
        async getFile(fileId) {
            const params = new URLSearchParams({
                fields: FILE_FIELDS,
                supportsAllDrives: "true",
            });
            const response = await callTransport(transport, {
                method: "GET",
                url: `${DRIVE_FILES_URL}/${encodeURIComponent(fileId)}?${params.toString()}`,
            });
            return asFile(response.body);
        },
        async openStream(fileId, offset, length) {
            const stream = await transport.openByteStream({ fileId, offset, length });
            return stream instanceof Uint8Array ? singleChunk(stream) : stream;
        },
    };
}
