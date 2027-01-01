import assert from 'node:assert/strict';
import test from 'node:test';

import { backOnHome, commentLanded, likeConfirmed, openedPost } from '../src/x/pages/post.js';
import { samePost, type XAuthorText, type XOtherPostSnapshot, type XPostSnapshot } from '../src/x/pages/types.js';

function reason(result: { ok: true } | { ok: false; reason: string }): string {
    assert.equal(result.ok, false);
    return result.ok ? '' : result.reason;
}

const target: XAuthorText = { id: '1000000000000000201', handle: 'fixture_ada', author: 'Ada', text: 'the post itself' };

function detail(patch: Partial<XPostSnapshot> = {}): XPostSnapshot {
    return {
        page: 'post',
        post: target,
        like: 'unliked',
        comments: [],
        composerOpen: false,
        ...patch,
    };
}

test('从主页进入的详情必须就是指定的那一条', () => {
    assert.equal(openedPost(detail(), target).ok, true);
    assert.equal(reason(openedPost(detail({ post: { author: 'ada', text: 'the post itself and more' } }), target)), '详情页对不上这条帖子');
    assert.equal(reason(openedPost(detail({ post: { author: 'bea', text: target.text } }), target)), '详情页对不上这条帖子');
    assert.equal(reason(openedPost(detail({ page: 'home' }), target)), '不在帖子详情页');
});

test('详情 ID、账号或父级冲突时，即使显示名正文一致也不匹配', () => {
    const withParent = { ...target, parentId: '1000000000000000202' };
    assert.equal(openedPost(detail({ post: { ...target, id: '1000000000000000203' } }), target).ok, false);
    assert.equal(openedPost(detail({ post: { ...target, handle: 'fixture_impostor' } }), target).ok, false);
    assert.equal(openedPost(detail({ post: { ...withParent, parentId: '1000000000000000203' } }), withParent).ok, false);
    const noId = { ...target, id: undefined };
    assert.equal(samePost(noId, noId), false);
    assert.equal(openedPost(detail({ post: noId }), noId).ok, false);
    assert.equal(openedPost(detail({ post: { ...target, text: 'the post itself and more' } }), { ...target, text: 'the post itself…', truncated: true }).ok, true);
});

test('没有详情 ID 时，仅以唯一来源、连续导航、完整正文和账号确认打开', () => {
    const source = { page: 'home' as const, forYou: true, posts: [target] };
    const after = detail({ post: { ...target, id: undefined } });
    assert.equal(openedPost(after, target).ok, false);
    assert.equal(openedPost(after, target, { source, continuous: true }).ok, true);
    assert.equal(openedPost(after, target, { source, continuous: false }).ok, false);
    assert.equal(openedPost(after, target, { source: { ...source, forYou: false }, continuous: true }).ok, false);
    assert.equal(openedPost(after, target, { source: { ...source, posts: [target, { ...target, id: '1000000000000000203' }] }, continuous: true }).ok, false);
    assert.equal(openedPost(detail({ post: { ...target, id: undefined, truncated: true } }), target, { source, continuous: true }).ok, false);
    assert.equal(openedPost(detail({ post: { ...target, id: undefined, handle: undefined } }), target, { source, continuous: true }).ok, false);
});

test('详情无 ID 时只去掉卡片末尾的相对时间元数据', () => {
    const source = { page: 'home' as const, forYou: true, posts: [{ ...target, text: 'the post itself 1 天前' }] };
    const after = detail({ post: { ...target, id: undefined } });
    assert.equal(openedPost(after, source.posts[0]!, { source, continuous: true }).ok, true);
    assert.equal(openedPost(
        detail({ post: { ...target, id: undefined, text: 'the post itself 1 天前发生的事' } }),
        source.posts[0]!, { source, continuous: true },
    ).ok, false);
});
test('合并卡片缺少账号时，用显式账号和已验证的唯一来源交叉确认详情', () => {
    const { handle, ...card } = target;
    const source = { page: 'home' as const, forYou: true, posts: [card] };
    const post = { ...target, id: undefined };
    const after = detail({ post });
    const evidence = { source, continuous: true, expectedHandle: '@Fixture_Ada' };

    assert.equal(openedPost(after, card, evidence).ok, true);
    assert.equal(openedPost(after, card, { source, continuous: true }).ok, false);
    assert.equal(openedPost(after, card, { ...evidence, continuous: false }).ok, false);
    assert.equal(openedPost(after, card, { ...evidence, expectedHandle: 'fixture_other' }).ok, false);
    assert.equal(openedPost(after, { ...card, handle: 'fixture_other' }, evidence).ok, false);
    assert.equal(openedPost(detail({ post: { ...post, author: 'Bea' } }), card, evidence).ok, false);
    assert.equal(openedPost(detail({ post: { ...post, handle: undefined } }), card, evidence).ok, false);
    assert.equal(openedPost(detail({ post: { ...post, text: 'other body' } }), card, evidence).ok, false);
    const truncated = { ...card, truncated: true };
    assert.equal(openedPost(after, card, { ...evidence, source: { ...source, posts: [truncated] } }).ok, false);

    const competing = { ...card, id: '1000000000000000204' };
    const competingSource = { ...source, posts: [card, competing] };
    assert.equal(openedPost(after, card, { ...evidence, source: competingSource }).ok, false);
    const knownDifferentActor = { ...competing, handle: 'fixture_other' };
    assert.equal(openedPost(after, card, { ...evidence, source: { ...source, posts: [card, knownDifferentActor] } }).ok, true);
    const conflictingSource = { ...source, posts: [{ ...card, handle: 'fixture_other' }] };
    assert.equal(openedPost(after, card, { ...evidence, source: conflictingSource }).ok, false);
    assert.equal(openedPost(detail({ post: { ...post, handle: 'fixture_other', id: card.id } }), card, evidence).ok, false);
    assert.equal(openedPost(after, { ...card, handle }, { source, continuous: true }).ok, false);
});

