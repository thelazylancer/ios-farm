/**
 * Replying: pick a target post (with a confidence floor), generate or accept
 * the reply, then the same reserve → type → exact readback → intent → send
 * sequence as posting.
 */

import { createHash } from 'node:crypto';

import { XDriverError, type XSessionRuntime } from '../contracts.js';
import { commentMessages } from '../model.js';
import {
    readbackMismatchReason,
    stopped,
    type XActionRunResult,
} from './actions.js';
import { generateXParagraph } from './writer.js';

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function targetHash(text: string): string {
    return createHash('sha256').update(text).digest('hex');
}

async function cancelBestEffort(runtime: XSessionRuntime): Promise<void> {
    try {
        await runtime.driver.cancelComposer();
    } catch {
        await runtime.log('取消 X 草稿失败，请人工检查回复器');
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

async function chooseTarget(
    runtime: XSessionRuntime,
    provided: string | undefined,
): Promise<{ text?: string; reason?: string }> {
    if (provided !== undefined) {
        const wanted = provided.trim();
        if (!wanted) return { reason: '目标帖文本为空' };
        // An explicit target must be the post the driver actually sees. There
        // is no UI affordance that selects an arbitrary post, so accepting a
        // target that is merely somewhere on the page would reply to whichever
        // post owns the first visible Reply control.
        let current: { text: string; confidence: number } | null = null;
        try {
            current = await runtime.driver.readCurrentPost();
        } catch {
            current = null;
        }
        if (!current || !current.text.trim()) return { reason: '读不到目标帖文本' };
        if (current.text.trim() !== wanted) {
            return { reason: '目标帖与当前页面上的帖子不一致' };
        }
        return { text: current.text };
    }
    let post: { text: string; confidence: number } | null = null;
    try {
        post = await runtime.driver.readCurrentPost();
    } catch {
        post = null;
    }
    if (!post || !post.text.trim()) return { reason: '读不到目标帖文本' };
    const min = runtime.strategy.reply.minTargetConfidence;
    if (post.confidence < min) {
        return { reason: `目标帖置信度 ${post.confidence.toFixed(2)} 低于阈值 ${min.toFixed(2)}` };
    }
    return { text: post.text };
}

async function chooseReplyText(
    runtime: XSessionRuntime,
    target: string,
    provided: string | undefined,
): Promise<{ text?: string; reason?: string }> {
    const maxChars = runtime.strategy.reply.maxChars;
    const generate = () => generateXParagraph(
        runtime,
        commentMessages(runtime.config.personaText, runtime.config.commentPromptText, target),
    );

    let text = provided ?? await generate();
    if (!text) return { reason: '回复生成失败' };
    if (provided === undefined && text.length > maxChars) {
        await runtime.log(`生成回复 ${text.length} 字超过 ${maxChars} 字上限，重新生成一次`);
        text = await generate();
        if (!text) return { reason: '重新生成失败' };
    }
    if (!text.trim()) return { reason: '回复文本为空' };
    if (text.length > maxChars) return { reason: `回复 ${text.length} 字超过 ${maxChars} 字上限` };
    return { text };
}

export async function runXReplyAction(
    runtime: XSessionRuntime,
    input: { targetText?: string; text?: string } = {},
): Promise<XActionRunResult> {
    if (stopped(runtime.signal)) return { outcome: 'skipped', reason: '已停止' };

    // The feed exposes neither the exact post text nor a Reply control: both
    // live on the post detail page. Open it first and refuse to continue when
    // the driver cannot prove which post is on screen.
    let detailOpen = false;
    try {
        detailOpen = (await runtime.driver.openPostDetail()) !== null;
    } catch {
        detailOpen = false;
    }
    if (!detailOpen) {
        await runtime.log('回帖跳过：无法打开并确认目标帖详情');
        return { outcome: 'skipped', reason: '无法打开并确认目标帖详情' };
    }

    const target = await chooseTarget(runtime, input.targetText);
    if (!target.text) {
        await runtime.log(`回帖跳过：${target.reason}`);
        return { outcome: 'skipped', reason: target.reason };
    }

    const chosen = await chooseReplyText(runtime, target.text, input.text);
    if (!chosen.text) {
        await runtime.log(`回帖跳过：${chosen.reason}`);
        return { outcome: 'skipped', reason: chosen.reason };
    }
    const text = chosen.text;

    // A stop during target reading or generation must not open the sheet.
    if (stopped(runtime.signal)) return { outcome: 'skipped', reason: '已停止' };

    const reserved = await runtime.store.reserveAction({
        sessionId: runtime.sessionId,
        accountId: runtime.accountId,
        deviceUdid: runtime.deviceUdid,
        action: 'comment',
        cap: runtime.strategy.reply.cap,
        now: runtime.now(),
    });
    if (!reserved) {
        await runtime.log('回帖跳过：配额已满或有未完成的发送');
        return { outcome: 'skipped', reason: '配额已满或有未完成的发送' };
    }
    const tickId = reserved.tickId;
    const release = async (reason: string): Promise<void> => {
        try {
            await runtime.store.release({ tickId, reason, now: runtime.now() });
        } catch (error) {
            await runtime.log(`释放回帖配额失败：${errorMessage(error)}`);
        }
    };

    // A stop between the reservation and the sheet must release the slot.
    if (stopped(runtime.signal)) {
        await release('已停止');
        return { outcome: 'not_sent', reason: '已停止' };
    }

    try {
        await runtime.driver.openReply();
    } catch (error) {
        await release('打开回复器失败');
        return { outcome: 'not_sent', reason: `打开回复器失败：${errorMessage(error)}` };
    }

    let targetVisible = false;
    try {
        targetVisible = await runtime.driver.verifyReplyTarget(target.text);
    } catch {
        targetVisible = false;
    }
    if (!targetVisible) {
        await cancelBestEffort(runtime);
        await release('回复目标不在页面上');
        await runtime.log('回帖取消：打开回复器后看不到目标帖');
        return { outcome: 'not_sent', reason: '打开回复器后看不到目标帖' };
    }

    try {
        await runtime.driver.typeComposer(text);
    } catch (error) {
        await cancelBestEffort(runtime);
        await release('写入回复器失败');
        return { outcome: 'not_sent', reason: `写入回复器失败：${errorMessage(error)}` };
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
        await runtime.log(`回帖取消：${reason}`);
        return { outcome: 'not_sent', reason, halt: true };
    }

    // A stop during typing/readback must not continue into an intent or a tap.
    if (stopped(runtime.signal)) {
        await cancelBestEffort(runtime);
        await release('已停止');
        return { outcome: 'not_sent', reason: '已停止' };
    }

    try {
        await runtime.store.commitIntent({
            tickId, text, readback, targetTextHash: targetHash(target.text), now: runtime.now(),
        });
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
        await runtime.log('回帖结果不明，按 ambiguous 记录，不重发');
        return { outcome: 'ambiguous', reason: '发送结果不明，已停止自动发送', halt: true };
    }

    // Design §6.3: counted only when the composer closed AND the reply is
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
        await runtime.log('回帖后页面上看不到回复，按 ambiguous 记录，不重发');
        return { outcome: 'ambiguous', reason: '发送后无法确认回复已出现，已停止自动发送', halt: true };
    }

    try {
        await runtime.store.completeSend({ tickId, outcome: 'sent', now: runtime.now() });
    } catch (error) {
        await runtime.log(`发送成功但账本写入失败：${errorMessage(error)}`);
        return { outcome: 'sent', reason: '发送成功但账本写入失败' };
    }
    await runtime.log('回帖已发送，回读与页面出现均已确认');
    return { outcome: 'sent' };
}
