/**
 * In-memory `XDriver` for unit tests. Production code never imports this.
 *
 * The knobs exist to reproduce the safety-critical cases: an unreadable
 * composer, a readback that differs by whitespace/case, and a send whose
 * result cannot be confirmed.
 */

import {
    XDriverError,
    type XCurrentPost,
    type XDriver,
    type XScreenKind,
} from '../../src/x/contracts.js';

export interface FakeXDriverOptions {
    screen?: XScreenKind;
    appVersion?: string | null;
    handle?: string | null;
    currentPost?: XCurrentPost | null;
    /** Simulate a reply sheet that no longer shows the target post. */
    replyTargetVisible?: boolean;
    liked?: boolean;
    pageSource?: string;
    /** Transform the stored composer text into whatever the UI reports. */
    readback?: (text: string) => string | null;
    /** Simulate a send that cannot be confirmed (caller must mark ambiguous). */
    sendFailure?: 'unavailable' | 'ui_not_found';
    /** Simulate a send whose text never becomes visible on the page. */
    sentVisible?: boolean;
    /** Simulate a composer that never closes after the send tap. */
    sendKeepsComposerOpen?: boolean;
    openComposerThrows?: boolean;
    readLikedReturnsNull?: boolean;
    /** Like state becomes readable once the post detail page is open. */
    likedAfterDetail?: boolean;
    /** Simulate a feed post that cannot be opened as a proven detail page. */
    postDetailUnavailable?: boolean;
    /** The tap never changes the like state (unconfirmed result). */
    tapLikeNoop?: boolean;
    /** The bound like element is stale after the tap (unknown result). */
    tapLikeUnknown?: boolean;
    closeThrows?: boolean;
    /** Called after each driver command; used to abort a session mid-loop. */
    onCall?: (call: string) => void;
}

export class FakeXDriver implements XDriver {
    readonly calls: string[] = [];
    readonly typedTexts: string[] = [];
    readonly sentTexts: string[] = [];
    launches = 0;
    relaunches = 0;
    closes = 0;
    cancels = 0;
    composerValue: string | null = null;
    screen: XScreenKind;
    detailOpened = false;
    private readonly options: FakeXDriverOptions;

    private record(call: string): void {
        this.calls.push(call);
        this.options.onCall?.(call);
    }
    private closed = false;

    constructor(options: FakeXDriverOptions = {}) {
        this.options = options;
        this.screen = options.screen ?? 'feed';
    }

    get sendCalls(): number {
        return this.calls.filter((call) => call === 'sendComposer').length;
    }

    get composerOpens(): number {
        return this.calls.filter((call) => call === 'openComposer').length;
    }

    async launch(): Promise<void> {
        this.record('launch');
        this.launches += 1;
        if (this.options.screen) this.screen = this.options.screen;
    }

    async relaunch(): Promise<void> {
        this.record('relaunch');
        this.relaunches += 1;
        // A cold restart always lands on the feed, whatever surface was open.
        this.screen = 'feed';
    }

    async close(): Promise<void> {
        this.record('close');
        if (this.closed) return;
        this.closed = true;
        this.closes += 1;
        if (this.options.closeThrows) throw new Error('close failed');
    }

    async appVersion(): Promise<string | null> {
        this.record('appVersion');
        return this.options.appVersion ?? null;
    }

    async currentScreen(): Promise<XScreenKind> {
        this.record('currentScreen');
        return this.screen;
    }

    async readHandle(): Promise<string | null> {
        this.record('readHandle');
        return this.options.handle ?? null;
    }

    async readCurrentPost(): Promise<XCurrentPost | null> {
        this.record('readCurrentPost');
        return this.options.currentPost ?? null;
    }

    async openPostDetail(): Promise<XCurrentPost | null> {
        this.record('openPostDetail');
        if (this.options.postDetailUnavailable) return null;
        this.detailOpened = true;
        return this.options.currentPost ?? null;
    }

    async scrollNext(): Promise<void> {
        this.record('scrollNext');
    }

    async tapBack(): Promise<void> {
        this.record('tapBack');
        this.screen = 'feed';
    }

