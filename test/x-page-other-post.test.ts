import assert from 'node:assert/strict';
import test from 'node:test';

import {
    commentLanded,
    confirmPublication,
    followConfirmed,
    isOtherPost,
    likeConfirmed,
    readComments,
    repliedToComment,
    scrolledComments,
} from '../src/x/pages/other-post.js';
import type { XAuthorText, XOtherPostSnapshot } from '../src/x/pages/types.js';

function reason(result: { ok: true } | { ok: false; reason: string }): string {
    assert.equal(result.ok, false);
    return result.ok ? '' : result.reason;
}

const post: XAuthorText = { id: '1000000000000000101', handle: 'fixture_ada', author: 'Ada', text: 'someone else wrote this' };
const comment: XAuthorText = { id: '1000000000000000102', parentId: post.id, handle: 'fixture_bea', author: 'Bea', text: 'a comment under it' };

function other(patch: Partial<XOtherPostSnapshot> = {}): XOtherPostSnapshot {
    return {
        page: 'post',
        post,
        like: 'unliked',
        follow: 'follow',
        editProfile: false,
        comments: [comment],
        replies: [],
        composerOpen: false,
        ...patch,
    };
}

test('别人的帖有关注、没有编辑资料；自己的帖和分不清的页面都拒绝', () => {
    assert.equal(isOtherPost(other()).ok, true);
    assert.equal(isOtherPost(other({ follow: 'following' })).ok, true);
    assert.equal(reason(isOtherPost(other({ editProfile: true, follow: 'absent' }))), '这是自己的帖子');
    assert.equal(reason(isOtherPost(other({ follow: 'absent' }))), '分不清是不是别人的帖子');
    assert.equal(reason(isOtherPost(other({ editProfile: true }))), '这是自己的帖子');
});

test('关注、点赞、评论都只发生在别人的同一条帖上', () => {
    assert.equal(followConfirmed(other(), other({ follow: 'following' })).ok, true);
    assert.equal(reason(followConfirmed(other({ follow: 'following' }), other({ follow: 'following' }))), '已经关注');
    assert.equal(reason(followConfirmed(other(), other())), '关注没有生效');
    assert.equal(reason(followConfirmed(other({ editProfile: true, follow: 'absent' }), other({ follow: 'following' }))), '这是自己的帖子');

    assert.equal(likeConfirmed(other(), other({ like: 'liked' })).ok, true);
    assert.equal(reason(likeConfirmed(other({ editProfile: true }), other({ editProfile: true, like: 'liked' }))), '这是自己的帖子');

    const sentence = 'given sentence';
    const record: XAuthorText = { id: '1000000000000000104', parentId: post.id, handle: 'fixture_me', author: 'Me', text: sentence };
    const after = other({ comments: [comment, record] });
    assert.equal(commentLanded(after, sentence, { before: other(), actor: 'fixture_me' }).ok, true);
    assert.equal(commentLanded(after, sentence).ok, false);
    assert.equal(reason(commentLanded(other(), sentence)), '页面上没有这条评论');
    assert.equal(reason(commentLanded({ ...after, composerOpen: true }, sentence)), '发帖器还开着，不能当成已发出');
});

test('详情关注和点赞不能使用同名同文或其他账号的状态', () => {
    const unbound = other({ post: { ...post, id: undefined } });
    assert.equal(likeConfirmed(unbound, { ...unbound, like: 'liked' }).ok, false);
    const newAuthor = { ...post, handle: 'fixture_impostor' };
    assert.equal(followConfirmed(other(), other({ post: newAuthor, follow: 'following' })).ok, false);
    assert.equal(followConfirmed(other(), other({ post: { ...post, handle: undefined }, follow: 'following' })).ok, false);
    assert.equal(followConfirmed(other(), other({ follow: 'absent' })).ok, false);
    assert.equal(likeConfirmed(other(), other({ like: 'liked' }), '@Fixture_Ada').ok, false);
    assert.equal(isOtherPost(other({ follow: 'absent' }), 'fixture_me').ok, true);
});

test('一级评论验收要求本账号新记录、精确正文和正确父级', () => {
    const root: XAuthorText = { ...post, id: '1000000000000000001', handle: 'fixture_root' };
    const sentence = 'fixture primary comment';
    const record: XAuthorText = { id: '1000000000000000002', parentId: root.id, author: 'Fixture Me', handle: 'fixture_me', text: sentence };
    const before = other({ post: root, comments: [] });
    const verify = (after: XOtherPostSnapshot, baseline = before) => confirmPublication({
        before: baseline, after, actor: '@Fixture_Me', sentence, parent: root,
    }).ok;

    assert.equal(verify(other({ post: root, comments: [record] })), true);
    assert.equal(verify(other({ post: root, comments: [record] }), other({ post: root, comments: [record] })), false);
    assert.equal(verify(other({ post: root, comments: [record] }), other({ post: root, comments: [{ ...record, id: undefined }] })), false);
    assert.equal(verify(other({ post: root, comments: [record, { ...record, handle: 'fixture_impostor' }] })), false);
    assert.equal(verify(other({ post: root, comments: [record] }), { ...before, commentsState: 'loading' }), false);
    assert.equal(verify(other({ post: root, comments: [record] }), other({ post: root, comments: [{ ...record, id: '1000000000000000099' }] })), true);
    assert.equal(verify(other({ post: root, comments: [{ ...record, handle: 'fixture_impostor' }] })), false);
    assert.equal(verify(other({ post: root, comments: [{ ...record, handle: undefined }] })), false);
    assert.equal(verify(other({ post: root, comments: [{ ...record, parentId: '1000000000000000003' }] })), false);
    assert.equal(verify(other({ post: root, comments: [{ ...record, text: `${sentence}!` }] })), false);
    assert.equal(verify(other({ post: root, comments: [record], composerOpen: true })), false);
    assert.equal(verify(other({ post: { ...root, id: '1000000000000000003' }, comments: [record] })), false);
});

