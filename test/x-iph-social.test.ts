import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';

import type { IphElement as Node, IphReply } from '../src/x/device/iph-client.js';
import { bookmark, commentLike, profileFollow, repost, unbookmark, unrepost } from '../src/x/device/iph-interactions.js';
import { anchor, type Detail, type Visit } from '../src/x/device/iph-navigation.js';
import { PageSession, type Phone, type View } from '../src/x/device/iph-screen.js';
import { blockingNotice, byId, composerIsOpen, isVideoPlayer, moreControl, otherPostFromTree, profileFromTree } from '../src/x/device/iph-snapshot.js';
import { isPageWrite, parsePageCommand } from '../src/x/page-command.js';

const screen = { width: 393, height: 852 };
const hex = (n = 6) => randomBytes(n).toString('hex');
const statusId = () => String(10n ** 18n + BigInt(`0x${hex(8)}`) % (9n * 10n ** 18n));
const token = () => hex(5);

let seq = 0;
function el(label: string, y: number, opts: Partial<Node> = {}): Node {
    return { id: `node-${++seq}`, role: 'button', identifier: '', label, value: '', enabled: true, selected: false,
        onScreen: true, frame: { x: 9, y, w: 100, h: 26 }, ...opts };
}
const page = (...nodes: Node[]): View => ({ nodes, screen, image: Buffer.alloc(0) });

function replay(views: View[], expectedHandle: string) {
    const actions: string[] = [];
    let reads = 0;
    const done = (): IphReply => ({ ok: true, outcome: 'done', sent: true, elements: [], errorCode: '', errorMessage: '' });
    const act = async (name: string) => { actions.push(name); return done(); };
    const phone: Phone = {
        tap: selector => act(`tap ${selector}`), type: text => act(`type ${text}`), escape: () => act('escape'),
        scroll: (direction, selector) => act(`scroll ${direction} ${selector}`),
        custom: (id, pid, name) => act(`custom ${id} ${pid} ${name}`),
        likeRow: (id, pid, name) => act(`likeRow ${id} ${pid} ${name}`),
        read: async () => assert.fail('unexpected read'), screenshot: async () => assert.fail('unexpected screenshot'),
    };
    class Replay extends PageSession {
        override now() { return Date.now(); }
        override async originalVisible() { return true; }
        override async wait() { this.options.signal.throwIfAborted(); }
        override async view() {
            const v = views.shift();
            assert.ok(v, 'unexpected view read');
            reads++;
            const notice = blockingNotice(v.nodes);
            if (notice) throw new Error(`有一层挡住了页面：${notice}`);
            if (composerIsOpen(v.nodes)) throw new Error('已有草稿或编辑器，未操作');
            if (isVideoPlayer(v.nodes) || byId(v.nodes, 'CloseButton')) throw new Error('媒体页或未知浮层');
            return v;
        }
    }
    const s = new Replay(phone, { expectedHandle, appVersion: '12.46', signal: new AbortController().signal,
        beforeSubmit: async text => { actions.push(`intent ${text}`); } });
    return { s, actions, reads: () => reads, left: () => views.length };
}
const intents = (actions: string[]) => actions.filter(a => a.startsWith('intent')).length;
const taps = (actions: string[], selector?: string) => actions.filter(a => a.startsWith('tap ') && (!selector || a === `tap ${selector}`)).length;
const likes = (actions: string[]) => actions.filter(a => a.startsWith('likeRow ')).length;

interface Root { rootId: string; rootAuthor: string; rootHandle: string; rootText: string; backId: string; fieldId: string; }
function rootFixture(): Root {
    const s = hex(4);
    return { rootId: statusId(), rootAuthor: `Root ${s}`, rootHandle: `r${s}`, rootText: `root ${token()}`,
        backId: `back-${s}`, fieldId: `field-${s}` };
}
interface CommentSpec { id: string; author: string; text: string; handle?: string; actions?: string[]; pid?: number; frame: Node['frame']; }
interface BookmarkSpec { id: string; label?: string; value?: string; hint?: string; selected?: boolean; }
interface RetweetSpec { id: string; label?: string; value?: string; hint?: string; selected?: boolean; }

