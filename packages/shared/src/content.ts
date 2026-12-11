import { YOUTUBE_TITLE_MAX_LENGTH } from "./enums.ts";

/** Metadata parsed from one numbered Description block. */
export type DescriptionMetadata = { content: string; tags: string[] };
export type DescriptionBlock = { marker: number; content: string };

const TAGS_MARKER = /^[ \t]*YOUTUBE STUDIO TAGS:[ \t]*(.*)$/im;

/** Normalize tags for the upload payload (comma/newline separated, deduped). */
export function parseYouTubeTags(value: string): string[] {
    const seen = new Set<string>();
    return value
        .split(/[,\r\n]+/)
        .map((tag) => tag.trim())
        .filter((tag) => {
            if (!tag) return false;
            const key = tag.toLocaleLowerCase();
            if (seen.has(key)) return false;
            seen.add(key);
            return true;
        });
}

function countTagRows(value: string): number {
    return value.split(/\r?\n/).map((tag) => tag.trim()).filter(Boolean).length;
}

function splitDescriptionTagSection(content: string): { content: string; tagsSection: string | null } {
    const match = TAGS_MARKER.exec(content);
    if (!match) return { content: content.trim(), tagsSection: null };
    const description = content.slice(0, match.index).trim();
    const inlineTags = match[1] || "";
    const sectionStart = match.index + match[0].length;
    const trailingTags = content.slice(sectionStart);
    return { content: description, tagsSection: [inlineTags, trailingTags].filter(Boolean).join("\n") };
}

export function parseDescriptionMetadata(content: string): DescriptionMetadata {
    const parsed = splitDescriptionTagSection(content);
    return { content: parsed.content, tags: parsed.tagsSection === null ? [] : parseYouTubeTags(parsed.tagsSection) };
}

/** Derive a txt bundle title from its filename: drop extension, one leading integer and separator. */
export function parseTxtBundleTitle(fileName: string): string {
    const stem = fileName.replace(/\.[^./\\]+$/, "").trim();
    return stem.replace(/^\d+\s*[-–—._]\s*/, "").trim();
}

/** Tokenize the tags section of a txt bundle; hashtag-only rows split on whitespace. */
export function parseTxtBundleTags(section: string): string[] {
    const tokens = section
        .split(/[,\r\n]+/)
        .map((token) => token.trim())
        .filter(Boolean);
    const expanded = tokens.flatMap((token) => {
        const words = token.split(/\s+/).filter(Boolean);
        if (words.length > 0 && words.every((word) => /^#\S+$/.test(word))) {
            return words.map((word) => word.replace(/^#+/, ""));
        }
        return /^#\S+$/.test(token) ? [token.replace(/^#+/, "")] : [token];
    });
    return parseYouTubeTags(expanded.join("\n"));
}

export function parseTxtBundleMetadata(content: string): DescriptionMetadata {
    const parsed = splitDescriptionTagSection(content);
    return { content: parsed.content, tags: parsed.tagsSection === null ? [] : parseTxtBundleTags(parsed.tagsSection) };
}

export function countTxtBundleTagRows(content: string): number {
    const parsed = splitDescriptionTagSection(content);
    return parsed.tagsSection === null ? 0 : countTagRows(parsed.tagsSection);
}

/** Parse all numbered Description blocks using the same marker rule as upload. */
export function parseDescriptionBlocks(raw: string): DescriptionBlock[] {
    const markerRegex = /^[\ufeff \t]*\[\s*(\d+)\s*\](?=\s|$)/gm;
    const markers: Array<{ index: number; end: number; marker: number }> = [];
    let match: RegExpExecArray | null;
    while ((match = markerRegex.exec(raw)) !== null) {
        markers.push({ index: match.index, end: match.index + match[0].length, marker: Number(match[1]) });
    }
    return markers.map((current, index) => {
        const afterMarker = raw.slice(current.end);
        const leadingWhitespace = afterMarker.match(/^[ \t]*(?:\r?\n)?/)?.[0] || "";
        const start = current.end + leadingWhitespace.length;
        const end = index + 1 < markers.length ? markers[index + 1].index : raw.length;
        return { marker: current.marker, content: raw.slice(start, end).trim() };
    });
}

export function parseDescriptionMetadataBlocks(raw: string): DescriptionMetadata[] {
    return parseDescriptionBlocks(raw).map((block) => parseDescriptionMetadata(block.content));
}

export function countDescriptionTags(raw: string): number {
    return parseDescriptionBlocks(raw).reduce((total, block) => {
        const match = TAGS_MARKER.exec(block.content);
        if (!match) return total;
        const inlineTags = match[1] || "";
        const sectionStart = match.index + match[0].length;
        const trailingTags = block.content.slice(sectionStart);
        return total + countTagRows([inlineTags, trailingTags].filter(Boolean).join("\n"));
    }, 0);
}

export function countDescriptionItems(raw: string): number {
    return parseDescriptionBlocks(raw).filter((block) => parseDescriptionMetadata(block.content).content.trim().length > 0).length;
}

export function countTitleItems(raw: string): number {
    return raw.split(/\r?\n/).map((value) => value.trim()).filter(Boolean).length;
}

export interface TitleLineSummary {
    lineCount: number;
    maxLineLength: number;
    overLimitCount: number;
    overLimitLines: Array<{ lineNumber: number; length: number; preview: string }>;
}

export function summarizeTitleLines(raw: string, maxLength = YOUTUBE_TITLE_MAX_LENGTH, maxDetails = 20): TitleLineSummary {
    let lineCount = 0;
    let maxLineLength = 0;
    let overLimitCount = 0;
    const overLimitLines: TitleLineSummary["overLimitLines"] = [];
    raw.split(/\r?\n/).forEach((line, index) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        lineCount += 1;
        maxLineLength = Math.max(maxLineLength, trimmed.length);
        if (trimmed.length > maxLength) {
            overLimitCount += 1;
            if (overLimitLines.length < maxDetails) {
                overLimitLines.push({ lineNumber: index + 1, length: trimmed.length, preview: trimmed.slice(0, 80) });
            }
        }
    });
    return { lineCount, maxLineLength, overLimitCount, overLimitLines };
}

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
