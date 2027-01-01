/**
 * Candidate locator sets for X. Nothing in this file is "verified": `x-verify`
 * proves a candidate on a real device and records a timestamp, and the driver
 * refuses write actions until that timestamp exists.
 *
 * Keep this list per-app-version. Identifiers observed in the live 12.40.1
 * accessibility tree (`FabComposeButton`, `Compose post`, `Account Menu`,
 * `NavigationBarDashButton`) come first; label predicates follow. Do not add a
 * guessed accessibility id and call it verified.
 */

import type { XLocatorCandidate, XLocatorSet } from '../contracts.js';
import type { XCoordinatePoint } from '../contracts.js';
import type { XCoordinateOverrides } from '../contracts.js';

export interface XLocator extends XLocatorCandidate {
    /** Only used when the matching point was calibrated in devices.json. */
    point?: XCoordinatePoint;
}

/** The contract set plus the extra groups the driver needs to navigate safely. */
export interface XDriverLocatorSet extends XLocatorSet {
    composeButton: XLocator[];
    composer: XLocator[];
    send: XLocator[];
    like: XLocator[];
    reply: XLocator[];
    /** The inline "Post your reply" entry on the post detail page. */
    replyEntry: XLocator[];
    handle: XLocator[];
    profile: XLocator[];
    /**
     * The "Profile" entry inside the account drawer. Kept apart from `profile`
     * because the drawer still renders the avatar ("Account Menu") above it —
     * the feed locator would match that avatar and tap the drawer shut.
     */
    drawerProfile: XLocator[];
    cancel: XLocator[];
    discard: XLocator[];
    back: XLocator[];
    /** Dismisses the immersive media viewer opened by a media tap. */
    close: XLocator[];
}

/** Real identifiers observed in the live 12.40.1 accessibility tree. */
export const X_TREE_MARKS = {
    composerContainer: 'T1TweetComposeContainerViewController',
    composeButton: 'FabComposeButton',
    homeTimeline: 'THFHomeTimelineItems',
    /** Post detail page; the action bar and status id live here. */
    postDetail: 'T1ConversationContainerViewController',
    postTimeline: 'URTConversationTimeline',
    /** The inline reply composer bar on the post detail page. */
    inlineComposer: 'PersistentComposeTextView',
    /** Post detail action bar controls (labels: Reply/Like/Bookmark/Share). */
    favoriteButton: 'StatusFavoriteButton',
    replyButton: 'StatusReplyButton',
    /** The always-visible reply entry above the tab bar. */
    replyEntry: 'Post your reply',
    /** Submit control inside the inline reply composer. */
    inlineSend: 'PersistentReplySubmitButton',
    /**
     * The modal compose sheet's text view placeholder, live 12.40.1:
     * `name="What’s happening? "` with a curly apostrophe and a trailing
     * space. Only the empty state carries it; once typing starts the name is
     * replaced by the draft, so the driver keeps the bound element instead of
     * re-finding it.
     */
    modalComposerPlaceholder: 'What’s happening',
    /**
     * Header of the Premium upsell bottom sheet X raises over the timeline
     * (observed live 2026-11-06). The sheet hides the account entry and can
     * absorb the first tap; its Close button is a visible `Button` named
     * "Close". Only this exact header text triggers the dismissal.
     */
    premiumUpsell: 'Unlock ad-free timelines with Premium',
} as const;

function withPoint(candidates: readonly XLocator[], point: XCoordinatePoint | undefined): XLocator[] {
    return point ? candidates.map((candidate) => ({ ...candidate, point })) : [...candidates];
}

/**
 * Build the locator set for a device. Coordinate fallbacks are attached only
 * from the device's own calibrated overrides; the profile seed is never used
 * as a write fallback here.
 */
