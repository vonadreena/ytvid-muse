/** Metadata parsed from one numbered Description block. */
export type DescriptionMetadata = {
    content: string;
    tags: string[];
};

/** One numbered Description block before its optional tags section is parsed. */
export type DescriptionBlock = {
    marker: number;
    content: string;
};
/**
 * Normalize tags for the upload payload. Comma/newline-separated values are
 * kept for backward compatibility with the existing YouTube upload path.
 */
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

/** Count non-empty tag rows without splitting commas inside a row. */
function countTagRows(value: string): number {
    return value.split(/\r?\n/).map((tag) => tag.trim()).filter(Boolean).length;
}

/** Split a Description body into its text and optional tags section. */
function splitDescriptionTagSection(content: string): { content: string; tagsSection: string | null } {
    const marker = /^[ \t]*YOUTUBE STUDIO TAGS:[ \t]*(.*)$/im;
    const match = marker.exec(content);
    if (!match) return { content: content.trim(), tagsSection: null };

    const description = content.slice(0, match.index).trim();
    const inlineTags = match[1] || "";
    const sectionStart = match.index + match[0].length;
    const trailingTags = content.slice(sectionStart);
    return {
        content: description,
        tagsSection: [inlineTags, trailingTags].filter(Boolean).join("\n"),
    };
}

/** Parse one numbered Description block and its optional tags section. */
export function parseDescriptionMetadata(content: string): DescriptionMetadata {
    const parsed = splitDescriptionTagSection(content);
    return {
        content: parsed.content,
        tags: parsed.tagsSection === null ? [] : parseYouTubeTags(parsed.tagsSection),
    };
}

/**
 * Derive a txt bundle title from its filename: remove the extension, then one
 * leading integer and its immediately following separator.
 */
export function parseTxtBundleTitle(fileName: string): string {
    const stem = fileName.replace(/\.[^./\\]+$/, "").trim();
    return stem.replace(/^\d+\s*[-–—._]\s*/, "").trim();
}

/**
 * Tokenize the tags section of a txt bundle. Comma/newline-separated values
 * are kept, while hashtag tokens are split on whitespace and lose their `#`.
 */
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

/** Parse a txt bundle body into its description and bundle-style tags. */
export function parseTxtBundleMetadata(content: string): DescriptionMetadata {
    const parsed = splitDescriptionTagSection(content);
    return {
        content: parsed.content,
        tags: parsed.tagsSection === null ? [] : parseTxtBundleTags(parsed.tagsSection),
    };
}

/**
 * Count non-empty tag rows in a txt bundle, matching the legacy Description
 * tag badge: commas inside one row do not create additional rows.
 */
export function countTxtBundleTagRows(content: string): number {
    const parsed = splitDescriptionTagSection(content);
    return parsed.tagsSection === null ? 0 : countTagRows(parsed.tagsSection);
}

/** Parse all numbered Description blocks using the same marker rule as upload. */
export function parseDescriptionBlocks(raw: string): DescriptionBlock[] {
    const blocks: DescriptionBlock[] = [];
    const markerRegex = /^[\ufeff \t]*\[\s*(\d+)\s*\](?=\s|$)/gm;
    const markers: Array<{ index: number; end: number; marker: number }> = [];

    let match: RegExpExecArray | null;
    while ((match = markerRegex.exec(raw)) !== null) {
        markers.push({ index: match.index, end: match.index + match[0].length, marker: Number(match[1]) });
    }

    for (let index = 0; index < markers.length; index++) {
        const current = markers[index];
        const afterMarker = raw.slice(current.end);
        const leadingWhitespace = afterMarker.match(/^[ \t]*(?:\r?\n)?/)?.[0] || "";
        const start = current.end + leadingWhitespace.length;
        const end = index + 1 < markers.length ? markers[index + 1].index : raw.length;
        blocks.push({ marker: current.marker, content: raw.slice(start, end).trim() });
    }

    return blocks;
}

/** Parse all Description blocks with their per-item tags. */
export function parseDescriptionMetadataBlocks(raw: string): DescriptionMetadata[] {
    return parseDescriptionBlocks(raw).map((block) => parseDescriptionMetadata(block.content));
}

/**
 * Count tag rows available in a Description source. Each non-empty line in a
 * `YOUTUBE STUDIO TAGS:` section counts once; commas inside the line do not
 * create additional rows.
 */
export function countDescriptionTags(raw: string): number {
    return parseDescriptionBlocks(raw).reduce((total, block) => {
        const marker = /^[ \t]*YOUTUBE STUDIO TAGS:[ \t]*(.*)$/im;
        const match = marker.exec(block.content);
        if (!match) return total;
        const inlineTags = match[1] || "";
        const sectionStart = match.index + match[0].length;
        const trailingTags = block.content.slice(sectionStart);
        return total + countTagRows([inlineTags, trailingTags].filter(Boolean).join("\n"));
    }, 0);
}

/** Count numbered Description items whose content is non-empty after tags are removed. */
export function countDescriptionItems(raw: string): number {
    return parseDescriptionBlocks(raw)
        .filter((block) => parseDescriptionMetadata(block.content).content.trim().length > 0)
        .length;
}

/** Count title lines using the same simple line semantics as the worker. */
export function countTitleItems(raw: string): number {
    return raw.split(/\r?\n/).map((value) => value.trim()).filter(Boolean).length;
}
