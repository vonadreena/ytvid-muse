export interface NextScheduleNameInput {
    currentName: string;
    previousChannelTitle?: string | null;
    nextChannelTitle: string;
    isEditing: boolean;
}

/**
 * Resolves the schedule name after a channel click. New schedules adopt the
 * channel title only while the name is empty or still equals the previously
 * auto-filled channel title; manual names and edited schedules are preserved.
 */
export function nextScheduleName(input: NextScheduleNameInput): string {
    if (input.isEditing) return input.currentName;
    const current = input.currentName.trim();
    if (!current) return input.nextChannelTitle;
    const previous = String(input.previousChannelTitle || "").trim();
    if (previous && current === previous) return input.nextChannelTitle;
    return input.currentName;
}
