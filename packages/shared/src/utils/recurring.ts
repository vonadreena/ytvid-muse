/**
 * Compute the next publish time for a recurring schedule.
 *
 * Daily/weekly rule: the hour:minute comes from the original
 * publishAt time, NOT from config.timeSlot. Only the DATE is incremented.
 * Custom intervals advance by elapsed hours (approved Muse correction).
 *
 * Returns the next Date, or null if the schedule has ended
 * (after_count exhausted, or past until_date).
 */

export interface RecurringConfig {
    frequency: "daily" | "weekly" | "custom";
    intervalHours?: number;
    weekdays?: number[];   // 0=Sun, 1=Mon, ..., 6=Sat
    timeSlot: string;      // "HH:MM" (used only for initial creation, not for cycling)
    endMode: "never" | "after_count" | "until_date";
    endValue?: number | string;
}

/**
 * Get the current date/time parts in a specific timezone.
 */
function getTimezoneDate(date: Date, timezone: string) {
    const formatter = new Intl.DateTimeFormat("en-US", {
        timeZone: timezone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
        hour: "2-digit",
        minute: "2-digit",
        second: "2-digit",
        hour12: false,
        weekday: "short",
    });
    const parts = formatter.formatToParts(date);
    const get = (type: string) => parts.find(p => p.type === type)?.value ?? "0";

    const weekdayStr = get("weekday");
    const weekdayMap: Record<string, number> = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };

    return {
        year: parseInt(get("year"), 10),
        month: parseInt(get("month"), 10),
        day: parseInt(get("day"), 10),
        hour: parseInt(get("hour"), 10),
        minute: parseInt(get("minute"), 10),
        weekday: weekdayMap[weekdayStr] ?? 0,
    };
}

/**
 * Get the UTC offset in minutes for a given timezone at a given date.
 * Uses a reference point (noon UTC on the same day) to avoid midnight-crossing issues.
 */
function getTimezoneOffsetMinutes(year: number, month: number, day: number, timezone: string): number {
    // Create noon UTC on the target day — avoids midnight-crossing edge cases
    const noonUtc = new Date(Date.UTC(year, month - 1, day, 12, 0, 0));
    const noonTz = getTimezoneDate(noonUtc, timezone);

    // offset = (timezone hour at noon UTC) - 12
    // Example: Asia/Jakarta at noon UTC → 19:00 WIB → offset = +7 hours = +420 minutes
    const noonTzMinutes = noonTz.hour * 60 + noonTz.minute;
    const noonUtcMinutes = 12 * 60;
    return noonTzMinutes - noonUtcMinutes;
}

/**
 * Build a UTC Date from date parts in a specific timezone.
 * E.g. "19:10 on 2026-02-25 in Asia/Jakarta" → 2026-02-25T12:10:00Z
 */
function buildDateInTimezone(
    year: number, month: number, day: number,
    hours: number, minutes: number,
    timezone: string
): Date {
    // Get the offset for this timezone on this day
    const offsetMinutes = getTimezoneOffsetMinutes(year, month, day, timezone);

    // Convert local time to UTC: UTC = local - offset
    const localMinutes = hours * 60 + minutes;
    const utcMinutes = localMinutes - offsetMinutes;

    // Build the UTC date
    const utcDate = new Date(Date.UTC(year, month - 1, day));
    utcDate.setUTCMinutes(utcMinutes);
    utcDate.setUTCSeconds(0);
    utcDate.setUTCMilliseconds(0);

    return utcDate;
}

/**
 * Compute the next publish time based on the recurrence rule.
 *
 * @param now - Current time (used as the base for next calculation)
 * @param config - The recurring configuration
 * @param timezone - IANA timezone string (e.g. "Asia/Jakarta")
 * @param runCount - How many runs have completed so far (for after_count end mode)
 * @param originalPublishAt - The ORIGINAL publishAt time from the schedule.
 *        The hour:minute from this value is ALWAYS preserved. Only the date changes.
 * @returns The next publish Date, or null if schedule should stop
 */
export function computeNextPublishAt(
    now: Date,
    config: RecurringConfig,
    timezone: string,
    runCount: number = 0,
    originalPublishAt?: Date
): Date | null {
    // CRITICAL: Use the original publishAt hour:minute if provided.
    // This ensures the time NEVER changes unless the user manually edits it.
    // Fall back to config.timeSlot only if originalPublishAt is not available.
    let hours: number;
    let minutes: number;

    if (originalPublishAt) {
        const origTz = getTimezoneDate(originalPublishAt, timezone);
        hours = origTz.hour;
        minutes = origTz.minute;
    } else {
        [hours, minutes] = config.timeSlot.split(":").map(Number);
    }

    const nowTz = getTimezoneDate(now, timezone);

    let nextDate: Date;

    switch (config.frequency) {
        case "daily": {
            // Next day, same time (from original publishAt)
            const tomorrow = new Date(Date.UTC(nowTz.year, nowTz.month - 1, nowTz.day + 1));
            const tomorrowTz = getTimezoneDate(tomorrow, timezone);
            nextDate = buildDateInTimezone(
                tomorrowTz.year, tomorrowTz.month, tomorrowTz.day,
                hours, minutes, timezone
            );
            break;
        }

        case "weekly": {
            const weekdays = config.weekdays ?? [];
            if (weekdays.length === 0) {
                // No weekdays configured — fallback to 7 days later
                const future = new Date(Date.UTC(nowTz.year, nowTz.month - 1, nowTz.day + 7));
                const futureTz = getTimezoneDate(future, timezone);
                nextDate = buildDateInTimezone(
                    futureTz.year, futureTz.month, futureTz.day,
                    hours, minutes, timezone
                );
                break;
            }

            // Sort weekdays for consistent iteration
            const sortedDays = [...weekdays].sort((a, b) => a - b);
            const currentDay = nowTz.weekday;

            // Find the next matching weekday after today
            let daysToAdd = 0;
            let foundDay: number | null = null;

            for (const day of sortedDays) {
                if (day > currentDay) {
                    foundDay = day;
                    daysToAdd = day - currentDay;
                    break;
                }
            }

            if (foundDay === null) {
                // Wrap to next week — pick the first weekday
                daysToAdd = 7 - currentDay + sortedDays[0];
            }

            // Use Date.UTC arithmetic for proper date handling (avoids DST/time issues)
            const targetDate = new Date(Date.UTC(nowTz.year, nowTz.month - 1, nowTz.day + daysToAdd));
            const targetTz = getTimezoneDate(targetDate, timezone);
            nextDate = buildDateInTimezone(
                targetTz.year, targetTz.month, targetTz.day,
                hours, minutes, timezone
            );
            break;
        }

        case "custom": {
            const intervalHours = config.intervalHours ?? 24;
            // Approved Muse correction: custom intervals advance by elapsed hours.
            // Retaining the original clock time here can repeat a consumed instant.
            nextDate = new Date(now.getTime() + intervalHours * 60 * 60 * 1000);
            break;
        }

        default:
            return null;
    }

    // Check end conditions
    switch (config.endMode) {
        case "after_count": {
            const maxRuns = typeof config.endValue === "number"
                ? config.endValue
                : parseInt(String(config.endValue ?? "0"), 10);
            if (runCount >= maxRuns) return null;
            break;
        }

        case "until_date": {
            const endDate = new Date(String(config.endValue));
            if (nextDate > endDate) return null;
            break;
        }

        case "never":
        default:
            // No end — always continue
            break;
    }

    return nextDate;
}