    async openComposer(): Promise<void> {
        this.record('openComposer');
        if (this.options.openComposerThrows) throw new XDriverError('ui_not_found', 'composer button missing');
        this.screen = 'composer';
        this.composerValue = null;
    }

    async typeComposer(text: string): Promise<void> {
        this.record('typeComposer');
        this.typedTexts.push(text);
        this.composerValue = text;
    }

    async readComposer(): Promise<string | null> {
        this.record('readComposer');
        if (this.composerValue === null) return null;
        return this.options.readback ? this.options.readback(this.composerValue) : this.composerValue;
    }

    async sendComposer(): Promise<void> {
        this.record('sendComposer');
        if (this.options.sendFailure === 'unavailable') {
            throw new XDriverError('unavailable', 'send result unknown');
        }
        if (this.options.sendFailure === 'ui_not_found') {
            throw new XDriverError('ui_not_found', 'send button disabled');
        }
        if (this.composerValue !== null) this.sentTexts.push(this.composerValue);
        if (this.options.sendKeepsComposerOpen) return;
        this.composerValue = null;
        this.screen = 'feed';
    }

    async confirmTextVisible(text: string): Promise<boolean> {
        this.record('confirmTextVisible');
        if (this.options.sentVisible === false) return false;
        return this.sentTexts.includes(text);
    }

    async cancelComposer(): Promise<void> {
        this.record('cancelComposer');
        this.cancels += 1;
        this.composerValue = null;
        this.screen = 'feed';
    }

    async openReply(): Promise<void> {
        this.record('openReply');
        this.screen = 'composer';
        this.composerValue = null;
    }

    async verifyReplyTarget(text: string): Promise<boolean> {
        this.record('verifyReplyTarget');
        if (this.options.replyTargetVisible === false) return false;
        return (this.options.currentPost?.text ?? '') === text;
    }

    async tapLike(): Promise<'liked' | 'already' | 'unchanged' | 'unknown'> {
        this.record('tapLike');
        if (this.options.liked) return 'already';
        if (this.options.tapLikeUnknown) return 'unknown';
        if (this.options.tapLikeNoop) return 'unchanged';
        this.options.liked = true;
        return 'liked';
    }

    async readLiked(): Promise<boolean | null> {
        this.record('readLiked');
        if (this.detailOpened && this.options.likedAfterDetail !== undefined) {
            return this.options.likedAfterDetail;
        }
        if (this.options.readLikedReturnsNull) return null;
        return this.options.liked ?? false;
    }

    async screenshot(): Promise<Buffer> {
        this.record('screenshot');
        return Buffer.from('fake-screenshot');
    }

    async pageSource(): Promise<string> {
        this.record('pageSource');
        return this.options.pageSource ?? fakeXPageSource();
    }
}

/** Minimal accessibility tree that the candidate predicates can match. */
export function fakeXPageSource(input: {
    composer?: boolean;
    send?: boolean;
    like?: boolean;
    liked?: boolean;
    reply?: boolean;
    handle?: string;
    extra?: string;
} = {}): string {
    const elements = [
        '<XCUIElementTypeButton name="FabComposeButton" label="Compose" />',
        '<XCUIElementTypeButton name="Home" label="Home" />',
        ...(input.like || input.liked
            ? [`<XCUIElementTypeButton name="${input.liked ? 'Liked' : 'Like'}" label="${input.liked ? 'Liked' : 'Like'}" />`]
            : []),
        ...(input.reply ? ['<XCUIElementTypeButton name="Reply" label="Reply" />'] : []),
        ...(input.send ? ['<XCUIElementTypeButton name="Post" label="Post" />'] : []),
        ...(input.composer ? ['<XCUIElementTypeTextView name="TweetTextArea" label="What&#39;s happening?" value="" />'] : []),
        ...(input.handle ? [`<XCUIElementTypeStaticText name="${input.handle}" label="${input.handle}" />`] : []),
    ];
    return [
        '<?xml version="1.0" encoding="UTF-8"?>',
        '<AppiumAUT>',
        '<XCUIElementTypeApplication name="X" label="X">',
        ...elements,
        input.extra ?? '',
        '</XCUIElementTypeApplication>',
        '</AppiumAUT>',
    ].join('\n');
}
