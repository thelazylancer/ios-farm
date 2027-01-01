/**
 * Someone else's post. Own posts (Edit Profile, no Follow) are refused.
 * Follow, like, comment, read the thread, and reply under one comment.
 * Reply text is supplied by the caller.
 */

import {
    fail,
    pass,
    readablePost,
    sameHandle,
    samePost,
    type XAuthorText,
    type XOtherPostSnapshot,
    type XResult,
} from './types.js';

export function isOtherPost(snapshot: XOtherPostSnapshot, actor?: string): XResult {
    if (snapshot.page !== 'post' || !readablePost(snapshot.post)) return fail('不在帖子详情页');
    if (snapshot.post?.promoted) return fail('这是广告帖');
    if (snapshot.editProfile) return fail('这是自己的帖子');
    if (actor !== undefined) {
        if (!snapshot.post?.handle || sameHandle(snapshot.post.handle, actor)) {
            return fail('这是自己的帖子');
        }
    } else if (snapshot.follow === 'absent') {
        return fail('分不清是不是别人的帖子');
    }
    return pass();
}

function sameOther(before: XOtherPostSnapshot, after: XOtherPostSnapshot, actor?: string): XResult {
    const started = isOtherPost(before, actor);
    if (!started.ok) return started;
    const landed = isOtherPost(after, actor);
    if (!landed.ok) return landed;
    if (!samePost(before.post, after.post)) return fail('前后不是同一条帖子');
    return pass();
}

export function followConfirmed(before: XOtherPostSnapshot, after: XOtherPostSnapshot, actor?: string): XResult {
    const same = sameOther(before, after, actor);
    if (!same.ok) return same.reason === '前后不是同一条帖子' ? fail('关注前后不是同一条帖子') : same;
    if (before.follow === 'following') return fail('已经关注');
    if (!sameHandle(before.post?.handle, after.post?.handle)) return fail('无法确认关注前后是同一账号');
    if (before.follow === 'follow' && after.follow === 'following') return pass();
    return fail('关注没有生效');
}

export function unfollowConfirmed(before: XOtherPostSnapshot, after: XOtherPostSnapshot, actor?: string): XResult {
    const same = sameOther(before, after, actor);
    if (!same.ok) return same.reason === '前后不是同一条帖子' ? fail('取消关注前后不是同一条帖子') : same;
    if (before.follow !== 'following') return fail('取消关注前状态不是已关注');
    if (sameHandle(before.post?.handle, after.post?.handle) && after.follow === 'follow') return pass();
    return fail('取消关注没有生效');
}

export function unlikeConfirmed(before: XOtherPostSnapshot, after: XOtherPostSnapshot, actor?: string): XResult {
    const same = sameOther(before, after, actor);
    if (!same.ok) return same;
    if (before.like !== 'liked') return fail('取消点赞前状态不是已赞');
    return after.like === 'unliked' ? pass() : fail('取消点赞没有生效');
}

export function likeConfirmed(before: XOtherPostSnapshot, after: XOtherPostSnapshot, actor?: string): XResult {
    const same = sameOther(before, after, actor);
    if (!same.ok) return same;
    if (before.like === 'liked') return fail('已经点过赞');
    if (before.like === 'unliked' && after.like === 'liked') return pass();
    return fail('点赞状态没有变成已赞');
}

export interface XPublicationEvidence {
    before: XOtherPostSnapshot;
    actor: string;
}

export interface XPublication extends XPublicationEvidence {
    after: XOtherPostSnapshot;
    sentence: string;
    parent: XAuthorText;
}

function replyRecords(snapshot: XOtherPostSnapshot): XAuthorText[] {
    return snapshot.replies.flatMap((reply) => reply.post ? [reply.post] : []);
}

