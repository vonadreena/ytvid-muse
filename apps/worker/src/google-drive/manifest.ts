import {
    parseTxtBundleMetadata,
    parseTxtBundleTitle,
    pickDescriptionBlock,
    pickTitleLine,
    validateYouTubeMetadata,
    type SourceProblem,
} from "@ytvid-muse/shared";
import { extractDriveFolderId } from "@ytvid-muse/shared";
import type { DriveClient, DriveFileMetadata } from "./drive-client.ts";

const FOLDER_MIME = "application/vnd.google-apps.folder";
const SHORTCUT_MIME = "application/vnd.google-apps.shortcut";
const GOOGLE_DOC_MIME = "application/vnd.google-apps.document";
const TEXT_READ_LIMIT = 1024 * 1024;

/** The fixed category set for the single-video source mode. */
export type SingleVideoCategory = "single_video" | "image" | "title" | "description" | "txt";

export interface DriveManifestFile {
    id: string;
    name: string;
    mimeType: string;
    category: SingleVideoCategory;
    size: number;
    md5Checksum?: string;
    subfolderId?: string;
}

export interface DriveManifestWarning {
    code: "SHORTCUT_REJECTED" | "UNSUPPORTED_FILE" | "NESTED_FOLDER_IGNORED";
    name: string;
    category: SingleVideoCategory;
}

export interface DriveManifestCategory {
    category: SingleVideoCategory;
    folderId: string;
    folderName: string;
    files: DriveManifestFile[];
    subcategories: Array<{ id: string; name: string; supportedFileCount: number; unsupportedFileCount: number; totalSizeBytes: number }>;
}

export interface DriveFolderManifest {
    root: { id: string; name: string };
    categories: Record<SingleVideoCategory, DriveManifestCategory>;
    warnings: DriveManifestWarning[];
}

export interface ResolvedSourceMetadata {
    title: string;
    description: string;
    tags: string[];
    metadataSource: "txt" | "legacy";
}

export class DriveManifestError extends Error {
    readonly code: string;

    constructor(code: string, message: string) {
        super(message);
        this.name = "DriveManifestError";
        this.code = code;
    }
}

const CATEGORY_ALIASES: Record<string, SingleVideoCategory> = {
    single_video: "single_video",
    "single video": "single_video",
    video: "single_video",
    image: "image",
    thumbnail: "image",
    title: "title",
    description: "description",
    desc: "description",
    txt: "txt",
};

const EXTENSIONS: Record<SingleVideoCategory, readonly string[]> = {
    single_video: ["mp4", "mov", "mkv", "webm", "m4v"],
    image: ["jpg", "jpeg", "png", "webp"],
    title: ["txt"],
    description: ["txt"],
    txt: ["txt"],
};

function extensionOf(name: string): string {
    const ext = name.toLowerCase().split(".").pop() || "";
    return ext === name.toLowerCase() ? "" : ext;
}

function isSupportedFile(file: DriveFileMetadata, category: SingleVideoCategory): boolean {
    const extension = extensionOf(file.name);
    if ((category === "title" || category === "description") && file.mimeType === GOOGLE_DOC_MIME) return true;
    if (!EXTENSIONS[category].includes(extension)) return false;
    if (category === "single_video") return file.mimeType.startsWith("video/");
    if (category === "image") return file.mimeType.startsWith("image/");
    return file.mimeType === "text/plain";
}

function naturalCompare(a: { name: string }, b: { name: string }): number {
    return a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" });
}

async function listAll(client: DriveClient, parentId: string): Promise<DriveFileMetadata[]> {
    const files: DriveFileMetadata[] = [];
    let pageToken: string | undefined;
    do {
        const page = await client.listChildren(parentId, pageToken);
        files.push(...page.files);
        pageToken = page.nextPageToken;
    } while (pageToken);
    return files;
}

