/**
 * Home page. Read the For You timeline and move to the next post.
 * This module has no follow, like, or comment: those belong to other pages.
 */

import { fail, pass, readablePost, samePost, uniquePost, type XAuthorText, type XHomeSnapshot, type XResult } from './types.js';

export interface XHomePosts {
    ok: true;
    posts: XAuthorText[];
}

export function readHome(snapshot: XHomeSnapshot): XHomePosts | { ok: false; reason: string } {
    if (snapshot.page !== 'home' || !snapshot.forYou) {
        return fail('不是 For You 时间线');
    }
    const posts = snapshot.posts
        .map((post) => readablePost(post))
        .filter((post): post is XAuthorText => post !== null);
    if (posts.length === 0) return fail('读不到可见帖子');
    return { ok: true, posts };
}

/** Require a changed leading ID and a newly visible ID, not just refreshed text or reordering. */
export function scrolledHome(before: XHomeSnapshot, after: XHomeSnapshot): XResult {
    const first = readHome(before);
    if (!first.ok) return fail('滑之前不在主页');
    const next = readHome(after);
    if (!next.ok) return fail('滑走后离开了主页');
    const firstId = first.posts[0]?.id;
    const nextId = next.posts[0]?.id;
    if (!firstId || !nextId || !uniquePost(before.posts, firstId) || !uniquePost(after.posts, nextId)
        || next.posts.some((post) => post.id === firstId)) return fail('没有滑到下一条');
    const idsBefore = new Set(before.posts.map((post) => post.id));
    if (!next.posts.some((post) => !post.promoted && post.id && !idsBefore.has(post.id) && uniquePost(after.posts, post.id))) {
        return fail('没有滑到下一条');
    }
    const idsAfter = new Set(after.posts.map((post) => post.id));
    const overlapBefore = first.posts.filter((post) => post.id && idsAfter.has(post.id));
    const overlapAfter = next.posts.filter((post) => post.id && idsBefore.has(post.id));
    if (overlapBefore.length !== overlapAfter.length || overlapBefore.some((post, index) => !samePost(post, overlapAfter[index]))) {
        return fail('没有滑到下一条');
    }
    return pass();
}
