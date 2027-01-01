/**
 * Page snapshots the four X page modules judge. A later device adapter fills
 * these in. Nothing here talks to a phone or a model.
 */

export interface XAuthorText {
    author: string;
    text: string;
    id?: string;
    handle?: string;
    parentId?: string;
    truncated?: boolean;
    media?: string;
    promoted?: boolean;
}

export type XPageName = 'home' | 'post' | 'profile' | 'unknown';
/** Read-only classification, not a target identity or a grant to send input. */
export type XCurrentPage =
    | { page: 'home'; tab: 'forYou' | 'following' | 'collapsed' }
    | { page: 'post'; kind: 'thread' | 'postOrThread' }
    | { page: 'profile'; owner: 'self' | 'other' | 'unknown'; postsSelected: boolean }
    | { page: 'drawer' | 'player' | 'composer' | 'menu' }
    | { page: 'unknown' | 'blocked'; reason: string };
export type XLikeState = 'unliked' | 'liked' | 'unknown';
export type XFollowControl = 'follow' | 'following' | 'absent';
export type XNavigation = 'back' | 'relaunch' | 'unknown';

export interface XSuccess {
    ok: true;
}

export interface XFailure {
    ok: false;
    reason: string;
}

export type XResult = XSuccess | XFailure;

export interface XHomeSnapshot {
    page: XPageName;
    forYou: boolean;
    posts: XAuthorText[];
}

export interface XPostSnapshot {
    page: XPageName;
    post: XAuthorText | null;
    like: XLikeState;
    /** Comment bodies only. The root post text is never a comment. */
    comments: string[];
    composerOpen: boolean;
}

export interface XReplyPlacement {
    parent: XAuthorText;
    text: string;
    /** The reply itself. Parent/placement or text alone cannot prove publication. */
    post?: XAuthorText;
}

export interface XOtherPostSnapshot {
    page: XPageName;
    post: XAuthorText | null;
    like: XLikeState;
    follow: XFollowControl;
    editProfile: boolean;
    comments: XAuthorText[];
    /** Visible status rows whose relation to the opened post is not known. */
    unplaced?: XAuthorText[];
    commentsState?: 'loading' | 'empty' | 'end';
    replies: XReplyPlacement[];
    composerOpen: boolean;
}

export interface XProfileSnapshot {
    page: XPageName;
    handle: string | null;
    follow: XFollowControl;
    editProfile: boolean;
    posts?: XAuthorText[];
}

/** Where a profile was opened from: a post, or one comment under that post. */
export interface XProfileSource {
    post: XAuthorText;
    comment: XAuthorText | null;
}

export interface XReturnSnapshot {
    page: XPageName;
    via: XNavigation;
    post: XAuthorText | null;
    comment: XAuthorText | null;
}

export function pass(): XSuccess {
    return { ok: true };
}

export function fail(reason: string): XFailure {
    return { ok: false, reason };
}

/** Preserve the original record, including media-only cards with a status ID. */
export function readablePost(post: XAuthorText | null | undefined): XAuthorText | null {
    if (!post || (!post.author.trim() && !sameHandle(post.handle, post.handle))) return null;
    if (!post.text.trim() && !(post.id?.trim() && post.media?.trim())) return null;
    return post;
}

/** Identity proof used by actions, confirmations and navigation. */
export function samePost(
    left: XAuthorText | null | undefined,
    right: XAuthorText | null | undefined,
): boolean {
    const a = readablePost(left);
    const b = readablePost(right);
    if (!a?.id?.trim() || a.id !== b?.id) return false;
    if (a.handle !== undefined && b.handle !== undefined && !sameHandle(a.handle, b.handle)) return false;
    if (a.parentId !== undefined && b.parentId !== undefined && a.parentId !== b.parentId) return false;
    return true;
}

/** Duplicate IDs are ambiguous, even when only one record has readable content. */
export function uniquePost(posts: readonly XAuthorText[], id: string): XAuthorText | null {
    if (!id.trim()) return null;
    const matching = posts.filter((post) => post.id === id);
    return matching.length === 1 ? readablePost(matching[0]) : null;
}

export function sameHandle(left: string | null | undefined, right: string | null | undefined): boolean {
    const a = (left ?? '').trim().match(/^@?([A-Za-z0-9_]+)$/)?.[1]?.toLowerCase();
    const b = (right ?? '').trim().match(/^@?([A-Za-z0-9_]+)$/)?.[1]?.toLowerCase();
    return a !== undefined && a === b;
}