function bookmarkNode(spec: BookmarkSpec): Node {
    return el(spec.label ?? '书签', 285, { id: spec.id, identifier: 'StatusBookmarkButton', role: 'button',
        label: spec.label ?? '书签', value: spec.value ?? '', hint: spec.hint, selected: spec.selected ?? false,
        frame: { x: 320, y: 285, w: 40, h: 24 } });
}
function retweetNode(spec: RetweetSpec): Node {
    return el(spec.label ?? '转帖', 285, { id: spec.id, identifier: 'StatusRetweetButton', role: 'button',
        label: spec.label ?? '转帖', value: spec.value ?? '', hint: spec.hint, selected: spec.selected ?? false,
        frame: { x: 260, y: 285, w: 44, h: 24 } });
}
function detailView(root: Root, opts: { comments?: CommentSpec[]; bookmark?: BookmarkSpec | null; retweet?: RetweetSpec | null } = {}): View {
    const nodes: Node[] = [
        el('返回', 67, { id: root.backId, identifier: 'NavigationBackButton', frame: { x: 16, y: 67, w: 44, h: 28 } }),
        el('帖子', 71, { id: `header-${root.backId}`, role: 'header', frame: { x: 80, y: 71, w: 80, h: 26 } }),
        el(`${root.rootAuthor}。 @${root.rootHandle}`, 125, { id: `author-${root.backId}`, frame: { x: 57, y: 125, w: 200, h: 24 } }),
        el('关注', 126, { id: `follow-${root.backId}`, identifier: 'FollowButton', frame: { x: 326, y: 126, w: 50, h: 24 } }),
        el('', 170, { id: `body-${root.backId}`, role: 'text', value: root.rootText, frame: { x: 16, y: 170, w: 360, h: 20 } }),
        el('时刻', 260, { id: `footer-${root.backId}`, identifier: 'TweetDetailsFooter', role: 'text', frame: { x: 16, y: 260, w: 200, h: 20 } }),
        el('', 727, { id: root.fieldId, role: 'text', value: '发布你的回复', frame: { x: 16, y: 727, w: 360, h: 24 } }),
    ];
    if (opts.bookmark) nodes.push(bookmarkNode(opts.bookmark));
    if (opts.retweet) nodes.push(retweetNode(opts.retweet));
    for (const c of opts.comments ?? []) {
        nodes.push(el(`${c.author}。 ${c.text}。 3 小时前。 3 喜欢`, c.frame.y, { id: `row-${c.id}`, role: 'text', identifier: c.id,
            enabled: true, frame: c.frame, pid: c.pid ?? 44, customActions: c.actions ?? [] }));
        if (c.handle) nodes.push(el(`Comment Author。 @${c.handle}`, c.frame.y + 5, { id: `row-author-${c.id}-${c.handle}`, role: 'button',
            frame: { x: c.frame.x + 12, y: c.frame.y + 5, w: 180, h: 20 } }));
    }
    return page(...nodes);
}
function detailOf(root: Root, view: View): Detail {
    const snapshot = otherPostFromTree(view.nodes);
    assert.ok(snapshot.post, 'fixture detail root');
    const target = { ...snapshot.post, id: root.rootId };
    return { view, snapshot: { ...snapshot, post: target }, target, anchor: anchor(view) };
}
function profileView(spec: { handle?: string; follow: 'follow' | 'following' | 'absent'; editProfile?: boolean; followId: string }): View {
    const nodes: Node[] = [
        el('返回', 67, { id: 'profile-back', identifier: 'NavigationBackButton', frame: { x: 16, y: 67, w: 44, h: 28 } }),
        el('', 125, { id: 'profile-subtitle', role: 'text', identifier: 'ProfileHeaderSubtitle',
            value: spec.handle ? `@${spec.handle}` : '', frame: { x: 16, y: 125, w: 200, h: 20 } }),
        el('帖子', 415, { id: 'profile-posts', selected: true, frame: { x: 0, y: 415, w: 100, h: 26 } }),
    ];
    if (spec.follow !== 'absent') nodes.push(el(spec.follow === 'following' ? '正在关注' : '关注', 200, {
        id: spec.followId, identifier: 'FollowButton', role: 'button', selected: false, frame: { x: 300, y: 200, w: 80, h: 28 } }));
    if (spec.editProfile) nodes.push(el('编辑个人资料', 250, { id: 'edit-profile', frame: { x: 16, y: 250, w: 120, h: 24 } }));
    return page(...nodes);
}
function visitOf(source: Detail, profile: View): Visit {
    return { view: profile, snapshot: profileFromTree(profile.nodes), source };
}

