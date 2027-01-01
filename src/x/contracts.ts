import type { JsonObject } from '../types.js';

/** Stable ids for the X plugin and its tasks. */
export const X_PLUGIN_ID = 'local.x' as const;
export const X_DEFAULT_BUNDLE_ID = 'com.atebits.Tweetie2';
export const X_TASKS = {
    session: 'x-session',
    browse: 'x-browse',
    post: 'x-post',
    reply: 'x-reply',
    verify: 'x-verify',
    queue: 'x-queue-drain',
    pageAction: 'x-page-action',
} as const;

export type XTaskType = (typeof X_TASKS)[keyof typeof X_TASKS];
export type XStrategyId = 'daytime' | 'light' | 'dense';

export interface XStrategyConfig {
    preset: XStrategyId;
    window: {
        startHour: number;
        endHour: number;
        timezone: string;
    };
    session: {
        perDay: number;
        durationMin: number;
        durationMax: number;
    };
    browse: {
        flickMinMs: number;
        flickMaxMs: number;
        boutMin: number;
        boutMax: number;
        restMinMs: number;
        restMaxMs: number;
        dwellMinMs: number;
        dwellMaxMs: number;
    };
    post: {
        cap: number;
        probability: number;
        maxChars: number;
    };
    reply: {
        cap: number;
        until: number;
        maxChars: number;
        minTargetConfidence: number;
    };
    like: {
        cap: number;
        until: number;
    };
}

export interface XVerificationState {
    appVersion?: string;
    handle?: { verifiedAt: string };
    composer?: { verifiedAt: string };
    like?: { verifiedAt: string };
    reply?: { verifiedAt: string };
}

export interface XCoordinatePoint {
    x: number;
    y: number;
}

export interface XCoordinateOverrides {
    home?: XCoordinatePoint;
    search?: XCoordinatePoint;
    postButton?: XCoordinatePoint;
    composer?: XCoordinatePoint;
    send?: XCoordinatePoint;
    back?: XCoordinatePoint;
    like?: XCoordinatePoint;
    reply?: XCoordinatePoint;
    profile?: XCoordinatePoint;
}

export interface XDeviceConfig {
    expectedHandle: string;
    provider: string;
    personaText: string;
    postPromptText: string;
    commentPromptText: string;
    strategy: XStrategyConfig;
    autopilot?: {
        scheduleIds: string[];
        lastSessionAt?: string;
    };
    verification?: XVerificationState;
    coordinates?: XCoordinateOverrides;
}

export type XSessionPayload = JsonObject & {
    configRevision: number;
    durationMinutes: number;
    mode: 'auto' | 'browse';
    manual?: boolean;
};

export type XBrowsePayload = JsonObject & {
    durationMinutes: number;
};

export type XPostPayload = JsonObject & {
    text?: string;
    configRevision: number;
    recurringPublishConfirmed?: boolean;
};

export type XReplyPayload = JsonObject & {
    targetText?: string;
    text?: string;
    configRevision: number;
};

export type XQueuePayload = JsonObject & {
    configRevision: number;
};

export type XVerifyPayload = JsonObject;

export type XScreenKind = 'unknown' | 'home' | 'feed' | 'post' | 'composer' | 'profile' | 'login';

export interface XCurrentPost {
    text: string;
    confidence: number;
}

/**
 * Result of one like attempt on the control that was read before the tap.
 * `unknown` means the element went stale and no other post may be substituted;
 * `unchanged` means the same control still reads unliked.
 */
export type XLikeTapOutcome = 'liked' | 'already' | 'unchanged' | 'unknown';

export type XDriverErrorCode =
    | 'unverified'
    | 'unavailable'
    | 'not_signed_in'
    | 'wrong_account'
    | 'ui_not_found'
    | 'readback_unavailable';

export class XDriverError extends Error {
    constructor(readonly code: XDriverErrorCode, message: string) {
        super(message);
        this.name = 'XDriverError';
    }
}

export class XUnverifiedError extends XDriverError {
    constructor(action: string) {
        super('unverified', `X 的 ${action} 入口还没有在真机验证，不能执行`);
        this.name = 'XUnverifiedError';
    }
}

