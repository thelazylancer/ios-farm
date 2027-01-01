import assert from 'node:assert/strict';
import test from 'node:test';

import { openedOtherProfile, returnedToProfile, returnedToSource, selectProfilePost } from '../src/x/pages/profile.js';
import type { XProfileSnapshot, XProfileSource, XReturnSnapshot } from '../src/x/pages/types.js';

function reason(result: { ok: true } | { ok: false; reason: string }): string {
    assert.equal(result.ok, false);
    return result.ok ? '' : result.reason;
}

const source: XProfileSource = {
    post: { id: '1000000000000000401', handle: 'fixture_ada', author: 'Ada', text: 'the post we came from' },
    comment: null,
};
const fromComment: XProfileSource = {
    ...source,
    comment: { id: '1000000000000000402', parentId: source.post.id, handle: 'fixture_bea', author: 'Bea', text: 'the comment we came from' },
};

function profile(patch: Partial<XProfileSnapshot> = {}): XProfileSnapshot {
    return { page: 'profile', handle: '@Ada', follow: 'follow', editProfile: false, ...patch };
}

function backTo(patch: Partial<XReturnSnapshot> = {}): XReturnSnapshot {
    return { page: 'post', via: 'back', post: source.post, comment: null, ...patch };
}

test('别人主页有关注、没有编辑资料，并且就是要点的那个人', () => {
    assert.equal(openedOtherProfile(profile(), 'ada').ok, true);
    assert.equal(openedOtherProfile(profile({ handle: 'ADA' }), '@ada').ok, true);
    assert.equal(openedOtherProfile(profile({ follow: 'following' }), 'ada').ok, true);
    assert.equal(reason(openedOtherProfile(profile({ editProfile: true, follow: 'absent' }), 'ada')), '这是自己的主页');
    assert.equal(reason(openedOtherProfile(profile({ follow: 'absent' }), 'ada')), '主页上没有关注按钮，无法证明是别人');
    assert.equal(reason(openedOtherProfile(profile({ handle: '@bea' }), 'ada')), '主页账号与要点的人不一致');
    assert.equal(reason(openedOtherProfile(profile({ page: 'post' }), 'ada')), '不在个人页');
});

test('返回必须是后退回来源帖，重启回主页不算', () => {
    assert.equal(returnedToSource(source, backTo()).ok, true);
    assert.equal(reason(returnedToSource(source, backTo({ via: 'relaunch', page: 'home', post: null }))), '是重启回主页，不是从个人页返回');
    assert.equal(reason(returnedToSource(source, backTo({ via: 'back', page: 'home', post: null }))), '回到了主页，没有回到来源帖');
    assert.equal(reason(returnedToSource(source, backTo({ post: { author: 'cy', text: 'different post' } }))), '回到了别的帖子');
    assert.equal(reason(returnedToSource(source, backTo({ via: 'unknown' }))), '没有回到来源页');
});

test('从评论进来的，返回后还要停在那条评论', () => {
    assert.equal(returnedToSource(fromComment, backTo({ comment: fromComment.comment })).ok, true);
    assert.equal(reason(returnedToSource(fromComment, backTo())), '没有回到刚才那条评论');
    assert.equal(returnedToSource(fromComment, backTo({ comment: { ...fromComment.comment!, id: '1000000000000000403' } })).ok, false);
    assert.equal(returnedToSource(fromComment, backTo({ comment: { ...fromComment.comment!, parentId: '1000000000000000403' } })).ok, false);
    const unbound = { post: { ...source.post, id: undefined }, comment: null };
    assert.equal(returnedToSource(unbound, backTo({ post: unbound.post })).ok, false);
});

test('从同一个人页选唯一帖子，详情后退也要回这个人页', () => {
    const page = profile({ handle: 'fixture_ada', posts: [source.post] });
    assert.deepEqual(selectProfilePost(page, source.post.id!), source.post);
    assert.equal(selectProfilePost({ ...page, page: 'home' }, source.post.id!), null);
    assert.equal(selectProfilePost({ ...page, posts: [...page.posts!, source.post] }, source.post.id!), null);
    assert.equal(selectProfilePost({ ...page, posts: [{ ...source.post, handle: 'fixture_other' }] }, source.post.id!), null);
    assert.equal(returnedToProfile(page, { ...page, handle: '@Fixture_Ada' }, 'back').ok, true);
    assert.equal(returnedToProfile(page, page, 'relaunch').ok, false);
    assert.equal(returnedToProfile(page, { ...page, handle: 'fixture_other' }, 'back').ok, false);
});