test('profileFollow: 同一 handle 关注/取关变化与已关注 noop，成功各读三次', async () => {
    const actor = `m${hex(4)}`;
    const root = rootFixture();
    const source = detailOf(root, detailView(root));
    const target = `u${hex(4)}`;
    const followId = `follow-${hex(3)}`;
    const profile = (follow: 'follow' | 'following' | 'absent', handle = target, editProfile = false) =>
        profileView({ handle, follow, followId, editProfile });

    const follow = replay([profile('follow'), profile('follow'), profile('following')], actor);
    const followed = await profileFollow(follow.s, visitOf(source, profile('follow')));
    assert.equal(followed.noop, undefined);
    assert.equal((followed.evidence as { change?: string }).change, 'follow→following');
    assert.deepEqual(follow.actions, ['intent ', 'tap id=FollowButton']);
    assert.equal(follow.reads(), 3);
    assert.equal(follow.left(), 0);

    const unfollow = replay([profile('following'), profile('following'), profile('follow')], actor);
    const unfollowed = await profileFollow(unfollow.s, visitOf(source, profile('following')), true);
    assert.equal(unfollowed.noop, undefined);
    assert.equal((unfollowed.evidence as { change?: string }).change, 'following→follow');
    assert.deepEqual(unfollow.actions, ['intent ', 'tap id=FollowButton']);
    assert.equal(unfollow.reads(), 3);
    assert.equal(unfollow.left(), 0);

    for (const [state, reverse] of [['following', false], ['follow', true]] as const) {
        const noop = replay([profile(state)], actor);
        const result = await profileFollow(noop.s, visitOf(source, profile(state)), reverse);
        assert.ok(result.noop);
        assert.deepEqual(noop.actions, []);
        assert.equal(noop.reads(), 1);
        assert.equal(noop.left(), 0);
    }
});

test('profileFollow: 换账号、本人、关注入口消失或状态不符均拒绝且不重按', async () => {
    const actor = `m${hex(4)}`;
    const root = rootFixture();
    const source = detailOf(root, detailView(root));
    const target = `u${hex(4)}`;
    const other = `o${hex(4)}`;
    const followId = `follow-${hex(3)}`;
    const profile = (follow: 'follow' | 'following' | 'absent', handle = target, editProfile = false) =>
        profileView({ handle, follow, followId, editProfile });
    const visit = visitOf(source, profile('follow'));

    const self = replay([profile('follow', actor), profile('follow', actor), profile('following', actor)], actor);
    await assert.rejects(profileFollow(self.s, visitOf(source, profile('follow', actor))));
    assert.equal(taps(self.actions), 0);
    assert.equal(intents(self.actions), 0);

    const switchedBefore = replay([profile('follow', other), profile('follow', other), profile('following', other)], actor);
    await assert.rejects(profileFollow(switchedBefore.s, visit));
    assert.equal(taps(switchedBefore.actions), 0);
    assert.equal(intents(switchedBefore.actions), 0);

    const missingBefore = replay([profile('absent')], actor);
    await assert.rejects(profileFollow(missingBefore.s, visit));
    assert.equal(taps(missingBefore.actions), 0);
    assert.equal(intents(missingBefore.actions), 0);

    const changedRecheck = replay([profile('follow'), profile('follow', other), profile('following')], actor);
    await assert.rejects(profileFollow(changedRecheck.s, visit));
    assert.deepEqual(changedRecheck.actions, ['intent ']);
    assert.equal(taps(changedRecheck.actions), 0);
    assert.equal(changedRecheck.s.submitted, false);
    assert.equal(changedRecheck.reads(), 2);

    for (const confirmViews of [
        [profile('follow', other), profile('follow', other), profile('follow', other)],
        [profile('follow', actor, true), profile('follow', actor, true), profile('follow', actor, true)],
        [profile('absent'), profile('absent'), profile('absent')],
        [profile('follow'), profile('follow'), profile('follow')],
    ]) {
        const p = replay([profile('follow'), profile('follow'), ...confirmViews], actor);
        await assert.rejects(profileFollow(p.s, visit));
        assert.deepEqual(p.actions, ['intent ', 'tap id=FollowButton']);
        assert.equal(taps(p.actions), 1);
        assert.equal(p.reads(), 5);
        assert.equal(p.left(), 0);
    }
});

