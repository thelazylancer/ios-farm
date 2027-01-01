/**
 * Post detail. Open one named post, like it, comment a given sentence, go back
 * to For You. The sentence is supplied by the caller; this module does not
 * generate one.
 */

import { confirmPublication, type XPublicationEvidence } from './other-post.js';
import {
    fail,
    pass,
    sameHandle,
    samePost,
    uniquePost,
    type XAuthorText,
    type XHomeSnapshot,
    type XOtherPostSnapshot,
    type XPostSnapshot,
    type XProfileSnapshot,
    type XResult,
} from './types.js';

type DetailIdentity = Pick<XPostSnapshot, 'page' | 'post'>;

export interface XPostOpenEvidence {
    source: XHomeSnapshot | XProfileSnapshot | XOtherPostSnapshot;
    /** One verified open from this source, with no intervening navigation. */
    continuous: boolean;
    /** A caller-supplied account constraint known before opening the post. */
    expectedHandle?: string;
}

function matchesCommentSource(
    source: XOtherPostSnapshot,
    target: XAuthorText,
    detail: XAuthorText | null,
): boolean {
    const rootId = source.post?.id;
    if (source.page !== 'post' || source.composerOpen || !rootId?.trim() || !target.id || rootId === target.id) {
        return false;
    }
    const comment = uniquePost(source.comments, target.id);
    if (!comment || comment.promoted || !samePost(comment, target)) return false;
    if (detail?.id !== undefined && !samePost(comment, detail)) return false;
    return [comment.parentId, target.parentId, detail?.parentId].every((id) => id === undefined || id === rootId);
}

const relativeTimeSuffix = /\s+(?:刚刚|\d+\s*(?:秒钟?|分钟|小时|天)前|\d{4}年\d+月\d+日|\d+月\d+日|\d+\s*(?:s|m|h|d|seconds?|minutes?|hours?|days?)(?: ago)?|just now)$/i;

/**
 * A home AX cell can append its relative timestamp to the body when there
 * are no counter suffixes. Detail AX exposes the body and footer separately.
 * Accept only this exact, terminal metadata suffix while the detail has no
 * status ID; never remove words from the middle or from a detail body.
 */
export function samePostBody(card: Pick<XAuthorText, 'text'>, detail: Pick<XAuthorText, 'text'>): boolean {
    if (card.text === detail.text || detail.text === `${card.text}。` || detail.text === `${card.text}.`) return true;
    const match = card.text.match(relativeTimeSuffix);
    return !!match && card.text.slice(0, match.index).trimEnd() === detail.text;
}

function matchesUnidentifiedDetail(
    post: XAuthorText | null,
    target: XAuthorText,
    evidence?: XPostOpenEvidence,
): boolean {
    if (!evidence?.continuous || !post || post.id !== undefined || !target.id
        || post.truncated || post.promoted || !post.text.trim()) return false;
    const { source } = evidence;
    if ('forYou' in source && (source.page !== 'home' || !source.forYou)) return false;
    if (!('forYou' in source) && !('comments' in source) && source.page !== 'profile') return false;
    const posts = 'comments' in source ? source.comments : source.posts ?? [];
    const card = uniquePost(posts, target.id);
    if (!card || card.promoted || card.truncated || !samePost(card, target) || !samePostBody(card, post)) return false;
    const sourceHandle = card.handle ?? evidence.expectedHandle;
    if (!sameHandle(sourceHandle, post.handle)
        || (target.handle !== undefined && !sameHandle(target.handle, post.handle))) return false;
    const displayName = card.author.trim();
    if (!displayName || displayName !== post.author.trim()) return false;
    if (new Set([card.parentId, target.parentId, post.parentId].filter((id) => id !== undefined)).size > 1) return false;
    // A same-name row with no usable handle may still be a second match.
    return !posts.some((other) => other !== card
        && (sameHandle(other.handle, sourceHandle)
            || (!sameHandle(other.handle, other.handle) && other.author.trim() === displayName))
        && (other.truncated || other.text === card.text));
}

function onTarget(snapshot: DetailIdentity, target: XAuthorText, evidence?: XPostOpenEvidence): XResult {
    if (snapshot.page !== 'post') return fail('不在帖子详情页');
    const expectedHandle = evidence?.expectedHandle;
    if (expectedHandle !== undefined && !sameHandle(snapshot.post?.handle, expectedHandle)) {
        return fail('详情页账号与指定账号不一致');
    }
    if (evidence && 'comments' in evidence.source
        && (!evidence.continuous || !matchesCommentSource(evidence.source, target, snapshot.post))) {
        return fail('无法确认评论来自这条主帖');
    }
    if (!samePost(snapshot.post, target) && !matchesUnidentifiedDetail(snapshot.post, target, evidence)) {
        return fail('详情页对不上这条帖子');
    }
    return pass();
}

export function openedPost<T extends DetailIdentity>(snapshot: T, target: XAuthorText, evidence?: XPostOpenEvidence): XResult {
    return onTarget(snapshot, target, evidence);
}

export function likeConfirmed(before: XPostSnapshot, after: XPostSnapshot, target: XAuthorText): XResult {
    const started = onTarget(before, target);
    if (!started.ok) return started;
    const landed = onTarget(after, target);
    if (!landed.ok || !samePost(before.post, after.post)) return fail('点赞前后不是同一条帖子');
    if (before.like === 'liked') return fail('已经点过赞');
    if (before.like === 'unliked' && after.like === 'liked') return pass();
    return fail('点赞状态没有变成已赞');
}

export function commentLanded(
    snapshot: XPostSnapshot,
    target: XAuthorText,
    sentence: string,
    evidence?: XPublicationEvidence & { after: XOtherPostSnapshot },
): XResult {
    const landed = onTarget(snapshot, target);
    if (!landed.ok) return fail('评论前后不是同一条帖子');
    if (!sentence.trim()) return fail('评论句子为空');
    if (snapshot.composerOpen) return fail('发帖器还开着，不能当成已发出');
    if (evidence) {
        if (!samePost(evidence.after.post, snapshot.post)) return fail('评论前后不是同一条帖子');
        return confirmPublication({ ...evidence, sentence, parent: target });
    }
    return fail(snapshot.comments.includes(sentence) ? '同文不能证明是本账号刚发布的评论' : '页面上没有这条评论');
}

export function backOnHome(snapshot: XHomeSnapshot): XResult {
    if (snapshot.page === 'home' && snapshot.forYou) return pass();
    return fail('没有回到 For You 主页');
}
