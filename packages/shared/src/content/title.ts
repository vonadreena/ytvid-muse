import { YOUTUBE_TITLE_MAX_LENGTH } from "../enums.ts";
export { YOUTUBE_TITLE_MAX_LENGTH } from "../enums.ts";

export interface TitleLineOverLimit {
    lineNumber: number;
    length: number;
    preview: string;
}

export interface TitleLineSummary {
    lineCount: number;
    maxLineLength: number;
    overLimitCount: number;
    overLimitLines: TitleLineOverLimit[];
}

/**
 * Inspect non-empty Title TXT lines with the same trimmed `.length` semantics
 * used by the YouTube uploader. Over-limit details are bounded for API previews.
 */
export function summarizeTitleLines(
    raw: string,
    maxLength = YOUTUBE_TITLE_MAX_LENGTH,
    maxDetails = 20,
): TitleLineSummary {
    let lineCount = 0;
    let maxLineLength = 0;
    let overLimitCount = 0;
    const overLimitLines: TitleLineOverLimit[] = [];

    raw.split(/\r?\n/).forEach((line, index) => {
        const trimmed = line.trim();
        if (!trimmed) return;
        lineCount += 1;
        maxLineLength = Math.max(maxLineLength, trimmed.length);
        if (trimmed.length > maxLength) {
            overLimitCount += 1;
            if (overLimitLines.length < maxDetails) {
                overLimitLines.push({
                    lineNumber: index + 1,
                    length: trimmed.length,
                    preview: trimmed.slice(0, 80),
                });
            }
        }
    });

    return { lineCount, maxLineLength, overLimitCount, overLimitLines };
}
