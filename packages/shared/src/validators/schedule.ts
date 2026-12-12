// Focused extraction from the reference schedule validator; see source-provenance.md.
import { z } from "zod";

const driveFileIdSchema = z.string()
    .min(1)
    .max(256)
    .regex(/^[A-Za-z0-9_-]+$/, "Invalid Google Drive folder ID");

const driveFolderUrlSchema = z.string().url().superRefine((value, ctx) => {
    try {
        const url = new URL(value);
        const parts = url.pathname.split("/").filter(Boolean);
        const folderId = parts[2];
        if (url.protocol !== "https:" || url.hostname !== "drive.google.com"
            || parts[0] !== "drive" || parts[1] !== "folders" || !folderId || parts.length !== 3
            || !/^[A-Za-z0-9_-]+$/.test(folderId)) {
            ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Use a Google Drive folder URL" });
        }
    } catch {
        ctx.addIssue({ code: z.ZodIssueCode.custom, message: "Use a Google Drive folder URL" });
    }
});

const categoryConfigSchema = z.object({
    assetIds: z.array(z.string().uuid()).default([]),
    order: z.enum(["random", "sequential"]).default("random"),
    deleteAfterUse: z.boolean().default(false),
    count: z.number().int().min(1).optional(), // only for video & audio
    subCategoryId: z.string().uuid().optional(), // restrict local pool to one subcategory
    driveSubfolderId: driveFileIdSchema.optional(), // restrict Full Drive pool to one direct child
});

export const singleVideoSourceConfigSchema = z.object({
    videoSourceMode: z.literal("single_video"),
    fullDrive: z.object({ folderUrl: driveFolderUrlSchema, driveAccountId: z.string().uuid() }),
    video: categoryConfigSchema.optional(),
    thumbnail: categoryConfigSchema.optional(),
    title: categoryConfigSchema.optional(),
    description: categoryConfigSchema.optional(),
}).strict();

export const recurringConfigSchema = z.object({
    frequency: z.enum(["daily", "weekly", "custom"]),
    intervalHours: z.number().int().min(1).optional(),
    weekdays: z.array(z.number().int().min(0).max(6)).optional(),
    timeSlot: z.string().regex(/^\d{2}:\d{2}$/, "Time must be HH:mm"),
    endMode: z.enum(["never", "after_count", "until_date"]),
    endValue: z.union([z.number(), z.string()]).optional(),
});

export const createScheduleSchema = z.object({
    // Step 1: Channel & Name
    channelId: z.string().uuid(),
    name: z.string().min(1, "Schedule name is required").max(200),

    // Step 2: Source Files
    sourceConfig: singleVideoSourceConfigSchema,

    // Step 4: YouTube Metadata
    ytTags: z.array(z.string()).default([]),
    ytVisibility: z.enum(["public", "unlisted", "private"]).default("public"),
    ytCategoryId: z.string().default("22"),
    ytMadeForKids: z.boolean().default(false),
    ytAiGenerated: z.boolean().default(false),
    ytPlaylistName: z.string().max(150).optional(),

    // Step 5: Publish Timing
    publishAt: z.string().datetime({ message: "publishAt must be ISO 8601 datetime" }),
    timezone: z.string().default("UTC"),
    publishMode: z.enum(["one_time", "recurring"]).default("recurring"),
    recurringConfig: recurringConfigSchema.default({
        frequency: "daily",
        timeSlot: "08:00",
        endMode: "never",
    }),

    // Upload strategy
    uploadStrategy: z.enum(["immediate", "before_publish"]).default("immediate"),

}).strict();

// Partial edits never apply creation defaults. Validate the merged owned record
// with createScheduleSchema at the persistence boundary before execution.
export const updateScheduleSchema = createScheduleSchema.partial();
export type SingleVideoSourceConfig = z.infer<typeof singleVideoSourceConfigSchema>;
export type CreateScheduleInput = z.infer<typeof createScheduleSchema>;
export type UpdateScheduleInput = z.infer<typeof updateScheduleSchema>;

/** Required at API/worker boundaries, including for persisted legacy rows. */
export function assertSingleVideoMode(mode: unknown): asserts mode is "single_video" {
    if (mode !== "single_video") {
        throw Object.assign(new Error("sourceMode must be explicitly single_video"), { code: "UNSUPPORTED_SOURCE_MODE" });
    }
}

/** Source tags are authoritative even when explicitly empty; undefined falls back. */
export function resolveUploadTags(pickedTags: string[] | undefined, ytTags: string[] = []): string[] {
    return pickedTags === undefined ? ytTags : pickedTags;
}
