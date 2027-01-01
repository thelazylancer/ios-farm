/**
 * Posting: generate (or accept) text, reserve quota, open the composer, type,
 * read the composer back **exactly**, commit intent, then send.
 *
 * The readback comparison is `readback === intended` with no trimming, case
 * folding, substring match, or newline normalisation. A null or mismatched
 * readback cancels the draft, releases the reservation as `not_sent`, and
 * tells the caller to halt.
 */

import { XDriverError, type XSessionRuntime } from '../contracts.js';
import { postMessages } from '../model.js';
import {
    readbackMismatchReason,
    stopped,
    type XActionRunResult,
} from './actions.js';
import { generateXParagraph } from './writer.js';

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

async function cancelBestEffort(runtime: XSessionRuntime): Promise<void> {
    try {
        await runtime.driver.cancelComposer();
    } catch {
        await runtime.log('取消 X 草稿失败，请人工检查发帖器');
    }
}

/**
 * Errors that prove the send tap never happened. `sendComposer` raises only
 * these two before its first tap; every other failure stays ambiguous.
 */
function clearlyNotSent(error: unknown): boolean {
    return error instanceof XDriverError
        && ['unverified', 'ui_not_found'].includes(error.code);
}

async function choosePostText(
    runtime: XSessionRuntime,
    provided: string | undefined,
): Promise<{ text?: string; reason?: string }> {
    const maxChars = runtime.strategy.post.maxChars;
    const generate = () => generateXParagraph(
        runtime,
        postMessages(runtime.config.personaText, runtime.config.postPromptText),
    );

    let text = provided ?? await generate();
    if (!text) return { reason: '文本生成失败' };
    if (provided === undefined && text.length > maxChars) {
        await runtime.log(`生成文本 ${text.length} 字超过 ${maxChars} 字上限，重新生成一次`);
        text = await generate();
        if (!text) return { reason: '重新生成失败' };
    }
    if (!text.trim()) return { reason: '文本为空' };
    if (text.length > maxChars) return { reason: `文本 ${text.length} 字超过 ${maxChars} 字上限` };
    return { text };
}