/** Verify a newly published record directly under the selected post or comment. */
export function confirmPublication({ before, after, actor, sentence, parent }: XPublication): XResult {
    if (!sentence.trim()) return fail('评论句子为空');
    if (after.composerOpen) return fail('发帖器还开着，不能当成已发出');
    const started = isOtherPost(before, actor);
    if (!started.ok) return started;
    const landed = isOtherPost(after, actor);
    if (!landed.ok) return landed;
    if (!samePost(before.post, after.post)) return fail('前后不是同一条帖子');
    if (before.commentsState === 'loading' || after.commentsState === 'loading') return fail('评论还在加载');
    const rootId = before.post?.id;
    if (!rootId || !parent.id?.trim()) return fail('无法证明评论的父帖');

    let candidates: XAuthorText[];
    if (parent.id === rootId) {
        if (!samePost(parent, before.post) || !samePost(parent, after.post)) {
            return fail('无法证明评论的父帖');
        }
        candidates = after.comments;
    } else {
        const matching = before.comments.filter((comment) => comment.id === parent.id);
        const attached = matching[0];
        if (matching.length !== 1 || attached?.parentId !== rootId || !samePost(attached, parent)) {
            return fail('无法证明指定评论属于这条主帖');
        }
        const observedParents = [...after.comments, ...after.replies.map((reply) => reply.parent)];
        if (observedParents.some((comment) => comment.id === parent.id && !samePost(attached, comment))) {
            return fail('指定评论的身份前后不一致');
        }
        candidates = after.replies.flatMap((reply) =>
            reply.post && reply.text === sentence && samePost(reply.parent, attached)
            && samePost(reply.parent, parent) ? [reply.post] : [],
        );
    }

    const priorRecords = [...before.comments, ...replyRecords(before)];
    const priorRepliesWithoutRecords = before.replies.some((reply) => !reply.post && reply.text === sentence
        && (!reply.parent.id || reply.parent.id === parent.id));
    const priorWithoutId = priorRecords.some((record) => !record.id?.trim()
        && (record.parentId === undefined || record.parentId === parent.id)
        && (!sameHandle(record.handle, record.handle) || sameHandle(record.handle, actor))
        && (record.truncated || record.text === sentence));
    if (priorWithoutId || priorRepliesWithoutRecords) return fail('旧同文记录没有身份，无法证明新发布');

    const previous = [...priorRecords, ...before.replies.map((reply) => reply.parent)];
    const visible = [...after.comments, ...replyRecords(after)];
    const published = candidates.filter((candidate) =>
        readablePost(candidate) && candidate.id?.trim() && candidate.id !== rootId && candidate.id !== parent.id
        && candidate.parentId === parent.id && !candidate.truncated && !candidate.promoted
        && candidate.text === sentence && sameHandle(candidate.handle, actor)
        && !previous.some((record) => record.id === candidate.id)
        && visible.filter((record) => record.id === candidate.id).length === 1,
    );
    return published.length === 1 ? pass() : fail('页面上没有可验证的新评论或回复');
}

export function commentLanded(snapshot: XOtherPostSnapshot, sentence: string, evidence?: XPublicationEvidence): XResult {
    const other = isOtherPost(snapshot, evidence?.actor);
    if (!other.ok) return other;
    if (!sentence.trim()) return fail('评论句子为空');
    if (snapshot.composerOpen) return fail('发帖器还开着，不能当成已发出');
    if (evidence && snapshot.post) {
        return confirmPublication({ ...evidence, after: snapshot, sentence, parent: snapshot.post });
    }
    return fail(snapshot.comments.some((comment) => comment.text === sentence)
        ? '同文不能证明是本账号刚发布的评论'
        : '页面上没有这条评论');
}

export interface XCommentList {
    ok: true;
    comments: XAuthorText[];
    state?: 'empty' | 'end';
}

export function readComments(snapshot: XOtherPostSnapshot, actor?: string): XCommentList | { ok: false; reason: string } {
    const other = isOtherPost(snapshot, actor);
    if (!other.ok) return other;
    if (snapshot.commentsState === 'loading') return fail('评论还在加载');
    const rootId = snapshot.post?.id;
    const identified = new Map<string, XAuthorText>();
    const comments: XAuthorText[] = [];
    for (const row of snapshot.comments) {
        const comment = readablePost(row);
        if (!comment) continue;
        if (rootId && comment.id === rootId) continue;
        if (comment.id?.trim()) {
            const previous = identified.get(comment.id);
            if (previous) {
                if (!samePost(previous, comment)) return fail('可见评论身份冲突');
                continue;
            }
            identified.set(comment.id, comment);
        }
        if (rootId && comment.parentId !== undefined && comment.parentId !== rootId) continue;
        comments.push(comment);
    }
    if (snapshot.commentsState === 'empty') {
        return comments.length === 0 ? { ok: true, comments, state: 'empty' } : fail('空态与可见评论冲突');
    }
    if (snapshot.commentsState === 'end') return { ok: true, comments, state: 'end' };
    return comments.length ? { ok: true, comments } : fail('读不到评论');
}

export function scrolledComments(before: XOtherPostSnapshot, after: XOtherPostSnapshot, actor?: string): XResult {
    const first = readComments(before, actor);
    if (!first.ok) return first;
    const next = readComments(after, actor);
    if (!next.ok) return next;
    if (!samePost(before.post, after.post)) return fail('前后不是同一条帖子');
    if (!first.comments.some((comment) => comment.id?.trim())) return fail('无法确认滑动前的评论位置');
    const seen = new Set(before.comments.map((comment) => comment.id));
    return next.comments.some((comment) => comment.id?.trim() && !seen.has(comment.id))
        ? pass()
        : fail(next.state === 'end' ? '评论已经到底' : '评论没有往下走');
}

export function repliedToComment(
    snapshot: XOtherPostSnapshot,
    comment: XAuthorText,
    sentence: string,
    evidence?: XPublicationEvidence,
): XResult {
    const other = isOtherPost(snapshot, evidence?.actor);
    if (!other.ok) return other;
    const parent = readablePost(comment);
    if (!parent || (parent.id && parent.id === snapshot.post?.id)) {
        return fail('这是主帖，不是一条评论');
    }
    if (!sentence.trim()) return fail('回复句子为空');
    if (snapshot.composerOpen) return fail('发帖器还开着，不能当成已发出');
    if (!evidence) return fail('回复没有挂在这条评论下面');
    return confirmPublication({ ...evidence, after: snapshot, sentence, parent });
}
