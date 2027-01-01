/** Shared result and pacing helpers for X device modules. */

import type { XDriver } from '../contracts.js';

/**
 * The real driver exposes `writesAllowed()` after launch (recorded app version
 * still matches the installed one). Callers must gate before reserving quota,
 * because `sendComposer` sits after `commitIntent`. Unknown drivers are
 * assumed permissive here; their own `sendComposer` gate still applies.
 */
export function driverAllowsWrites(driver: XDriver): boolean {
    const probe = driver as XDriver & { writesAllowed?: () => boolean };
    return typeof probe.writesAllowed === 'function' ? probe.writesAllowed() : true;
}

export interface XActionRunResult {
    outcome: 'sent' | 'ambiguous' | 'not_sent' | 'skipped';
    reason?: string;
    /** The caller must halt the device worker (readback mismatch, unknown send). */
    halt?: boolean;
}

/** Resolves early when the execution is stopped; never rejects. */
export function sleep(milliseconds: number, signal: AbortSignal): Promise<void> {
    if (signal.aborted || milliseconds <= 0) return Promise.resolve();
    return new Promise((resolve) => {
        const timer = setTimeout(() => {
            signal.removeEventListener('abort', onAbort);
            resolve();
        }, milliseconds);
        const onAbort = () => {
            clearTimeout(timer);
            resolve();
        };
        signal.addEventListener('abort', onAbort, { once: true });
    });
}

export function stopped(signal: AbortSignal): boolean {
    return signal.aborted;
}

export function readbackMismatchReason(readback: string | null, intended: string): string {
    if (readback === null) return '读不到发帖器完整文本，已取消发送';
    if (readback !== intended) return '发帖器回读与原文不一致，已取消发送';
    return '未知回读错误';
}