export async function runXPostAction(
    runtime: XSessionRuntime,
    input: { text?: string } = {},
): Promise<XActionRunResult> {
    if (stopped(runtime.signal)) return { outcome: 'skipped', reason: '已停止' };

    const chosen = await choosePostText(runtime, input.text);
    if (!chosen.text) {
        await runtime.log(`发帖跳过：${chosen.reason}`);
        return { outcome: 'skipped', reason: chosen.reason };
    }
    const text = chosen.text;

    // A stop during generation must not open the composer.
    if (stopped(runtime.signal)) return { outcome: 'skipped', reason: '已停止' };

    // Reserve before the composer opens: an unverified draft must never eat a
    // quota slot, and a session must never start typing without a reservation.
    const reserved = await runtime.store.reserveAction({
        sessionId: runtime.sessionId,
        accountId: runtime.accountId,
        deviceUdid: runtime.deviceUdid,
        action: 'post',
        cap: runtime.strategy.post.cap,
        now: runtime.now(),
    });
    if (!reserved) {
        await runtime.log('发帖跳过：配额已满或有未完成的发送');
        return { outcome: 'skipped', reason: '配额已满或有未完成的发送' };
    }
    const tickId = reserved.tickId;
    const release = async (reason: string): Promise<void> => {
        try {
            await runtime.store.release({ tickId, reason, now: runtime.now() });
        } catch (error) {
            await runtime.log(`释放发帖配额失败：${errorMessage(error)}`);
        }
    };

    // A stop between the reservation and the composer must release the slot.
    if (stopped(runtime.signal)) {
        await release('已停止');
        return { outcome: 'not_sent', reason: '已停止' };
    }

    try {
        await runtime.driver.openComposer();
    } catch (error) {
        await release('打开发帖器失败');
        return { outcome: 'not_sent', reason: `打开发帖器失败：${errorMessage(error)}` };
    }

    try {
        await runtime.driver.typeComposer(text);
    } catch (error) {
        await cancelBestEffort(runtime);
        await release('写入发帖器失败');
        return { outcome: 'not_sent', reason: `写入发帖器失败：${errorMessage(error)}` };
    }

    let readback: string | null;
    try {
        readback = await runtime.driver.readComposer();
    } catch {
        readback = null;
    }
    if (readback !== text) {
        await cancelBestEffort(runtime);
        await release('回读不一致');
        const reason = readbackMismatchReason(readback, text);
        await runtime.log(`发帖取消：${reason}`);
        return { outcome: 'not_sent', reason, halt: true };
    }

    // A stop during typing/readback must not continue into an intent or a tap.
    if (stopped(runtime.signal)) {
        await cancelBestEffort(runtime);
        await release('已停止');
        return { outcome: 'not_sent', reason: '已停止' };
    }

    try {
        await runtime.store.commitIntent({ tickId, text, readback, now: runtime.now() });
    } catch (error) {
        await cancelBestEffort(runtime);
        await release('记录发送意图失败');
        return { outcome: 'not_sent', reason: `记录发送意图失败：${errorMessage(error)}`, halt: true };
    }

    // The tap has not happened yet, so a stop here can close the intent as
    // provably unsent instead of leaving an ambiguous row.
    if (stopped(runtime.signal)) {
        await cancelBestEffort(runtime);
        try {
            await runtime.store.completeUnsent({ tickId, reason: '已停止', now: runtime.now() });
        } catch (storeError) {
            await runtime.log(`关闭未发送记录失败：${errorMessage(storeError)}`);
        }
        return { outcome: 'not_sent', reason: '已停止' };
    }

    try {
        await runtime.driver.sendComposer();
    } catch (error) {
        if (clearlyNotSent(error)) {
            await cancelBestEffort(runtime);
            try {
                await runtime.store.completeUnsent({
                    tickId, reason: `发送入口不可用：${errorMessage(error)}`, now: runtime.now(),
                });
            } catch (storeError) {
                await runtime.log(`关闭未发送记录失败：${errorMessage(storeError)}`);
            }
            return { outcome: 'not_sent', reason: errorMessage(error) };
        }
        try {
            await runtime.store.completeSend({ tickId, outcome: 'ambiguous', now: runtime.now() });
        } catch (storeError) {
            await runtime.log(`记录发送结果失败：${errorMessage(storeError)}`);
        }
        await runtime.log('发帖结果不明，按 ambiguous 记录，不重发');
        return { outcome: 'ambiguous', reason: '发送结果不明，已停止自动发送', halt: true };
    }

    // Design §6.3: counted only when the composer closed AND the post is
    // visible. Unreadable or absent text proves nothing, so it stays ambiguous.
    let visible = false;
    try {
        visible = await runtime.driver.confirmTextVisible(text);
    } catch {
        visible = false;
    }
    if (!visible) {
        try {
            await runtime.store.completeSend({ tickId, outcome: 'ambiguous', now: runtime.now() });
        } catch (storeError) {
            await runtime.log(`记录发送结果失败：${errorMessage(storeError)}`);
        }
        await runtime.log('发帖后页面上看不到帖子，按 ambiguous 记录，不重发');
        return { outcome: 'ambiguous', reason: '发送后无法确认帖子已出现，已停止自动发送', halt: true };
    }

    try {
        await runtime.store.completeSend({ tickId, outcome: 'sent', now: runtime.now() });
    } catch (error) {
        await runtime.log(`发送成功但账本写入失败：${errorMessage(error)}`);
        return { outcome: 'sent', reason: '发送成功但账本写入失败' };
    }
    await runtime.log('发帖已发送，回读与页面出现均已确认');
    return { outcome: 'sent' };
}
