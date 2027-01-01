/**
 * Session orchestrator: identity check, read-only recovery, browse, then at
 * most one verified write per iteration.
 *
 * The session never sends anything itself; the focused modules own the
 * reserve → readback → intent → send sequence. A module returning
 * `halt: true` (readback mismatch or unknown send) ends the session with
 * `halted`, and the task is responsible for persisting the worker status.
 */

import type {
    XDeviceConfig,
    XDriver,
    XScreenKind,
    XSessionResult,
    XSessionRuntime,
    XSessionStore,
    XStrategyConfig,
} from '../contracts.js';
import { normalizeXHandle } from '../config.js';
import { decideXAction, inXWindow } from '../policy.js';
import { shanghaiDay } from '../time.js';
import { driverAllowsWrites, sleep, stopped, type XActionRunResult } from './actions.js';
import { createXBrowseModule } from './browse.js';
import { runXLikeAction } from './like.js';
import { runXPostAction } from './post.js';
import { runXReplyAction } from './reply.js';

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function comparableHandle(value: string | null): string {
    return value ? normalizeXHandle(value).toLowerCase() : '';
}

/** Prove the signed-in account before any write. Null/mismatch both fail closed. */
export async function verifyXAccount(
    driver: Pick<XDriver, 'readHandle'>,
    expectedHandle: string,
): Promise<{ ok: boolean; handle: string | null; reason?: string }> {
    let handle: string | null = null;
    try {
        handle = await driver.readHandle();
    } catch {
        handle = null;
    }
    const expected = comparableHandle(expectedHandle);
    const actual = comparableHandle(handle);
    if (!actual) {
        return { ok: false, handle, reason: '读不到 X 登录账号，无法确认身份，已停止' };
    }
    if (!expected || actual !== expected) {
        return {
            ok: false,
            handle,
            reason: `登录账号与配置不符（当前 ${handle}，配置 @${normalizeXHandle(expectedHandle)}），请手动处理`,
        };
    }
    return { ok: true, handle };
}

async function recoverToFeed(runtime: XSessionRuntime): Promise<{ ok: boolean; reason?: string }> {
    for (let attempt = 0; attempt < 3; attempt += 1) {
        if (stopped(runtime.signal)) return { ok: false };
        let screen: XScreenKind;
        try {
            screen = await runtime.driver.currentScreen();
        } catch {
            screen = 'unknown';
        }
        if (screen === 'feed') return { ok: true };
        if (screen === 'login') return { ok: false, reason: 'X 未登录，请先手动登录' };
        if (screen === 'composer') {
            try {
                await runtime.driver.cancelComposer();
            } catch {
                await runtime.log('界面停在发帖器，取消失败');
            }
        } else if (screen === 'unknown') {
            // The account drawer has no Back element and no navigation bar,
            // so a back tap leaves it open (and can burn minutes). Only a cold
            // restart reliably returns to the feed.
            try {
                await runtime.driver.relaunch();
            } catch {
                // The probe below decides whether recovery worked.
            }
        } else {
            try {
                await runtime.driver.tapBack();
            } catch {
                // Navigation is best effort; the loop retries.
            }
        }
        await sleep(700, runtime.signal);
    }
    try {
        await runtime.driver.relaunch();
    } catch {
        // Fall through to the failure result below.
    }
    await sleep(500, runtime.signal);
    try {
        if (await runtime.driver.currentScreen() === 'feed') return { ok: true };
    } catch {
        // Fall through.
    }
    return { ok: false, reason: '界面无法回到信息流，已停止自动操作' };
}

function capabilitySummary(config: XDeviceConfig, mode: 'auto' | 'browse'): string {
    if (mode === 'browse') return '只浏览：不发帖、不回帖、不点赞';
    const verification = config.verification ?? {};
    return [
        verification.composer?.verifiedAt ? '发帖已校验' : '发帖未校验',
        verification.reply?.verifiedAt ? '回帖已校验' : '回帖未校验',
        verification.like?.verifiedAt ? '点赞已校验' : '点赞未校验',
    ].join(' · ');
}

export async function runXSession(input: {
    driver: XDriver;
    config: XDeviceConfig;
    strategy: XStrategyConfig;
    accountId: string;
    deviceUdid: string;
    executionId: string;
    configRevision: number;
    store: XSessionStore;
    signal: AbortSignal;
    mode: 'auto' | 'browse';
    durationMinutes: number;
    log(line: string): Promise<void>;
    now?(): Date;
}): Promise<XSessionResult> {
    const now = input.now ?? (() => new Date());
    const startedAt = now();
    const deadline = startedAt.getTime() + input.durationMinutes * 60_000;

    let sessionId: string;
    try {
        ({ sessionId } = await input.store.startSession({
            accountId: input.accountId,
            executionId: input.executionId,
            configRevision: input.configRevision,
            now: startedAt,
        }));
    } catch (error) {
        await input.log(`创建 X 会话记录失败：${errorMessage(error)}`);
        return { outcome: 'failed', reason: '创建会话记录失败' };
    }

    let result: XSessionResult;
    try {
        result = await runSessionBody(input, sessionId, deadline, now);
    } catch (error) {
        result = input.signal.aborted
            ? { outcome: 'stopped' }
            : { outcome: 'failed', reason: errorMessage(error) };
    }

    try {
        await input.store.finishSession({
            sessionId,
            outcome: result.outcome,
            ...(result.reason ? { haltReason: result.reason } : {}),
            now: now(),
        });
    } catch (error) {
        await input.log(`写入 X 会话结果失败：${errorMessage(error)}`);
    }
    return result;
}