test('从主帖详情进入评论线程时，核对可识别主帖和唯一评论来源', () => {
    const selected: XAuthorText = {
        id: '1000000000000000210', parentId: target.id, handle: 'fixture_bea', author: 'Bea', text: 'the selected comment',
    };
    const source: XOtherPostSnapshot = {
        ...detail(), follow: 'follow', editProfile: false, comments: [selected], replies: [],
    };
    const child = detail({ post: { ...selected, id: undefined, parentId: undefined } });
    const evidence = { source, continuous: true };

    assert.equal(openedPost(child, selected, evidence).ok, true);
    assert.equal(openedPost(detail({ post: selected }), selected, evidence).ok, true);
    assert.equal(openedPost(child, selected, { ...evidence, continuous: false }).ok, false);
    assert.equal(openedPost(child, selected, { ...evidence, source: { ...source, page: 'unknown' } }).ok, false);
    assert.equal(openedPost(child, selected, { ...evidence, source: { ...source, post: { ...target, id: undefined } } }).ok, false);
    assert.equal(openedPost(child, selected, { ...evidence, source: { ...source, comments: [] } }).ok, false);
    const duplicate = { ...source, comments: [selected, selected] };
    assert.equal(openedPost(child, selected, { ...evidence, source: duplicate }).ok, false);
    assert.equal(openedPost(detail({ post: selected }), selected, { ...evidence, source: duplicate }).ok, false);
    const ambiguous = { ...source, comments: [selected, { ...selected, handle: undefined, id: '1000000000000000211' }] };
    assert.equal(openedPost(child, selected, { ...evidence, source: ambiguous }).ok, false);
    const wrongParent = { ...selected, parentId: '1000000000000000211' };
    assert.equal(openedPost(child, wrongParent, { ...evidence, source: { ...source, comments: [wrongParent] } }).ok, false);
    const rootAsComment = { ...source, comments: [target] };
    assert.equal(openedPost(detail(), target, { ...evidence, source: rootAsComment }).ok, false);
});

test('点赞只在同一条帖上从未赞变成已赞', () => {
    assert.equal(likeConfirmed(detail(), detail({ like: 'liked' }), target).ok, true);
    assert.equal(reason(likeConfirmed(detail({ like: 'liked' }), detail({ like: 'liked' }), target)), '已经点过赞');
    assert.equal(reason(likeConfirmed(detail(), detail(), target)), '点赞状态没有变成已赞');
    assert.equal(reason(likeConfirmed(detail(), detail({ like: 'unknown' }), target)), '点赞状态没有变成已赞');
    assert.equal(
        reason(likeConfirmed(detail(), detail({ like: 'liked', post: { author: 'bea', text: 'other' } }), target)),
        '点赞前后不是同一条帖子',
    );
});

test('评论必须是给定句子，并且发帖器已经关上', () => {
    const sentence = 'exactly this reply';
    const before: XOtherPostSnapshot = {
        ...detail(), follow: 'follow', editProfile: false, replies: [], comments: [],
    };
    const record: XAuthorText = { id: '1000000000000000206', parentId: target.id, handle: 'fixture_me', author: 'Fixture Me', text: sentence };
    const after = { ...before, comments: [record] };
    assert.equal(commentLanded(detail({ comments: [sentence] }), target, sentence, { before, after, actor: 'fixture_me' }).ok, true);
    assert.equal(commentLanded(detail({ comments: [sentence] }), target, sentence).ok, false);
    assert.equal(commentLanded(detail({ comments: [sentence] }), target, sentence, { before: after, after, actor: 'fixture_me' }).ok, false);
    assert.equal(reason(commentLanded(detail({ comments: [target.text] }), target, sentence)), '页面上没有这条评论');
    assert.equal(reason(commentLanded(detail({ comments: [`${sentence}!`] }), target, sentence)), '页面上没有这条评论');
    assert.equal(reason(commentLanded(detail({ comments: [sentence], composerOpen: true }), target, sentence)), '发帖器还开着，不能当成已发出');
    assert.equal(reason(commentLanded(detail({ comments: [sentence] }), target, '   ')), '评论句子为空');
    assert.equal(
        reason(commentLanded(detail({ comments: [sentence], page: 'home' }), target, sentence)),
        '评论前后不是同一条帖子',
    );
});

test('详情页返回后必须还在 For You', () => {
    assert.equal(backOnHome({ page: 'home', forYou: true, posts: [target] }).ok, true);
    assert.equal(reason(backOnHome({ page: 'home', forYou: false, posts: [target] })), '没有回到 For You 主页');
    assert.equal(reason(backOnHome({ page: 'post', forYou: false, posts: [] })), '没有回到 For You 主页');
});
