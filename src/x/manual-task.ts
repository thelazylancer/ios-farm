import { readFile } from 'node:fs/promises';
import { isAbsolute } from 'node:path';

import type { JsonObject, TaskExecutionResult } from '../types.js';
import { normalizeXHandle } from './config.js';
import type { XQuotaAction, XSessionStore, XStrategyConfig } from './contracts.js';
import { readbackMismatchReason, stopped } from './device/actions.js';
import type { StepReport as PageReport } from './device/iph-flow.js';
import type { Options, ReviewedQuoteDraft } from './device/iph-screen.js';
import { isPageWrite, stayedOnCard, type PageCommand } from './page-command.js';
import { isPagePublicationAction, verifiedPublication } from './page-proof.js';
import { sha256, XCommandError } from './repository.js';

type PageDispatch = (udid: string, command: PageCommand, options: {
    signal: AbortSignal;
    expectedHandle: string;
    appVersion: string;
    beforeSubmit(readback: string): Promise<void>;
    detailVisit?: object;
    actorVisit?: Options['actorVisit'];
    reviewedQuoteDraft?: ReviewedQuoteDraft;
    recordCandidate?(id: string): Promise<void>;
}) => Promise<PageReport>;

interface PageAccount {
    accountId: string;
    expectedHandle: string;
    bindingVersion: number;
    configRevision: number;
    strategy: XStrategyConfig;
}

export type ManualDetailVisits = Map<string, { scope: string; key?: object; actorVisit?: Options['actorVisit'] }>;

interface ManualPageRuntime {
    deviceUdid: string;
    detailVisits?: ManualDetailVisits;
    executionId: string;
    account: PageAccount;
    store: XSessionStore;
    signal: AbortSignal;
    log(line: string): Promise<void>;
    halt(reason: string): Promise<void>;
    readVersion(udid: string): Promise<string | null>;
    readVerification(): Promise<unknown>;
    assertReadDispatchAllowed(): Promise<void>;
    assertDeviceActive(): Promise<void>;
    dispatch: PageDispatch;
    now(): Date;
}

/** The general device API can replace pluginData, so it cannot attest an iph entry. */
export async function readHostIphVerification(): Promise<unknown> {
    const filename = process.env.X_IPH_VERIFICATION_FILE;
    if (!filename || !isAbsolute(filename)) throw new Error('未配置宿主 iph 真机校验文件（X_IPH_VERIFICATION_FILE）');
    try {
        return JSON.parse(await readFile(filename, 'utf8')) as unknown;
    } catch {
        throw new Error('无法读取宿主 iph 真机校验文件');
    }
}

function record(value: unknown): Record<string, unknown> | undefined {
    return value !== null && typeof value === 'object' && !Array.isArray(value)
        ? value as Record<string, unknown> : undefined;
}

