import { confirmPublication, type XPublication } from './other-post.js';
import { openedPost } from './post.js';
import {
    fail,
    pass,
    sameHandle,
    samePost,
    uniquePost,
    type XAuthorText,
    type XFollowControl,
    type XHomeSnapshot,
    type XLikeState,
    type XPostSnapshot,
    type XResult,
} from './types.js';

/** States must be observed on controls belonging to this particular card. */
export interface XHomeCardObservation {
    snapshot: XHomeSnapshot;
    id: string;
    like?: XLikeState;
    follow?: XFollowControl;
}

export function selectCard(snapshot: XHomeSnapshot, id: string): XAuthorText | null {
    if (snapshot.page !== 'home' || !snapshot.forYou) return null;
    const card = uniquePost(snapshot.posts, id);
    return card && !card.promoted ? card : null;
}

function sameCard(left: XAuthorText | null, right: XAuthorText): boolean {
    return !!left && !right.promoted && samePost(left, right)
        && (left.media === undefined || right.media === undefined || left.media === right.media)
        && (left.text === right.text || !!left.truncated || !!right.truncated);
}

export function cardStillVisible(snapshot: XHomeSnapshot, target: XAuthorText): XResult {
    return target.id && sameCard(selectCard(snapshot, target.id), target)
        ? pass()
        : fail('没有在 For You 找到同一条卡片');
}

export function openedCard<T extends Pick<XPostSnapshot, 'page' | 'post'>>(
    source: XHomeSnapshot,
    id: string,
    after: T,
    continuous = false,
): XResult {
    const card = selectCard(source, id);
    return card ? openedPost(after, card, { source, continuous }) : fail('没有在 For You 找到指定卡片');
}

/** Verify publication on the selected card's post; the caller records the actual tap path. */
export function commentConfirmed(source: XHomeSnapshot, id: string, evidence: Omit<XPublication, 'parent'>): XResult {
    const card = selectCard(source, id);
    if (!card || id !== evidence.before.post?.id || id !== evidence.after.post?.id) {
        return fail('评论不属于指定 For You 卡片');
    }
    return confirmPublication({ ...evidence, parent: card });
}

function sameOtherCard(
    before: XHomeCardObservation,
    after: XHomeCardObservation,
    target: XAuthorText,
    actor: string,
): XResult {
    if (!target.id || before.id !== target.id || after.id !== target.id) return fail('控件不属于指定卡片');
    const first = selectCard(before.snapshot, target.id);
    const next = selectCard(after.snapshot, target.id);
    if (!first || !next || !sameCard(first, target) || !sameCard(next, target) || !sameCard(first, next)) {
        return fail('前后不是同一条 For You 卡片');
    }
    if (!actor.trim() || !first.handle || !sameHandle(first.handle, next.handle)) {
        return fail('无法证明卡片作者');
    }
    if (sameHandle(first.handle, actor)) return fail('这是自己的卡片');
    return pass();
}

export function likeConfirmed(
    before: XHomeCardObservation,
    after: XHomeCardObservation,
    target: XAuthorText,
    actor: string,
): XResult {
    const same = sameOtherCard(before, after, target, actor);
    if (!same.ok) return same;
    if (before.like === 'liked') return fail('已经点过赞');
    if (before.like === 'unliked' && after.like === 'liked') return pass();
    return fail('卡片点赞状态没有变成已赞');
}

export function followConfirmed(
    before: XHomeCardObservation,
    after: XHomeCardObservation,
    target: XAuthorText,
    actor: string,
): XResult {
    const same = sameOtherCard(before, after, target, actor);
    if (!same.ok) return same;
    if (before.follow === 'following') return fail('已经关注');
    if (before.follow === 'follow' && after.follow === 'following') return pass();
    return fail('卡片关注状态没有变成已关注');
}
