import { YOUTUBE_DESCRIPTION_MAX_LENGTH, YOUTUBE_TITLE_MAX_LENGTH } from "./enums.ts";

export interface SourceProblem {
    code: string;
    message: string;
}

/** Reasons a required source cannot be scheduled; empty means usable. */
export function validateYouTubeMetadata(input: { title: string; description: string }): SourceProblem[] {
    const problems: SourceProblem[] = [];
    const title = input.title.trim();
    if (!title) problems.push({ code: "TITLE_MISSING", message: "Title is required and cannot be empty." });
    else if (title.length > YOUTUBE_TITLE_MAX_LENGTH) {
        problems.push({
            code: "TITLE_TOO_LONG",
            message: `Title exceeds ${YOUTUBE_TITLE_MAX_LENGTH} characters (got ${title.length}). Shorten it in the source file.`,
        });
    }
    const description = input.description.trim();
    if (!description) problems.push({ code: "DESCRIPTION_MISSING", message: "Description is required and cannot be empty." });
    else if (description.length > YOUTUBE_DESCRIPTION_MAX_LENGTH) {
        problems.push({
            code: "DESCRIPTION_TOO_LONG",
            message: `Description exceeds ${YOUTUBE_DESCRIPTION_MAX_LENGTH} characters (got ${description.length}).`,
        });
    }
    return problems;
}

const DRIVE_FOLDER_PATH = /^\/drive\/(?:u\/\d+\/)?folders\/[A-Za-z0-9_-]+$/;

/** Extract the folder id from a canonical Google Drive folder URL. */
export function extractDriveFolderId(value: string): string | null {
    try {
        const url = new URL(value);
        const parts = url.pathname.split("/").filter(Boolean);
        const foldersIndex = parts.indexOf("folders");
        const id = foldersIndex >= 0 ? parts[foldersIndex + 1] : undefined;
        const canonical = url.protocol === "https:"
            && url.hostname === "drive.google.com"
            && DRIVE_FOLDER_PATH.test(url.pathname)
            && Boolean(id);
        return canonical && /^[A-Za-z0-9_-]+$/.test(id as string) ? (id as string) : null;
    } catch {
        return null;
    }
}

export function isValidDriveFolderUrl(value: string): boolean {
    return extractDriveFolderId(value) !== null;
}
