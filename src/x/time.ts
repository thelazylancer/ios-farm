/** Shanghai calendar helpers shared by the X strategy, policy, and store.
 *
 * Quota days are always Shanghai days, regardless of the host zone. Strategy
 * windows default to Asia/Shanghai but may name another IANA zone.
 */

export const X_DEFAULT_TIMEZONE = 'Asia/Shanghai';

const shanghaiPartsFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: X_DEFAULT_TIMEZONE,
    hourCycle: 'h23',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
});

function shanghaiParts(moment: Date): Record<string, string> {
    const map: Record<string, string> = {};
    for (const part of shanghaiPartsFormatter.formatToParts(moment)) map[part.type] = part.value;
    return map;
}

/** `YYYY-MM-DD` in Shanghai. The quota key for posts, replies, and likes. */
export function shanghaiDay(moment: Date): string {
    return new Intl.DateTimeFormat('en-CA', {
        timeZone: X_DEFAULT_TIMEZONE,
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
    }).format(moment);
}

/** `HH:MM:SS` in Shanghai, for logs and worker cards. */
export function shanghaiClock(moment: Date): string {
    const map = shanghaiParts(moment);
    const hour = Number(map.hour) === 24 ? '00' : map.hour;
    return `${hour}:${map.minute}:${map.second}`;
}

/** Hour of day (0–23) in Shanghai. */
export function shanghaiHour(moment: Date): number {
    const hour = Number(shanghaiParts(moment).hour);
    return hour === 24 ? 0 : hour;
}

/** Hour of day (0–23) in an IANA zone. Unknown zones fall back to Shanghai. */
export function hourInTimeZone(moment: Date, timeZone: string | undefined): number {
    if (!timeZone || timeZone === X_DEFAULT_TIMEZONE) return shanghaiHour(moment);
    try {
        const hour = Number(new Intl.DateTimeFormat('en-US', {
            timeZone,
            hourCycle: 'h23',
            hour: '2-digit',
        }).format(moment));
        return hour === 24 ? 0 : hour;
    } catch {
        return shanghaiHour(moment);
    }
}

/** True when Intl understands the zone name. */
export function isValidTimeZone(timeZone: string): boolean {
    try {
        new Intl.DateTimeFormat('en-US', { timeZone });
        return true;
    } catch {
        return false;
    }
}
