import assert from 'node:assert/strict';
import test from 'node:test';
import sharp from 'sharp';
import { parsePageCommand, type PageCommand } from '../src/x/page-command.js';
import { runFlow } from '../src/x/device/iph-flow.js';
import type { IphElement as Node, IphReply } from '../src/x/device/iph-client.js';
import type { Phone } from '../src/x/device/iph-screen.js';

const id = '1000000000000000001', next = '1000000000000000002';
const button = (identifier: string, label: string, y: number, extra: Partial<Node> = {}): Node => ({
    pid: 44, id: identifier || label, label, identifier, value: '', enabled: true, selected: false, role: 'button', onScreen: true,
    frame: { x: 8, y, w: 120, h: 30 }, ...extra,
});
const row = (identifier: string, y: number) => button(identifier, '作者。 正文。 3 喜欢', y,
    { role: 'text', frame: { x: 0, y, w: 393, h: 125 }, customActions: ['回复', '喜欢'] });
const home = [button('Timelines_tab', '主页', 770, { selected: true }), button('', '为你推荐', 105, { selected: true }), row(id, 210)];
const nav = button('NavigationBackButton', '返回', 62);
const post = [nav, button('', '帖子', 65, { role: 'header' }), button('', '主帖作者。 @author', 124),
    button('', '', 170, { role: 'text', value: '主帖正文', id: 'body' }), button('TweetDetailsFooter', '时间', 235, { role: 'text' }),
    button('', '发布你的回复', 728, { role: 'text', id: 'reply' }), row(id, 330)];
const player = [button('CloseButton', '关闭', 68), button('', '视频进度控制', 670)];
const base = { ok: true, outcome: 'done', errorCode: '', errorMessage: '', pass: 'full', screen: { width: 393, height: 852 },
    apps: [{ pid: 44, bundle_id: 'com.atebits.Tweetie2' }] };
const image = sharp(Buffer.from('<svg width="393" height="852" xmlns="http://www.w3.org/2000/svg"><rect width="393" height="45" fill="white"/></svg>')).png().toBuffer();
function replay(...frames: Node[][]) {
    const events: string[] = [];
    const unexpected = async () => assert.fail('unexpected input');
    const input = async (name: string): Promise<IphReply> => {
        events.push(name); return { ...base, elements: [], sent: true, inputMethod: 'ax', axAccepted: true };
    };
    const phone: Phone = {
        read: async () => { const elements = frames.shift(); assert.ok(elements, 'unexpected read'); return { ...base, elements }; },
        screenshot: async () => image, tap: input, scroll: dir => input(dir), dragProfilePosts: (_x, from, to) => input(to - from >= 50 && to - from <= 420 ? 'drag back' : 'drag'),
        custom: (_, _pid, name) => input(name), type: unexpected, escape: unexpected, likeRow: unexpected,
    };
    const run = (action: string, source: string, extra = {}) => runFlow(phone,
        { action, source, start: 'current', configRevision: 1, ...extra } as PageCommand,
        { expectedHandle: 'me', signal: new AbortController().signal, appVersion: '12.46' });
    return { run, phone, events };
}

test('player exit requires a stable full-screen player, presses once and reports the actual landing', async () => {
    const p = replay(player, player, home);
    const result = await p.run('exitPlayer', 'player');
    assert.ok(result.ok, result.reason);
    assert.deepEqual(p.events, ['id=CloseButton']);
    assert.equal((result.data as { evidence: { page: string } }).evidence.page, 'home');
    const scrubber = [player[0]!, button('', '视频进度控制', 670, { role: 'adjustable' })];
    assert.ok((await replay(scrubber).run('dump', 'player')).ok);
    for (const frames of [[home], [[player[0]!]], [[...player, ...home]], [[...player, button('', '更多', 240, { role: 'menu' })]],
        [[player[0]!, button('', '暂停播放，明天再看', 340, { role: 'text' })], player, home],
        [[...player, button('ProfileHeaderCompressedSubtitle', '标题', 116, { role: 'text' })], player, home],
        [[player[0]!, button('', '当前时间', 340)]], [player, [{ ...player[0]!, id: 'changed' }, player[1]!]]]) {
        const bad = replay(...frames);
        assert.equal((await bad.run('exitPlayer', 'player')).ok, false);
        assert.deepEqual(bad.events, []);
    }
    const stuck = replay(player, player, player);
    assert.equal((await stuck.run('exitPlayer', 'player')).ok, false);
    assert.deepEqual(stuck.events, p.events);
});

const profile = [nav, button('ProfileHeaderSubtitle', '@author', 210, { role: 'text' }), button('FollowButton', '关注', 250),
    button('', '帖子', 305, { selected: true }), row(id, 465)];
const menu = button('', '更多', 282, { role: 'menu' });
const draft = button('PersistentComposeTextView', '', 305, { role: 'text_field', focused: true, value: 'private draft' });

test('current open uses the selected status and author, not OCR or the language of the body', async () => {
    const card = { ...row(id, 210), label: '主帖作者。 @author。 A walk in the park。 3 喜欢' };
    const feed = [...home.slice(0, 2), card];
    const changed = { ...card, label: '主帖作者。 @author。 散步。 3 喜欢' };
    const args = { postId: id, handle: 'author' };
    const profileFeed = [...profile.slice(0, 4), { ...card, frame: row(id, 465).frame }];
    for (const [source, before, fresh] of [['home', feed, [...home.slice(0, 2), changed]],
        ['profile', profileFeed, profileFeed]] as const) {
        const p = replay(before, [...fresh], post);
        const result = await p.run('open', source, args);
        assert.ok(result.ok, result.reason);
        const { evidence } = result.data as { evidence: { id: string; text: string } };
        assert.equal(evidence.id, id);
        assert.equal(evidence.text, '主帖正文');
        assert.deepEqual(p.events, [`id=${id}`]);
    }
    for (const bad of [[...feed, card], [...home.slice(0, 2), row(next, 210)],
        [...home.slice(0, 2), { ...card, label: '主帖作者。 @other。 正文' }],
        [...home.slice(0, 2), { ...card, frame: row(id, 285).frame }]]) {
        const p = replay(feed, bad);
        assert.equal((await p.run('open', 'home', args)).ok, false);
        assert.deepEqual(p.events, []);
    }
    for (const landing of [feed, [nav, post[1]!, button('', '主帖作者。 @other', 124), ...post.slice(3)]]) {
        const p = replay(feed, feed, landing);
        assert.equal((await p.run('open', 'home', args)).ok, false);
        assert.deepEqual(p.events, [`id=${id}`]);
    }
});

test('current profile open can verify navigation from the author header without inventing a readable post', async () => {
    const args = { postId: id, handle: 'author' };
    const source = [...profile.slice(0, -1), { ...row(id, 465), label: '主帖作者。 正文。 3 喜欢' }];
    const back = { ...nav, id: 'detail-back' };
    const header = [back, post[1]!, post[2]!, post[4]!, post[5]!, row(next, 400)];
    const p = replay(source, source, header, header, header);
    const opened = await p.run('open', 'profile', args);
    assert.equal(opened.continuation, 'continue', opened.reason);
    assert.deepEqual((opened.data as { evidence: unknown }).evidence,
        { page: 'post', sourcePostId: id, author: '主帖作者', handle: 'author', bodyAvailable: false });
    assert.equal((await p.run('readPost', 'detail')).ok, false);
    assert.deepEqual(p.events, [`id=${id}`]);
    for (const bad of [[nav, ...header.slice(1)], header.filter(n => n !== post[2]), [...header, menu],
        ...['主帖作者。 @wrong', '另一作者。 @author', '主帖作者。 @author @other'].map(label =>
            header.map(n => n === post[2] ? { ...n, label } : n)),
        header.map(n => n === post[2] ? { ...n, pid: 45 } : n), [...header, row(id, 550)]]) {
        const q = replay(source, source, header, bad);
        assert.equal((await q.run('open', 'profile', args)).continuation, 'stop');
        assert.deepEqual(q.events, [`id=${id}`]);
    }
});

test('current home read accepts an inline verification badge only for a stable ID-only open', async () => {
    const card = { ...row(id, 210), label: '主帖作者 已验证。 正文。 3 喜欢' };
    const feed = [...home.slice(0, 2), card];
    const p = replay(feed, feed, post);
    const result = await p.run('open', 'home', { postId: id });
    assert.ok(result.ok, result.reason);
    assert.equal(result.continuation, 'continue');
    assert.deepEqual(p.events, [`id=${id}`]);
    const { evidence } = result.data as { evidence: { author: string; id: string } };
    assert.equal(evidence.author, '主帖作者');
    assert.equal(evidence.id, id);
    for (const [before, fresh, landing, extra] of [
        [feed, feed, feed, {}],
        [feed, feed, [nav, post[1]!, button('', '其他作者。 @other', 124), ...post.slice(3)], {}],
        [feed, feed, post, { handle: 'author' }],
        [feed, [...home.slice(0, 2), { ...card, id: 'replacement' }], post, {}],
    ] as const) {
        const bad = replay([...before], [...fresh], [...landing]);
        const stopped = await bad.run('open', 'home', { postId: id, ...extra });
        assert.equal(stopped.continuation, 'stop');
        assert.equal(stopped.ok, false);
        assert.ok(bad.events.length <= 1);
    }
});

