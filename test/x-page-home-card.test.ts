import assert from 'node:assert/strict';
import test from 'node:test';

import { cardStillVisible, commentConfirmed, followConfirmed, likeConfirmed, openedCard, selectCard, type XHomeCardObservation } from '../src/x/pages/home-card.js';
import type { XAuthorText, XHomeSnapshot, XOtherPostSnapshot } from '../src/x/pages/types.js';

const id = '1000000000000000301';
const target: XAuthorText = { id, handle: 'fixture_card', author: 'Fixture Card', text: 'one card' };
const other: XAuthorText = { ...target, id: '1000000000000000302', handle: 'fixture_other' };
const timeline: XHomeSnapshot = { page: 'home', forYou: true, posts: [other, target] };

function observed(patch: Partial<XHomeCardObservation> = {}): XHomeCardObservation {
    return { snapshot: timeline, id, like: 'unliked', follow: 'follow', ...patch };
}

test('只选择 For You 中指定的唯一非广告卡片，并能校验同一来源打开详情', () => {
    assert.deepEqual(selectCard(timeline, id), target);
    assert.equal(selectCard({ ...timeline, forYou: false }, id), null);
    assert.equal(selectCard({ ...timeline, posts: [target, { ...target, text: '' }] }, id), null);
    assert.equal(selectCard({ ...timeline, posts: [{ ...target, promoted: true }] }, id), null);
    assert.equal(selectCard({ ...timeline, posts: [{ ...target, id: undefined }] }, id), null);
    assert.equal(openedCard(timeline, id, { page: 'post', post: target }).ok, true);
    assert.equal(openedCard(timeline, id, { page: 'post', post: other }).ok, false);
    assert.equal(openedCard({ ...timeline, forYou: false }, id, { page: 'post', post: target }).ok, false);
    assert.equal(cardStillVisible(timeline, target).ok, true);
    assert.equal(cardStillVisible({ ...timeline, posts: [{ ...target, text: 'changed' }] }, target).ok, false);
});

test('从卡片发评论只能验收该 For You 来源和该帖下的新记录', () => {
    const before: XOtherPostSnapshot = {
        page: 'post', post: target, like: 'unliked', follow: 'follow', editProfile: false,
        comments: [], replies: [], composerOpen: false,
    };
    const sentence = 'fixture card comment';
    const actor = 'fixture_actor';
    const record: XAuthorText = { id: '1000000000000000303', parentId: id, author: 'Fixture Actor', handle: actor, text: sentence };
    const after = { ...before, comments: [record] };
    const evidence = { before, after, actor, sentence };
    assert.equal(commentConfirmed(timeline, id, evidence).ok, true);
    assert.equal(commentConfirmed(timeline, other.id!, evidence).ok, false);
    assert.equal(commentConfirmed({ ...timeline, forYou: false }, id, evidence).ok, false);
    assert.equal(commentConfirmed(timeline, id, { ...evidence, before: after }).ok, false);
});

test('卡片上的关注和点赞需指定卡片与账号的状态确实变化', () => {
    const actor = 'fixture_actor';
    assert.equal(likeConfirmed(observed(), observed({ like: 'liked' }), target, actor).ok, true);
    assert.equal(likeConfirmed(observed(), observed({ like: 'liked', id: other.id }), target, actor).ok, false);
    assert.equal(likeConfirmed(observed(), observed({ like: 'unknown' }), target, actor).ok, false);
    assert.equal(likeConfirmed(observed({ like: 'liked' }), observed({ like: 'liked' }), target, actor).ok, false);
    assert.equal(likeConfirmed(observed(), observed({ like: 'liked' }), target, target.handle!).ok, false);
    assert.equal(followConfirmed(observed(), observed({ follow: 'following' }), target, actor).ok, true);
    assert.equal(followConfirmed(observed(), observed({ follow: 'absent' }), target, actor).ok, false);
    assert.equal(followConfirmed(observed({ follow: 'following' }), observed({ follow: 'following' }), target, actor).ok, false);
    assert.equal(followConfirmed(observed(), observed({
        follow: 'following', snapshot: { ...timeline, posts: [{ ...target, handle: 'fixture_impostor' }] },
    }), target, actor).ok, false);
});