test('bookmark/unbookmark: 书签标签+总数不作状态，三次读取与晚到旧状态不重按', async () => {
    const actor = `m${hex(4)}`;
    const root = rootFixture();
    const bmId = `bm-${hex(3)}`;
    const unsaved: BookmarkSpec = { id: bmId, label: '书签', value: '总数为 12。', hint: '添加帖子到书签', selected: false };
    const saved: BookmarkSpec = { id: bmId, label: '书签', value: '总数为 13。', hint: '从书签中移除', selected: true };
    const view = (bookmarkSpec: BookmarkSpec | null) => detailView(root, { bookmark: bookmarkSpec });
    const detail = (bookmarkSpec: BookmarkSpec) => detailOf(root, view(bookmarkSpec));

    const mark = replay([view(unsaved), view(unsaved), view(saved)], actor);
    const marked = await bookmark(mark.s, detail(unsaved));
    assert.equal(marked.noop, undefined);
    assert.equal((marked.evidence as { change?: string }).change, 'unsaved→saved');
    assert.deepEqual(mark.actions, ['intent ', 'tap id=StatusBookmarkButton']);
    assert.equal(mark.reads(), 3);
    assert.equal(mark.left(), 0);

    const unmark = replay([view(saved), view(saved), view(unsaved)], actor);
    const unmarked = await unbookmark(unmark.s, detail(saved));
    assert.equal(unmarked.noop, undefined);
    assert.equal((unmarked.evidence as { change?: string }).change, 'saved→unsaved');
    assert.deepEqual(unmark.actions, ['intent ', 'tap id=StatusBookmarkButton']);
    assert.equal(unmark.reads(), 3);
    assert.equal(unmark.left(), 0);

    for (const spec of [saved, { ...saved, selected: false }, { ...saved, hint: undefined }]) {
        const p = replay([view(spec)], actor);
        const result = await bookmark(p.s, detail(spec));
        assert.ok(result.noop);
        assert.deepEqual(p.actions, []);
        assert.equal(p.reads(), 1);
        assert.equal(p.left(), 0);
    }
    for (const spec of [unsaved, { ...unsaved, hint: undefined, value: '总数为 0。' }]) {
        const p = replay([view(spec)], actor);
        const result = await unbookmark(p.s, detail(spec));
        assert.ok(result.noop);
        assert.deepEqual(p.actions, []);
        assert.equal(p.reads(), 1);
        assert.equal(p.left(), 0);
    }

    for (const [op, before, after, change] of [
        [bookmark, unsaved, saved, 'unsaved→saved'],
        [unbookmark, saved, unsaved, 'saved→unsaved'],
    ] as const) {
        const p = replay([view(before), view(before), view(before), view(after)], actor);
        const result = await op(p.s, detail(before));
        assert.equal((result.evidence as { change?: string }).change, change);
        assert.deepEqual(p.actions, ['intent ', 'tap id=StatusBookmarkButton']);
        assert.equal(p.reads(), 4);
        assert.equal(p.left(), 0);
    }
});

test('bookmark/unbookmark: 状态不明、意图后变化或确认未生效均不误写/不重按', async () => {
    const actor = `m${hex(4)}`;
    const root = rootFixture();
    const bmId = `bm-${hex(3)}`;
    const unsaved: BookmarkSpec = { id: bmId, label: '书签', value: '总数为 12。', hint: '添加帖子到书签', selected: false };
    const saved: BookmarkSpec = { id: bmId, label: '书签', value: '总数为 13。', hint: '从书签中移除', selected: true };
    const view = (bookmarkSpec: BookmarkSpec | null) => detailView(root, { bookmark: bookmarkSpec });

    const missing = replay([view(null)], actor);
    await assert.rejects(bookmark(missing.s, detailOf(root, view(unsaved))));
    assert.deepEqual(missing.actions, []);
    assert.equal(missing.reads(), 1);

    const conflict = { ...unsaved, selected: true, hint: '添加帖子到书签' };
    const confused = replay([view(conflict)], actor);
    await assert.rejects(bookmark(confused.s, detailOf(root, view(conflict))));
    assert.deepEqual(confused.actions, []);
    assert.equal(confused.reads(), 1);

    const changed = replay([view(unsaved), view(saved)], actor);
    await assert.rejects(bookmark(changed.s, detailOf(root, view(unsaved))));
    assert.deepEqual(changed.actions, ['intent ']);
    assert.equal(changed.s.submitted, false);
    assert.equal(changed.reads(), 2);

    const stale = replay([view(unsaved), view(unsaved), view(unsaved), view(unsaved), view(unsaved)], actor);
    await assert.rejects(bookmark(stale.s, detailOf(root, view(unsaved))));
    assert.deepEqual(stale.actions, ['intent ', 'tap id=StatusBookmarkButton']);
    assert.equal(stale.s.submitted, true);
    assert.equal(stale.reads(), 5);
    assert.equal(stale.left(), 0);
});