test('only current home read can open a unique native status by ID without an input handle', async () => {
    const command = { start: 'current', action: 'open', source: 'home', postId: id, configRevision: 1 };
    assert.deepEqual(parsePageCommand(command), command);
    for (const action of ['like', 'follow', 'comment', 'openReply', 'profile']) {
        assert.throws(() => parsePageCommand({ ...command, action }));
    }
    assert.throws(() => parsePageCommand({ ...command, source: 'profile' }));
    assert.throws(() => parsePageCommand({ ...command, postId: undefined }));
    const card = { ...row(id, 210), label: '主帖作者。 正文' };
    const feed = [...home.slice(0, 2), card];
    const p = replay(feed, feed, post);
    const result = await p.run('open', 'home', { postId: id });
    assert.ok(result.ok, result.reason);
    assert.deepEqual((result.data as { evidence: unknown }).evidence, { id, author: '主帖作者', handle: 'author', text: '主帖正文' });
    assert.deepEqual(p.events, [`id=${id}`]);
    const other = [...home.slice(0, 2), { ...card, label: '主帖作者。 @other。 正文' }];
    const mismatch = replay(other, other, post);
    assert.equal((await mismatch.run('open', 'home', { postId: id })).ok, false);
    assert.deepEqual(mismatch.events, [`id=${id}`]);
});

test('current home open skips only a confirmed in-place growth, never retries the press', async () => {
    const feed = (height: number) => [...home.slice(0, 2), { ...row(id, 250), frame: { x: 0, y: 250, w: 393, h: height } },
        row(next, 250 + height)];
    const before = feed(230), grown = feed(372);
    const p = replay(before, before, grown, grown, grown);
    const result = await p.run('open', 'home', { postId: id });
    assert.equal(result.continuation, 'skip', result.reason);
    assert.equal(result.outcome, 'noop');
    assert.deepEqual((result.data as { evidence: unknown }).evidence, { page: 'home', tab: 'forYou', skipped: 'stayedOnCard', postId: id });
    assert.equal((await p.run('dump', 'home')).continuation, 'continue');
    assert.deepEqual(p.events, [`id=${id}`]);
    const changed = (patch: Partial<Node>) => grown.map(n => n.identifier === id ? { ...n, ...patch } : n);
    for (const bad of [before, feed(231), changed({ label: '他人。 正文。 3 喜欢' }), changed({ identifier: next }),
        changed({ pid: 55 }), [...grown, menu], [...grown, draft], grown.slice(0, -1), post]) {
        const q = replay(before, before, grown, bad);
        assert.equal((await q.run('open', 'home', { postId: id })).continuation, 'stop');
        assert.deepEqual(q.events, [`id=${id}`]);
    }
});

test('current flow skips a folded open without claiming a landing; only independent browsing resumes', async () => {
    const folded = [...home.slice(0, 2), { ...row(id, 210), label: '作者。 正文… 显示更多。 3 喜欢' }];
    const p = replay(folded, folded, folded, folded, folded, [...home.slice(0, 2), row(next, 210)]);
    const skipped = await p.run('open', 'home', { postId: id });
    assert.equal(skipped.outcome, 'noop');
    assert.equal(skipped.continuation, 'skip');
    assert.deepEqual(p.events, []);
    assert.equal((await p.run('dump', 'home')).continuation, 'continue');
    const nextStep = await p.run('next', 'home');
    assert.equal(nextStep.continuation, 'continue', nextStep.reason);
    assert.deepEqual(p.events, ['down']);
    for (const frame of [profile, [...home, menu], [...home, draft], [...home, row(id, 500)]]) {
        const blocked = replay(frame);
        const failed = await blocked.run('open', 'home', { postId: id });
        assert.equal(failed.ok, false);
        assert.equal(failed.continuation, 'stop');
        assert.deepEqual(blocked.events, []);
    }
    for (const frame of [editor('private draft'), [...home, menu]]) {
        const observation = await replay(frame).run('dump', 'home');
        assert.equal(observation.outcome, 'verified');
        assert.equal(observation.continuation, 'stop');
    }
});

test('current home dwell and expansion stay on the requested card, overlays take priority on reread', async () => {
    const card = { postId: id, author: '作者', body: '正文' };
    const feed = [...home, button('StatusText', '正文', 250, { role: 'text' })];
    const p = replay(feed, feed, feed);
    const result = await p.run('dwell', 'home', { ...card, dwellMs: 100 });
    assert.ok(result.ok, result.reason);
    assert.deepEqual(p.events, []);
    assert.equal((await replay(feed, feed).run('expand', 'home', card)).outcome, 'noop');
    for (const frames of [[profile], [feed, [...feed, menu]], [feed, [...feed, draft]], [[...feed, row(id, 500)]]]) {
        const bad = replay(...frames);
        const result = await bad.run('expand', 'home', card);
        assert.equal(result.ok, false);
        assert.doesNotMatch(JSON.stringify(result), /private draft/);
        assert.deepEqual(bad.events, []);
    }
    assert.equal((await replay(feed, feed).run('expand', 'home', { ...card, body: '错帖' })).ok, false);
});

test('expand requires the same owned Show more button and checks the expanded author on Home', async () => {
    const card = (handle: string, body: string) => ({ ...row(id, 210), label: `作者。 @${handle}。 ${body}。 3 喜欢` });
    const more = button('ShowMoreButton', '显示更多', 284, { parent: id });
    const folded = [...home.slice(0, 2), card('writer', '正文开头… 显示更多'), more];
    const full = [...home.slice(0, 2), card('writer', '正文开头和后半段')];
    const p = replay(folded, folded, full);
    const result = await p.run('expand', 'home', { postId: id });
    assert.ok(result.ok, result.reason);
    assert.equal((result.data as { evidence: { expanded: boolean } }).evidence.expanded, true);
    assert.deepEqual(p.events, ['id=ShowMoreButton']);
    for (const before of [folded.slice(0, -1), [...folded.slice(0, -1), { ...more, id: 'replaced' }],
        [...folded, { ...more, id: 'duplicate' }]]) {
        const bad = replay(before, folded, full);
        assert.equal((await bad.run('expand', 'home', { postId: id })).ok, false);
        assert.deepEqual(bad.events, []);
    }
    for (const after of [[...full.slice(0, -1), card('another', '正文开头和后半段')], folded, post]) {
        const bad = replay(folded, folded, after);
        assert.equal((await bad.run('expand', 'home', { postId: id })).ok, false);
        assert.deepEqual(bad.events, ['id=ShowMoreButton']);
    }
});

test('current list speeds are explicit and confined to Home and detail scrolling', () => {
    const base = { start: 'current', configRevision: 1, source: 'home', action: 'next', speed: 'slow' };
    for (const source of ['home', 'detail']) for (const action of ['previous', 'next']) for (const speed of ['fast', 'slow']) {
        const c = { ...base, action, source, speed };
        assert.deepEqual(parsePageCommand(c), c);
    }
    for (const change of [{ speed: 'instant' }, { speed: 300 }, { duration: 1 }, { x: 20 }, { action: 'dump' },
        { source: 'profile', handle: 'author' }, { source: 'self', handle: 'me' }, { action: 'browse', start: undefined },
        { action: 'like', postId: id, handle: 'author' }]) assert.throws(() => parsePageCommand({ ...base, ...change }));
});

test('slow and fast scroll in either direction on home and comments, even with the root offscreen', async () => {
    const pages = [
        { source: 'home', prefix: home.slice(0, 2) },
        { source: 'detail', prefix: post.slice(0, -1) },
        { source: 'detail', prefix: [nav, post[1]!, post[5]!] },
    ];
    for (const { source, prefix } of pages) for (const action of ['next', 'previous']) for (const speed of ['slow', 'fast']) {
        const before = [...prefix, row(id, 370)];
        const after = [...prefix, row(id, action === 'next' ? 280 : 460)];
        const p = replay(before, before, after);
        p.phone.dragList = async (x, start, end, pace) => {
            p.events.push(pace);
            assert.ok(x > 0 && x < 393 && start > 370 && start < 495 && end > 135 && end < 728);
            assert.ok(action === 'next' ? start - end >= 50 : end - start >= 50);
            return { ...base, elements: [], sent: true };
        };
        const r = await p.run(action, source, { speed });
        assert.ok(r.ok, r.reason);
        assert.deepEqual(p.events, [speed]);
        const e = (r.data as { evidence: { speed: string; scrollOnly?: boolean; comments?: unknown[]; unplaced?: unknown[] } }).evidence;
        assert.equal(e.speed, speed);
        if (source === 'home') assert.equal(e.scrollOnly, true);
        else if (prefix.length === 3) { assert.deepEqual(e.comments, []); assert.equal(e.unplaced?.length, 1); }
        else assert.equal(e.comments?.length, 1);
    }
});

