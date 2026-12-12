export * from "./content/description.ts";
export * from "./content/title.ts";
import { parseDescriptionMetadataBlocks, type DescriptionMetadata } from "./content/description.ts";

/** Pick the first non-empty title line, preserving source order. */
export function pickTitleLine(raw: string): string | null {
    return raw.split(/\r?\n/).map((line) => line.trim()).find(Boolean) ?? null;
}

/** Pick the first Description block whose content is non-empty. */
export function pickDescriptionBlock(raw: string): DescriptionMetadata | null {
    for (const block of parseDescriptionMetadataBlocks(raw)) {
        if (block.content.trim().length > 0) return block;
    }
    return null;
}