test('commentLike: 三次读取、撤销/取消喜欢均识别，只提交一次', async () => {
    const actor = `m${hex(4)}`;
    const root = rootFixture();
    const commentId = statusId();
    const comment = { id: commentId, author: `Commenter ${hex(3)}`, text: `comment ${token()}`, handle: `c${hex(4)}`, pid: 44,
        frame: { x: 0, y: 330, w: 393, h: 110 } };
    const dview = (actions: string[], overrides: Partial<CommentSpec> = {}) =>
        detailView(root, { comments: [{ ...comment, actions, ...overrides }] });
    const source = (actions: string[]) => detailOf(root, dview(actions));

    for (const [forward, inverse] of [['喜欢', '撤销喜欢'], ['喜欢', '取消喜欢'], ['Like', 'Unlike']] as const) {
        const p = replay([dview([forward]), dview([forward]), dview([inverse])], actor);
        const result = await commentLike(p.s, source([forward]), commentId, comment.handle);
        assert.equal(result.noop, undefined);
        assert.deepEqual(p.actions, ['intent ', `likeRow ${commentId} 44 ${forward}`]);
        assert.equal(likes(p.actions), 1);
        assert.equal(intents(p.actions), 1);
        assert.equal(p.reads(), 3);
        assert.equal(p.left(), 0);
    }

    const late = replay([dview(['喜欢']), dview(['喜欢']), dview(['喜欢']), dview(['撤销喜欢'])], actor);
    const lateResult = await commentLike(late.s, source(['喜欢']), commentId, comment.handle);
    assert.equal(lateResult.noop, undefined);
    assert.deepEqual(late.actions, ['intent ', `likeRow ${commentId} 44 喜欢`]);
    assert.equal(late.reads(), 4);
    assert.equal(late.left(), 0);

    for (const inverse of ['撤销喜欢', '取消喜欢'] as const) {
        const p = replay([dview([inverse])], actor);
        const result = await commentLike(p.s, source([inverse]), commentId, comment.handle);
        assert.ok(result.noop);
        assert.deepEqual(p.actions, []);
        assert.equal(p.reads(), 1);
        assert.equal(p.left(), 0);
    }

    const unchanged = replay([dview(['喜欢']), dview(['喜欢']), dview(['喜欢']), dview(['喜欢']), dview(['喜欢'])], actor);
    await assert.rejects(commentLike(unchanged.s, source(['喜欢']), commentId, comment.handle));
    assert.deepEqual(unchanged.actions, ['intent ', `likeRow ${commentId} 44 喜欢`]);
    assert.equal(unchanged.s.submitted, true);
    assert.equal(unchanged.reads(), 5);
    assert.equal(unchanged.left(), 0);
});

test('commentLike: 传错 handle、本人、身份变化与无 handle 未证明时均拒绝且不误写', async () => {
    const actor = `m${hex(4)}`;
    const root = rootFixture();
    const commentId = statusId();
    const otherId = statusId();
    const comment = { id: commentId, author: `Commenter ${hex(3)}`, text: `comment ${token()}`, handle: `c${hex(4)}`, pid: 44,
        frame: { x: 0, y: 330, w: 393, h: 110 } };
    const dview = (actions: string[], overrides: Partial<CommentSpec> = {}) =>
        detailView(root, { comments: [{ ...comment, actions, ...overrides }] });
    const source = (actions: string[]) => detailOf(root, dview(actions));

    const wrong = replay([dview(['喜欢']), dview(['喜欢']), dview(['撤销喜欢'])], actor);
    await assert.rejects(commentLike(wrong.s, source(['喜欢']), commentId, `x${hex(4)}`));
    assert.equal(likes(wrong.actions), 0);
    assert.equal(intents(wrong.actions), 0);
    assert.equal(wrong.s.submitted, false);

    const selfView = (actions: string[]) => dview(actions, { handle: actor });
    const self = replay([selfView(['喜欢']), selfView(['喜欢']), selfView(['撤销喜欢'])], actor);
    await assert.rejects(commentLike(self.s, detailOf(root, selfView(['喜欢'])), commentId, actor));
    assert.equal(likes(self.actions), 0);
    assert.equal(intents(self.actions), 0);
    assert.equal(self.s.submitted, false);

    const changed = `o${hex(4)}`;
    const handleChanged = (actions: string[]) => dview(actions, { handle: changed });
    const firstChanged = replay([handleChanged(['喜欢']), handleChanged(['喜欢']), handleChanged(['撤销喜欢'])], actor);
    await assert.rejects(commentLike(firstChanged.s, source(['喜欢']), commentId, comment.handle));
    assert.equal(likes(firstChanged.actions), 0);
    assert.equal(intents(firstChanged.actions), 0);

    const recheckChanged = replay([dview(['喜欢']), handleChanged(['喜欢']), dview(['撤销喜欢'])], actor);
    await assert.rejects(commentLike(recheckChanged.s, source(['喜欢']), commentId, comment.handle));
    assert.deepEqual(recheckChanged.actions, ['intent ']);
    assert.equal(likes(recheckChanged.actions), 0);
    assert.equal(recheckChanged.s.submitted, false);
    assert.equal(recheckChanged.reads(), 2);

    for (const changedView of [
        () => handleChanged(['撤销喜欢']),
        () => dview(['撤销喜欢'], { id: otherId }),
    ]) {
        const p = replay([dview(['喜欢']), dview(['喜欢']), changedView(), changedView(), changedView()], actor);
        await assert.rejects(commentLike(p.s, source(['喜欢']), commentId, comment.handle));
        assert.deepEqual(p.actions, ['intent ', `likeRow ${commentId} 44 喜欢`]);
        assert.equal(p.s.submitted, true);
        assert.equal(p.reads(), 3);
        assert.equal(p.left(), 2);
    }

    const noHandleView = (actions: string[]) => dview(actions, { handle: undefined });
    const noHandle = replay([noHandleView(['喜欢']), noHandleView(['喜欢']), noHandleView(['撤销喜欢'])], actor);
    await assert.rejects(commentLike(noHandle.s, detailOf(root, noHandleView(['喜欢'])), commentId, comment.handle));
    assert.equal(likes(noHandle.actions), 0);
    assert.equal(intents(noHandle.actions), 0);
    assert.equal(noHandle.s.submitted, false);
});