test('collapsed timeline after a drag supports scrolling but never infers For You or exposes card actions', async () => {
    const screen = button('', 'X', 0, { role: 'application', frame: { x: 0, y: 0, w: 393, h: 852 } });
    const fab = button('FabComposeButton', '撰写帖子', 753, { frame: { x: 320, y: 753, w: 56, h: 56 } });
    const full = [...home.slice(0, 2), row(id, 380), row(next, 505)];
    const hidden = [screen, fab, row(id, 180), row(next, 305)];
    for (const [action, a, b] of [['next', full, hidden], ['previous', hidden, full]] as const) {
        const fresh = action === 'previous' ? [...a.slice(0, 2), { ...row(id, 180), label: '作者。 正文。 4 喜欢' }, row(next, 305)] : a;
        const p = replay(a, fresh, b);
        p.phone.dragList = async () => { p.events.push('drag'); return { ...base, elements: [], sent: true }; };
        const r = await p.run(action, 'home', { speed: 'slow' });
        assert.ok(r.ok, r.reason);
        assert.deepEqual(p.events, ['drag']);
    }
    const dump = await replay(hidden).run('dump', 'home');
    const { evidence } = dump.data as { evidence: { tab: string; forYou: boolean; ax: { rows: unknown[] } } };
    assert.equal(evidence.tab, 'collapsed');
    assert.equal(evidence.forYou, false);
    assert.deepEqual(evidence.ax.rows, []);
    const unsafe = replay(hidden);
    assert.equal((await unsafe.run('open', 'home', { postId: id })).ok, false);
    assert.deepEqual(unsafe.events, []);
    for (const bad of [[screen, fab], [...hidden, nav], [...hidden, menu], [...hidden, button('ProfileHeaderBio', '', 150)]]) {
        const p = replay(bad, bad);
        assert.equal((await p.run('previous', 'home', { speed: 'fast' })).ok, false);
        assert.deepEqual(p.events, []);
    }
});

test('explicit home recovery reveals For You once, never switches tabs, retries a drag or opens a card', async () => {
    const cmd = { start: 'current', configRevision: 1, action: 'recover', source: 'home' };
    assert.deepEqual(parsePageCommand(cmd), cmd);
    for (const extra of [{ start: undefined }, { source: 'profile' }, { postId: id }, { speed: 'fast' }, { text: 'x' }]) {
        assert.throws(() => parsePageCommand({ ...cmd, ...extra }));
    }
    const app = button('', 'X', 0, { role: 'application', frame: { x: 0, y: 0, w: 393, h: 852 } });
    const fab = button('FabComposeButton', '撰写帖子', 753, { frame: { x: 320, y: 753, w: 56, h: 56 } });
    const hidden = [app, fab, row(id, 180)];
    const full = [...home.slice(0, 2), row(id, 380)];
    const following = [home[0]!, button('', '正在关注', 105, { selected: true }), row(id, 380)];
    for (const [frames, ok, drag] of [
        [[hidden, hidden, full], true, true], [[full], true, false], [[hidden, full], true, false],
        [[following], false, false], [[hidden, [...hidden, draft]], false, false], [[hidden, [app, fab, row(next, 180)]], false, false],
        [[hidden, hidden, following], false, true], [[hidden, hidden, [app, fab, row(id, 260)]], false, true],
        [[hidden, hidden, [...full.slice(0, 2), row(next, 380)]], false, true],
    ] as const) {
        const p = replay(...frames.map(frame => [...frame]));
        p.phone.dragList = async (_x, from, to, speed) => { p.events.push(`${speed}:${to > from}`); return { ...base, elements: [], sent: true }; };
        const r = await p.run('recover', 'home');
        assert.equal(r.ok, ok, r.reason);
        assert.deepEqual(p.events, drag ? ['slow:true'] : []);
        if (ok) assert.equal((r.data as { evidence: { tab: string } }).evidence.tab, 'forYou');
    }
});

test('paced list scroll stops at overlays, loading, moved rows, replaced stacks or wrong direction; never retries', async () => {
    const before = [...post.slice(0, -1), row(id, 370)];
    const moved = [...before.slice(0, -1), row(id, 270)];
    const end = button('', '没有更多回复', 620, { role: 'text' });
    const opts = { speed: 'fast' };
    function sample(...frames: Node[][]) {
        const p = replay(...frames);
        p.phone.dragList = async () => { p.events.push('drag'); return { ...base, elements: [], sent: true }; };
        return p;
    }
    for (const fresh of [moved, [...before, menu], [...before, draft], [...before, end],
        ...['正在加载', '暂无回复', '只有部分账号可以回复', '网络错误'].map(label => [...before, button('', label, 580, { role: 'text' })]),
        [...before, row(id, 510)], [...before, button('StatusReplyButton', '回复', 418, { frame: { x: 155, y: 418, w: 80, h: 40 } })]]) {
        const p = sample(before, fresh);
        assert.equal((await p.run('next', 'detail', opts)).ok, false);
        assert.deepEqual(p.events, []);
    }
    for (const landing of [before, [...before.slice(0, -1), row(id, 410)], [{ ...nav, id: 'changed' }, ...moved.slice(1)],
        [...moved.slice(0, -1), row(next, 270)], [...moved, menu]]) {
        const p = sample(before, before, landing);
        assert.equal((await p.run('next', 'detail', opts)).ok, false);
        assert.deepEqual(p.events, ['drag']);
    }
    const resume = sample([...moved, end], [...moved, end], before);
    assert.ok((await resume.run('previous', 'detail', opts)).ok);
    assert.deepEqual(resume.events, ['drag']);
});

test('next moves once on the current surface, never reveals a tab or searches for a target', async () => {
    const shifted = [...profile.slice(0, -1), row(id, 365), row(next, 520)];
    const cases = [
        { source: 'profile', from: profile, to: shifted, args: { handle: 'author' }, event: 'drag' },
        { source: 'home', from: home, to: [...home.slice(0, -1), row(next, 245)], args: {}, event: 'down' },
        { source: 'detail', from: post, to: [...post.slice(0, -1), row(id, 280), row(next, 410)], args: {}, event: 'down' },
    ];
    for (const { source, from, to, args, event } of cases) {
        const p = replay(from, from, to);
        const result = await p.run('next', source, args);
        assert.ok(result.ok, result.reason);
        assert.deepEqual(p.events, [event]);
        const stuck = replay(from, from, from);
        assert.equal((await stuck.run('next', source, args)).ok, false);
        assert.deepEqual(stuck.events, [event]);
        const changed = replay(from, [...from, menu]);
        assert.equal((await changed.run('next', source, args)).ok, false);
        assert.deepEqual(changed.events, []);
    }
});

test('a video moving from the bottom edge to the top with only an ad following proves scroll, not a new post', async () => {
    const video = (y: number) => ({ ...row(next, y), label: '作者。 片段。 视频。 3 喜欢', frame: { x: 0, y, w: 393, h: 422 } });
    const ad = { ...row('1000000000000000003', 307), label: '商家。 广告正文。 推广。 3 喜欢', frame: { x: 0, y: 307, w: 393, h: 540 } };
    const start = [...home, video(445)];
    const end = [...home.slice(0, -1), video(-115), ad];
    const p = replay(start, start, end);
    const result = await p.run('next', 'home');
    assert.ok(result.ok, result.reason);
    assert.deepEqual(p.events, ['down']);
    const { evidence } = result.data as {evidence: {scrollOnly?: boolean; posts: {id: string; promoted?: boolean}[]}};
    assert.equal(evidence.scrollOnly, true);
    assert.deepEqual(evidence.posts.filter(t => !t.promoted).map(t => t.id), [next]);
    for (const after of [[...home.slice(0, -1), video(445), ad], [...end, video(-115)],
        [...home.slice(0, -1), { ...video(-115), label: '换人。 片段。 视频。 3 喜欢' }, ad],
        [...home.slice(0, -1), { ...video(-115), frame: { x: 0, y: -115, w: 393, h: 400 } }, ad]]) {
        const bad = replay(start, start, after);
        assert.equal((await bad.run('next', 'home')).ok, false);
        assert.deepEqual(bad.events, ['down']);
    }
});

test('next: the last complete card becomes a top sliver above a new ad, proving motion only', async () => {
    const tabs = home.slice(0, 2);
    const tail = (y: number) => ({ ...row(next, y), frame: { x: 0, y, w: 393, h: 129 } });
    const ad = { ...row('1000000000000000003', 186), label: '商家。 商品。 推广。 3 喜欢',
        frame: { x: 0, y: 186, w: 393, h: 557.3 } };
    const before = [...home, tail(601)];
    const after = [...tabs, tail(57), ad];
    const p = replay(before, before, after);
    const result = await p.run('next', 'home');
    assert.equal(result.continuation, 'continue', result.reason);
    assert.equal((result.data as { evidence: { scrollOnly?: boolean } }).evidence.scrollOnly, true);
    assert.deepEqual(p.events, ['down']);
    await Promise.all([[...tabs, tail(57)], [...tabs, tail(601), ad], [...tabs, tail(57), ad, ad],
        [...tabs, { ...tail(57), label: '别人。 正文' }, ad], [...tabs, tail(57), { ...ad, identifier: id }],
        [...tabs, tail(57), { ...ad, frame: { ...ad.frame, y: 170 } }]].map(async frames => {
        const bad = replay(before, before, frames);
        assert.equal((await bad.run('next', 'home')).continuation, 'stop');
        assert.deepEqual(bad.events, ['down']);
    }));
});

test('next: a previously clipped video filling the screen alone proves motion but not a new post', async () => {
    const video = (y: number) => ({ ...row(next, y), label: '另一作者。 视频。 3 喜欢', frame: { x: 0, y, w: 393, h: 579.7 } });
    const tabs = home.slice(0, 2);
    const merged = { ...row('1000000000000000003', -85), label: '合并行', frame: { x: 0, y: -85, w: 393, h: 539 } };
    const start = [...tabs, merged, { ...row(id, 455), frame: { x: 0, y: 455, w: 393, h: 230 } }, video(685)];
    const end = [...tabs, video(124)];
    const p = replay(start, start, end);
    const result = await p.run('next', 'home');
    assert.ok(result.ok, result.reason);
    assert.equal((result.data as { evidence: { scrollOnly?: boolean } }).evidence.scrollOnly, true);
    assert.deepEqual(p.events, ['down']);
    for (const bad of [[...tabs, video(685)], [...tabs, video(300)], [...end, video(124)],
        [...tabs, { ...video(124), label: '换人。 视频。 3 喜欢' }]]) {
        const stopped = replay(start, start, bad);
        assert.equal((await stopped.run('next', 'home')).ok, false);
        assert.deepEqual(stopped.events, ['down']);
    }
});