function sameHandle(left: unknown, right: string): boolean {
    const expected = normalizeXHandle(right).toLowerCase();
    return typeof left === 'string' && !!expected && normalizeXHandle(left).toLowerCase() === expected;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** Quotas aggregate related writes, independently of capability and reversal checks. */
function pageQuotaAction(command: PageCommand): XQuotaAction {
    if (['follow', 'unfollow', 'profileFollow', 'profileUnfollow'].includes(command.action)) return 'follow';
    if (command.action === 'publish' || command.action === 'quote'
        || (command.action === 'delete' && !command.commentId)) return 'post';
    if (command.action === 'comment' || command.action === 'reply'
        || (command.action === 'delete' && !!command.commentId)) return 'comment';
    if (command.action === 'like' || command.action === 'unlike' || command.action === 'commentLike'
        || command.action === 'repost' || command.action === 'unrepost'
        || command.action === 'bookmark' || command.action === 'unbookmark') return 'like';
    throw new Error('不是有效的 X 写操作');
}

/** Forward/undo commands share a probe entry, while distinct UI operations keep their own entry. */
function pageCapabilityKey(command: PageCommand): string {
    if (command.start === 'current') {
        if (command.action === 'commentLike' && command.via === 'thread') return 'current:commentLikeThread';
        if (command.action === 'reply' && command.via === 'thread') return 'current:replyThread';
        return `current:${command.action}`;
    }
    if (command.via === 'card') {
        if (command.action !== 'comment' || command.source !== 'profile') throw new Error('该卡片入口只用于他人主页评论');
        return 'commentCard';
    }
    if (command.via === 'reviewedDraft') {
        if (command.action !== 'quote' || command.source !== 'detail') throw new Error('人工确认仅用于详情页引用草稿');
        return 'quoteReviewedDraft';
    }
    if (command.via === 'thread') {
        if (command.action !== 'delete' || command.source !== 'detail' || !command.commentId || !command.commentBody?.trim()) {
            throw new Error('独立评论删除入口参数不完整');
        }
        return 'deleteThread';
    }
    if (command.via === 'menu') {
        // A calibrated direct control says nothing about whether its Press opens
        // a non-writing menu. Never borrow one path's verification for the other.
        if (command.action === 'repost' || command.action === 'unrepost') return 'repostMenu';
        if (command.action === 'quote') return 'quoteMenu';
        if (command.action === 'unfollow' || command.action === 'profileUnfollow') return `${command.action}Menu`;
        throw new Error('该操作不支持菜单入口');
    }
    if (command.action === 'unlike') return 'like';
    if (command.action === 'unfollow') return 'follow';
    if (command.action === 'profileUnfollow') return 'profileFollow';
    if (command.action === 'unrepost') return 'repost';
    if (command.action === 'unbookmark') return 'bookmark';
    if (command.action === 'publish') {
        if (!command.mediaPath) return 'post';
        if (command.mediaType === 'image') return 'postImage';
        if (command.mediaType === 'video') return 'postVideo';
        throw new Error('附件必须指定图片或视频类型');
    }
    return command.action;
}

type CapabilityInput = {
    verification: unknown;
    deviceUdid: string;
    account: PageAccount;
    appVersion: string;
    command: PageCommand;
    now: Date;
};

/** A capability is tied to one exact device, binding, version, and entry. */
export function pageWriteCap(input: CapabilityInput): number {
    return pageWriteGrant(input).cap;
}

function pageWriteGrant(input: CapabilityInput): { cap: number; reviewedQuoteDraft?: ReviewedQuoteDraft } {
    const { verification, deviceUdid, account, appVersion, command, now } = input;
    const matches = Array.isArray(verification)
        ? verification.map(record).filter((entry) => entry?.deviceUdid === deviceUdid) : [];
    const evidence = matches.length === 1 ? matches[0] : undefined;
    if (!evidence || evidence.bindingVersion !== account.bindingVersion || !sameHandle(evidence.expectedHandle, account.expectedHandle)) {
        throw new Error('此设备和当前 X 绑定没有独立 iph 校验证据');
    }
    if (evidence.appVersion !== appVersion) throw new Error('X 实装版本与 iph 校验版本不符');
    const keyAction = pageCapabilityKey(command);
    const key = `${command.source}:${keyAction}`;
    const entries = record(evidence.entries);
    const entry = entries && Object.hasOwn(entries, key) ? record(entries[key]) : undefined;
    const verifiedAt = entry?.verifiedAt;
    const stamped = typeof verifiedAt === 'string'
        && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,3})?(?:Z|[+-]\d{2}:\d{2})$/.test(verifiedAt);
    const time = stamped ? Date.parse(verifiedAt) : NaN;
    if (!Number.isFinite(time) || time > now.getTime()) throw new Error(`iph 入口 ${key} 未校验`);

    const logical = pageQuotaAction(command);
    if (command.via === 'reviewedDraft') {
        const { editorSha256, expiresAt } = entry ?? {};
        if (typeof editorSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(editorSha256)
            || typeof expiresAt !== 'number' || !Number.isSafeInteger(expiresAt)
            || expiresAt <= now.getTime() || expiresAt - time > 15 * 60_000
            || entry?.configRevision !== account.configRevision || entry?.postId !== command.postId
            || !command.handle || !sameHandle(entry?.handle, command.handle)
            || !command.text || entry?.textSha256 !== sha256(command.text)) {
            throw new Error('人工确认已过期，或与此引用草稿任务不匹配');
        }
        return { cap: account.strategy.post.cap, reviewedQuoteDraft: { editorSha256, expiresAt } };
    }
    if (logical === 'follow') {
        const cap = evidence.followDailyCap;
        return { cap: typeof cap === 'number' && Number.isInteger(cap) && cap >= 1 && cap <= 10 ? cap : 0 };
    }
    if (logical === 'like') return { cap: account.strategy.like.cap };
    if (logical === 'comment') return { cap: account.strategy.reply.cap };
    if (logical === 'post') return { cap: account.strategy.post.cap };
    throw new Error('不是有效的 X 写操作');
}