test('repost/unrepost: 转帖标签+总数+hint 与 selected/撤销转帖识别，正反与延迟回读各提交一次', async () => {
    const actor = `m${hex(4)}`;
    const root = rootFixture();
    const rtId = `rt-${hex(3)}`;
    const unsaved: RetweetSpec = { id: rtId, label: '转帖', value: '总数为 12。', hint: undefined, selected: false };
    const repostedSelected: RetweetSpec = { id: rtId, label: '转帖', value: '总数为 13。', hint: undefined, selected: true };
    const repostedLabel: RetweetSpec = { id: rtId, label: '撤销转帖', value: '总数为 13。', hint: undefined, selected: false };
    const view = (spec: RetweetSpec) => detailView(root, { retweet: spec });
    const detail = (spec: RetweetSpec) => detailOf(root, view(spec));

    const cases: [typeof repost | typeof unrepost, RetweetSpec, RetweetSpec, string][] = [
        [repost, unsaved, repostedSelected, 'unreposted→reposted'],
        [repost, unsaved, repostedLabel, 'unreposted→reposted'],
        [unrepost, repostedSelected, unsaved, 'reposted→unreposted'],
        [unrepost, repostedLabel, unsaved, 'reposted→unreposted'],
    ];
    for (const [op, before, after, change] of cases) {
        const p = replay([view(before), view(before), view(after)], actor);
        const result = await op(p.s, detail(before));
        assert.equal(result.noop, undefined);
        assert.equal((result.evidence as { change?: string }).change, change);
        assert.deepEqual(p.actions, ['intent ', 'tap id=StatusRetweetButton']);
        assert.equal(p.reads(), 3);
        assert.equal(p.left(), 0);
    }

    const delayed: [typeof repost | typeof unrepost, RetweetSpec, RetweetSpec, string, number][] = [
        [repost, unsaved, repostedSelected, 'unreposted→reposted', 5],
        [unrepost, repostedSelected, unsaved, 'reposted→unreposted', 4],
    ];
    for (const [op, before, after, change, count] of delayed) {
        const views = Array.from({ length: count }, (_, i) => view(i === count - 1 ? after : before));
        const p = replay(views, actor);
        const result = await op(p.s, detail(before));
        assert.equal((result.evidence as { change?: string }).change, change);
        assert.deepEqual(p.actions, ['intent ', 'tap id=StatusRetweetButton']);
        assert.equal(p.reads(), count);
        assert.equal(p.left(), 0);
    }

    const unsavedZero: RetweetSpec = { id: rtId, label: '转帖', value: '总数为 0。', hint: undefined, selected: false };
    const noops: [typeof repost | typeof unrepost, RetweetSpec][] = [
        [repost, repostedSelected], [repost, repostedLabel],
        [unrepost, unsaved], [unrepost, unsavedZero],
    ];
    for (const [op, spec] of noops) {
        const p = replay([view(spec)], actor);
        const result = await op(p.s, detail(spec));
        assert.ok(result.noop);
        assert.deepEqual(p.actions, []);
        assert.equal(p.reads(), 1);
        assert.equal(p.left(), 0);
    }
});

