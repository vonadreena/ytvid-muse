import type { FastifyInstance } from "fastify";
import { isValidDriveFolderUrl } from "@ytvid-muse/shared";
import type { ApiContext } from "../context.ts";
import { bodyOf, isUuid, readText, sendError } from "../http.ts";
import { createOwnedGoogleTransport } from "../providers/owned-google.ts";
import { createDriveClient } from "../../../worker/src/google-drive/drive-client.ts";
import {
    DriveManifestError,
    resolveDriveFolderManifest,
    resolveSourceMetadata,
    selectSingleVideoSource,
} from "../../../worker/src/google-drive/manifest.ts";

function manifestProblem(error: unknown): { status: number; code: string; message: string } {
    if (error instanceof DriveManifestError) {
        const status = error.code === "INVALID_FOLDER_URL" || error.code === "ROOT_NOT_FOLDER"
            || error.code === "DUPLICATE_CATEGORY" ? 422
            : error.code === "NO_FINISHED_VIDEO" || error.code === "TITLE_TOO_LONG"
                || error.code === "DESCRIPTION_MISSING" || error.code === "TITLE_MISSING" ? 422
                : 403;
        return { status, code: error.code, message: error.message };
    }
    const code = (error as { code?: unknown })?.code;
    if (typeof code === "string") {
        return { status: 403, code, message: "Google Drive did not allow this folder." };
    }
    return { status: 502, code: "DRIVE_PREVIEW_FAILED", message: "Google Drive preview failed." };
}

export function registerPreviewRoutes(app: FastifyInstance, context: ApiContext): void {
    const { db } = context;

    app.post("/schedules/preview", async (request, reply) => {
        const body = bodyOf(request.body);
        const ownerId = request.museOwnerId;
        if (body.sourceMode !== "single_video") {
            return sendError(reply, 422, "UNSUPPORTED_SOURCE_MODE", "Muse supports single_video only.");
        }
        const folderUrl = readText(body.folderUrl)
            || readText((body.sourceConfig as { fullDrive?: { folderUrl?: unknown } } | undefined)?.fullDrive?.folderUrl);
        if (!folderUrl || !isValidDriveFolderUrl(folderUrl)) {
            return sendError(reply, 422, "INVALID_FOLDER_URL", "Use a canonical https://drive.google.com/drive/folders/<id> URL.");
        }
        const channelId = readText(body.channelId);
        const driveAccountId = readText(body.driveAccountId)
            || readText((body.sourceConfig as { fullDrive?: { driveAccountId?: unknown } } | undefined)?.fullDrive?.driveAccountId);
        if (channelId && !isUuid(channelId)) {
            return sendError(reply, 404, "CHANNEL_NOT_FOUND", "Channel not found.");
        }
        if (!isUuid(driveAccountId)) {
            return sendError(reply, 404, "DRIVE_ACCOUNT_NOT_FOUND", "Drive account not found.");
        }
        const ownedChannel = channelId
            ? await db.query(`SELECT id FROM channels WHERE id = $1 AND owner_id = $2`, [channelId, ownerId])
            : [];
        if (channelId && ownedChannel.length === 0) {
            return sendError(reply, 404, "CHANNEL_NOT_FOUND", "Channel not found.");
        }
        const ownedDrive = await db.query(`SELECT id FROM drive_accounts WHERE id = $1 AND owner_id = $2`, [driveAccountId, ownerId]);
        if (ownedDrive.length === 0) {
            return sendError(reply, 404, "DRIVE_ACCOUNT_NOT_FOUND", "Drive account not found.");
        }

        let transport;
        try {
            transport = await createOwnedGoogleTransport({
                db,
                ownerId,
                provider: "google_drive",
                driveAccountId,
            });
        } catch (error) {
            const code = (error as { code?: unknown })?.code;
            if (code === "DRIVE_ACCOUNT_NOT_FOUND") {
                return sendError(reply, 409, "DRIVE_ACCOUNT_NOT_CONNECTED", "Reconnect this Drive account before previewing.");
            }
            if (code === "GOOGLE_SCOPE_MISSING") {
                return sendError(reply, 409, "GOOGLE_SCOPE_MISSING", "Reconnect Google Drive with read access.");
            }
            return sendError(reply, 409, "GOOGLE_NOT_CONNECTED", "Connect Google Drive for this owner before previewing.");
        }

        const drive = createDriveClient(transport);
        try {
            const manifest = await resolveDriveFolderManifest(drive, folderUrl);
            const selection = selectSingleVideoSource(manifest);
            const metadata = await resolveSourceMetadata(drive, manifest);
            return reply.send({
                folder: manifest.root,
                video: {
                    id: selection.video.id,
                    name: selection.video.name,
                    sizeBytes: selection.video.size,
                    mimeType: selection.video.mimeType,
                },
                thumbnail: selection.thumbnail
                    ? { id: selection.thumbnail.id, name: selection.thumbnail.name }
                    : null,
                metadata,
                warnings: manifest.warnings,
                usable: {
                    videos: manifest.categories.single_video.files.length,
                    thumbnails: manifest.categories.image.files.length,
                    metadataBundles: manifest.categories.txt.files.length,
                },
                problems: [],
            });
        } catch (error) {
            const problem = manifestProblem(error);
            return sendError(reply, problem.status, problem.code, problem.message, {
                problems: [{ field: "folderUrl", code: problem.code, message: problem.message }],
            });
        }
    });
}