export function xLocators(overrides?: XCoordinateOverrides): XDriverLocatorSet {
    return {
        composeButton: withPoint([
            { accessibilityId: X_TREE_MARKS.composeButton },
            { predicate: 'label == "Compose post"' },
            { predicate: 'label == "Compose"' },
            { predicate: 'name == "Compose"' },
        ], overrides?.postButton),
        composer: withPoint([
            // Verified inline reply composer on the post detail page. It is
            // named, so it can never be confused with the post's own text.
            // The identifier form is asked for first: on this device a
            // predicate lookup costs about 80 s, an identifier about 10 s.
            { accessibilityId: X_TREE_MARKS.inlineComposer },
            { predicate: `name == "${X_TREE_MARKS.inlineComposer}"` },
            // Verified modal compose sheet (live 12.40.1). The placeholder is
            // only present while the draft is empty; the driver keeps the
            // bound element once it types.
            { predicate: `name BEGINSWITH "${X_TREE_MARKS.modalComposerPlaceholder}"` },
            { predicate: `label BEGINSWITH "${X_TREE_MARKS.modalComposerPlaceholder}"` },
            { predicate: 'label CONTAINS "What\'s happening"' },
            { predicate: 'value CONTAINS "What\'s happening"' },
            // Modal reply sheet placeholder; kept last so the post page's
            // reply entry cannot shadow the real draft field.
            { predicate: 'label CONTAINS "Post your reply"' },
        ], overrides?.composer),
        send: withPoint([
            { accessibilityId: X_TREE_MARKS.inlineSend },
            { predicate: `name == "${X_TREE_MARKS.inlineSend}"` },
            { predicate: 'label == "Post"' },
            { predicate: 'name == "Post"' },
            { predicate: 'label == "Reply"' },
            { predicate: 'name == "Reply"' },
        ], overrides?.send),
        like: withPoint([
            // Verified post detail action bar. Its label is "Like" before and
            // "Undo like" after, so the state is readable both ways.
            { accessibilityId: X_TREE_MARKS.favoriteButton },
            { predicate: `name == "${X_TREE_MARKS.favoriteButton}"` },
            { predicate: 'label == "Undo like"' },
            { predicate: 'label == "Like"' },
            { predicate: 'label == "Liked"' },
            { predicate: 'name == "Like"' },
            { predicate: 'name == "Liked"' },
        ], overrides?.like),
        reply: withPoint([
            { accessibilityId: X_TREE_MARKS.replyButton },
            { predicate: `name == "${X_TREE_MARKS.replyButton}"` },
            { predicate: 'label == "Reply"' },
            { predicate: 'name == "Reply"' },
        ], overrides?.reply),
        replyEntry: [
            { predicate: `name == "${X_TREE_MARKS.replyEntry}"` },
            { predicate: `label == "${X_TREE_MARKS.replyEntry}"` },
        ],
        handle: [
            { predicate: 'label BEGINSWITH "@"' },
            { predicate: 'name BEGINSWITH "@"' },
        ],
        profile: [
            // The 12.40.1 build has no profile tab; the account entry is the
            // top-left avatar, exposed as "Account Menu" / NavigationBarDashButton.
            // Identifier first: it is an order of magnitude cheaper to query.
            { accessibilityId: 'NavigationBarDashButton' },
            { predicate: 'label == "Account Menu"' },
            { predicate: 'name == "NavigationBarDashButton"' },
            { predicate: 'label == "Profile"' },
            { predicate: 'name == "Profile"' },
        ],
        drawerProfile: [
            // Live 12.40.1 drawer: Button name/label "Profile" at the top of
            // the menu collection, directly below the account header.
            { accessibilityId: 'Profile' },
            { predicate: 'name == "Profile"' },
            { predicate: 'label == "Profile"' },
        ],
        cancel: [
            { predicate: 'label == "Cancel"' },
            { predicate: 'label == "Close"' },
            { predicate: 'name == "Cancel"' },
            { predicate: 'name == "Close"' },
        ],
        discard: [
            { predicate: 'label == "Discard"' },
            { predicate: 'label == "Discard post"' },
            { predicate: 'label == "Discard reply"' },
            { predicate: 'name == "Discard"' },
        ],
        back: [
            // X's navigation back chevron carries the label "Back"; asking
            // for it as an identifier costs seconds instead of a predicate
            // scan over the whole feed.
            { accessibilityId: 'Back' },
            { predicate: 'label == "Back"' },
            { predicate: 'name == "Back"' },
        ],
        close: [
            { accessibilityId: 'CloseButton' },
            // The Premium sheet's close is a Button named "Close" (live
            // 2026-11-06); without the identifier form the dismissal would
            // spend two predicate scans before finding it.
            { accessibilityId: 'Close' },
            { predicate: 'name == "CloseButton"' },
            { predicate: 'label == "Close"' },
            { predicate: 'name == "Close"' },
        ],
    };
}

