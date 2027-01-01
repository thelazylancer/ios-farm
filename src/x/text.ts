/** Text shapes the X writer and device modules share. */

/** Collapse a model answer into one whitespace-separated paragraph, or nothing. */
export function singleParagraph(value: string | null): string | null {
    if (typeof value !== 'string') return null;
    return value.split(/\s+/).filter(Boolean).join(' ') || null;
}