test('an ad crossing the viewport with just an unparsed row below is motion only, never a target', async () => {
    const ad = (y: number) => ({ ...row(next, y), label: '商家。 广告正文。 推广。 3 喜欢', frame: { x: 0, y, w: 393, h: 557 } });
    const old = { ...row(id, -52), frame: { x: 0, y: -52, w: 393, h: 574 } };
    const unknown = { ...row('1000000000000000003', 677), label: '无法分段' };
    const start = [...home.slice(0, -1), old, ad(635)];
    const end = [...home.slice(0, -1), ad(120), unknown];
    const p = replay(start, start, end);
    const result = await p.run('next', 'home');
    assert.ok(result.ok, result.reason);
    const { evidence } = result.data as {evidence: {scrollOnly?: boolean; posts: {id: string; promoted?: boolean}[]}};
    assert.equal(evidence.scrollOnly, true);
    assert.deepEqual(evidence.posts.map(t => [t.id, t.promoted]), [[next, true]]);
    assert.deepEqual(p.events, ['down']);
    for (const after of [[...end, unknown], [...end.slice(0, -1), { ...unknown, identifier: id }], end.slice(0, -1)]) {
        const bad = replay(start, start, after);
        assert.equal((await bad.run('next', 'home')).ok, false);
        assert.deepEqual(bad.events, ['down']);
    }
});

test('previous home moves the same anchor down once, never infers direction from a replacement feed', async () => {
    const command = { start: 'current', action: 'previous', source: 'home', configRevision: 1 };
    assert.deepEqual(parsePageCommand(command), command);
    assert.throws(() => parsePageCommand({ ...command, postId: id }));
    const earlier = [...home.slice(0, 2), row(next, 150), row(id, 275)];
    const p = replay(home, home, earlier);
    const result = await p.run('previous', 'home');
    assert.ok(result.ok, result.reason);
    assert.deepEqual(p.events, ['up']);
    for (const landing of [home, [...home.slice(0, 2), row(id, 170)], [...home.slice(0, 2), row(next, 215)],
        [...earlier, row(id, 525)], [...home.slice(0, 2), { ...row(id, 400), label: '另一人。 正文' }]]) {
        const bad = replay(home, home, landing);
        assert.equal((await bad.run('previous', 'home')).ok, false);
        assert.deepEqual(bad.events, ['up']);
    }
    const blocked = replay(home, profile);
    assert.equal((await blocked.run('previous', 'home')).ok, false);
    assert.deepEqual(blocked.events, []);
});

test('home scroll tolerates refreshed counts on an otherwise identical video, before and after the gesture', async () => {
    const tabs = home.slice(0, 2);
    const video = (y: number, count: number) => ({ ...row(id, y), label: `作者。 @root。 片段。 视频。 ${count} 喜欢`,
        frame: { x: 0, y, w: 393, h: 622 } });
    const start = [...tabs, video(56.7, 3)];
    const fresh = [...tabs, video(56.7, 4)];
    const ad = { ...row('1000000000000000003', 140.7), label: '商家。 文字。 推广。 3 喜欢' };
    const end = [...tabs, video(-481.3, 5), ad, row(next, 605)];
    for (const [action, a, b, c] of [['next', start, fresh, end], ['previous', end, end, fresh]] as const) {
        const p = replay(a, b, c);
        const r = await p.run(action, 'home');
        assert.ok(r.ok, r.reason);
        assert.deepEqual(p.events, [action === 'next' ? 'down' : 'up']);
    }
    for (const change of [{ label: '作者。 @wrong。 片段。 视频。 4 喜欢' }, { label: '作者。 @root。 其他。 视频。 4 喜欢' },
        { label: '作者。 @root。 片段。 视频。 推广。 4 喜欢' }, { pid: 45 }, { frame: video(90, 4).frame }]) {
        const p = replay(start, [...tabs, { ...video(56.7, 4), ...change }]);
        assert.equal((await p.run('next', 'home')).ok, false);
        assert.deepEqual(p.events, []);
    }
});

test('next can leave the tail of the only old video above a new row', async () => {
    const tabs = home.slice(0, 2);
    const video = (y: number) => ({ ...row(id, y), label: '作者。 视频。 3 喜欢', frame: { x: 0, y, w: 393, h: 579.7 } });
    const incoming = { ...row(next, 617.7), label: '另一作者。 片段。 视频。 3 喜欢', frame: { x: 0, y: 617.7, w: 393, h: 622 } };
    const start = [...tabs, video(124)];
    const end = [...tabs, video(-414), incoming];
    const p = replay(start, start, end);
    const result = await p.run('next', 'home');
    assert.ok(result.ok, result.reason);
    assert.ok(!(result.data as { evidence: { scrollOnly?: boolean } }).evidence.scrollOnly);
    assert.deepEqual(p.events, ['down']);
    for (const bad of [[...start, incoming], [...tabs, video(129), incoming], [...end, incoming],
        [...tabs, video(-414)], [...tabs, { ...video(-414), label: '换人。 视频。 3 喜欢' }, incoming]]) {
        const stopped = replay(start, start, bad);
        assert.equal((await stopped.run('next', 'home')).ok, false);
        assert.deepEqual(stopped.events, ['down']);
    }
});

test('next confirms a new video below the same clipped text when the old leading cell was unparsed', async () => {
    const old = { ...row('1000000000000000003', -14), label: '合并行', frame: { x: 0, y: -14, w: 393, h: 539 } };
    const text = (y: number) => ({ ...row(id, y), frame: { x: 0, y, w: 393, h: 230 } });
    const video = { ...row(next, 239), label: '另一作者。 视频。 3 喜欢', frame: { x: 0, y: 239, w: 393, h: 579.7 } };
    const start = [...home.slice(0, 2), old, text(548)];
    const end = [...home.slice(0, 2), text(9), video];
    const p = replay(start, start, end);
    const result = await p.run('next', 'home');
    assert.ok(result.ok, result.reason);
    const { evidence } = result.data as { evidence: { scrollOnly?: boolean; posts: { id: string }[] } };
    assert.deepEqual(evidence.posts.map(p => p.id), [id, next]);
    assert.ok(!evidence.scrollOnly);
    assert.deepEqual(p.events, ['down']);
    for (const after of [[...end, video], [...home.slice(0, 2), text(548), video],
        [...end.slice(0, -1), { ...video, identifier: old.identifier }],
        [...home.slice(0, 2), { ...text(9), label: '换人。 正文。 3 喜欢' }, video]]) {
        const bad = replay(start, start, after);
        assert.equal((await bad.run('next', 'home')).ok, false);
        assert.deepEqual(bad.events, ['down']);
    }
});

test('one Home scroll can cross a lone unparsed row without making it a target', async () => {
    const unknown = (y: number) => ({ ...row(next, y), label: '无法分段', frame: { x: 0, y, w: 393, h: 582 } });
    const before = [...home, unknown(686)];
    const after = [...home.slice(0, -1), unknown(126)];
    const p = replay(before, before, after);
    const moved = await p.run('next', 'home');
    assert.ok(moved.ok, moved.reason);
    assert.deepEqual(p.events, ['down']);
    assert.deepEqual((moved.data as {evidence: {posts: unknown[]}}).evidence.posts, []);
    const onward = replay(after, after, home);
    assert.ok((await onward.run('next', 'home')).ok);
    assert.deepEqual(onward.events, ['down']);
    const edge = [...home.slice(0, -1), unknown(-412), row(id, 200)];
    const leaving = replay(after, after, edge);
    assert.ok((await leaving.run('next', 'home')).ok);
    assert.deepEqual(leaving.events, ['down']);
    const onlyInserted = replay(after, after, [...after, row(id, 720)]);
    assert.equal((await onlyInserted.run('next', 'home')).ok, false);
    assert.deepEqual(onlyInserted.events, ['down']);
    for (const row of [unknown(686), { ...unknown(126), label: '另一行' }, { ...unknown(126), pid: 45 }]) {
        const bad = replay(before, before, [...home.slice(0, -1), row]);
        assert.equal((await bad.run('next', 'home')).ok, false);
        assert.deepEqual(bad.events, ['down']);
    }
});

test('a merged quote header cannot be mistaken for an actionable author or a plain text post', async () => {
    const quote = { ...row(id, 465), label: 'Rowan 引用了 Noel。 两条正文混在一起。 2 个喜欢' };
    const normal = { ...row(next, 600), label: 'Noel。 Rowan 引用了 Noel。 2 个喜欢' };
    const nodes = [...profile.slice(0, 4), quote, normal];
    const result = await replay(nodes).run('dump', 'profile');
    assert.ok(result.ok, result.reason);
    const { evidence } = result.data as { evidence: { posts: { id: string }[]; layouts: {entry: string; kind: string}[]; ax: { rows: {statusId: string}[] } } };
    assert.deepEqual(evidence.posts.map(p => p.id), [next]);
    assert.deepEqual(evidence.ax.rows.map(r => r.statusId), [next]);
    assert.equal(evidence.layouts[0]?.entry, 'none');
    assert.equal(evidence.layouts[0]?.kind, 'unknown');
    const p = replay(nodes, nodes);
    assert.equal((await p.run('openReply', 'profile', { handle: 'author', postId: id })).ok, false);
    assert.deepEqual(p.events, []);
});