function writeIntent(command: PageCommand, strategy: XStrategyConfig): {
    action: XQuotaAction;
    text: string;
    targetFingerprint: string;
    evidence: JsonObject;
} {
    const { action, source, postId, originId, originCommentId, originHandle, commentId, commentHandle, handle, text, reversesExecutionId } = command;
    const targetHandle = normalizeXHandle(handle ?? '').toLowerCase();
    const evidence: JsonObject = {
        action, source,
        ...(command.start ? { start: command.start } : {}),
        ...(command.via ? { via: command.via } : {}),
        ...(postId ? { postId } : {}),
        ...(originId ? { originId } : {}),
        ...(originCommentId ? { originCommentId } : {}),
        ...(originHandle ? { originHandle: normalizeXHandle(originHandle).toLowerCase() } : {}),
        ...(commentId ? { commentId } : {}),
        ...(commentHandle ? { commentHandle: normalizeXHandle(commentHandle).toLowerCase() } : {}),
        ...(targetHandle ? { handle: targetHandle } : {}),
        ...(reversesExecutionId ? { reversesExecutionId } : {}),
    };
    const quotaAction = pageQuotaAction(command);
    if (quotaAction === 'follow') {
        const profileAction = action === 'profileFollow' || action === 'profileUnfollow';
        const followedHandle = profileAction ? normalizeXHandle(commentHandle ?? handle ?? '').toLowerCase() : targetHandle;
        if (!followedHandle) throw new Error('关注需要指定目标账号');
        const direction = action === 'unfollow' || action === 'profileUnfollow' ? 'unfollow' : 'follow';
        return { action: quotaAction, text: '', targetFingerprint: sha256(JSON.stringify([direction, followedHandle])), evidence };
    }
    if (action === 'publish') {
        if (!text?.trim() && !command.mediaPath) throw new Error('发帖必须提供非空文案或附件');
        const fingerprint = command.mediaPath ? command.mediaSha256 ?? '' : '';
        if (command.mediaPath && !/^[a-f\d]{64}$/.test(fingerprint)) throw new Error('附件缺少有效的 SHA-256 指纹');
        return {
            action: quotaAction, text: text ?? '',
            targetFingerprint: sha256(JSON.stringify(['post', text ?? '', fingerprint])),
            evidence: { ...evidence, ...(fingerprint && command.mediaType ? { mediaSha256: fingerprint, mediaType: command.mediaType } : {}) },
        };
    }
    if (!postId) throw new Error('写操作需要指定主帖 ID');
    if (['like', 'unlike', 'commentLike', 'repost', 'unrepost', 'bookmark', 'unbookmark'].includes(action)) {
        // Keep the historical forward fingerprints while separating each undo from its write.
        const fingerprintAction = action === 'commentLike' ? 'like' : action;
        return { action: quotaAction, text: '', targetFingerprint: sha256(JSON.stringify([fingerprintAction, commentId ?? postId])), evidence };
    }
    if (action === 'delete') {
        const commentBody = command.via === 'thread' ? command.commentBody : undefined;
        return {
            action: quotaAction, text: commentBody ?? '',
            targetFingerprint: sha256(JSON.stringify(['delete', postId, commentId ?? postId])),
            evidence: commentBody ? { ...evidence, commentBodySha256: sha256(commentBody) } : evidence,
        };
    }
    if (action !== 'comment' && action !== 'reply' && action !== 'quote') throw new Error('不是有效的 X 写操作');
    const parentId = action === 'reply' ? commentId : postId;
    if (!parentId) throw new Error('楼中回复必须指定父评论 ID');
    if (!text?.trim() || text.length > strategy.reply.maxChars) {
        throw new Error(`评论或回复必须提供非空文案，且不超过 ${strategy.reply.maxChars} 字`);
    }
    return {
        action: quotaAction, text,
        targetFingerprint: sha256(JSON.stringify([action, postId, parentId, text])),
        evidence: { ...evidence, parentId },
    };
}