function emptyCategory(category: SingleVideoCategory): DriveManifestCategory {
    return { category, folderId: "", folderName: "", files: [], subcategories: [] };
}

/** Resolve the single-video folder tree: video, optional thumbnail, and metadata folders. */
export async function resolveDriveFolderManifest(client: DriveClient, folderUrl: string): Promise<DriveFolderManifest> {
    const rootId = extractDriveFolderId(folderUrl);
    if (!rootId) throw new DriveManifestError("INVALID_FOLDER_URL", "Use a canonical Google Drive folder URL");

    let root: DriveFileMetadata;
    try {
        root = await client.getFile(rootId);
    } catch {
        throw new DriveManifestError("ROOT_INACCESSIBLE", "Google Drive root folder is inaccessible");
    }
    if (root.mimeType !== FOLDER_MIME) {
        throw new DriveManifestError("ROOT_NOT_FOLDER", "Google Drive root is not a folder");
    }

    let rootChildren: DriveFileMetadata[];
    try {
        rootChildren = await listAll(client, rootId);
    } catch {
        throw new DriveManifestError("ROOT_INACCESSIBLE", "Google Drive root folder is inaccessible");
    }

    const categories: Record<SingleVideoCategory, DriveManifestCategory> = {
        single_video: emptyCategory("single_video"),
        image: emptyCategory("image"),
        title: emptyCategory("title"),
        description: emptyCategory("description"),
        txt: emptyCategory("txt"),
    };
    const warnings: DriveManifestWarning[] = [];

    const folders = new Map<SingleVideoCategory, DriveFileMetadata>();
    for (const child of rootChildren.filter((file) => file.mimeType === FOLDER_MIME)) {
        const category = CATEGORY_ALIASES[child.name.trim().toLowerCase()];
        if (!category) continue;
        if (folders.has(category)) {
            throw new DriveManifestError("DUPLICATE_CATEGORY", `Duplicate folder for ${category}`);
        }
        folders.set(category, child);
    }

    for (const [category, folder] of folders) {
        const result = categories[category];
        result.folderId = folder.id;
        result.folderName = folder.name;
        const children = await listAll(client, folder.id);

        const add = (entry: DriveFileMetadata, subfolderId?: string): boolean => {
            if (entry.mimeType === SHORTCUT_MIME) {
                warnings.push({ code: "SHORTCUT_REJECTED", name: entry.name, category });
                return false;
            }
            if (!isSupportedFile(entry, category)) {
                warnings.push({ code: "UNSUPPORTED_FILE", name: entry.name, category });
                return false;
            }
            result.files.push({
                id: entry.id,
                name: entry.name,
                mimeType: entry.mimeType,
                category,
                size: Number(entry.size || 0) || 0,
                ...(entry.md5Checksum ? { md5Checksum: entry.md5Checksum } : {}),
                ...(subfolderId ? { subfolderId } : {}),
            });
            return true;
        };

        for (const file of children.filter((entry) => entry.mimeType !== FOLDER_MIME)) add(file);
        for (const sub of children.filter((entry) => entry.mimeType === FOLDER_MIME)) {
            const subChildren = await listAll(client, sub.id);
            let supported = 0;
            let unsupported = 0;
            let totalSizeBytes = 0;
            for (const entry of subChildren.filter((candidate) => candidate.mimeType !== FOLDER_MIME)) {
                if (add(entry, sub.id)) {
                    supported += 1;
                    totalSizeBytes += Number(entry.size || 0) || 0;
                } else {
                    unsupported += 1;
                }
            }
            for (const deep of subChildren.filter((entry) => entry.mimeType === FOLDER_MIME)) {
                warnings.push({ code: "NESTED_FOLDER_IGNORED", name: deep.name, category });
            }
            result.subcategories.push({ id: sub.id, name: sub.name, supportedFileCount: supported, unsupportedFileCount: unsupported, totalSizeBytes });
        }
        result.files.sort(naturalCompare);
        result.subcategories.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true, sensitivity: "base" }));
    }

    return { root: { id: root.id, name: root.name }, categories, warnings };
}