test('repost/unrepost: 计数变化不算成功，冲突、意图后变化与未知弹层均不补点', async () => {
    const actor = `m${hex(4)}`;
    const root = rootFixture();
    const rtId = `rt-${hex(3)}`;
    const unsaved: RetweetSpec = { id: rtId, label: '转帖', value: '总数为 12。', hint: undefined, selected: false };
    const reposted: RetweetSpec = { id: rtId, label: '转帖', value: '总数为 13。', hint: '撤销转帖', selected: true };
    const view = (spec: RetweetSpec) => detailView(root, { retweet: spec });
    const detail = (spec: RetweetSpec) => detailOf(root, view(spec));

    const countOnly: RetweetSpec = { ...unsaved, value: '总数为 13。' };
    const countForward = replay([view(unsaved), view(unsaved), view(countOnly), view(countOnly), view(countOnly)], actor);
    await assert.rejects(repost(countForward.s, detail(unsaved)));
    assert.deepEqual(countForward.actions, ['intent ', 'tap id=StatusRetweetButton']);
    assert.equal(countForward.s.submitted, true);
    assert.equal(countForward.reads(), 5);
    assert.equal(countForward.left(), 0);

    const countDown: RetweetSpec = { ...reposted, value: '总数为 12。' };
    const countReverse = replay([view(reposted), view(reposted), view(countDown), view(countDown), view(countDown)], actor);
    await assert.rejects(unrepost(countReverse.s, detail(reposted)));
    assert.deepEqual(countReverse.actions, ['intent ', 'tap id=StatusRetweetButton']);
    assert.equal(countReverse.s.submitted, true);
    assert.equal(countReverse.reads(), 5);
    assert.equal(countReverse.left(), 0);

    for (const conflict of [{ ...unsaved, hint: '转帖此帖子', selected: true }, { ...unsaved, hint: '转帖此帖子', label: '撤销转帖', selected: false }]) {
        for (const op of [repost, unrepost]) {
            const p = replay([view(conflict)], actor);
            await assert.rejects(op(p.s, detail(conflict)));
            assert.deepEqual(p.actions, []);
            assert.equal(p.reads(), 1);
            assert.equal(p.left(), 0);
        }
    }

    const missing = replay([detailView(root)], actor);
    await assert.rejects(repost(missing.s, detailOf(root, detailView(root))));
    assert.deepEqual(missing.actions, []);
    assert.equal(missing.reads(), 1);

    const otherId = `rt-${hex(3)}`;
    const idChanged = replay([view(unsaved), view({ ...unsaved, id: otherId })], actor);
    await assert.rejects(repost(idChanged.s, detail(unsaved)));
    assert.deepEqual(idChanged.actions, ['intent ']);
    assert.equal(taps(idChanged.actions), 0);
    assert.equal(idChanged.s.submitted, false);
    assert.equal(idChanged.reads(), 2);
    assert.equal(idChanged.left(), 0);

    const stackChanged = replay([view(unsaved), detailView({ ...root, backId: `back-${hex(3)}` }, { retweet: unsaved })], actor);
    await assert.rejects(repost(stackChanged.s, detail(unsaved)));
    assert.deepEqual(stackChanged.actions, ['intent ']);
    assert.equal(taps(stackChanged.actions), 0);
    assert.equal(stackChanged.s.submitted, false);
    assert.equal(stackChanged.reads(), 2);
    assert.equal(stackChanged.left(), 0);

    const overlayBefore = page(...view(unsaved).nodes, el('', 400, { role: 'sheet', label: '未知弹层' }));
    const blocked = replay([overlayBefore], actor);
    await assert.rejects(repost(blocked.s, detail(unsaved)));
    assert.deepEqual(blocked.actions, []);
    assert.equal(blocked.reads(), 1);
    assert.equal(blocked.left(), 0);

    const overlayAfter = page(...view(unsaved).nodes, el('关闭', 70, { identifier: 'CloseButton' }));
    const interrupted = replay([view(unsaved), view(unsaved), overlayAfter], actor);
    await assert.rejects(repost(interrupted.s, detail(unsaved)));
    assert.deepEqual(interrupted.actions, ['intent ', 'tap id=StatusRetweetButton']);
    assert.equal(taps(interrupted.actions), 1);
    assert.equal(intents(interrupted.actions), 1);
    assert.equal(interrupted.s.submitted, true);
    assert.equal(interrupted.reads(), 3);
    assert.equal(interrupted.left(), 0);
});