test('selfProfile enters only through the verified drawer, never a card or the page behind it', async () => {
    const feed = [...home, button('NavigationBarDashButton', '账号', 55)];
    const drawer = [home[0]!, button('TUIAvatarImageView.123', '账号菜单', 72, { value: 'me' }), button('', '@me', 130),
        button('ProfileHeaderFollowing', '正在关注', 180), button('ProfileHeaderFollowers', '关注者', 222), button('', '个人资料', 300)];
    const own = [nav, button('ProfileHeaderSubtitle', '@me', 210, { role: 'text' }), button('', '编辑资料', 250), ...profile.slice(3)];
    const direct = replay(drawer, drawer, own);
    const result = await direct.run('selfProfile', 'drawer');
    assert.ok(result.ok, result.reason);
    assert.equal((result.data as { evidence: { owner: string } }).evidence.owner, 'self');
    assert.deepEqual(direct.events, ['label=个人资料']);
    const route = replay(feed, drawer, drawer, own);
    assert.ok((await route.run('selfProfile', 'home')).ok);
    assert.deepEqual(route.events, ['id=NavigationBarDashButton', 'label=个人资料']);
    for (const frames of [[feed], [drawer, [...drawer, menu]], [drawer, [...drawer.slice(0, -1), button('', '个人资料', 301, { id: 'new' })]],
        [drawer.map(n => n.label === '@me' ? { ...n, label: '@other' } : n.value === 'me' ? { ...n, value: 'other' } : n)]]) {
        const bad = replay(...frames);
        assert.equal((await bad.run('selfProfile', 'drawer')).ok, false);
        assert.deepEqual(bad.events, []);
    }
    const wrong = replay(drawer, drawer, profile);
    assert.equal((await wrong.run('selfProfile', 'drawer')).ok, false);
    assert.deepEqual(wrong.events, ['label=个人资料']);
    assert.equal((await replay(drawer).run('next', 'home')).ok, false);
    assert.equal((await replay(drawer).run('selfProfile', 'drawer', { handle: 'me' })).ok, false);
});

test('an intermediate profile header without either subtitle is readable but never grants an identity', async () => {
    const bio = button('ProfileHeaderBio', '简介', 210, { role: 'text' });
    const created = button('ProfileHeaderCreatedDate', '注册时间', 255, { role: 'text' });
    const partial = [nav, bio, created, profile[3]!, row(id, 395)];
    const seen = await replay(partial).run('dump', 'profile');
    assert.ok(seen.ok, seen.reason);
    const { evidence } = seen.data as { evidence: { owner: string; handle: string | null; layouts: {entry: string}[] } };
    assert.equal(evidence.owner, 'unknown');
    assert.equal(evidence.handle, null);
    assert.equal(evidence.layouts[0]?.entry, 'none');
    for (const nodes of [partial.filter(n => n !== created), partial.filter(n => n !== profile[3]),
        [nav, bio, { ...created, pid: 45 }, profile[3]!, row(id, 395)]]) {
        assert.equal((await replay(nodes).run('dump', 'profile')).ok, false);
    }
    const bad = replay(partial);
    assert.equal((await bad.run('open', 'profile', { handle: 'author', postId: id })).ok, false);
    assert.deepEqual(bad.events, []);
    const p = replay(partial, partial, profile);
    const up = await p.run('previous', 'profile');
    assert.ok(up.ok, up.reason);
    assert.deepEqual(p.events, ['drag back']);
});

test('a bio-less partial profile can scroll back using the date, edit and Posts controls, never as an identified owner', async () => {
    const date = button('ProfileHeaderCreatedDate', '注册日期', 248, { role: 'text' });
    const edit = button('', '编辑个人资料', 311);
    const posts = button('', '帖子', 359, { selected: true });
    const video = { ...row(id, 611), label: '作者。 视频。 3 喜欢' };
    const partial = [nav, date, edit, posts, video];
    const top = [nav, profile[1]!, edit, posts, row(id, 667)];
    const p = replay(partial, partial, partial, top);
    const result = await p.run('dump', 'self');
    assert.ok(result.ok, result.reason);
    const e = (result.data as { evidence: { page: string; owner: string; handle: string | null; layouts: { entry: string }[] } }).evidence;
    assert.equal(e.page, 'profile');
    assert.equal(e.owner, 'unknown');
    assert.equal(e.handle, null);
    assert.equal(e.layouts[0]?.entry, 'none');
    assert.ok((await p.run('previous', 'profile')).ok);
    assert.deepEqual(p.events, ['drag back']);
    const unknown = replay(partial);
    assert.equal((await unknown.run('open', 'self', { handle: 'me', postId: id })).ok, false);
    assert.deepEqual(unknown.events, []);
    for (const bad of [[nav, date, posts, video], [nav, edit, posts, video], [...partial, edit],
        [nav, date, button('', '编辑资料', 380), posts, video], [nav, date, { ...edit, pid: 45 }, posts, video],
        [nav, date, edit, { ...posts, selected: false }, video]]) {
        const blocked = replay(bad, bad, top);
        assert.equal((await blocked.run('previous', 'profile')).ok, false);
        assert.deepEqual(blocked.events, []);
    }
});

test('previous skips the merged quote above the verified video and never retries a reverse snap', async () => {
    const quote = { ...row(id, 402.7), label: '甲 引用了 乙。 合并内容。 3 喜欢', frame: { x: 0, y: 402.7, w: 393, h: 208.3 } };
    const video = (y: number) => ({ ...row(next, y), label: '作者。 视频。 3 喜欢', frame: { x: 0, y, w: 393, h: 343.7 } });
    const partial = [nav, button('ProfileHeaderCreatedDate', '注册日期', 247.7, { role: 'text' }),
        button('', '编辑个人资料', 310.7), button('', '帖子', 358.7, { selected: true, frame: { x: 0, y: 358.7, w: 95, h: 44 } }),
        button('Timelines_tab', '首页', 769), quote];
    const before = [...partial, video(611)];
    const snapped = [nav, button('ProfileHeaderCompressedSubtitle', '标题', 89, { role: 'text' }),
        button('', '帖子', 115, { selected: true }), video(367.3)];
    const p = replay(before, before, snapped);
    const drag = p.phone.dragProfilePosts!;
    let start = 0;
    p.phone.dragProfilePosts = (x, from, to) => { start = from; return drag(x, from, to); };
    const result = await p.run('previous', 'profile');
    assert.equal(result.ok, false);
    assert.match(result.reason, /未确认向上翻页/);
    assert.deepEqual(p.events, ['drag back']);
    assert.ok(start > 611 && start < 769, `drag outside verified row: ${start}`);
    const edge = [...partial, video(710)];
    const short = replay(edge, edge, profile);
    assert.equal((await short.run('previous', 'profile')).ok, false);
    assert.deepEqual(short.events, []);
});

test('pinned image profile: one drag each way; a snap to the collapsed header is not a successful previous', async () => {
    const list = (y: number) => [button('', '帖子', y - 44, { selected: true, frame: { x: 0, y: y - 44, w: 95, h: 44 } }),
        { ...row(id, y), label: '已置顶。 作者。 图文内容。 图片。 2 个喜欢', frame: { x: 0, y, w: 393, h: 402.7 } },
        button('Timelines_tab', '首页', 769)];
    const bio = (y: number) => button('ProfileHeaderBio', '简介', y, { role: 'text' });
    const top = [...profile.slice(0, 3), bio(301), ...list(549.3)];
    const compressed = button('ProfileHeaderCompressedSubtitle', '标题', 116, { role: 'text' });
    const half = [nav, compressed, bio(160), ...list(407.7)];
    const snapped = [nav, compressed, ...list(159), row(next, 574)];
    const p = replay(top, top, half, half, half, top);
    const down = await p.run('next', 'profile', { handle: 'author' });
    assert.ok(down.ok, down.reason);
    const up = await p.run('previous', 'profile');
    assert.ok(up.ok, up.reason);
    assert.deepEqual(p.events, ['drag', 'drag back']);
    const bad = replay(half, half, snapped);
    const result = await bad.run('previous', 'profile');
    assert.equal(result.ok, false);
    assert.match(result.reason, /未确认向上翻页/);
    assert.deepEqual(bad.events, ['drag back']);
});

test('profile scroll tolerates live counters on the same row, not a changed anchor or body', async () => {
    const label = (n: number) => `作者。 正文。 5小时前。 ${n} 回复。 1261 个转帖。 2.5万 喜欢。 96万 次查看`;
    const top = (n: number) => [...profile.slice(0, 4), { ...row(id, 465), label: label(n) }];
    const half = (n: number) => [nav, button('ProfileHeaderCompressedSubtitle', '标题', 116, { role: 'text' }),
        button('', '帖子', 180, { selected: true }), { ...row(id, 320), label: label(n) }];
    const p = replay(top(3162), top(3165), half(3165), half(3165), half(3166), top(3166));
    const down = await p.run('next', 'profile', { handle: 'author' });
    assert.ok(down.ok, down.reason);
    const up = await p.run('previous', 'profile');
    assert.ok(up.ok, up.reason);
    assert.deepEqual(p.events, ['drag', 'drag back']);
    for (const action of ['next', 'previous']) {
        const page = action === 'next' ? top : half;
        const fresh = page(3165), anchor = fresh.at(-1)!;
        for (const change of [{ label: label(3165).replace('正文', '新正文') }, { id: 'rebuilt' },
            { identifier: next }, { frame: { ...anchor.frame, y: anchor.frame.y + 20 } },
            { label: `已置顶。 ${label(3165)}` }, { label: label(3165).replace('5小时前', '6小时前') },
            { label: `${label(3165)}。 广告` }, { customActions: ['回复'] }]) {
            const bad = replay(page(3162), [...fresh.slice(0, -1), { ...anchor, ...change }]);
            const result = await bad.run(action, 'profile', action === 'next' ? { handle: 'author' } : {});
            assert.equal(result.ok, false);
            assert.deepEqual(bad.events, []);
        }
    }
});