export interface SingleVideoSelection {
    video: DriveManifestFile;
    thumbnail?: DriveManifestFile;
}

/** Choose the single finished video (natural order) plus the optional thumbnail. */
export function selectSingleVideoSource(manifest: DriveFolderManifest): SingleVideoSelection {
    const video = manifest.categories.single_video.files[0];
    if (!video) {
        throw new DriveManifestError(
            "NO_FINISHED_VIDEO",
            "The single_video folder has no finished video (supported: mp4, mov, mkv, webm, m4v)",
        );
    }
    const thumbnail = manifest.categories.image.files[0];
    return { video, ...(thumbnail ? { thumbnail } : {}) };
}

async function readTextFile(client: DriveClient, file: DriveManifestFile): Promise<string> {
    const length = file.size > 0 ? Math.min(file.size, TEXT_READ_LIMIT) : TEXT_READ_LIMIT;
    const chunks: Buffer[] = [];
    let total = 0;
    for await (const chunk of await client.openStream(file.id, 0, length)) {
        total += chunk.byteLength;
        if (total > TEXT_READ_LIMIT) {
            throw new DriveManifestError("METADATA_TOO_LARGE", `Metadata file "${file.name}" exceeds the readable limit`);
        }
        chunks.push(Buffer.from(chunk));
    }
    return Buffer.concat(chunks).toString("utf8");
}

function numericPrefix(name: string): number | null {
    const match = /^(\d+)/.exec(name.trim());
    return match ? Number(match[1]) : null;
}

/** Deterministic lowest numeric prefix; unnumbered bundles follow numbered ones. */
function pickLowestNumberedBundle(files: DriveManifestFile[]): DriveManifestFile | null {
    const numbered = files.filter((file) => numericPrefix(file.name) !== null);
    if (numbered.length === 0) return files[0] ?? null;
    return numbered
        .slice()
        .sort((a, b) => {
            const left = numericPrefix(a.name) as number;
            const right = numericPrefix(b.name) as number;
            return left === right ? naturalCompare(a, b) : left - right;
        })[0];
}

function validationError(problems: SourceProblem[]): DriveManifestError {
    const [problem] = problems;
    return new DriveManifestError(problem.code, problem.message);
}

/**
 * Resolve the upload metadata from the selected folder tree. A numbered TXT
 * bundle wins over the legacy title/description folders. The result is always
 * validated with the shared limits before any download or upload begins.
 */
export async function resolveSourceMetadata(
    client: DriveClient,
    manifest: DriveFolderManifest,
): Promise<ResolvedSourceMetadata> {
    const bundle = pickLowestNumberedBundle(manifest.categories.txt.files);
    if (bundle) {
        const content = await readTextFile(client, bundle);
        const parsed = parseTxtBundleMetadata(content);
        const title = parseTxtBundleTitle(bundle.name);
        const resolved: ResolvedSourceMetadata = {
            title,
            description: parsed.content,
            tags: parsed.tags,
            metadataSource: "txt",
        };
        const problems = validateYouTubeMetadata(resolved);
        if (problems.length > 0) throw validationError(problems);
        return resolved;
    }

    const titleFile = manifest.categories.title.files[0];
    const descriptionFile = manifest.categories.description.files[0];
    const title = titleFile ? pickTitleLine(await readTextFile(client, titleFile)) ?? "" : "";
    const block = descriptionFile ? pickDescriptionBlock(await readTextFile(client, descriptionFile)) : null;
    const resolved: ResolvedSourceMetadata = {
        title,
        description: block?.content ?? "",
        tags: block?.tags ?? [],
        metadataSource: "legacy",
    };
    const problems = validateYouTubeMetadata(resolved);
    if (problems.length > 0) throw validationError(problems);
    return resolved;
}