test('楼中回复必须有新记录和父评论 ID，不能靠文字或布局冒认', () => {
    const root: XAuthorText = { ...post, id: '1000000000000000010', handle: 'fixture_root' };
    const parent: XAuthorText = { ...comment, id: '1000000000000000011', handle: 'fixture_parent', parentId: root.id };
    const sibling: XAuthorText = { ...parent, id: '1000000000000000012' };
    const sentence = 'fixture nested reply';
    const record: XAuthorText = { id: '1000000000000000013', parentId: parent.id, author: 'Fixture Me', handle: 'fixture_me', text: sentence };
    const before = other({ post: root, comments: [parent, sibling] });
    const placed = { parent, text: sentence, post: record };
    const verify = (after: XOtherPostSnapshot, baseline = before) => confirmPublication({
        before: baseline, after, actor: 'fixture_me', sentence, parent,
    }).ok;

    assert.equal(verify({ ...before, replies: [placed] }), true);
    assert.equal(verify({ ...before, replies: [{ parent, text: sentence }] }), false);
    assert.equal(verify({ ...before, replies: [{ ...placed, parent: sibling }] }), false);
    assert.equal(verify({ ...before, replies: [{ ...placed, post: { ...record, parentId: sibling.id } }] }), false);
    assert.equal(verify({ ...before, replies: [{ ...placed, post: { ...record, parentId: root.id } }] }), false);
    assert.equal(verify({ ...before, comments: [parent, { ...record, parentId: root.id }] }), false);
    assert.equal(verify({ ...before, replies: [placed] }, { ...before, replies: [placed] }), false);
    assert.equal(verify({ ...before, replies: [placed] }, { ...before, comments: [sibling] }), false);
});

test('评论列表区分加载、空和末尾，去重且不把重排当作翻页', () => {
    const sibling = { ...comment, id: '1000000000000000106' };
    assert.deepEqual(readComments(other({ comments: [comment, comment, sibling] })), { ok: true, comments: [comment, sibling] });
    assert.equal(readComments(other({ comments: [comment, { ...comment, handle: 'fixture_impostor' }] })).ok, false);
    assert.equal(reason(readComments(other({ comments: [], commentsState: 'loading' }))), '评论还在加载');
    assert.deepEqual(readComments(other({ comments: [], commentsState: 'empty' })), { ok: true, comments: [], state: 'empty' });
    assert.deepEqual(readComments(other({ commentsState: 'end' })), { ok: true, comments: [comment], state: 'end' });
    assert.equal(scrolledComments(other({ comments: [comment, sibling] }), other({ comments: [sibling, comment] })).ok, false);
    assert.equal(scrolledComments(other(), other({ comments: [comment, { ...sibling, id: undefined }] })).ok, false);
});

test('能读出评论，滚到下一条评论，并只把回复挂在那条评论下', () => {
    const read = readComments(other());
    assert.equal(read.ok, true);
    if (read.ok) assert.deepEqual(read.comments, [comment]);
    assert.equal(readComments(other({ comments: [] })).ok, false);
    assert.equal(reason(readComments(other({ comments: [] }))), '读不到评论');

    const next = other({ comments: [comment, { id: '1000000000000000103', parentId: post.id, author: 'Cy', text: 'further down' }] });
    assert.equal(scrolledComments(other(), next).ok, true);
    assert.equal(reason(scrolledComments(other(), other())), '评论没有往下走');

    const sentence = 'reply under bea';
    const record: XAuthorText = { id: '1000000000000000105', parentId: comment.id, handle: 'fixture_me', author: 'Me', text: sentence };
    const placed = other({ replies: [{ parent: comment, text: sentence, post: record }] });
    assert.equal(repliedToComment(placed, comment, sentence, { before: other(), actor: 'fixture_me' }).ok, true);
    assert.equal(repliedToComment(placed, comment, sentence).ok, false);
    assert.equal(reason(repliedToComment(other({ comments: [{ author: 'me', text: sentence }] }), comment, sentence)), '回复没有挂在这条评论下面');
    assert.equal(reason(repliedToComment(placed, post, sentence)), '这是主帖，不是一条评论');
    assert.equal(reason(repliedToComment(other({ editProfile: true, replies: [{ parent: comment, text: sentence }] }), comment, sentence)), '这是自己的帖子');
});
