import { fail, pass, sameHandle, type XResult } from './types.js';

export const statusId = (value: string | undefined): value is string => typeof value === 'string' && /^[1-9]\d{14,19}$/.test(value);

/** The account and the independently observed page stack, not just a status ID. */
export type DeletionContext = { actor: string; stack: string; pid: number } & (
    { kind: 'post'; targetId: string; parentId?: never }
    | { kind: 'comment'; targetId: string; parentId: string }
);

export function sameDeletionContext(expected: DeletionContext, actual: DeletionContext): boolean {
    return statusId(expected.targetId) && expected.targetId === actual.targetId && expected.kind === actual.kind
        && (expected.kind === 'comment' ? statusId(expected.parentId) && expected.parentId !== expected.targetId
            && expected.parentId === actual.parentId : expected.kind === 'post' && actual.parentId === undefined && expected.parentId === undefined)
        && sameHandle(expected.actor, actual.actor) && !!expected.stack.trim() && expected.stack === actual.stack
        && Number.isSafeInteger(expected.pid) && expected.pid > 0 && expected.pid === actual.pid;
}

export type DeletionReadback = {
    /** Observed from the readback, never filled from the command on a page that has lost its identity. */
    context: DeletionContext;
    marker: { kind: 'status-tombstone'; statusId: string } | { kind: 'unavailable' | 'toast' | 'missing' | 'count' | 'unknown' };
    targetStillPresent: boolean;
};

/** A dedicated retained deletion marker must name this target in this context. */
export function deletionConfirmed(before: DeletionContext, after: DeletionReadback | undefined): XResult {
    if (!after || !sameDeletionContext(before, after.context)) return fail('删除后无法核对同一页面上下文');
    if (after.targetStillPresent !== false) return fail('删除后仍能读到目标');
    if (after.marker.kind !== 'status-tombstone' || after.marker.statusId !== before.targetId) {
        return fail('页面没有对应此目标的明确已删除标记');
    }
    return pass();
}
