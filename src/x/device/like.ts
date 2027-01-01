/**
 * Liking: only on an already-liked=false post, only with a verified like
 * control, and only once. The driver binds one control for the before-read,
 * the tap, and the after-read; a stale control is `unknown` and is never
 * replaced by a fresh global query. There is no send ambiguity for a like, but
 * an unconfirmed state change is recorded and never retried.
 */

import { XUnverifiedError, type XSessionRuntime } from '../contracts.js';
import { stopped, type XActionRunResult } from './actions.js';

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

async function readLikedSafe(runtime: XSessionRuntime): Promise<boolean | null> {
    try {
        return await runtime.driver.readLiked();
    } catch {
        return null;
    }
}

export async function runXLikeAction(runtime: XSessionRuntime): Promise<XActionRunResult> {
    if (stopped(runtime.signal)) return { outcome: 'skipped', reason: '已停止' };

    // The home feed collapses its action bar out of the accessibility tree, so
    // the readable Like control lives on the post detail page. Open the post
    // once when the feed offers no state; an unproven detail page skips.
    let before = await readLikedSafe(runtime);
    if (before === null) {
        let opened = false;
        try {
            opened = (await runtime.driver.openPostDetail()) !== null;
        } catch {
            opened = false;
        }
        if (opened) before = await readLikedSafe(runtime);
    }
    if (before === null) {
        await runtime.log('点赞跳过：读不到点赞状态');
        return { outcome: 'skipped', reason: '读不到点赞状态' };
    }
    if (before) {
        return { outcome: 'skipped', reason: '当前帖子已经点过赞' };
    }

    const reserved = await runtime.store.reserveAction({
        sessionId: runtime.sessionId,
        accountId: runtime.accountId,
        deviceUdid: runtime.deviceUdid,
        action: 'like',
        cap: runtime.strategy.like.cap,
        now: runtime.now(),
    });
    if (!reserved) {
        await runtime.log('点赞跳过：配额已满或有未完成动作');
        return { outcome: 'skipped', reason: '配额已满或有未完成动作' };
    }
    const tickId = reserved.tickId;

    // A pause during the pre-read or reservation must not reach the tap.
    if (stopped(runtime.signal)) {
        await runtime.store.release({ tickId, reason: '已停止', now: runtime.now() }).catch(() => {});
        return { outcome: 'not_sent', reason: '已停止' };
    }

    let outcome: 'liked' | 'already' | 'unchanged' | 'unknown';
    try {
        outcome = await runtime.driver.tapLike();
    } catch (error) {
        await runtime.store.release({ tickId, reason: '点赞失败', now: runtime.now() }).catch(() => {});
        await runtime.log(`点赞未执行：${errorMessage(error)}`);
        return {
            outcome: error instanceof XUnverifiedError ? 'skipped' : 'not_sent',
            reason: errorMessage(error),
        };
    }

    if (outcome === 'liked') {
        try {
            await runtime.store.completeObserved({ tickId, outcome: 'liked', now: runtime.now() });
        } catch (error) {
            await runtime.log(`点赞已确认但账本写入失败：${errorMessage(error)}`);
        }
        return { outcome: 'sent' };
    }

    // `already` means the bound control was already liked, so no tap was
    // issued. `unchanged`/`unknown` mean the tap may or may not have landed.
    // Record what was observed and never retry.
    const reason = outcome === 'already'
        ? '当前帖子已经点过赞'
        : outcome === 'unknown' ? '点赞状态读不到' : '点赞状态没有变化';
    try {
        await runtime.store.completeObserved({ tickId, outcome: 'idle', reason, now: runtime.now() });
    } catch (error) {
        await runtime.log(`点赞结果写入失败：${errorMessage(error)}`);
    }
    if (outcome === 'already') {
        return { outcome: 'skipped', reason };
    }
    await runtime.log('点赞未确认，记录后继续，不重复点击');
    return { outcome: 'not_sent', reason: '点赞状态未确认' };
}