test('a visible profile bio does not make successive single steps drift farther down than up', async () => {
    const bio = button('ProfileHeaderBio', '简介', 285, { role: 'text' });
    const list = (y: number) => [button('', '帖子', y - 30, { selected: true }),
        { ...row(id, y), frame: { x: 0, y, w: 393, h: 314 } }];
    const full = [...profile.slice(0, 3), bio, ...list(529)];
    const partial = [nav, button('ProfileHeaderCompressedSubtitle', '标题', 116, { role: 'text' }),
        { ...bio, frame: { ...bio.frame, y: 146 } }, ...list(390)];
    const p = replay(full, full, partial, partial, partial, full);
    const drag = p.phone.dragProfilePosts!;
    const distances: number[] = [];
    p.phone.dragProfilePosts = (x, from, to) => { distances.push(to - from); return drag(x, from, to); };
    const down = await p.run('next', 'profile', { handle: 'author' });
    assert.ok(down.ok, down.reason);
    const up = await p.run('previous', 'profile');
    assert.ok(up.ok, up.reason);
    assert.deepEqual(p.events, ['drag', 'drag back']);
    // On device a 170 pt drag moved the list by 139–154 pt. Even when
    // the two directions land at opposite extremes, the header must recover.
    assert.ok(-distances[0]! * 154 <= distances[1]! * 139, `drift: ${distances}`);
    assert.ok(-distances[0]! >= 140 && distances[1]! <= 170);
});

test('previous starts inside a visible status row, not the gap below a partially collapsed header', async () => {
    const compressed = button('ProfileHeaderCompressedSubtitle', '标题', 89, { role: 'text' });
    const video = { ...row(next, 451), frame: { x: 0, y: 451, w: 393, h: 344 } };
    const partial = [nav, compressed, button('', '帖子', 213, { selected: true }), video];
    const p = replay(partial, partial, profile);
    const drag = p.phone.dragProfilePosts!;
    let start = 0;
    p.phone.dragProfilePosts = (x, from, to) => { start = from; return drag(x, from, to); };
    const result = await p.run('previous', 'profile');
    assert.ok(result.ok, result.reason);
    assert.deepEqual(p.events, ['drag back']);
    assert.ok(start > video.frame.y, `drag in gap: ${start}`);
    const edge = [...partial.slice(0, -1), { ...video, frame: { ...video.frame, y: 710 } }];
    const short = replay(edge, edge, profile);
    assert.equal((await short.run('previous', 'profile')).ok, false);
    assert.deepEqual(short.events, []);
});

test('previous on a collapsed profile can reveal the header without borrowing a former handle', async () => {
    const compact = [nav, button('ProfileHeaderCompressedSubtitle', '标题', 88, { role: 'text' }),
        profile[3]!, row(id, 365)];
    const p = replay(compact, compact, profile);
    const result = await p.run('previous', 'profile');
    assert.ok(result.ok, result.reason);
    assert.deepEqual(p.events, ['drag back']);
    assert.equal((result.data as { evidence: { handle: string } }).evidence.handle, 'author');
    for (const frames of [[profile], [compact, [...compact, menu]], [compact, [nav, compact[1]!, profile[3]!, row(next, 365)]]]) {
        const bad = replay(...frames);
        assert.equal((await bad.run('previous', 'profile')).ok, false);
        assert.deepEqual(bad.events, []);
    }
    const pinned = [nav, compact[1]!, button('', '帖子', 115, { selected: true }), row(id, 159),
        { ...row(next, 300), frame: { x: 0, y: 300, w: 393, h: 580 } }];
    const tall = replay(pinned, pinned, profile);
    let travel = 0;
    const drag = tall.phone.dragProfilePosts!;
    tall.phone.dragProfilePosts = (x, from, to) => {
        assert.ok(from > 145 && to < 852 * .87);
        travel = to - from;
        return drag(x, from, to);
    };
    assert.ok((await tall.run('previous', 'profile')).ok);
    assert.ok(travel >= 390 && travel <= 420, `header travel: ${travel}`);
    const borrowed = replay(compact);
    assert.equal((await borrowed.run('previous', 'profile', { handle: 'author' })).ok, false);
    assert.deepEqual(borrowed.events, []);
    for (const after of [compact, [{ ...nav, id: 'changed' }, ...profile.slice(1)]]) {
        const stuck = replay(compact, compact, after);
        assert.equal((await stuck.run('previous', 'profile')).ok, false);
        assert.deepEqual(stuck.events, ['drag back']);
    }
});

test('exitProfile leaves only a stable collapsed profile without claiming an owner', async () => {
    const compact = [nav, button('ProfileHeaderCompressedSubtitle', '标题', 88, { role: 'text' }), ...profile.slice(3)];
    const p = replay(compact, compact, post);
    const result = await p.run('exitProfile', 'profile');
    assert.ok(result.ok, result.reason);
    assert.equal((result.data as {evidence: {page: string}}).evidence.page, 'post');
    assert.deepEqual(p.events, ['id=NavigationBackButton']);
    for (const frames of [[profile], [post], [compact, profile], [compact, [nav, { ...compact[1]!, label: '更新' }, ...compact.slice(2)]],
        [compact, [{ ...nav, id: 'changed' }, ...compact.slice(1)]]]) {
        const bad = replay(...frames);
        assert.equal((await bad.run('exitProfile', 'profile')).ok, false);
        assert.deepEqual(bad.events, []);
    }
    const unknown = replay(compact);
    assert.equal((await unknown.run('back', 'profile', { handle: 'author' })).ok, false);
    assert.deepEqual(unknown.events, []);
});

test('back is one level from an identified profile or detail, never assumes Home', async () => {
    for (const [from, to, source, args] of [[profile, post, 'profile', { handle: 'author' }], [post, home, 'detail', {}]] as const) {
        const p = replay(from, from, to);
        const result = await p.run('back', source, args);
        assert.ok(result.ok, result.reason);
        assert.deepEqual(p.events, ['id=NavigationBackButton']);
        const stuck = replay(from, from, from);
        assert.equal((await stuck.run('back', source, args)).ok, false);
        assert.deepEqual(stuck.events, p.events);
    }
    const wrong = replay(profile, profile, post);
    assert.equal((await wrong.run('back', 'profile', { handle: 'other' })).ok, false);
    assert.deepEqual(wrong.events, []);
});

const editor = (body = '', recipients = '@author', actor = 'me') => [
    button('', '取消', 68), button('ComposeSendTweetButton', '发布', 68, { enabled: !!body, frame: { x: 300, y: 68, w: 60, h: 30 } }),
    button('TUIAvatarImageView.123', `用户。 @${actor}`, 133),
    ...(recipients ? [button('', '回复接收者', 170, { role: 'text', value: recipients })] : []),
    { ...draft, label: recipients ? '发布你的回复' : '有什么新鲜事?', value: body },
];

test('inspect masks drafts, prefers overlays, distinguishes profiles and never promotes unplaced rows', async () => {
    const following = [home[0]!, button('', '正在关注', 105, { selected: true }), row(id, 210)];
    const compact = [nav, button('ProfileHeaderCompressedSubtitle', '标题', 80), ...profile.slice(3)];
    const drawer = [button('TUIAvatarImageView.123', '账号菜单', 70, { value: 'me' }), button('', '@me', 130),
        button('ProfileHeaderFollowers', '关注者', 170), button('ProfileHeaderFollowing', '关注', 210), button('', '个人资料', 260)];
    const inspect = async (frame: Node[]) => {
        const p = replay(frame);
        const result = await p.run('dump', 'home');
        assert.ok(result.ok, result.reason);
        assert.deepEqual(p.events, []);
        assert.doesNotMatch(JSON.stringify(result), /private draft|id=|label=/);
        return (result.data as { evidence: Record<string, unknown> }).evidence;
    };
    assert.equal((await inspect(editor('private draft'))).draft, 'present');
    const ambiguous = editor().map(n => n.focused ? { ...n, label: 'private draft' } : n);
    assert.equal((await inspect(ambiguous)).draft, 'unknown');
    const liked = await inspect([...home.slice(0, -1), { ...row(id, 210), customActions: ['取消喜欢'] }]);
    const entries = (liked.layouts as {entries: { likeState: string; like: { via?: string } }}[])[0]!.entries;
    assert.equal(entries.likeState, 'liked');
    assert.equal(entries.like.via, undefined);
    assert.equal((await inspect([...home, menu])).page, 'menu');
    assert.equal((await inspect([...home, ...drawer])).page, 'drawer');
    assert.equal((await inspect(following)).tab, 'following');
    assert.equal((await inspect(profile)).owner, 'other');
    assert.equal((await inspect(compact)).owner, 'unknown');
    assert.equal((await inspect([nav, profile[1]!, button('', '编辑资料', 260), ...profile.slice(3)])).owner, 'self');
    const unplaced = await inspect([nav, post[1]!, row(id, 260)]);
    assert.ok(unplaced.unplaced);
    assert.deepEqual((unplaced.layouts as {entries: unknown}[])[0]?.entries, {});
});