/** Merge a caller-supplied contract set over the built-in candidates. */
export function resolveXLocators(
    locators: XLocatorSet | undefined,
    defaults: XDriverLocatorSet,
): XDriverLocatorSet {
    if (!locators) return defaults;
    const extra = locators as Partial<XDriverLocatorSet>;
    return {
        composeButton: extra.composeButton ?? defaults.composeButton,
        composer: extra.composer ?? defaults.composer,
        send: extra.send ?? defaults.send,
        like: extra.like ?? defaults.like,
        reply: extra.reply ?? defaults.reply,
        replyEntry: extra.replyEntry ?? defaults.replyEntry,
        handle: extra.handle ?? defaults.handle,
        profile: extra.profile ?? defaults.profile,
        drawerProfile: extra.drawerProfile ?? defaults.drawerProfile,
        cancel: extra.cancel ?? defaults.cancel,
        discard: extra.discard ?? defaults.discard,
        back: extra.back ?? defaults.back,
        close: extra.close ?? defaults.close,
    };
}

/**
 * Like state from an accessibility label. The live post detail page exposes
 * `StatusFavoriteButton` as label "Like" while unliked and "Undo like" once
 * liked. Whole-value matching keeps unrelated labels that merely contain the
 * word "like" from being read as a state.
 */
export function likeStateFromLabel(label: string): boolean | null {
    const lower = label.trim().toLowerCase();
    if (!lower) return null;
    if (lower === 'undo like' || lower === 'unlike' || lower === 'liked') return true;
    if (lower === 'like' || lower === 'favourite' || lower === 'favorited' || lower === 'favourited') {
        return false;
    }
    return null;
}

export interface PageSourceMatchOptions {
    /**
     * X keeps a discarded composer's text view in the tree with
     * `visible="false"`. A presence check that must mean "still on screen"
     * opts into this; plain locator evidence does not.
     */
    requireVisible?: boolean;
    /**
     * With `requireVisible`, treat a missing `visible` attribute as unknown
     * and therefore still present. Safety checks that must never mistake an
     * open surface for a closed one opt into this.
     */
    unknownVisibilityCounts?: boolean;
}