function confirmedSocial(c: PageCommand, data: Record<string, unknown> | undefined, actor: string) {
    const proof = record(data?.evidence);
    if (!proof || data?.source !== c.source || proof.id !== c.postId || proof.commentId !== c.commentId) return false;
    if (c.action === 'follow') return proof.change === 'follow→following' && sameHandle(proof.handle, c.handle!);
    if (proof.change !== 'unliked→liked') return false;
    return c.action === 'like' || !!c.commentId && typeof proof.commentHandle === 'string'
        && /^@?[A-Za-z0-9_]{1,15}$/.test(proof.commentHandle) && !sameHandle(proof.commentHandle, actor)
        && (!c.commentHandle || sameHandle(proof.commentHandle, c.commentHandle));
}

async function logSafely(runtime: ManualPageRuntime, line: string): Promise<void> {
    await runtime.log(line).catch(() => {});
}

async function taskResult(runtime: ManualPageRuntime, report: PageReport, wasStopped = false): Promise<TaskExecutionResult> {
    // This log is the result channel of the generic scheduler; do not put action
    // credentials or raw readback into the report.
    const { step, outcome, reason, ok } = report;
    let line: string;
    try { line = JSON.stringify(report); } catch { line = JSON.stringify({ step, outcome, reason, ok }); }
    await logSafely(runtime, line);
    const success = report.ok && (report.outcome === 'verified' || report.outcome === 'noop');
    return {
        exitCode: success ? 0 : 1,
        stopped: !success && report.outcome !== 'ambiguous' && (wasStopped || stopped(runtime.signal)),
        ...(success ? {} : { error: `${report.outcome}: ${report.reason}` }),
    };
}

function stopCheck(signal: AbortSignal): void {
    if (stopped(signal)) throw new XCommandError('stopped', '已停止');
}

function reportFor(command: PageCommand, outcome: PageReport['outcome'], reason: string): PageReport {
    return { step: command.action, outcome, reason, ok: outcome === 'verified' || outcome === 'noop' };
}

// A driver hint cannot survive a conflicting final verdict or authorize another task.
function finalContinuation(c: PageCommand, result: PageReport, entered: boolean): PageReport['continuation'] {
    const data = record(result.data), diag = record(data?.diagnostics);
    if (result.step !== c.action || data?.start !== 'current' || data.source !== c.source || !diag
        || diag.input === 'unknown' || diag.recovered && diag.recoveryInput !== 'sent') return 'stop';
    if (result.continuation === 'continue' && result.ok && result.outcome === 'verified') return 'continue';
    if (result.continuation !== 'skip' || entered) return 'stop';
    if (result.ok && result.outcome === 'noop' && record(data.evidence)?.skipped === 'stayedOnCard') {
        return stayedOnCard(c, diag, data.evidence) ? 'skip' : 'stop';
    }
    if (diag.input !== 'none' || diag.sentCount !== 0) return 'stop';
    if (result.ok && result.outcome === 'noop') return 'skip';
    return !result.ok && result.outcome === 'not_sent' && c.source === 'home' && c.action === 'follow'
        && data.unavailable === 'directFollow' ? 'skip' : 'stop';
}