test('openReply leaves an empty verified editor; preview rechecks before cancelling and never touches drafts', async () => {
    const args = { postId: id, handle: 'author' };
    const p = replay(home, home, editor());
    const result = await p.run('openReply', 'home', args);
    assert.ok(result.ok, result.reason);
    assert.deepEqual(p.events, ['回复']);
    const preview = replay(profile, profile, editor(), editor(), profile);
    const done = await preview.run('preview', 'profile', args);
    assert.ok(done.ok, done.reason);
    assert.deepEqual(preview.events, ['回复', 'label=取消']);
    for (const bad of [editor('private draft'), editor('', '@other'), editor('', '@author', 'wrong'), [...editor(), menu],
        [...editor(), button('ComposeAttachmentRemoveButton', '删除照片', 490)]]) {
        const blocked = replay(home, home, editor(), bad, home);
        const failed = await blocked.run('preview', 'home', args);
        assert.equal(failed.ok, false);
        assert.deepEqual(blocked.events, ['回复']);
        assert.doesNotMatch(JSON.stringify(failed), /private draft/);
    }
});

test('current comment stops on draft, overlay, uncertain input or a failed send and never retries', async () => {
    const text = 'One reply.';
    const command = parsePageCommand({ action: 'comment', source: 'home', start: 'current', configRevision: 1,
        postId: id, handle: 'author', text });
    const network = button('', '网络错误', 205, { role: 'text' });
    const send = 'id=ComposeSendTweetButton';
    const expected = ['回复', 'type', 'intent', send];
    for (const [problem, count, outcome] of [
        ['draft', 1, 'not_sent'], ['type unknown', 2, 'not_sent'], ['network', 2, 'not_sent'], ['overlay', 3, 'not_sent'],
        ['system', 3, 'not_sent'], ['not_sent', 4, 'not_sent'], ['unknown', 4, 'ambiguous'],
        ['page changed', 4, 'ambiguous'], ['send error', 4, 'ambiguous'],
    ] as const) {
        const p = replay(home, home, editor(problem === 'draft' ? 'private draft' : ''),
            problem === 'network' ? [...editor(text), network] : editor(text),
            problem === 'overlay' ? [...editor(text), menu] : editor(text),
            problem === 'send error' ? [...editor(text), network] : profile);
        const tap = p.phone.tap;
        p.phone.type = async value => {
            assert.equal(value, text);
            if (problem !== 'type unknown') return tap('type');
            p.events.push('type');
            return { ...base, ok: false, outcome: 'unknown', elements: [] };
        };
        p.phone.tap = async selector => {
            assert.equal(selector, send);
            if (problem !== 'unknown' && problem !== 'not_sent') return tap(selector);
            p.events.push(selector);
            return { ...base, ok: false, outcome: problem, elements: [] };
        };
        const result = await runFlow(p.phone, command, { signal: new AbortController().signal, appVersion: '12.46',
            expectedHandle: 'me', beforeSubmit: async value => {
                assert.equal(value, text);
                p.events.push('intent');
                if (problem === 'system') p.phone.read = async () => ({ ...base, apps: [{ pid: 2, bundle_id: 'com.apple.springboard' }],
                    elements: [button('', 'Apple 账户验证', 215, { pid: 2 })] });
            } });
        assert.equal(result.ok, false, problem);
        assert.equal(result.outcome, outcome, `${problem}: ${result.reason}`);
        assert.deepEqual(p.events, expected.slice(0, count), `${problem}: ${result.reason}`);
        assert.doesNotMatch(JSON.stringify(result), /private draft|One reply\.|unexpected read/);
        if (problem === 'system') assert.match(result.reason, /Apple/);
    }
});

test('current post and reply entries stop at the requested editor; only preview cancels', async () => {
    const feed = [...home, button('FabComposeButton', '撰写帖子', 650)];
    const compose = editor('', '');
    const p = replay(feed, feed, compose);
    const opened = await p.run('openPost', 'home');
    assert.ok(opened.ok, opened.reason);
    assert.deepEqual(p.events, ['id=FabComposeButton']);
    const q = replay(feed, feed, compose, compose, feed);
    assert.equal((await q.run('previewPost', 'home')).ok, true);
    assert.deepEqual(q.events, ['id=FabComposeButton', 'label=取消']);
    const detail = [...post, button('StatusReplyButton', '回复', 274)];
    const first = replay(detail, detail, editor());
    const reply = await first.run('openReply', 'detail', { handle: 'author' });
    assert.ok(reply.ok, reply.reason);
    assert.deepEqual(first.events, ['id=StatusReplyButton']);
    const child = replay(post, post, editor('', '@visitor @author'));
    const nested = await child.run('openReply', 'detail', { handle: 'author', commentId: id, commentHandle: 'visitor' });
    assert.ok(nested.ok, nested.reason);
    assert.deepEqual(child.events, ['回复']);
});

test('current diagnostics distinguish no press, unknown input and a confirmed press without a landing', async () => {
    for (const input of ['none', 'unknown', 'sent'] as const) {
        const p = input === 'none' ? replay(home) : replay(player, player);
        if (input === 'unknown') p.phone.tap = async () => ({ ...base, outcome: 'unknown', elements: [] });
        const result = await p.run('exitPlayer', 'player');
        assert.equal(result.ok, false);
        const diag = (result.data as { diagnostics: { input: string; stage: string; recovered: boolean; landing?: string } }).diagnostics;
        assert.equal(diag.input, input);
        assert.equal(diag.stage, input === 'none' ? 'validate' : input === 'unknown' ? 'input' : 'readback');
        assert.equal(diag.recovered, false);
        assert.equal(diag.landing, undefined);
    }
});

test('current social skip requires verified actor, unchanged target and a definite no-op or missing entry', async () => {
    const card = { ...row(id, 210), label: '作者。 @author。 正文', customActions: ['取消喜欢'] };
    const feed = [...home.slice(0, 2), button('NavigationBarDashButton', '账号', 55), card];
    const drawer = [home[0]!, button('TUIAvatarImageView.123', '账号菜单', 72, { value: 'me' }), button('', '@me', 130),
        button('ProfileHeaderFollowers', '0 关注者', 172), button('ProfileHeaderFollowing', '0 正在关注', 212), button('', '个人资料', 262)];
    const following = [...feed, button('FollowButton', '正在关注 @author', 290)];
    const cases: [string, Node[], Node[], string, string][] = [
        ['like', feed, feed, 'noop', 'skip'], ['follow', following, following, 'noop', 'skip'],
        ['follow', feed, feed, 'not_sent', 'skip'], ['follow', feed, following, 'not_sent', 'stop'],
        ['follow', feed, [...feed, menu], 'not_sent', 'stop'],
        ['follow', feed, [...feed.slice(0, -1), { ...card, id: 'replaced' }], 'not_sent', 'stop'],
        ['follow', [...feed, button('FollowButton', '关注 @other', 290)], feed, 'not_sent', 'stop'],
    ];
    await Promise.all(cases.map(async ([action, first, fresh, outcome, continuation]) => {
        const p = replay(first, drawer, first, first, fresh);
        const options = { actorVisit: {}, signal: new AbortController().signal, appVersion: '12.46', expectedHandle: 'me',
            beforeSubmit: async () => { p.events.push('intent'); } };
        p.phone.escape = () => p.phone.tap('escape');
        const cmd = { source: 'home', start: 'current', configRevision: 1 };
        const auth = await runFlow(p.phone, parsePageCommand({ ...cmd, action: 'verifyActor' }), options);
        assert.ok(auth.ok, auth.reason);
        p.events.length = 0;
        const result = await runFlow(p.phone, parsePageCommand({ ...cmd, action, postId: id, handle: 'author' }), options);
        assert.equal(result.outcome, outcome, result.reason);
        assert.equal(result.ok, outcome === 'noop');
        assert.equal(result.continuation, continuation, result.reason);
        assert.deepEqual(p.events, []);
    }));
});

test('current likes and follows stop at a menu, system interruption or uncertain press without retrying', async () => {
    const feed = [...home.slice(0, 2), button('NavigationBarDashButton', '账号', 55),
        { ...row(id, 210), label: '作者。 @author。 正文' }, button('FollowButton', '关注 @author', 290)];
    const drawer = [home[0]!, button('TUIAvatarImageView.123', '账号菜单', 72, { value: 'me' }), button('', '@me', 130),
        button('ProfileHeaderFollowers', '0 关注者', 172), button('ProfileHeaderFollowing', '0 正在关注', 212), button('', '个人资料', 262)];
    await Promise.all(['menu', 'system', 'unknown', 'after'].map(async problem => {
        const p = replay(feed, drawer, feed, feed, feed, problem === 'menu' ? [...feed, menu] : feed, [...feed, menu]);
        const action = problem === 'menu' || problem === 'unknown' ? 'like' : 'follow';
        const options = { actorVisit: {}, signal: new AbortController().signal, appVersion: '12.46', expectedHandle: 'me',
            beforeSubmit: async () => {
                p.events.push('intent');
                if (problem === 'system') p.phone.read = async () => ({ ...base, apps: [{ pid: 2, bundle_id: 'com.apple.springboard' }],
                    elements: [button('', 'Apple 账户验证', 215, { pid: 2 })] });
            } };
        p.phone.escape = () => p.phone.tap('escape');
        p.phone.likeRow = async () => { p.events.push('like'); return { ...base, ok: false, outcome: 'unknown', elements: [] }; };
        const cmd = { source: 'home', start: 'current', configRevision: 1 };
        const auth = await runFlow(p.phone, parsePageCommand({ ...cmd, action: 'verifyActor' }), options);
        assert.ok(auth.ok, auth.reason);
        p.events.length = 0;
        const result = await runFlow(p.phone, parsePageCommand({ ...cmd, action, postId: id, handle: 'author' }), options);
        const sent = problem === 'unknown' || problem === 'after';
        assert.equal(result.outcome, sent ? 'ambiguous' : 'not_sent', `${problem}: ${result.reason}`);
        assert.equal(result.continuation, 'stop');
        assert.deepEqual(p.events, sent ? ['intent', action === 'like' ? 'like' : 'id=FollowButton'] : ['intent']);
        assert.doesNotMatch(result.reason, /unexpected/);
    }));
});

