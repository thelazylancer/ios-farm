/**
 * Someone else's profile, opened from a post or a comment.
 * Success is Follow without Edit Profile, and a back navigation to that same
 * source. A relaunch onto Home is not a return.
 */

import {
    fail,
    pass,
    sameHandle,
    samePost,
    uniquePost,
    type XAuthorText,
    type XNavigation,
    type XProfileSnapshot,
    type XProfileSource,
    type XResult,
    type XReturnSnapshot,
} from './types.js';

export function openedOtherProfile(snapshot: XProfileSnapshot, handle: string): XResult {
    if (snapshot.page !== 'profile') return fail('不在个人页');
    if (snapshot.editProfile) return fail('这是自己的主页');
    if (snapshot.follow === 'absent') return fail('主页上没有关注按钮，无法证明是别人');
    if (!sameHandle(snapshot.handle, handle)) return fail('主页账号与要点的人不一致');
    return pass();
}

export function profileFollowConfirmed(before: XProfileSnapshot, after: XProfileSnapshot, actor: string, reverse = false): XResult {
    if (!before.handle || !actor || sameHandle(before.handle, actor)) return fail('不能对本人执行关注操作');
    const started = openedOtherProfile(before, before.handle);
    if (!started.ok) return started;
    const ended = openedOtherProfile(after, before.handle);
    if (!ended.ok) return ended;
    if (before.follow !== (reverse ? 'following' : 'follow')) return fail('主页关注前状态不符');
    return after.follow === (reverse ? 'follow' : 'following') ? pass() : fail('主页关注状态没有改变');
}

export function selectProfilePost(snapshot: XProfileSnapshot, id: string): XAuthorText | null {
    if (snapshot.page !== 'profile' || !sameHandle(snapshot.handle, snapshot.handle)) return null;
    const post = uniquePost(snapshot.posts ?? [], id);
    if (!post || post.promoted || (post.handle !== undefined && !sameHandle(post.handle, snapshot.handle))) return null;
    return post;
}

export function returnedToProfile(before: XProfileSnapshot, after: XProfileSnapshot, via: XNavigation): XResult {
    if (via !== 'back') return fail('没有后退回来源个人页');
    if (before.page !== 'profile' || after.page !== 'profile' || !sameHandle(before.handle, after.handle)
        || before.editProfile !== after.editProfile) return fail('没有回到同一个人页');
    return pass();
}

export function returnedToSource(source: XProfileSource, after: XReturnSnapshot): XResult {
    if (after.via === 'relaunch') return fail('是重启回主页，不是从个人页返回');
    if (after.via !== 'back') return fail('没有回到来源页');
    if (after.page !== 'post') {
        return after.page === 'home' ? fail('回到了主页，没有回到来源帖') : fail('没有回到来源页');
    }
    if (!samePost(after.post, source.post)) return fail('回到了别的帖子');
    if (source.comment) {
        if (!samePost(after.comment, source.comment) || source.comment.id === source.post.id
            || [source.comment.parentId, after.comment?.parentId]
                .some((parentId) => parentId !== undefined && parentId !== source.post.id)) {
            return fail('没有回到刚才那条评论');
        }
    } else if (after.comment) {
        return fail('回到了评论，不是来源主帖位置');
    }
    return pass();
}
