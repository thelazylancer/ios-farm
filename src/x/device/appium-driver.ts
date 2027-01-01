/**
 * Appium/XCUITest implementation of `XDriver`.
 *
 * Safety shape:
 * - `sendComposer` requires `appVersionVerified` AND a composer verification
 *   timestamp. `tapLike` requires the like timestamp, `openReply` the reply
 *   timestamp. Those checks run before any tap is issued.
 * - Locators are candidates. When no candidate matches, a coordinate fallback
 *   is used only if it came from the device's calibrated overrides AND the
 *   corresponding verification exists. Otherwise the driver throws
 *   `XUnverifiedError` — it never guesses a tap.
 * - Verify mode only relaxes coordinate taps for the compose entry/input; it
 *   never disables write gates. SQL transaction verification checks remain
 *   the final authority for writes.
 * - An unknown send result throws `XDriverError('unavailable')`; the caller
 *   records `ambiguous` and never retries.
 */

import { mkdir, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import { remote, type Browser, type ChainablePromiseElement } from 'webdriverio';

import { loadRegisteredDevices } from '../../devices/registry.js';
import { recognizeWords } from '../../tiktok/ocr.js';
import {
    X_DEFAULT_BUNDLE_ID,
    XDriverError,
    XUnverifiedError,
    type XCurrentPost,
    type XDriver,
    type XLikeTapOutcome,
    type XLocatorSet,
    type XScreenKind,
    type XVerificationState,
} from '../contracts.js';
import { xCoordinatesForProfile } from './coordinates.js';
import {
    X_TREE_MARKS,
    likeStateFromLabel,
    pageSourceHasAny,
    pageSourceHasVisibleAny,
    pageSourceHasVisibleExactText,
    pageSourceHasVisibleExactTextOfType,
    pageSourceHasVisibleText,
    pageSourceHasVisibleTextOutside,
    pageSourceMayShowAny,
    pageSourceMatches,
    pageSourceVisibleValueAny,
    resolveXLocators,
    xLocators,
    type XDriverLocatorSet,
    type XLocator,
} from './locators.js';

const require = createRequire(import.meta.url);
const { services } = require('appium-ios-device') as {
    services: {
        startInstallationProxyService(udid: string): Promise<{
            lookupApplications(options: {
                bundleIds: string[];
                returnAttributes?: string[];
            }): Promise<Record<string, { CFBundleShortVersionString?: unknown }>>;
            close(): void;
        }>;
    };
};

const COMPOSER_PLACEHOLDERS = new Set([
    "what's happening?",
    "what's happening",
    // Live 12.40.1 uses a curly apostrophe in the modal compose sheet.
    'what’s happening?',
    'what’s happening',
    'post your reply',
]);

/**
 * The home timeline's container mark. Its presence means the screen is still
 * the feed; a profile page never carries it. Unknown visibility counts as
 * present so a feed can never be mistaken for a profile.
 */
/** Element types inspected by the gated identity diagnostics. */
const DEBUG_PROFILE_TYPES = [
    'XCUIElementTypeButton',
    'XCUIElementTypeLink',
    'XCUIElementTypeCell',
    'XCUIElementTypeOther',
    'XCUIElementTypeStaticText',
] as const;

const HOME_TIMELINE_CANDIDATES = [
    { predicate: `identifier CONTAINS "${X_TREE_MARKS.homeTimeline}"` },
    { predicate: `name CONTAINS "${X_TREE_MARKS.homeTimeline}"` },
    { predicate: `label CONTAINS "${X_TREE_MARKS.homeTimeline}"` },
] as const;

const CHROME_TEXTS = new Set([
    'home', 'search', 'notifications', 'messages', 'post', 'reply', 'repost', 'like', 'liked',
    'bookmark', 'share', 'followers', 'following', 'subscribe', 'for you', 'show more',
    'terms of service', 'privacy policy', 'x corp.', 'grok', 'communities',
]);

/**
 * A full identity proof costs three page sources and several minutes on this
 * device. One proof therefore stands for the worker's lifetime, re-checked
 * against the signed-in display name before every task — but only while that
 * cheap read keeps matching. Anything unreadable or different runs the full
 * proof again, which still fails closed on its own.
 */
interface XIdentityProof {
    handle: string;
    displayName: string;
    at: number;
}

const identityProofs = new Map<string, XIdentityProof>();
const IDENTITY_PROOF_TTL_MS = Number.parseInt(
    process.env.X_IDENTITY_PROOF_TTL_MS ?? String(6 * 60 * 60 * 1000),
    10,
);

export interface XAppiumDriverOptions {
    udid: string;
    /**
     * True when the caller has a verification record for the installed app
     * version. The driver re-checks the real version after launch and drops
     * this to false if it no longer matches.
     */
    appVersionVerified: boolean;
    verification: XVerificationState;
    locators?: XLocatorSet;
    mode?: 'operate' | 'verify';
}

/** The write gate, exported so tests can prove it without a device. */
export function assertXWriteAllowed(
    action: 'send' | 'like' | 'reply',
    input: { appVersionVerified: boolean; verification: XVerificationState },
): void {
    if (!input.appVersionVerified) {
        throw new XDriverError('unverified', 'X 应用版本还没有在真机校验，不能执行写操作');
    }
    if (action === 'send' && !input.verification.composer?.verifiedAt) {
        throw new XUnverifiedError('发帖');
    }
    if (action === 'like' && !input.verification.like?.verifiedAt) {
        throw new XUnverifiedError('点赞');
    }
    if (action === 'reply' && !input.verification.reply?.verifiedAt) {
        throw new XUnverifiedError('回复');
    }
}

export function coordinateAllowed(
    group: keyof XDriverLocatorSet,
    input: { appVersionVerified: boolean; verification: XVerificationState; mode?: 'operate' | 'verify' },
): boolean {
    if (input.mode === 'verify' && (group === 'composeButton' || group === 'composer')) return true;
    if (group === 'composeButton' || group === 'composer') return input.appVersionVerified
        && Boolean(input.verification.composer?.verifiedAt);
    if (group === 'send') return input.appVersionVerified && Boolean(input.verification.composer?.verifiedAt);
    if (group === 'like') return input.appVersionVerified && Boolean(input.verification.like?.verifiedAt);
    if (group === 'reply') return input.appVersionVerified && Boolean(input.verification.reply?.verifiedAt);
    return false;
}

function actionLabel(group: keyof XDriverLocatorSet): string {
    switch (group) {
        case 'composeButton':
        case 'composer':
            return '发帖入口';
        case 'send':
            return '发送';
        case 'like':
            return '点赞';
        case 'reply':
            return '回复';
        default:
            return '界面入口';
    }
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

function decodeXml(value: string): string {
    return value
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}

/** A safe predicate-string literal for arbitrary user text. */
function predicateLiteral(value: string): string {
    return `"${value.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
}

function positiveInteger(value: string | undefined, fallback: number): number {
    const parsed = Number.parseInt(value ?? '', 10);
    return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

interface XDeviceContext {
    wdaPort: number;
    coordinateProfile: string | undefined;
}

async function deviceContextFor(udid: string): Promise<XDeviceContext> {
    try {
        const device = (await loadRegisteredDevices()).find((entry) => entry.udid === udid);
        return {
            wdaPort: device?.wdaLocalPort ?? positiveInteger(process.env.WDA_LOCAL_PORT, 8100),
            coordinateProfile: device?.coordinateProfile,
        };
    } catch {
        return { wdaPort: positiveInteger(process.env.WDA_LOCAL_PORT, 8100), coordinateProfile: undefined };
    }
}

/**
 * Quote-aware tag scan. X labels legitimately contain `>` (tweet text), so a
 * `[^>]*` attribute regex truncates the tag and silently loses `visible`, `x`,
 * or `y`. Walking to the first unquoted `>` keeps every attribute intact.
 */
function scanXmlTags(source: string, tagName: string): { index: number; attributes: Record<string, string> }[] {
    const tags: { index: number; attributes: Record<string, string> }[] = [];
    const open = `<${tagName}`;
    let index = source.indexOf(open);
    while (index >= 0) {
        let cursor = index + open.length;
        let quote: string | null = null;
        let end = -1;
        for (; cursor < source.length; cursor += 1) {
            const character = source[cursor]!;
            if (quote) {
                if (character === quote) quote = null;
                continue;
            }
            if (character === '"' || character === "'") {
                quote = character;
                continue;
            }
            if (character === '>') {
                end = cursor;
                break;
            }
        }
        if (end < 0) break;
        const attributes: Record<string, string> = {};
        const segment = source.slice(index + open.length, end);
        for (const match of segment.matchAll(/([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
            attributes[match[1]!] = decodeXml(match[2] ?? match[3] ?? '');
        }
        tags.push({ index, attributes });
        index = source.indexOf(open, end + 1);
    }
    return tags;
}

/**
 * `label`/`name` values from visible StaticText/TextView nodes in document
 * order, used only for read-only identity. Hidden nodes (offscreen cells,
 * discarded composers) never count, so a stale value cannot stand in for the
 * on-screen post.
 */
function staticTexts(source: string): string[] {
    const tags = [
        ...scanXmlTags(source, 'XCUIElementTypeStaticText'),
        ...scanXmlTags(source, 'XCUIElementTypeTextView'),
    ].sort((left, right) => left.index - right.index);
    const values: string[] = [];
    for (const { attributes } of tags) {
        if (attributes.visible !== undefined && attributes.visible !== 'true') continue;
        for (const value of [attributes.label, attributes.name]) {
            if (value) values.push(value);
        }
    }
    return values;
}

/** First substantial visible text on a post detail page: the focused post. */
function postTextFromSource(source: string): XCurrentPost | null {
    const candidates = staticTexts(source)
        .map((text) => text.trim())
        .filter((text) => text.length >= 20 && !CHROME_TEXTS.has(text.toLowerCase()));
    return candidates.length > 0 ? { text: candidates[0]!, confidence: 0.6 } : null;
}

export async function installedXAppVersion(udid: string): Promise<string | null> {
    try {
        const client = await services.startInstallationProxyService(udid);
        try {
            const apps = await client.lookupApplications({
                bundleIds: [X_DEFAULT_BUNDLE_ID],
                returnAttributes: ['CFBundleShortVersionString'],
            });
            const value = apps[X_DEFAULT_BUNDLE_ID]?.CFBundleShortVersionString;
            return typeof value === 'string' && value ? value : null;
        } finally {
            client.close();
        }
    } catch {
        return null;
    }
}

export async function createAppiumXDriver(input: XAppiumDriverOptions): Promise<XDriver> {
    const bundleId = X_DEFAULT_BUNDLE_ID;
    const appiumHost = process.env.APPIUM_HOST ?? '127.0.0.1';
    const appiumPort = positiveInteger(process.env.APPIUM_PORT, 4725);
    const deviceContext = await deviceContextFor(input.udid);
    const wdaPort = deviceContext.wdaPort;
    // Tasks pass `xLocators(config.coordinates)` so calibrated points can act
    // as fallbacks; without it the driver only uses accessibility candidates.
    const locators = resolveXLocators(input.locators, xLocators());

    const capabilities: Record<string, unknown> = {
        platformName: 'iOS',
        'appium:automationName': 'XCUITest',
        'appium:udid': input.udid,
        'appium:bundleId': bundleId,
        'appium:noReset': true,
        // `launch()` issues `mobile: launchApp` right after the session starts,
        // so a forced relaunch here is redundant. Worse, terminating a running
        // X on this device can block WDA's session creation for minutes; when
        // X is already up, attach to it instead and let `launch()` foreground
        // it. A stopped app is still launched by WDA even without this flag.
        'appium:forceAppLaunch': false,
        'appium:shouldTerminateApp': false,
        'appium:newCommandTimeout': 180,
        'appium:waitForIdleTimeout': 0,
    };
    if (wdaPort > 0) {
        capabilities['appium:webDriverAgentUrl'] = `http://127.0.0.1:${wdaPort}`;
        capabilities['appium:wdaRemotePort'] = wdaPort;
    }

    let browser!: Browser;
    try {
        browser = await remote({
            hostname: appiumHost,
            port: appiumPort,
            path: '/',
            logLevel: (process.env.APPIUM_LOG_LEVEL as 'error' | 'info' | 'warn' | 'debug' | 'trace' | 'silent' | undefined) ?? 'error',
            connectionRetryCount: 0,
            // This device's WDA can take well over a minute for a gesture or a
            // full page source; 90s aborted healthy swipes. Keep the proven
            // 180s ceiling and bound only the raw keyboard fallback separately.
            connectionRetryTimeout: 180_000,
            capabilities,
        });
        await browser.setTimeout({ implicit: 0 });
        await browser.updateSettings({
            defaultActiveApplication: bundleId,
            mjpegServerScreenshotQuality: Number(process.env.X_MJPEG_QUALITY ?? 15),
            mjpegScalingFactor: Number(process.env.X_MJPEG_SCALING ?? 25),
            mjpegServerFramerate: Number(process.env.X_MJPEG_FRAMERATE ?? 2),
            screenshotQuality: 1,
        }).catch(() => {});
    } catch (error) {
        if (browser) await browser.deleteSession().catch(() => {});
        throw new XDriverError('unavailable', `无法启动 Appium 会话：${errorMessage(error)}`);
    }

    let closed = false;
    let appVersionValue: string | null = null;
    let appVersionChecked = false;
    let appVersionVerified = input.appVersionVerified;
    /**
     * The composer element bound before typing. The modal compose sheet's
     * text view is only identifiable by its empty-state placeholder; once a
     * draft exists the name changes, so the readback must use the same
     * element handle instead of a fresh global query.
     */
    let boundComposerElement: ChainablePromiseElement | null = null;
    const verification = input.verification;

    async function pageSource(): Promise<string> {
        return browser.getPageSource();
    }

    async function screenshot(): Promise<Buffer> {
        return Buffer.from(await browser.takeScreenshot(), 'base64');
    }

    async function queryElement(candidate: XLocator): Promise<ChainablePromiseElement | null> {
        const selectors = [
            ...(candidate.accessibilityId ? [`~${candidate.accessibilityId}`] : []),
            ...(candidate.predicate ? [`-ios predicate string:${candidate.predicate}`] : []),
        ];
        for (const selector of selectors) {
            try {
                // `isExisting()` issues a second findElements query, and WDA
                // under load can answer /element with the node and /elements
                // with [] — the account-menu read failed this way and lost a
                // valid handle. A direct attribute read resolves the element
                // the lookup already found.
                const element = await browser.$(selector);
                await element.getAttribute('enabled');
                return element;
            } catch {
                // Try the next selector form, then the caller's next candidate.
            }
        }
        return null;
    }

    async function findElement(group: keyof XDriverLocatorSet): Promise<ChainablePromiseElement | null> {
        for (const candidate of locators[group]) {
            const element = await queryElement(candidate);
            if (element) return element;
        }
        return null;
    }

    /**
     * Query only the candidate the page source already shows. A WDA miss on
     * this timeline can cost a minute per predicate, so callers that hold a
     * fresh source must not scan candidates that are provably absent.
     */
    async function findElementBySource(
        source: string,
        group: keyof XDriverLocatorSet,
    ): Promise<ChainablePromiseElement | null> {
        const candidates = locators[group];
        const candidate = candidates.find((entry) => pageSourceMatches(source, entry, { requireVisible: true }))
            ?? candidates.find((entry) => pageSourceMatches(source, entry));
        return candidate ? queryElement(candidate) : null;
    }

    /** Only a control the fresh source proves on screen; never a hidden node. */
    async function findVisibleElementBySource(
        source: string,
        group: keyof XDriverLocatorSet,
    ): Promise<ChainablePromiseElement | null> {
        const candidate = locators[group]
            .find((entry) => pageSourceMatches(source, entry, { requireVisible: true }));
        return candidate ? queryElement(candidate) : null;
    }

    /** Small upward scroll inside the post detail page. */
    async function scrollPostDetail(): Promise<void> {
        await browser.performActions([{
            type: 'pointer',
            id: 'finger',
            parameters: { pointerType: 'touch' },
            actions: [
                { type: 'pointerMove', duration: 0, x: 195, y: 600 },
                { type: 'pointerDown', button: 0 },
                { type: 'pause', duration: 80 },
                { type: 'pointerMove', duration: 300, x: 195, y: 430 },
                { type: 'pointerUp', button: 0 },
            ],
        }]);
        await browser.releaseActions().catch(() => {});
    }

    /**
     * A post detail page opens with its action bar just below the fold
     * (visible="false", y≈824 on a 844pt screen). Scroll once so the bar — and
     * therefore the Like/Reply controls — is actually on screen. Only the
     * detail page is scrolled; the feed must never receive this gesture.
     */
    async function postDetailActionsSource(): Promise<string> {
        let source = await pageSource();
        if (!source.includes(X_TREE_MARKS.postDetail)) return source;
        const present = locators.like.some((entry) => pageSourceMatches(source, entry));
        const visible = locators.like.some((entry) => pageSourceMatches(source, entry, { requireVisible: true }));
        if (present && !visible) {
            await scrollPostDetail();
            await browser.pause(900);
            source = await pageSource();
        }
        return source;
    }

    async function visibleLikeElement(): Promise<ChainablePromiseElement | null> {
        const source = await postDetailActionsSource();
        return findVisibleElementBySource(source, 'like');
    }

    async function tapPoint(point: { x: number; y: number }): Promise<void> {
        await browser.performActions([{
            type: 'pointer',
            id: 'finger',
            parameters: { pointerType: 'touch' },
            actions: [
                { type: 'pointerMove', duration: 0, x: point.x, y: point.y },
                { type: 'pointerDown', button: 0 },
                { type: 'pause', duration: 90 },
                { type: 'pointerUp', button: 0 },
            ],
        }]);
        await browser.releaseActions();
    }

    function pointFor(group: keyof XDriverLocatorSet): { x: number; y: number } | null {
        if (!coordinateAllowed(group, { appVersionVerified, verification, mode: input.mode ?? 'operate' })) return null;
        const candidate = locators[group].find((entry: XLocator) => entry.point);
        return candidate?.point ?? null;
    }

    /**
     * Element first, calibrated point second, error last. Writes never fall
     * through to an uncalibrated coordinate.
     */
    async function tapGroup(group: keyof XDriverLocatorSet): Promise<void> {
        const element = await findElement(group);
        if (element) {
            await element.click();
            return;
        }
        const point = pointFor(group);
        if (point) {
            await tapPoint(point);
            return;
        }
        if (group === 'send' || group === 'like' || group === 'reply') {
            throw new XUnverifiedError(actionLabel(group));
        }
        throw new XDriverError('ui_not_found', `找不到 X 的${actionLabel(group)}`);
    }

    /**
     * The first non-empty reading of an element's text. The modal compose
     * sheet exposes `value=""` while the draft sits in another attribute, so
     * an empty reading must not stop the scan.
     */
    async function readString(element: ChainablePromiseElement): Promise<string | null> {
        for (const read of [
            () => element.getAttribute('value'),
            () => element.getValue(),
            () => element.getText(),
            () => element.getAttribute('label'),
        ]) {
            try {
                const value = await read();
                if (typeof value === 'string' && value !== '') return value;
            } catch {
                // Try the next source.
            }
        }
        return null;
    }

    async function composerElement(): Promise<ChainablePromiseElement | null> {
        const element = await findElement('composer');
        if (element) boundComposerElement = element;
        return element;
    }

    /** Value from the bound element only; never scans the page. */
    async function readComposerBound(): Promise<string | null> {
        const element = boundComposerElement ?? await composerElement();
        if (!element) return null;
        const value = await readString(element);
        if (value === null) return null;
        if (value === '' || COMPOSER_PLACEHOLDERS.has(value.trim().toLowerCase())) return null;
        return value;
    }

    /**
     * The live tree's proof of the draft. The modal compose sheet replaces
     * its empty-state placeholder with the draft and the pre-typing element
     * handle goes stale (name="" label="" value="<draft>"). Every other
     * TextView on the page — post text, chrome — carries
     * `traits="StaticText"`; the composer field alone is traitless. The
     * inline reply field keeps its exact name, which wins even if its traits
     * ever change.
     */
    async function composerTextFromSource(): Promise<string | null> {
        let source: string;
        try {
            source = await pageSource();
        } catch {
            return null;
        }
        let fallback: string | null = null;
        for (const { attributes } of scanXmlTags(source, 'XCUIElementTypeTextView')) {
            if (attributes.visible !== 'true') continue;
            if (attributes.traits && attributes.traits !== '') continue;
            const value = attributes.value ?? '';
            if (value === '' || COMPOSER_PLACEHOLDERS.has(value.trim().toLowerCase())) continue;
            if (attributes.name === X_TREE_MARKS.inlineComposer) return value;
            fallback ??= value;
        }
        return fallback;
    }

    async function readComposer(): Promise<string | null> {
        const bound = await readComposerBound();
        if (bound !== null) return bound;
        return composerTextFromSource();
    }

    async function keysFallback(text: string): Promise<void> {
        // Bound this raw fallback too: when WDA is wedged, an unbounded fetch
        // hangs the whole task until the scheduler's zombie sweep fires.
        const response = await fetch(`http://${appiumHost}:${appiumPort}/session/${browser.sessionId}/keys`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ value: [text] }),
            signal: AbortSignal.timeout(30_000),
        }).catch(() => {
            throw new XDriverError('ui_not_found', 'Appium 写入发帖器超时');
        });
        if (!response.ok) throw new XDriverError('ui_not_found', 'Appium 无法把文字写入发帖器');
    }

    async function typeComposer(text: string): Promise<void> {
        const element = await composerElement();
        if (!element) {
            const prefix = path.resolve('.wda', 'x-probe', `${new Date().toISOString().replace(/[:.]/g, '-')}-${input.udid}`);
            const evidence: string[] = [];
            try {
                await mkdir(path.dirname(prefix), { recursive: true });
                await Promise.allSettled([
                    screenshot().then(async (image) => {
                        await writeFile(`${prefix}.png`, image);
                        evidence.push(`${prefix}.png`);
                    }),
                    pageSource().then(async (source) => {
                        await writeFile(`${prefix}.xml`, source);
                        evidence.push(`${prefix}.xml`);
                    }),
                ]);
            } catch {
                // The input still fails closed if evidence storage is unavailable.
            }
            throw new XDriverError('ui_not_found', `找不到 X 的发帖输入框${evidence.length ? `，证据：${evidence.join('、')}` : '，无法保存界面证据'}`);
        }
        await element.click().catch(() => {});
        // X pre-fills the reply composer with "@handle ". Clear it so the
        // readback can equal the intended text exactly.
        await element.clearValue().catch(() => {});
        let pasteFailed = false;
        try {
            await browser.execute('mobile: setPasteboard', { content: text, encoding: 'utf8' });
            await browser.execute('mobile: paste');
        } catch {
            pasteFailed = true;
        }
        const landed = await readComposerBound();
        if (!pasteFailed && landed === text) return;
        if (!pasteFailed && landed !== null) return;
        try {
            await element.addValue(text);
        } catch {
            await keysFallback(text);
        }
        // Live 12.40.1: once the empty-state placeholder is replaced by a
        // draft, the field reads name="" label="" value="<draft>" and the
        // pre-typing element handle no longer answers attribute reads. Bind
        // the field that now holds the exact text. If this predicate cannot
        // resolve, readComposer() scans the fresh tree instead, and a null
        // readback still fails closed.
        try {
            const rebound = await queryElement({
                predicate: `value == ${predicateLiteral(text)}`,
            });
            if (rebound) boundComposerElement = rebound;
        } catch {
            // The original binding stays; a null readback fails closed.
        }
    }

    async function waitUntil(predicate: () => Promise<boolean>, timeoutMs: number): Promise<boolean> {
        const deadline = Date.now() + timeoutMs;
        while (Date.now() < deadline) {
            if (await predicate()) return true;
            await browser.pause(400);
        }
        return predicate();
    }

    async function composerOpen(): Promise<boolean> {
        let source: string;
        try {
            source = await pageSource();
        } catch {
            // Unreadable source: fail closed. A send can never be reported as
            // complete when the composer cannot be proven closed.
            return true;
        }
        // The inline reply bar is named, so its presence is exact. On the post
        // detail page the "Post your reply" entry carries the same words as
        // the sheet placeholder while closed, so placeholder matching must not
        // run there.
        if (source.includes(X_TREE_MARKS.inlineComposer)) return true;
        if (source.includes(X_TREE_MARKS.composerContainer)) return true;
        if (source.includes(X_TREE_MARKS.postDetail)) return false;
        return pageSourceMayShowAny(source, locators.composer);
    }

    async function cancelComposer(): Promise<void> {
        boundComposerElement = null;
        await tapGroup('cancel').catch(() => {});
        await browser.pause(350);
        let discardSource: string | null = null;
        try {
            discardSource = await pageSource();
        } catch {
            // Fall through to the candidate scan; the composer still has to close.
        }
        const discard = discardSource === null
            ? await findElement('discard')
            : await findElementBySource(discardSource, 'discard');
        if (discard) {
            await discard.click().catch(() => {});
            await browser.pause(350);
        }
        if (await composerOpen()) {
            await browser.back().catch(() => {});
            await browser.pause(350);
            if (await composerOpen()) {
                throw new XDriverError('unavailable', '无法关闭 X 发帖器，草稿状态不明');
            }
        }
    }

    async function classifyFromSource(source: string): Promise<XScreenKind | null> {
        if (source.includes(X_TREE_MARKS.composerContainer)) return 'composer';
        if (source.includes('XCUIElementTypeAlert')) return null;
        const lower = source.toLowerCase();
        if (lower.includes('log in') || lower.includes('sign in to x') || lower.includes('create account')) {
            return 'login';
        }
        if (source.includes(X_TREE_MARKS.homeTimeline)) return 'feed';
        if (lower.includes('edit profile') || (lower.includes('followers') && lower.includes('following'))) {
            return 'profile';
        }
        if (source.includes(X_TREE_MARKS.composeButton)) return 'home';
        return null;
    }

    async function classifyFromOcr(): Promise<XScreenKind> {
        try {
            const words = await recognizeWords(await screenshot());
            const text = words.map((word) => word.text.toLowerCase()).join(' ');
            if (text.includes("what's happening") || text.includes('post your reply')) return 'composer';
            if (text.includes('log in') || text.includes('sign in')) return 'login';
            if (text.includes('followers') && text.includes('following')) return 'profile';
            if (text.includes('for you') || text.includes('following')) return 'feed';
            return 'unknown';
        } catch {
            return 'unknown';
        }
    }

    /**
     * X wraps the visible handle in Unicode direction marks
     * (U+2066/U+202A/U+2069). Only a whole attribute value counts; tweet text
     * such as "@grok." inside a long label must not be mistaken for the
     * account handle, and a hidden node never counts.
     */
    function visibleHandles(source: string): Set<string> {
        const handles = new Set<string>();
        for (const element of source.matchAll(/<[A-Za-z_][\w:.-]*\b([^<>]*)>/g)) {
            const attributes = [...(element[1] ?? '').matchAll(/\s([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)];
            const visible = attributes.find((attribute) => attribute[1] === 'visible');
            if (visible && (visible[2] ?? visible[3] ?? '') !== 'true') continue;
            for (const attribute of attributes) {
                const match = /^[\u200e\u200f\u202a-\u202e\u2066-\u2069\s]*@([A-Za-z0-9_]{1,15})[\u200e\u200f\u202a-\u202e\u2066-\u2069\s]*$/
                    .exec(attribute[2] ?? attribute[3] ?? '');
                if (match) handles.add(`@${match[1]}`);
            }
        }
        return handles;
    }

    function uniqueVisibleHandle(source: string): string | null {
        const handles = visibleHandles(source);
        return handles.size === 1 ? [...handles][0]! : null;
    }

    /** Booleans only: never log page text or tweet content. */
    function identityDebug(step: string, fields: Record<string, string | number | boolean>): void {
        if (process.env.X_IDENTITY_DEBUG !== '1') return;
        console.error(`[x-identity] ${step}`, JSON.stringify(fields));
    }

    /**
     * Cheap re-check of a previous full identity proof: the account entry is
     * on screen and its display name still matches. A miss is never evidence
     * of a problem — it only means the full proof runs again.
     */
    async function cachedIdentityHandle(): Promise<string | null> {
        const proof = identityProofs.get(input.udid);
        if (!proof || !proof.displayName) return null;
        if (!Number.isFinite(IDENTITY_PROOF_TTL_MS) || Date.now() - proof.at > IDENTITY_PROOF_TTL_MS) {
            identityProofs.delete(input.udid);
            return null;
        }
        try {
            const entry = await browser.$('~NavigationBarDashButton');
            if ((await entry.isDisplayed()) !== true) return null;
            const value = await entry.getAttribute('value');
            if (typeof value !== 'string' || value.trim() !== proof.displayName) return null;
            identityDebug('cached', { displayName: true });
            return proof.handle;
        } catch {
            return null;
        }
    }

    /**
     * Positive proof that the screen is an own-profile page. A whole-page
     * unique handle read from the feed is not evidence of account ownership;
     * only the profile reached from the account entry is.
     */
    function looksLikeOwnProfile(source: string): boolean {
        // A visible button whose whole label is exactly the edit-profile
        // control is the only positive marker: page prose containing the
        // words, or the generic followers/following chrome, can belong to any
        // account page. Live 12.40.1 uses "Edit Profile" (capital P); both
        // spellings are accepted, always on a Button and always whole-value.
        const hasEditControl = pageSourceHasVisibleExactTextOfType(
            source, 'Edit Profile', ['XCUIElementTypeButton'],
        ) || pageSourceHasVisibleExactTextOfType(
            source, 'Edit profile', ['XCUIElementTypeButton'],
        );
        if (!hasEditControl) return false;
        // A screen that still carries the home timeline container is a feed,
        // however much its timestamps or counts changed.
        return !pageSourceMayShowAny(source, HOME_TIMELINE_CANDIDATES);
    }

    /**
     * Identity comes only from the account entry: open the account drawer and
     * the profile behind it, require each navigation to change the screen, and
     * require both surfaces to show the same unique visible handle plus an
     * own-profile marker. A handle from the feed (a tweet, a suggestion, or a
     * hidden node) is never proof of the signed-in account.
     */
    async function readHandle(): Promise<string | null> {
        const cached = await cachedIdentityHandle();
        if (cached) return cached;
        let source: string;
        try {
            source = await pageSource();
        } catch {
            return null;
        }
        // X raises a Premium upsell bottom sheet over the timeline that hides
        // the account entry. Dismiss it only through a visible Button named
        // Close that this same live source proves, then re-read before the
        // identity proof — a stale sheet must never count as a drawer.
        if (pageSourceHasVisibleExactText(source, X_TREE_MARKS.premiumUpsell)) {
            const close = await findElementBySource(source, 'close');
            identityDebug('promo', { visibleClose: Boolean(close), length: source.length });
            if (close) {
                try {
                    await close.click();
                } catch {
                    // A timeout after the tap landed is fine; the source below decides.
                }
                await browser.pause(800);
                try {
                    source = await pageSource();
                } catch {
                    return null;
                }
            }
        }
        const visibleAccountEntry = pageSourceHasVisibleAny(source, locators.profile);
        identityDebug('feed', { visibleAccountEntry, length: source.length });
        if (!visibleAccountEntry) return null;

        const menuEntry = await findElementBySource(source, 'profile');
        if (!menuEntry) return null;
        try {
            await menuEntry.click();
        } catch {
            // WDA can time out after the tap already landed. The navigation
            // is proven below by the destination structure, never by this
            // call's return: a tap that did nothing leaves the source
            // unchanged and fails closed there.
        }
        await browser.pause(1_200);

        let drawerSource: string;
        try {
            drawerSource = await pageSource();
        } catch {
            return null;
        }
        identityDebug('drawer', {
            changed: drawerSource !== source,
            handles: visibleHandles(drawerSource).size,
            visibleProfileEntry: pageSourceHasVisibleExactText(drawerSource, 'Profile'),
            length: drawerSource.length,
        });
        // The click must actually navigate; an unchanged tree proves nothing.
        if (drawerSource === source) return null;
        const drawerHandle = uniqueVisibleHandle(drawerSource);
        // Ambiguous drawer (zero or several handles) fails closed.
        if (!drawerHandle) {
            await tapBackElement(drawerSource);
            return null;
        }

        // The drawer itself must show a visible profile entry; a feed that
        // merely changed its text is not an account surface.
        if (!pageSourceHasVisibleExactText(drawerSource, 'Profile')) {
            await tapBackElement(drawerSource);
            return null;
        }
        // The drawer keeps the avatar ("Account Menu") on screen above the
        // menu, so the feed's profile locator would match that avatar and tap
        // the drawer shut. Only the menu's own "Profile" entry navigates.
        const profileEntry = await findElementBySource(drawerSource, 'drawerProfile');
        if (!profileEntry) {
            await tapBackElement(drawerSource);
            return null;
        }
        try {
            await profileEntry.click();
        } catch {
            // Same timeout caveat as the account entry: the profile proof
            // below decides whether the tap actually navigated.
        }
        await browser.pause(1_200);

        let profileSource = '';
        try {
            profileSource = await pageSource();
        } catch {
            // Unreadable profile proves nothing; close the drawer below.
        }
        if (!profileSource || profileSource === drawerSource) {
            await tapBackElement(drawerSource);
            return null;
        }
        const profileHandle = uniqueVisibleHandle(profileSource);
        identityDebug('profile', {
            changed: profileSource !== drawerSource,
            handles: visibleHandles(profileSource).size,
            sameHandle: !!profileHandle
                && profileHandle.toLowerCase() === drawerHandle.toLowerCase(),
            editProfileButton: pageSourceHasVisibleExactTextOfType(
                profileSource, 'Edit profile', ['XCUIElementTypeButton'],
            ),
            editProfileEveryType: pageSourceHasVisibleExactTextOfType(
                profileSource, 'Edit profile', DEBUG_PROFILE_TYPES,
            ),
            editProfileCapital: pageSourceHasVisibleExactTextOfType(
                profileSource, 'Edit Profile', DEBUG_PROFILE_TYPES,
            ),
            editProfileCapitalButton: pageSourceHasVisibleExactTextOfType(
                profileSource, 'Edit Profile', ['XCUIElementTypeButton'],
            ),
            editProfileCapitalControl: pageSourceHasVisibleExactTextOfType(
                profileSource,
                'Edit Profile',
                ['XCUIElementTypeButton', 'XCUIElementTypeLink', 'XCUIElementTypeCell', 'XCUIElementTypeOther'],
            ),
            editProfileCapitalStatic: pageSourceHasVisibleExactTextOfType(
                profileSource, 'Edit Profile', ['XCUIElementTypeStaticText'],
            ),
            editProfileSubstring: pageSourceHasVisibleText(profileSource, 'Edit profile'),
            followButton: pageSourceHasVisibleExactTextOfType(
                profileSource, 'Follow', ['XCUIElementTypeButton'],
            ),
            followingButton: pageSourceHasVisibleExactTextOfType(
                profileSource, 'Following', ['XCUIElementTypeButton'],
            ),
            timelineVisible: pageSourceHasVisibleAny(profileSource, HOME_TIMELINE_CANDIDATES),
            timelineMayShow: pageSourceMayShowAny(profileSource, HOME_TIMELINE_CANDIDATES),
            length: profileSource.length,
        });
        const ownProfile = looksLikeOwnProfile(profileSource);
        await tapBackElement(profileSource);

        if (!ownProfile || !profileHandle) return null;
        if (profileHandle.toLowerCase() !== drawerHandle.toLowerCase()) return null;
        // Record what this run actually proved. A missing display name only
        // means the next task pays the full proof again.
        const displayName = pageSourceVisibleValueAny(source, locators.profile);
        if (displayName) {
            identityProofs.set(input.udid, { handle: drawerHandle, displayName, at: Date.now() });
        }
        return drawerHandle;
    }

    async function tapBackElement(source?: string): Promise<void> {
        let visible = true;
        let current = source;
        if (!current) {
            try {
                current = await pageSource();
            } catch {
                // Unknown: try the element once before the system back gesture.
            }
        }
        if (current) visible = pageSourceHasVisibleAny(current, locators.back);
        if (visible) {
            const back = current ? await findElementBySource(current, 'back') : await findElement('back');
            if (back) {
                await back.click().catch(() => {});
                return;
            }
        }
        await browser.back().catch(() => {});
    }

    async function readCurrentPost(): Promise<XCurrentPost | null> {
        try {
            const fromSource = postTextFromSource(await pageSource());
            if (fromSource) return fromSource;
        } catch {
            // Fall through to OCR.
        }
        try {
            const words = await recognizeWords(await screenshot());
            if (words.length === 0) return null;
            const maxY = Math.max(...words.map((word) => word.y + word.height));
            const text = words
                .filter((word) => word.y >= maxY * 0.15 && word.y <= maxY * 0.6)
                .map((word) => word.text)
                .join(' ')
                .trim();
            return text.length >= 15 ? { text, confidence: 0.35 } : null;
        } catch {
            return null;
        }
    }

    /**
     * Visible feed cells, top to bottom. Their `name` is the status id — the
     * identity the post detail page repeats on its focused cell. Frames come
     * from the live tree, so the tap point is derived from the element, not a
     * guessed constant.
     */
    interface FeedCell { id: string; x: number; y: number; width: number; height: number }
    function visibleFeedCells(source: string): FeedCell[] {
        const cells: FeedCell[] = [];
        for (const { attributes } of scanXmlTags(source, 'XCUIElementTypeCell')) {
            const id = attributes.name ?? '';
            if (!/^\d{15,}$/.test(id)) continue;
            // The `visible` attribute lags a repaint (a whole feed can read
            // visible="false" right after launch), but the frame is live
            // geometry. A cell whose y lies inside the content area is on
            // screen; cells above/below the viewport have negative or
            // >844 y values and are excluded by the same check.
            const y = Number(attributes.y);
            const height = Number(attributes.height);
            if (!Number.isFinite(y) || y < 60 || y > 700) continue;
            if (!Number.isFinite(height) || height <= 0) continue;
            cells.push({
                id,
                x: Number(attributes.x),
                y,
                width: Number(attributes.width),
                height,
            });
        }
        return cells;
    }

    /**
     * Open the top visible feed post and prove the destination is its detail
     * page. The feed collapses its action bar out of the accessibility tree;
     * the detail page is the only surface that exposes the status id, the exact
     * post text, and the Status* action controls together. Anything other than
     * a proven detail page returns null, so no write can start on an unknown
     * post.
     */
    async function openPostDetail(): Promise<XCurrentPost | null> {
        let source: string;
        try {
            source = await pageSource();
        } catch {
            return null;
        }
        if (source.includes(X_TREE_MARKS.postDetail)) return postTextFromSource(source);

        // Tap inside the post body, below the ~40pt author header: a point in
        // the header opens the profile instead of the post, and a scrolled
        // cell can start under the navigation bar. Cells too short to hold a
        // body are not posts and are skipped.
        const tapFirstPost = async (current: string): Promise<string | null> => {
            const cell = visibleFeedCells(current).find((candidate) => candidate.height > 70);
            if (!cell) return null;
            const x = cell.x + Math.min(150, Math.max(60, cell.width * 0.38));
            const y = cell.y + Math.min(56, cell.height - 8);
            try {
                await tapPoint({ x, y });
            } catch {
                return null;
            }
            await browser.pause(2_500);
            try {
                return await pageSource();
            } catch {
                return null;
            }
        };

        const stillFeed = (page: string): boolean =>
            page.includes(X_TREE_MARKS.composeButton)
            || pageSourceMayShowAny(page, HOME_TIMELINE_CANDIDATES);

        const closeImmersive = async (page: string): Promise<void> => {
            // A media-only post opened the viewer instead. Close it so the
            // next step starts from a known surface; identity stays unproven.
            const close = await findVisibleElementBySource(page, 'close');
            if (close) await close.click().catch(() => {});
            await browser.pause(600);
        };

        let after = await tapFirstPost(source);
        if (!after) return null;
        if (after.includes(X_TREE_MARKS.postDetail)) return postTextFromSource(after);
        if (after.includes('T1Immersive')) {
            await closeImmersive(after);
            return null;
        }
        if (stillFeed(after)) {
            // `/source` can take a minute on this device, so the geometry the
            // tap used may be stale and the tap may simply have missed.
            // There is nothing to go Back to on the home timeline; retry
            // once from the fresh tree instead.
            after = await tapFirstPost(after);
            if (!after) return null;
            if (after.includes(X_TREE_MARKS.postDetail)) return postTextFromSource(after);
            if (after.includes('T1Immersive')) {
                await closeImmersive(after);
                return null;
            }
            if (stillFeed(after)) return null;
        }
        // Landed on a profile, article, or something else: go back.
        await tapBackElement(after);
        await browser.pause(600);
        return null;
    }

    async function readLikeState(element: ChainablePromiseElement): Promise<boolean | null> {
        const label = await element.getAttribute('label').catch(() => null);
        const labelState = label ? likeStateFromLabel(label) : null;
        if (labelState !== null) return labelState;
        const value = await element.getAttribute('value').catch(() => null);
        if (value === '1' || value === 'true') return true;
        if (value === '0' || value === 'false') return false;
        return null;
    }

    async function readLiked(): Promise<boolean | null> {
        try {
            const element = await visibleLikeElement();
            if (!element) return null;
            return readLikeState(element);
        } catch {
            return null;
        }
    }

    /**
     * Re-read the one bound like control until the label flips or the deadline
     * passes. A stale element yields null, never a fresh global query: another
     * query could bind a different post and report a like that never happened.
     */
    async function waitForLikeState(element: ChainablePromiseElement): Promise<boolean | null> {
        const deadline = Date.now() + 3_000;
        let last: boolean | null = null;
        while (Date.now() < deadline) {
            last = await readLikeState(element);
            if (last === true) return true;
            await browser.pause(400);
        }
        return last;
    }

    /**
     * Cheap screen classification with accessibility identifiers. A full
     * source costs about a hundred seconds on this device; these probes cost
     * seconds on small trees and about ten seconds each on the feed. `null`
     * means "not proven" — the caller falls back to the source classifier.
     *
     * The feed is proven by the compose FAB on screen: it stays in the tree
     * but reports invisible while the drawer or a sheet covers it (observed
     * live). The timeline container itself is unusable here — XCUITest marks
     * it not-displayed even on the feed. The composer sheet hides the feed,
     * so it is probed only after the feed check fails.
     */
    async function cheapScreenProbe(): Promise<XScreenKind | null> {
        const displayed = async (id: string): Promise<boolean | null> => {
            try {
                const element = await browser.$(`~${id}`);
                return (await element.isDisplayed()) === true;
            } catch {
                return null;
            }
        };
        if (await displayed(X_TREE_MARKS.composeButton)) return 'feed';
        if (await displayed(X_TREE_MARKS.composerContainer)) return 'composer';
        return null;
    }

    async function currentScreen(): Promise<XScreenKind> {
        const cheap = await cheapScreenProbe();
        if (cheap) return cheap;
        let source: string | null = null;
        try {
            source = await pageSource();
        } catch {
            source = null;
        }
        if (source) {
            const classified = await classifyFromSource(source);
            if (classified) return classified;
        }
        return classifyFromOcr();
    }

    async function relaunch(): Promise<void> {
        // Recovery from a surface that back navigation cannot leave (the
        // account drawer) or from an unreadable screen. Terminating first is
        // what makes the restart land on the feed; re-activating a running X
        // would keep the offending surface.
        try {
            await browser.execute('mobile: terminateApp', { bundleId });
        } catch {
            // Not running is the same outcome as terminating it.
        }
        await launch();
    }

    async function launch(): Promise<void> {
        // Attaching to a running X (`forceAppLaunch: false`) is the fast path,
        // but a stopped app is cold-started by launchApp and answers the
        // command long before its first screen is laid out. Give the splash
        // time to become the feed, otherwise the identity read sees no
        // account entry and the session halts for nothing.
        let wasRunning = false;
        try {
            wasRunning = Number(await browser.execute('mobile: queryAppState', { bundleId })) === 4;
        } catch {
            // An unknown state gets the cold-start pause; a warm start pays a
            // few seconds more but never fails.
        }
        try {
            await browser.execute('mobile: launchApp', { bundleId });
        } catch (error) {
            throw new XDriverError('unavailable', `无法启动 X：${errorMessage(error)}`);
        }
        await browser.pause(wasRunning ? 1_200 : 12_000);
        if (!appVersionChecked) {
            appVersionChecked = true;
            appVersionValue = await installedXAppVersion(input.udid);
        }
        appVersionVerified = input.appVersionVerified
            && appVersionValue !== null
            && appVersionValue === verification.appVersion;
    }

    return {
        launch,
        relaunch,
        async close() {
            if (closed) return;
            closed = true;
            try {
                // Deleting a session whose command is still executing queues
                // behind that command in Appium. Waiting forever would keep the
                // task (and the device queue) blocked long after the timeout;
                // the session is reaped by its own command timeout instead.
                await Promise.race([
                    browser.deleteSession(),
                    new Promise<void>((resolve) => setTimeout(resolve, 20_000).unref()),
                ]);
            } catch {
                // A dead session is already closed.
            }
        },
        async appVersion() {
            if (!appVersionChecked) {
                appVersionChecked = true;
                appVersionValue = await installedXAppVersion(input.udid);
            }
            return appVersionValue;
        },
        currentScreen,
        readHandle,
        readCurrentPost,
        openPostDetail,
        async scrollNext() {
            const { swipe } = xCoordinatesForProfile(deviceContext.coordinateProfile);
            await browser.performActions([{
                type: 'pointer',
                id: 'finger',
                parameters: { pointerType: 'touch' },
                actions: [
                    { type: 'pointerMove', duration: 0, x: swipe.x, y: swipe.startY },
                    { type: 'pointerDown', button: 0 },
                    { type: 'pause', duration: 60 },
                    { type: 'pointerMove', duration: swipe.durationMs, x: swipe.x, y: swipe.endY },
                    { type: 'pointerUp', button: 0 },
                ],
            }]);
            await browser.releaseActions();
        },
        tapBack: tapBackElement,
        async openComposer() {
            boundComposerElement = null;
            await tapGroup('composeButton');
            await browser.pause(700);
        },
        typeComposer,
        readComposer,
        async sendComposer() {
            assertXWriteAllowed('send', { appVersionVerified, verification });
            let source: string | null = null;
            try {
                source = await pageSource();
            } catch {
                source = null;
            }
            // A readable source proves which send control is on screen. When
            // it shows none, the tap never happens: a hidden or absent button
            // must not be replaced by a blind coordinate.
            const element = source
                ? await findVisibleElementBySource(source, 'send')
                : await findElement('send');
            if (!element && source) {
                throw new XDriverError('ui_not_found', '发送按钮不可见，没有发出');
            }
            if (element) {
                const enabled = await element.getAttribute('enabled').catch(() => null);
                if (enabled === 'false' || enabled === '0') {
                    throw new XDriverError('ui_not_found', '发送按钮不可用，没有发出');
                }
                try {
                    await element.click();
                } catch (error) {
                    throw new XDriverError('unavailable', `点击发送后无法确认结果：${errorMessage(error)}`);
                }
            } else {
                const point = pointFor('send');
                if (!point) throw new XUnverifiedError('发送');
                try {
                    await tapPoint(point);
                } catch (error) {
                    throw new XDriverError('unavailable', `点击发送后无法确认结果：${errorMessage(error)}`);
                }
            }
            const closedComposer = await waitUntil(async () => !(await composerOpen()), 10_000);
            if (!closedComposer) {
                throw new XDriverError('unavailable', '点击发送后发帖器仍未关闭，发送结果不明');
            }
        },
        /**
         * Best effort: poll briefly because the timeline/thread repaints after
         * the composer closes. An unreadable tree proves nothing, so false.
         */
        async confirmTextVisible(text: string) {
            if (!text) return false;
            try {
                return await waitUntil(
                    async () => pageSourceHasVisibleTextOutside(
                        await pageSource(),
                        text,
                        locators.composer,
                    ),
                    8_000,
                );
            } catch {
                return false;
            }
        },
        cancelComposer,
        async openReply() {
            assertXWriteAllowed('reply', { appVersionVerified, verification });
            boundComposerElement = null;
            let source: string | null = null;
            try {
                source = await pageSource();
            } catch {
                source = null;
            }
            if (source?.includes(X_TREE_MARKS.postDetail)) {
                // On the verified detail page, the always-visible reply entry
                // opens the inline composer. The action-bar Reply button is
                // below the fold and its modal sheet is not used here.
                const entry = await findElementBySource(source, 'replyEntry');
                if (!entry) {
                    throw new XDriverError('ui_not_found', '帖子详情页上找不到回复入口');
                }
                await entry.click();
                await browser.pause(700);
                return;
            }
            await tapGroup('reply');
            await browser.pause(700);
        },
        /**
         * The reply sheet repaints after it opens, so poll briefly. An
         * unreadable tree or an exact mismatch proves nothing and must fail
         * closed; a truncated/different post must never satisfy the check.
         */
        async verifyReplyTarget(text: string) {
            const target = text.trim();
            if (!target) return false;
            try {
                return await waitUntil(
                    async () => pageSourceHasVisibleExactText(await pageSource(), target),
                    4_000,
                );
            } catch {
                return false;
            }
        },
        /**
         * Bind one like control, read it, tap that same element, and re-read
         * the same element. Re-running the global locator after the tap could
         * bind a different post. A like without a bound element stays
         * unverified even when coordinates are calibrated: there is no way to
         * prove which post a raw tap hit.
         */
        async tapLike(): Promise<XLikeTapOutcome> {
            assertXWriteAllowed('like', { appVersionVerified, verification });
            // Only a control the fresh source proves visible on screen may be
            // bound. The detail page's action bar sits just below the fold, so
            // visibleLikeElement() scrolls the detail page once when needed.
            const element = await visibleLikeElement();
            if (!element) throw new XUnverifiedError(actionLabel('like'));

            const before = await readLikeState(element);
            if (before === true) return 'already';
            if (before === null) return 'unknown';

            let tapError: unknown = null;
            try {
                await element.click();
            } catch (error) {
                tapError = error;
            }
            const after = await waitForLikeState(element);
            if (after === true) return 'liked';
            if (tapError) return 'unknown';
            return after === false ? 'unchanged' : 'unknown';
        },
        readLiked,
        screenshot,
        async pageSource() {
            return pageSource();
        },
        /** False after an app upgrade until `x-verify` runs again. */
        writesAllowed() {
            return appVersionVerified;
        },
    } as XDriver & { pageSource(): Promise<string>; writesAllowed(): boolean };
}

/** Page-source availability probe used by `x-verify`; never taps. */
export async function pageSourceAvailability(
    driver: XDriver,
    locators: XDriverLocatorSet,
): Promise<{ like: boolean; reply: boolean }> {
    const maybe = driver as XDriver & { pageSource?: () => Promise<string> };
    if (typeof maybe.pageSource !== 'function') return { like: false, reply: false };
    let source: string;
    try {
        source = await maybe.pageSource();
    } catch {
        return { like: false, reply: false };
    }
    return {
        like: pageSourceHasAny(source, locators.like),
        reply: pageSourceHasAny(source, locators.reply),
    };
}