test('no actor inference from target, no drawer detour and no write without a scheduled grant', async () => {
    const args = { postId: id, handle: 'author' };
    for (const action of ['like', 'follow']) {
        const p = replay(home, home);
        const command = parsePageCommand({ action, ...args, source: 'home', start: 'current', configRevision: 1 });
        assert.equal((await p.run(action, 'home', args)).outcome, 'not_sent');
        const result = await runFlow(p.phone, command, { signal: new AbortController().signal, appVersion: '12.46',
            expectedHandle: 'me', beforeSubmit: async () => assert.fail('no intent') });
        assert.equal(result.outcome, 'not_sent');
        assert.equal(result.continuation, 'stop');
        assert.match(result.reason, /登录账号|独立关注入口/);
        assert.deepEqual(p.events, []);
    }
});

test('post, comment states and blocked observations do not claim hidden content or press through prompts', async () => {
    const result = await replay(post).run('readPost', 'detail');
    assert.ok(result.ok, result.reason);
    assert.equal(Object.hasOwn((result.data as { evidence: object }).evidence, 'comments'), false);
    for (const [label, state] of [['正在加载', 'loading'], ['暂无回复', 'empty'], ['没有更多回复', 'end']]) {
        const page = [...post.slice(0, -1), button('', label, 390, { role: 'text' })];
        const r = await replay(page).run('comments', 'detail');
        assert.equal((r.data as { evidence: { state: string } }).evidence.state, state);
        const p = replay(page, page);
        assert.equal((await p.run('next', 'detail')).ok, false);
        assert.deepEqual(p.events, []);
    }
    const interrupted = replay([...post, button('', 'sensitive message', 400, { role: 'alert' })]);
    const blocked = await interrupted.run('dump', 'detail');
    assert.equal(blocked.ok, false);
    assert.equal((blocked.data as { diagnostics: { page: string } }).diagnostics.page, 'blocked');
    assert.doesNotMatch(JSON.stringify(blocked), /sensitive message/);
    assert.deepEqual(interrupted.events, []);
});

test('explicit detail recovery waits at most twice for the same discussion, with no gesture or target substitution', async () => {
    const cmd = { start: 'current', configRevision: 1, action: 'recover', source: 'detail' };
    assert.deepEqual(parsePageCommand(cmd), cmd);
    assert.throws(() => parsePageCommand({ ...cmd, limit: 8 }));
    const state = (label: string) => [...post.slice(0, -1), button('', label, 390, { role: 'text' })];
    const loading = state('正在加载');
    for (const [frames, expected] of [
        [[loading, loading, post], 'visible'], [[loading, state('暂无回复')], 'empty'], [[post], 'visible'],
        [[loading, loading, loading, post], ''], [[loading, [{ ...nav, id: 'other' }, ...post.slice(1)], post], ''],
        [[loading, post.map(n => n.id === 'body' ? { ...n, value: '另一帖' } : n), post], ''],
        [[loading, state('网络错误'), post], ''], [[loading, [...post, menu], post], ''], [[loading, home, post], ''],
    ] as const) {
        const p = replay(...frames.map(frame => [...frame]));
        let reads = 0;
        const read = p.phone.read;
        p.phone.read = (...args) => { reads++; return read(...args); };
        const r = await p.run('recover', 'detail');
        assert.equal(r.ok, !!expected, r.reason);
        assert.deepEqual(p.events, []);
        assert.equal(reads, expected ? frames.length : frames[1] === loading ? 3 : 2);
        if (expected) assert.equal((r.data as { evidence: { state: string } }).evidence.state, expected);
    }
});

test('current readPost reads touching AX paragraphs only in a single bounded column', async () => {
    const body = (value: string, y: number, h: number) => button('', '', y, { id: value, role: 'text', value,
        parent: 'content', depth: 1, frame: { x: 9, y, w: h > 24 ? 355.7 : 119, h } });
    const a = body('这段文字在详情页中排成了两行。', 200.3, 46.6);
    const b = body('第二段正文！', 246.9, 23.3);
    const footer = button('TweetDetailsFooter', '时间', 312, { role: 'text' });
    const read = async (...parts: Node[]) => {
        const p = replay([...post.slice(0, 3), ...parts]);
        const result = await p.run('readPost', 'detail');
        assert.deepEqual(p.events, []);
        return result;
    };
    const result = await read(a, b, footer);
    assert.ok(result.ok, result.reason);
    assert.deepEqual((result.data as { evidence: { post: unknown } }).evidence.post,
        { author: '主帖作者', handle: 'author', text: `${a.value} ${b.value}` });
    for (const bad of [[a, b], [a, { ...b, parent: 'other' }, footer], [a, { ...b, pid: 55 }, footer],
        [a, { ...b, frame: { ...b.frame, x: 70 } }, footer], [a, body(b.value, 242, 23.3), footer],
        [a, body(b.value, 246.9, 31), footer], [a, button('', '显示原文', 235), b, footer]]) {
        assert.equal((await read(...bad)).ok, false);
    }
});

test('current thread opens the exact visible comment ID into a new stack without inventing a parent', async () => {
    const command = { action: 'thread', source: 'detail', start: 'current', configRevision: 1, commentId: id };
    assert.deepEqual(parsePageCommand(command), command);
    assert.throws(() => parsePageCommand({ ...command, commentId: undefined }));
    assert.throws(() => parsePageCommand({ ...command, action: 'openReply', handle: 'author' }));
    const thread = [{ ...nav, id: 'thread-back' }, post[1]!, button('', '作者。 @visitor', 124), ...post.slice(3, 6)];
    const p = replay(post, post, thread);
    const r = await p.run('thread', 'detail', { commentId: id });
    assert.ok(r.ok, r.reason);
    assert.deepEqual((r.data as { evidence: unknown }).evidence, { id, author: '作者', handle: 'visitor', text: '主帖正文' });
    assert.deepEqual(p.events, [`id=${id}`]);
    for (const bad of [[...post, row(id, 500)], post.slice(0, -1), [nav, post[1]!, post[5]!, row(id, 330)]]) {
        const q = replay(post, bad);
        assert.equal((await q.run('thread', 'detail', { commentId: id })).ok, false);
        assert.deepEqual(q.events, []);
    }
    for (const [landing, extra] of [[[nav, ...thread.slice(1)], {}], [thread, { commentHandle: 'other' }],
        [[thread[0]!, post[1]!, button('', '别人。 @visitor', 124), ...post.slice(3, 6)], {}]] as const) {
        const q = replay(post, post, [...landing]);
        assert.equal((await q.run('thread', 'detail', { commentId: id, ...extra })).ok, false);
        assert.deepEqual(q.events, [`id=${id}`]);
    }
});

test('unmarked comment area skips only on two clean reads of the same visible post, never claims empty', async () => {
    const bare = post.slice(0, -1);
    const p = replay(bare, bare, bare);
    const result = await p.run('comments', 'detail');
    assert.equal(result.continuation, 'skip', result.reason);
    assert.equal(result.outcome, 'noop');
    assert.deepEqual((result.data as { evidence: unknown }).evidence,
        { page: 'post', state: 'unmarked', skipped: 'noVisibleComments' });
    assert.equal((await p.run('dump', 'detail')).continuation, 'continue');
    assert.deepEqual(p.events, []);
    const loaded = await replay(bare, post).run('comments', 'detail');
    assert.equal(loaded.outcome, 'verified');
    assert.equal((loaded.data as { evidence: { state: string } }).evidence.state, 'visible');
    for (const bad of [[{ ...nav, id: 'changed' }, ...bare.slice(1)], bare.filter(n => n.id !== 'body'),
        bare.map(n => n.id === 'body' ? { ...n, value: '另一帖' } : n), [...bare, draft], [...bare, menu],
        [...bare, { ...row(id, 350), label: '无法解析' }], [...bare, button('', '网络错误', 400, { role: 'text' })]]) {
        const q = replay(bare, bad);
        assert.equal((await q.run('comments', 'detail')).continuation, 'stop');
        assert.deepEqual(q.events, []);
    }
});

test('current comments read only the detail on screen, without fabricating a root ID', async () => {
    const p = replay(post);
    const result = await p.run('comments', 'detail');
    assert.ok(result.ok, result.reason);
    const data = result.data as { evidence: { comments: { id: string }[]; post: { id?: string } } };
    assert.deepEqual(data.evidence.comments.map(c => c.id), [id]);
    assert.equal(data.evidence.post.id, undefined);
    assert.deepEqual(p.events, []);
    assert.throws(() => parsePageCommand({ action: 'comments', source: 'detail', start: 'current', configRevision: 1, originId: id }));
});