/** Attribute evidence for a candidate; this does not prove the control is hittable. */
export function pageSourceMatches(
    source: string,
    candidate: XLocatorCandidate,
    options: PageSourceMatchOptions = {},
): boolean {
    const predicate = candidate.predicate
        ? /^(name|label|identifier|value|type)\s*(==|CONTAINS|BEGINSWITH)\s*(?:"([^"]*)"|'([^']*)')$/.exec(candidate.predicate)
        : null;
    if (!candidate.accessibilityId && !predicate) return false;

    for (const element of source.matchAll(/<[A-Za-z_][\w:.-]*\b([^<>]*)>/g)) {
        const attributes = [...(element[1] ?? '').matchAll(/\s([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)];
        if (options.requireVisible) {
            const visible = attributes.find((attribute) => attribute[1] === 'visible');
            if (!visible) {
                if (!options.unknownVisibilityCounts) continue;
            } else if (decodeSourceValue(visible[2] ?? visible[3] ?? '') !== 'true') {
                continue;
            }
        }
        for (const attribute of attributes) {
            const name = attribute[1];
            const value = decodeSourceValue(attribute[2] ?? attribute[3] ?? '');
            if (candidate.accessibilityId) {
                if (['name', 'label', 'identifier'].includes(name ?? '') && value === candidate.accessibilityId) return true;
                continue;
            }
            if (!predicate || name !== predicate[1]) continue;
            const literal = predicate[3] ?? predicate[4] ?? '';
            if (predicate[2] === '==' && value === literal) return true;
            if (predicate[2] === 'CONTAINS' && value.includes(literal)) return true;
            if (predicate[2] === 'BEGINSWITH' && value.startsWith(literal)) return true;
        }
    }
    return false;
}

/** Any candidate from the group appears in the tree. */
export function pageSourceHasAny(source: string, candidates: readonly XLocatorCandidate[]): boolean {
    return candidates.some((candidate) => pageSourceMatches(source, candidate));
}

/** Any candidate is present and the containing element is on screen. */
export function pageSourceHasVisibleAny(source: string, candidates: readonly XLocatorCandidate[]): boolean {
    return candidates.some((candidate) => pageSourceMatches(source, candidate, { requireVisible: true }));
}

/**
 * The `value` attribute of the first visible element matching one of the
 * candidates. The feed's account entry exposes the signed-in display name as
 * its value; identity caching re-reads exactly this string before trusting a
 * previous full proof.
 */
export function pageSourceVisibleValueAny(
    source: string,
    candidates: readonly XLocatorCandidate[],
): string | null {
    for (const element of source.matchAll(/<[A-Za-z_][\w:.-]*\b([^<>]*)>/g)) {
        const attributes = [...(element[1] ?? '').matchAll(/\s([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)];
        const visible = attributes.find((attribute) => attribute[1] === 'visible');
        if (visible && decodeSourceValue(visible[2] ?? visible[3] ?? '') !== 'true') continue;
        if (!matchesAnyCandidate(attributes, candidates)) continue;
        const value = attributes.find((attribute) => attribute[1] === 'value');
        const decoded = value ? decodeSourceValue(value[2] ?? value[3] ?? '').trim() : '';
        if (decoded) return decoded;
    }
    return null;
}

/**
 * Presence check for a surface that must be proven closed (the composer).
 * Explicitly hidden nodes do not count; nodes without a `visible` attribute
 * are unknown and count as present.
 */
export function pageSourceMayShowAny(source: string, candidates: readonly XLocatorCandidate[]): boolean {
    return candidates.some((candidate) => pageSourceMatches(source, candidate, {
        requireVisible: true,
        unknownVisibilityCounts: true,
    }));
}

/**
 * Exact text shown by an on-screen element. Used to prove a post/reply exists
 * after the send tap: the discarded composer leaves a `visible="false"` text
 * view carrying the same string, so an element with an explicit
 * `visible="false"` never counts. Elements without a `visible` attribute are
 * treated as visible (XCUITest omits it on some node types).
 */
export function pageSourceHasVisibleText(source: string, text: string): boolean {
    if (!text) return false;
    for (const value of visibleSourceValues(source)) {
        if (value.includes(text)) return true;
    }
    return false;
}

/**
 * Visible-text proof that ignores elements matching `excluded`. Send results
 * use this to exclude the composer: a failed tap can leave the composer's
 * TextView in the tree without a `visible` attribute, and its value must never
 * be mistaken for the published post.
 */
export function pageSourceHasVisibleTextOutside(
    source: string,
    text: string,
    excluded: readonly XLocatorCandidate[],
): boolean {
    if (!text) return false;
    for (const element of source.matchAll(/<[A-Za-z_][\w:.-]*\b([^<>]*)>/g)) {
        const attributes = [...(element[1] ?? '').matchAll(/\s([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)];
        if (matchesAnyCandidate(attributes, excluded)) continue;
        const visible = attributes.find((attribute) => attribute[1] === 'visible');
        if (visible && decodeSourceValue(visible[2] ?? visible[3] ?? '') !== 'true') continue;
        for (const attribute of attributes) {
            if (!['label', 'value', 'name'].includes(attribute[1] ?? '')) continue;
            if (decodeSourceValue(attribute[2] ?? attribute[3] ?? '').includes(text)) return true;
        }
    }
    return false;
}

function matchesAnyCandidate(
    attributes: RegExpMatchArray[],
    candidates: readonly XLocatorCandidate[],
): boolean {
    for (const candidate of candidates) {
        const predicate = candidate.predicate
            ? /^(name|label|identifier|value|type)\s*(==|CONTAINS|BEGINSWITH)\s*(?:"([^"]*)"|'([^']*)')$/.exec(candidate.predicate)
            : null;
        if (!candidate.accessibilityId && !predicate) continue;
        for (const attribute of attributes) {
            const name = attribute[1];
            const value = decodeSourceValue(attribute[2] ?? attribute[3] ?? '');
            if (candidate.accessibilityId) {
                if (['name', 'label', 'identifier'].includes(name ?? '') && value === candidate.accessibilityId) return true;
                continue;
            }
            if (!predicate || name !== predicate[1]) continue;
            const literal = predicate[3] ?? predicate[4] ?? '';
            if (predicate[2] === '==' && value === literal) return true;
            if (predicate[2] === 'CONTAINS' && value.includes(literal)) return true;
            if (predicate[2] === 'BEGINSWITH' && value.startsWith(literal)) return true;
        }
    }
    return false;
}

/**
 * Exact visible-text match. Reply targets use this so a truncated or
 * different post on the page can never satisfy the check.
 */
export function pageSourceHasVisibleExactText(source: string, text: string): boolean {
    if (!text) return false;
    for (const value of visibleSourceValues(source)) {
        if (value === text) return true;
    }
    return false;
}

/**
 * Exact visible text carried by an element of one of the given types.
 * Identity proofs use this so page prose — a tweet whose whole text is
 * "Edit profile", for example — can never stand in for the control itself.
 */
export function pageSourceHasVisibleExactTextOfType(
    source: string,
    text: string,
    types: readonly string[],
): boolean {
    if (!text) return false;
    for (const element of source.matchAll(/<[A-Za-z_][\w:.-]*\b([^<>]*)>/g)) {
        const attributes = [...(element[1] ?? '').matchAll(/\s([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)];
        const type = attributes.find((attribute) => attribute[1] === 'type');
        if (!type || !types.includes(decodeSourceValue(type[2] ?? type[3] ?? ''))) continue;
        const visible = attributes.find((attribute) => attribute[1] === 'visible');
        if (visible && decodeSourceValue(visible[2] ?? visible[3] ?? '') !== 'true') continue;
        for (const attribute of attributes) {
            if (!['label', 'value', 'name'].includes(attribute[1] ?? '')) continue;
            if (decodeSourceValue(attribute[2] ?? attribute[3] ?? '') === text) return true;
        }
    }
    return false;
}

function* visibleSourceValues(source: string): Generator<string> {
    for (const element of source.matchAll(/<[A-Za-z_][\w:.-]*\b([^<>]*)>/g)) {
        const attributes = [...(element[1] ?? '').matchAll(/\s([A-Za-z_:][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)];
        const visible = attributes.find((attribute) => attribute[1] === 'visible');
        if (visible && decodeSourceValue(visible[2] ?? visible[3] ?? '') !== 'true') continue;
        for (const attribute of attributes) {
            if (!['label', 'value', 'name'].includes(attribute[1] ?? '')) continue;
            yield decodeSourceValue(attribute[2] ?? attribute[3] ?? '');
        }
    }
}

function fromCodePoint(value: number): string {
    return Number.isInteger(value) && value >= 0 && value <= 0x10FFFF ? String.fromCodePoint(value) : '�';
}

function decodeSourceValue(value: string): string {
    return value
        .replace(/&#x([0-9a-fA-F]+);/g, (_match, hex: string) => fromCodePoint(Number.parseInt(hex, 16)))
        .replace(/&#(\d+);/g, (_match, decimal: string) => fromCodePoint(Number(decimal)))
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&amp;/g, '&');
}
