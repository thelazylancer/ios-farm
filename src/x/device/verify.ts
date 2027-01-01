/**
 * `x-verify`: prove what the device can actually do without writing anything.
 *
 * - composer: open it, type a unique sentinel, require the exact value back,
 *   then cancel. A null/truncated readback means posting stays disabled.
 * - like/reply: only inspect the page source for candidate locators. Never tap.
 * - handle: compare case-insensitively after stripping '@', record the raw
 *   display value in the notes.
 *
 * This module never calls `sendComposer`.
 */

import crypto from 'node:crypto';

import { normalizeXHandle } from '../config.js';
import type { XDriver, XVerificationResult } from '../contracts.js';
import { pageSourceAvailability } from './appium-driver.js';
import { xLocators } from './locators.js';

function normalizedHandle(value: string | null): string {
    if (!value) return '';
    return normalizeXHandle(value).toLowerCase();
}

export async function verifyXDevice(input: {
    driver: XDriver;
    expectedHandle: string;
    log(line: string): Promise<void>;
}): Promise<XVerificationResult> {
    const notes: string[] = [];

    let appVersion: string | null = null;
    try {
        appVersion = await input.driver.appVersion();
    } catch {
        appVersion = null;
    }
    if (appVersion) notes.push(`X 应用版本：${appVersion}`);
    else notes.push('读不到 X 应用版本，写操作需人工确认后才会启用');

    // Probe the composer while the app is still on the timeline: the compose
    // button is not on the profile screen that readHandle() may navigate to.
    const sentinel = `x-verify-${crypto.randomBytes(4).toString('hex')}`;
    let composerReadable = false;
    let openedComposer = false;
    try {
        await input.driver.openComposer();
        openedComposer = true;
        await input.driver.typeComposer(sentinel);
        const readback = await input.driver.readComposer();
        composerReadable = readback === sentinel;
        notes.push(composerReadable
            ? `发帖器可以逐字回读（哨兵 ${sentinel.length} 字）`
            : readback === null
                ? '发帖器读不到完整文本，禁止发帖/回帖'
                : '发帖器回读与写入不一致，禁止发帖/回帖');
    } catch {
        notes.push('打开发帖器失败，禁止发帖/回帖');
    } finally {
        let stillOpen = openedComposer;
        if (!stillOpen) {
            try {
                stillOpen = (await input.driver.currentScreen()) === 'composer';
            } catch {
                stillOpen = false;
            }
        }
        if (stillOpen) {
            try {
                await input.driver.cancelComposer();
            } catch {
                notes.push('无法关闭发帖器，请人工检查');
            }
        }
    }

    let handle: string | null = null;
    try {
        handle = await input.driver.readHandle();
    } catch {
        handle = null;
    }
    const expected = normalizedHandle(input.expectedHandle);
    const actual = normalizedHandle(handle);
    const handleMatches = expected.length > 0 && actual.length > 0 && expected === actual;
    if (handle) notes.push(`登录账号显示为 ${handle}`);
    else notes.push('读不到登录账号');
    if (!handleMatches) notes.push(`登录账号与配置不符（配置 ${input.expectedHandle || '未填写'}）`);

    // The feed collapses its action bar out of the accessibility tree, so the
    // controls must be inspected on the post detail page — where the live
    // StatusFavoriteButton/StatusReplyButton actually live. Navigation only;
    // nothing is tapped on the action bar.
    let likeAvailable = false;
    let replyAvailable = false;
    let detailProven = false;
    try {
        // openPostDetail returns null when it could not prove which post is on
        // screen (missed tap, media viewer, profile). An absent control on that
        // surface is inconclusive, not proof that the control disappeared.
        detailProven = (await input.driver.openPostDetail()) !== null;
        const availability = await pageSourceAvailability(input.driver, xLocators());
        likeAvailable = availability.like;
        replyAvailable = availability.reply;
    } catch {
        // Read-only inspection failed; both stay false.
    } finally {
        try {
            await input.driver.tapBack();
        } catch {
            // Returning to the feed is best effort; the session recovers.
        }
    }
    // A found control is positive proof even when the detail surface could not
    // be identified; only the negative verdict needs a proven detail page.
    const likeProbed = detailProven || likeAvailable;
    const replyProbed = detailProven || replyAvailable;
    if (detailProven) {
        notes.push(likeAvailable ? '帖子详情页里找到点赞入口' : '帖子详情页里找不到点赞入口');
        notes.push(replyAvailable ? '帖子详情页里找到回复入口' : '帖子详情页里找不到回复入口');
    } else {
        notes.push('没能确认帖子详情页，点赞/回复入口本次不判定（已找到的入口仍保留）');
    }

    await input.log(`X 校验完成：账号${handleMatches ? '一致' : '不一致'}，发帖器${composerReadable ? '可回读' : '不可回读'}`);
    return {
        appVersion,
        handle,
        handleMatches,
        composerReadable,
        detailProven,
        likeAvailable,
        replyAvailable,
        likeProbed,
        replyProbed,
        checkedAt: new Date().toISOString(),
        notes,
    };
}