async function runSessionBody(
    input: Parameters<typeof runXSession>[0],
    sessionId: string,
    deadline: number,
    now: () => Date,
): Promise<XSessionResult> {
    const { driver, config, strategy, signal } = input;

    try {
        // Cold-start X for every session. A long-running X accumulates a
        // timeline accessibility tree that costs minutes per snapshot and has
        // wedged the app's main run loop mid-task; a fresh launch opens on the
        // feed with a small tree. Nothing is in flight yet, so this is safe.
        await driver.relaunch();
    } catch (error) {
        return { outcome: 'failed', reason: `启动 X 失败：${errorMessage(error)}` };
    }

    const identity = await verifyXAccount(driver, config.expectedHandle);
    if (!identity.ok) {
        await input.log(identity.reason ?? 'X 账号校验失败');
        return { outcome: 'halted', reason: identity.reason ?? 'X 账号校验失败' };
    }
    const writesAllowed = input.mode === 'auto' && driverAllowsWrites(driver);
    const capabilities = !writesAllowed
        ? '应用版本未校验或已变化，本场只浏览'
        : capabilitySummary(config, input.mode);
    await input.log(`X 会话开始（${input.mode}，上限 ${input.durationMinutes} 分钟）：${capabilities}`);

    const runtime: XSessionRuntime = {
        driver,
        config,
        strategy,
        accountId: input.accountId,
        deviceUdid: input.deviceUdid,
        executionId: input.executionId,
        configRevision: input.configRevision,
        sessionId,
        store: input.store,
        signal,
        mode: input.mode,
        log: input.log,
        now,
    };

    const browse = createXBrowseModule({ runtime });
    const composerVerified = Boolean(config.verification?.composer?.verifiedAt);
    const replyVerified = composerVerified && Boolean(config.verification?.reply?.verifiedAt);
    // Design §7.3: when the composer cannot be read back exactly, the device
    // is browse-only; liking is not exempt just because its own selector matched.
    const likeVerified = composerVerified && Boolean(config.verification?.like?.verifiedAt);

    while (true) {
        if (stopped(signal)) return { outcome: 'stopped' };
        const moment = now();
        if (moment.getTime() >= deadline) return { outcome: 'completed' };
        if (!inXWindow(moment, strategy)) {
            await input.log('已离开策略时段，会话结束');
            return { outcome: 'completed' };
        }

        let screen: XScreenKind;
        try {
            screen = await driver.currentScreen();
        } catch (error) {
            return { outcome: 'failed', reason: `读取界面失败：${errorMessage(error)}` };
        }
        if (screen === 'login') {
            await input.log('X 未登录，会话停止');
            return { outcome: 'halted', reason: 'X 未登录，请先手动登录' };
        }
        if (screen !== 'feed') {
            const recovered = await recoverToFeed(runtime);
            if (stopped(signal)) return { outcome: 'stopped' };
            if (!recovered.ok) {
                return recovered.reason
                    ? { outcome: 'halted', reason: recovered.reason }
                    : { outcome: 'stopped' };
            }
        }

        // Browse every iteration. A write only happens after a successful,
        // stop-checked browse step.
        try {
            await browse.step();
        } catch (error) {
            return stopped(signal)
                ? { outcome: 'stopped' }
                : { outcome: 'failed', reason: `浏览失败：${errorMessage(error)}` };
        }
        if (stopped(signal)) return { outcome: 'stopped' };

        if (!writesAllowed) continue;

        let counts = { post: 0, comment: 0, like: 0 };
        try {
            counts = await input.store.dayCounts({ accountId: input.accountId, day: shanghaiDay(now()) });
        } catch (error) {
            await input.log(`读取今日配额失败，本轮只浏览：${errorMessage(error)}`);
            continue;
        }
        const decision = decideXAction({ now: now(), counts, strategy, roll: Math.random() });
        if (decision === 'browse') continue;
        if (decision === 'post' && !composerVerified) continue;
        if (decision === 'comment' && !replyVerified) continue;
        if (decision === 'like' && !likeVerified) continue;

        let actionResult: XActionRunResult;
        try {
            actionResult = decision === 'post'
                ? await runXPostAction(runtime)
                : decision === 'comment'
                    ? await runXReplyAction(runtime)
                    : await runXLikeAction(runtime);
        } catch (error) {
            return stopped(signal)
                ? { outcome: 'stopped' }
                : { outcome: 'failed', reason: `动作失败：${errorMessage(error)}` };
        }

        try {
            counts = await input.store.dayCounts({ accountId: input.accountId, day: shanghaiDay(now()) });
        } catch (error) {
            await input.log(`刷新今日配额失败：${errorMessage(error)}`);
        }
        await input.log(`动作 ${decision}：${actionResult.outcome}${actionResult.reason ? `（${actionResult.reason}）` : ''}`);
        if (actionResult.halt) {
            return { outcome: 'halted', reason: actionResult.reason ?? '写操作已停止' };
        }
        if (stopped(signal)) return { outcome: 'stopped' };
        await sleep(1_000, signal);
    }
}