export interface XDriver {
    launch(): Promise<void>;
    /**
     * Terminate X and start it again. Back navigation cannot dismiss every
     * surface (the account drawer has no Back element), so recovery from an
     * unknown screen ends with this instead of retrying taps forever.
     */
    relaunch(): Promise<void>;
    close(): Promise<void>;
    appVersion(): Promise<string | null>;
    currentScreen(): Promise<XScreenKind>;
    readHandle(): Promise<string | null>;
    readCurrentPost(): Promise<XCurrentPost | null>;
    /**
     * Open the currently visible feed post's detail page and return its exact
     * text when the Post surface proves which post opened. Returns null when
     * the driver cannot prove the identity; callers must then skip the write
     * rather than act on an unknown post.
     */
    openPostDetail(): Promise<XCurrentPost | null>;
    scrollNext(): Promise<void>;
    tapBack(): Promise<void>;
    openComposer(): Promise<void>;
    typeComposer(text: string): Promise<void>;
    /** Exact composer value. null means the UI cannot prove the text, so a send is forbidden. */
    readComposer(): Promise<string | null>;
    sendComposer(): Promise<void>;
    /**
     * Best-effort proof that the sent text is on screen (timeline or thread).
     * A send that cannot be proven visible must be recorded ambiguous.
     */
    confirmTextVisible(text: string): Promise<boolean>;
    cancelComposer(): Promise<void>;
    openReply(): Promise<void>;
    /**
     * Exact visible-proof that the reply sheet still shows the intended target
     * post. Substring matches do not count: a different post on the page must
     * never satisfy the check.
     */
    verifyReplyTarget(text: string): Promise<boolean>;
    /**
     * Read one like control, tap that same control once, then re-read it.
     * Never re-runs the global locator after the tap: a second query could
     * bind a different post and report a like that never happened.
     */
    tapLike(): Promise<XLikeTapOutcome>;
    readLiked(): Promise<boolean | null>;
    screenshot(): Promise<Buffer>;
    /** Raw Appium page source. Used by x-verify to prove locators without tapping. */
    pageSource?(): Promise<string>;
}

export interface XVerificationResult {
    appVersion: string | null;
    handle: string | null;
    handleMatches: boolean;
    composerReadable: boolean;
    /** Whether the post-detail surface was actually proven before probing controls. */
    detailProven: boolean;
    likeAvailable: boolean;
    replyAvailable: boolean;
    /** False when the probe was inconclusive, so an absent control must not clear a previous pass. */
    likeProbed: boolean;
    replyProbed: boolean;
    checkedAt: string;
    notes: string[];
}

export type XActionKind = 'post' | 'comment' | 'like';
export type XQuotaAction = XActionKind | 'follow';
export type XActionOutcome = 'sent' | 'ambiguous' | 'not_sent' | 'observed';

export interface XDayCounts {
    post: number;
    comment: number;
    like: number;
}

export interface XLedgerDayCounts extends XDayCounts {
    /** Older automatic policy consumers use only the three original counts. */
    follow?: number;
}

export interface XPageActionReservation {
    executionId: string;
    bindingVersion: number;
    targetFingerprint: string;
    evidence: JsonObject;
}

export interface XReservedAction {
    tickId: string;
}

export interface XSessionStore {
    startSession(input: {
        accountId: string;
        executionId: string;
        configRevision: number;
        now: Date;
    }): Promise<{ sessionId: string }>;
    finishSession(input: {
        sessionId: string;
        outcome: string;
        haltReason?: string;
        now: Date;
    }): Promise<void>;
    dayCounts(input: { accountId: string; day: string }): Promise<XLedgerDayCounts>;
    reserveAction(input: {
        sessionId: string;
        accountId: string;
        deviceUdid: string;
        action: XQuotaAction;
        cap: number;
        now: Date;
        pageAction?: XPageActionReservation;
    }): Promise<XReservedAction | null>;
    commitIntent(input: {
        tickId: string;
        text: string;
        readback: string;
        targetTextHash?: string;
        now: Date;
    }): Promise<void>;
    completeSend(input: {
        tickId: string;
        outcome: 'sent' | 'ambiguous';
        /** Driver's data.evidence. A confirmed publication ID is checked against the reserved target. */
        pageResult?: unknown;
        now: Date;
    }): Promise<void>;
    /**
     * Close an intent row only when the driver proved the tap never happened
     * (unverified / button disabled). An unknown send must stay `ambiguous`.
     */
    completeUnsent(input: {
        tickId: string;
        reason: string;
        now: Date;
    }): Promise<void>;
    completeObserved(input: {
        tickId: string;
        outcome: 'liked' | 'scrolled' | 'idle';
        reason?: string;
        now: Date;
    }): Promise<void>;
    release(input: {
        tickId: string;
        reason: string;
        now: Date;
    }): Promise<void>;
}

export interface XSessionRuntime {
    driver: XDriver;
    config: XDeviceConfig;
    strategy: XStrategyConfig;
    accountId: string;
    deviceUdid: string;
    executionId: string;
    configRevision: number;
    sessionId: string;
    store: XSessionStore;
    signal: AbortSignal;
    mode: 'auto' | 'browse';
    log(line: string): Promise<void>;
    now(): Date;
}

export type XSessionOutcome = 'completed' | 'stopped' | 'halted' | 'failed';

export interface XSessionResult {
    outcome: XSessionOutcome;
    reason?: string;
}

export interface XLocatorCandidate {
    accessibilityId?: string;
    predicate?: string;
}

export interface XLocatorSet {
    composer: XLocatorCandidate[];
    send: XLocatorCandidate[];
    like: XLocatorCandidate[];
    reply: XLocatorCandidate[];
    handle: XLocatorCandidate[];
}