export async function runManualPageAction(runtime: ManualPageRuntime, command: PageCommand): Promise<TaskExecutionResult> {
    const { signal, store, account, deviceUdid, now } = runtime;
    const writing = isPageWrite(command);
    const social = command.start === 'current' && ['like', 'follow', 'commentLike'].includes(command.action);
    // Consume even on a rejected task. Only an adjacent, successful navigation
    // can leave a live reference; no task payload or execution log can seed it.
    const previous = runtime.detailVisits?.get(deviceUdid);
    runtime.detailVisits?.delete(deviceUdid);
    const report = (outcome: PageReport['outcome'], reason: string) => reportFor(command, outcome, reason);
    let sessionId: string | undefined;
    let tickId: string | undefined;
    let result: PageReport;
    const submit: {
        failure?: { error: unknown };
        entered: boolean;
        dispatchSettled: boolean;
        intent: 'none' | 'committing' | 'recorded';
        authorised: boolean;
        mismatch: boolean;
    } = { entered: false, dispatchSettled: false, intent: 'none', authorised: false, mismatch: false };
    let wasStopped = false;
    let prepared: ReturnType<typeof writeIntent> | undefined;
    try {
        stopCheck(signal);
        if (account.configRevision !== command.configRevision) throw new Error('X 配置已变化，任务作废');
        const appVersion = await runtime.readVersion(deviceUdid);
        if (!appVersion) throw new Error('无法确认 X 实装版本');
        stopCheck(signal);
        const scope = JSON.stringify([account.accountId, account.bindingVersion, account.configRevision, account.expectedHandle, appVersion]);
        const prior = previous?.scope === scope ? previous : undefined;
        const current = command.start === 'current';
        const entering = current && (command.action === 'open' && command.source !== 'self' && command.handle
            || command.action === 'thread' && command.commentHandle);
        const continuing = current && command.source === 'detail' && (writing || command.action === 'preview' && command.postId);
        const detailVisit = entering ? {} : continuing ? prior?.key : undefined;
        const carryActor = entering || current && (command.action === 'profile'
            || command.source === 'detail' && command.action === 'back' && !!prior?.key);
        const actorVisit: Options['actorVisit'] = current && command.action === 'verifyActor' ? {}
            : carryActor || social ? prior?.actorVisit : undefined;
        if (social && !actorVisit) throw new Error('缺少相邻任务的登录账号证明');
        if (current && command.action === 'commentLike' && !command.commentId) {
            // Pin the observed ID before computing the quota fingerprint. Never reserve the root as a fallback.
            const commentId = actorVisit?.commentId;
            if (!commentId || !/^[1-9]\d{0,19}$/.test(commentId) || commentId === command.postId || !detailVisit) {
                throw new Error('当前详情没有可确认的未点赞评论，未换页');
            }
            command = { ...command, commentId };
        }
        prepared = writing ? writeIntent(command, account.strategy) : undefined;
        const capability = async () => pageWriteGrant({
            verification: await runtime.readVerification(), deviceUdid, account, appVersion, command, now: now(),
        });
        let grant: ReturnType<typeof pageWriteGrant> = { cap: 0 };
        if (prepared) {
            grant = await capability();
            const { cap } = grant;
            if (cap <= 0) throw new Error('该写操作的配额为零');
            stopCheck(signal);
            const session = await store.startSession({ accountId: account.accountId, executionId: runtime.executionId, configRevision: account.configRevision, now: now() });
            sessionId = session.sessionId;
            const reserved = await store.reserveAction({
                now: now(), sessionId, accountId: account.accountId, deviceUdid, action: prepared.action, cap,
                pageAction: {
                    executionId: runtime.executionId,
                    bindingVersion: account.bindingVersion,
                    targetFingerprint: prepared.targetFingerprint,
                    evidence: { ...prepared.evidence, appVersion },
                },
            });
            if (!reserved) throw new Error('配额已用完，或有未决 X 写入；未执行');
            tickId = reserved.tickId;
        } else {
            // The USB version probe may take several seconds. Recheck before iph navigation.
            await runtime.assertReadDispatchAllowed();
        }
        stopCheck(signal);
        let candidateLogged = false;
        result = await runtime.dispatch(deviceUdid, command, {
            signal, expectedHandle: account.expectedHandle, appVersion, detailVisit, actorVisit,
            ...(grant.reviewedQuoteDraft ? { reviewedQuoteDraft: grant.reviewedQuoteDraft } : {}),
            // Save the first new numeric row before an author check can open a sheet
            // or the session can stop. This is never used as sentResult or undo authority.
            recordCandidate: async id => {
                if (candidateLogged || !submit.authorised || submit.dispatchSettled || !/^[1-9]\d{14,19}$/.test(id)
                    || !['publish', 'quote', 'comment', 'reply'].includes(command.action)) return;
                candidateLogged = true;
                await logSafely(runtime, JSON.stringify({ step: command.action, candidateStatusId: id, verified: false }));
            },
            beforeSubmit: async (readback) => {
                try {
                    if (!prepared || !tickId || submit.entered) throw new Error('没有可用的 X 写入预占，或意图已提交');
                    submit.entered = true;
                    stopCheck(signal);
                    if (readback !== prepared.text) {
                        submit.mismatch = true;
                        throw new Error(readbackMismatchReason(readback, prepared.text));
                    }
                    await runtime.assertDeviceActive();
                    if (await runtime.readVersion(deviceUdid) !== appVersion) throw new Error('X 版本或 iph 写入授权已变更');
                    const currentGrant = await capability();
                    if (currentGrant.cap !== grant.cap
                        || currentGrant.reviewedQuoteDraft?.editorSha256 !== grant.reviewedQuoteDraft?.editorSha256
                        || currentGrant.reviewedQuoteDraft?.expiresAt !== grant.reviewedQuoteDraft?.expiresAt) {
                        throw new Error('iph 写入授权已变更');
                    }
                    stopCheck(signal);
                    if (submit.dispatchSettled || submit.failure) throw new Error('驱动未等待同一个写入闸门');
                    submit.intent = 'committing';
                    await store.commitIntent({ tickId, text: prepared.text, readback, now: now() });
                    submit.intent = 'recorded';
                    stopCheck(signal);
                    if (submit.dispatchSettled || submit.failure) throw new Error('驱动未等待同一个写入闸门');
                    submit.authorised = true;
                } catch (error) {
                    submit.failure ??= { error };
                    throw error;
                }
            },
        });
        if (!writing && (detailVisit && entering || actorVisit) && result.ok && result.outcome === 'verified'
            && result.step === command.action && !stopped(signal)
            && record(record(result.data)?.evidence)?.bodyAvailable !== false
            && (result.continuation === undefined || finalContinuation(command, result, submit.entered) === 'continue')) {
            runtime.detailVisits?.set(deviceUdid, { scope, key: detailVisit, actorVisit });
        }
    } catch (error) {
        wasStopped = error instanceof XCommandError && error.code === 'stopped';
        result = report(writing ? 'not_sent' : 'failed', errorMessage(error));
        // A thrown driver error after it was allowed to tap is never proof of no send.
        if (submit.authorised) result = report('ambiguous', `提交结果不明：${errorMessage(error)}`);
    } finally {
        submit.dispatchSettled = true;
    }

    if (submit.failure && !submit.authorised) {
        wasStopped ||= submit.failure.error instanceof XCommandError && submit.failure.error.code === 'stopped';
        result = report(writing ? 'not_sent' : 'failed', errorMessage(submit.failure.error));
    }
    const data = record(result.data);
    const deletion = command.action === 'delete' && command.via === 'thread' ? record(data?.evidence) : undefined;
    const mediaPasteUnconfirmed = command.action === 'publish' && !!command.mediaPath && !result.ok
        && result.step === command.action && data?.source === command.source && data.mediaPasteUnconfirmed === true;
    if (writing) {
        if (submit.authorised && (submit.failure || result.step !== command.action
            || (data?.source !== undefined && data.source !== command.source)
            || result.ok !== (result.outcome === 'verified') || !['verified', 'not_sent', 'ambiguous'].includes(result.outcome))) {
            result = report('ambiguous', `提交后没有可信的发送结论：${result.reason}`);
        } else if (submit.authorised && result.outcome === 'verified' && social && !confirmedSocial(command, data, account.expectedHandle)) {
            result = report('ambiguous', '提交后未确认同一目标的点赞或关注状态变化，未重试');
        } else if (submit.authorised && result.outcome === 'verified' && isPagePublicationAction(command.action)
            && (!prepared || !verifiedPublication(prepared.evidence, data?.evidence))) {
            result = report('ambiguous', '提交后新记录的身份、正文、父级、引用或附件证明不完整，未重发');
        } else if (submit.authorised && result.outcome === 'verified' && command.action === 'delete' && command.via === 'thread'
            && (deletion?.deletedId !== command.commentId || deletion?.commentId !== command.commentId
                || deletion?.parentId !== command.postId || deletion?.ownerVerified !== true)) {
            result = report('ambiguous', '删除后没有同一评论及直接父级的证明，未重发');
        } else if (!submit.authorised && result.outcome === 'verified') {
            result = report('failed', '驱动未通过发送闸门，不接受其成功报告');
        } else if (!submit.authorised && result.outcome === 'ambiguous' && !mediaPasteUnconfirmed) {
            result = report('not_sent', `未通过发送闸门：${result.reason}`);
        }
    }

    let settlementFailed = false;
    if (tickId) {
        try {
            if (submit.authorised && result.outcome !== 'not_sent') {
                const sent = result.outcome === 'verified';
                await store.completeSend({ tickId, outcome: sent ? 'sent' : 'ambiguous', pageResult: sent ? data?.evidence : undefined, now: now() });
            } else if (submit.intent === 'recorded') {
                await store.completeUnsent({ tickId, reason: result.reason, now: now() });
            } else if (submit.intent === 'committing') {
                // No tap was authorised, but the commit may have succeeded before
                // returning a connection error. Only transitions allowed by the
                // current stage may clear the reservation.
                try {
                    await store.completeUnsent({ tickId, reason: result.reason, now: now() });
                } catch {
                    await store.release({ tickId, reason: result.reason, now: now() });
                }
            } else {
                await store.release({ tickId, reason: result.reason, now: now() });
            }
        } catch (error) {
            settlementFailed = true;
            await logSafely(runtime, `X 写入账本结算失败：${errorMessage(error)}`);
            if (submit.authorised && result.outcome !== 'not_sent') {
                result = report('ambiguous', '发送意图已记录，但无法确认账本结算；请核对账本，不重试');
            }
        }
    }
    if (sessionId) {
        const success = result.ok && (result.outcome === 'verified' || result.outcome === 'noop');
        const halt = result.outcome === 'ambiguous' || submit.mismatch;
        if (halt) await runtime.halt(result.reason).catch((error) => logSafely(runtime, `X 停止状态写入失败：${errorMessage(error)}`));
        await store.finishSession({
            sessionId, now: now(),
            outcome: halt ? 'halted' : success ? 'completed' : (wasStopped || stopped(signal)) ? 'stopped' : 'failed',
            ...(!success ? { haltReason: result.reason } : {}),
        }).catch((error) => {
            settlementFailed = true;
            return logSafely(runtime, `X 手动会话结算失败：${errorMessage(error)}`);
        });
    }
    if (command.start === 'current') {
        const continuation = settlementFailed || wasStopped || stopped(signal) ? 'stop' : finalContinuation(command, result, submit.entered);
        result = { ...result, continuation };
    }
    return taskResult(runtime, result, wasStopped);
}