test('moreControl: 识别导航栏同一水平带右侧的无 identifier 更多操作，拒绝重复/评论内/孤立按钮', () => {
    const root = rootFixture();
    const navNodes = (extra: Node[] = []) => {
        const base = detailView(root);
        const nodes = base.nodes.map(n => n.identifier === 'NavigationBackButton' || n.role === 'header' ? { ...n, pid: 44 } : n);
        return page(...nodes, ...extra);
    };
    const more = (id: string, opts: Partial<Node> = {}) => el('更多操作', 68, { id, role: 'button', identifier: '',
        pid: 44, frame: { x: 330, y: 68, w: 44, h: 28 }, ...opts });

    const good = more(`more-${hex(3)}`);
    assert.equal(moreControl(navNodes([good]).nodes)?.id, good.id);

    const dupA = more(`more-${hex(3)}`);
    const dupB = more(`more-${hex(3)}`, { frame: { x: 280, y: 68, w: 44, h: 28 } });
    assert.equal(moreControl(navNodes([dupA, dupB]).nodes), undefined);

    const statusMore = el('更多操作', 68, { id: `more-${hex(3)}`, identifier: 'StatusMoreButton', role: 'button', pid: 44,
        frame: { x: 330, y: 68, w: 44, h: 28 } });
    assert.equal(moreControl(navNodes([statusMore, more(`more-${hex(3)}`)]).nodes), undefined);

    const rowId = statusId();
    const row = el(`Commenter ${hex(3)}。 comment ${token()}。 1 小时前。`, 330, { id: `row-${rowId}`, role: 'text', identifier: rowId,
        pid: 44, frame: { x: 0, y: 330, w: 393, h: 110 } });
    const inComment = more(`more-${hex(3)}`, { frame: { x: 330, y: 360, w: 44, h: 28 } });
    assert.equal(moreControl(navNodes([row, inComment]).nodes), undefined);

    const isolated = more(`more-${hex(3)}`);
    assert.equal(moreControl([isolated]), undefined);
    assert.equal(moreControl(navNodes([isolated]).nodes.filter(n => n.identifier !== 'NavigationBackButton')), undefined);
    assert.equal(moreControl(navNodes([isolated]).nodes.filter(n => n.role !== 'header')), undefined);

    const left = more(`more-${hex(3)}`, { frame: { x: 20, y: 68, w: 44, h: 28 } });
    assert.equal(moreControl(navNodes([left]).nodes), undefined);
    const low = more(`more-${hex(3)}`, { frame: { x: 330, y: 200, w: 44, h: 28 } });
    assert.equal(moreControl(navNodes([low]).nodes), undefined);
    const wrongPid = more(`more-${hex(3)}`, { pid: 45 });
    assert.equal(moreControl(navNodes([wrongPid]).nodes), undefined);
});

test('self/delete: 仅允许本人主帖，拒绝 commentId 并强制 reversesExecutionId，其他动作不可用 self', () => {
    const actor = `m${hex(4)}`;
    const base = { action: 'delete', source: 'self', configRevision: 3, postId: statusId(), handle: actor,
        reversesExecutionId: randomUUID() };
    const parsed = parsePageCommand(base);
    assert.deepEqual(parsed, base);
    assert.equal(isPageWrite(parsed), true);

    for (const reversesExecutionId of [undefined, '', 'not-a-uuid']) {
        assert.throws(() => parsePageCommand({ ...base, reversesExecutionId }), /reversesExecutionId/);
    }
    assert.throws(() => parsePageCommand({ ...base, commentId: statusId(), commentHandle: `u${hex(4)}` }),
        /本人帖子页只用于自己的主帖/);
    assert.throws(() => parsePageCommand({ ...base, postId: undefined }), /postId/);

    const others = ['dump', 'browse', 'dwell', 'open', 'back', 'journey', 'profile', 'comments', 'thread', 'preview',
        'previewPost', 'like', 'unlike', 'follow', 'unfollow', 'profileFollow', 'profileUnfollow', 'comment', 'reply',
        'commentLike', 'repost', 'unrepost', 'quote', 'bookmark', 'unbookmark', 'publish'];
    for (const action of others) {
        assert.throws(() => parsePageCommand({ ...base, action }), /未知页面操作或不支持的来源/);
    }
});
