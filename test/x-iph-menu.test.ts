import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';
import sharp from 'sharp';

import type { IphElement as Node, IphReply } from '../src/x/device/iph-client.js';
import { profileFollow, quote, repost, unfollow, unrepost } from '../src/x/device/iph-interactions.js';
import { menuOnly, openActionMenu, openQuoteMenuEditor, repostForward } from '../src/x/device/iph-menu.js';
import { anchor, type Detail, type Visit } from '../src/x/device/iph-navigation.js';
import { PageSession, type Phone, type View } from '../src/x/device/iph-screen.js';
import { blockingNotice, byId, composerIsOpen, isVideoPlayer, otherPostFromTree, profileFromTree, repostControl, type Surface } from '../src/x/device/iph-snapshot.js';

const screen = { width: 393, height: 852 };
const pid = 44;
const hex = (n = 6) => randomBytes(n).toString('hex');
const statusId = () => String(10n ** 18n + BigInt(`0x${hex(8)}`) % (9n * 10n ** 18n));
const token = () => hex(5);

let seq = 0;
function el(label: string, y: number, opts: Partial<Node> = {}): Node {
    return { id: `menu-${++seq}`, role: 'button', identifier: '', label, value: '', enabled: true, selected: false,
        onScreen: true, frame: { x: 9, y, w: 100, h: 26 }, pid, ...opts };
}
const page = (...nodes: Node[]): View => ({ nodes, screen, image: Buffer.alloc(0) });
const intents = (actions: string[]) => actions.filter(a => a.startsWith('intent')).length;
const taps = (actions: string[], selector?: string) => actions.filter(a => a.startsWith('tap ') && (!selector || a === `tap ${selector}`)).length;

function replay(views: View[], expectedHandle: string, canSubmit = true) {
    const actions: string[] = [];
    let reads = 0;
    const done = (): IphReply => ({ ok: true, outcome: 'done', sent: true, elements: [], errorCode: '', errorMessage: '' });
    const act = async (name: string) => { actions.push(name); return done(); };
    const phone: Phone = {
        tap: selector => act(`tap ${selector}`), type: text => act(`type ${text}`), escape: () => act('escape'),
        scroll: (direction, selector) => act(`scroll ${direction} ${selector}`),
        custom: (id, pidValue, name) => act(`custom ${id} ${pidValue} ${name}`),
        likeRow: (id, pidValue, name) => act(`likeRow ${id} ${pidValue} ${name}`),
        read: async () => assert.fail('unexpected read'), screenshot: async () => assert.fail('unexpected screenshot'),
    };
    class Replay extends PageSession {
        override now() { return Date.now(); }
        override async wait() { this.options.signal.throwIfAborted(); }
        override async view(mode: 'normal' | 'inspect' | 'compose' | 'opened' | 'menu' | 'own-post' = 'normal',
            checkMenu?: (menu: Surface) => unknown) {
            const v = views.shift();
            assert.ok(v, 'unexpected view read');
            reads++;
            const notice = blockingNotice(v.nodes);
            if (notice) throw new Error(`有一层挡住了页面：${notice}`);
            if (mode !== 'inspect' && mode !== 'compose' && composerIsOpen(v.nodes)) throw new Error('已有草稿或编辑器，未操作');
            if (mode === 'normal' || mode === 'menu') {
                if (isVideoPlayer(v.nodes) || byId(v.nodes, 'CloseButton')) throw new Error('媒体页或未知浮层');
            }
            if (mode === 'menu') {
                const result = checkMenu?.({ nodes: v.nodes, screen: v.screen });
                if (!result) throw new Error('菜单不符合预期结构');
            }
            return v;
        }
    }
    const s = new Replay(phone, { expectedHandle, appVersion: '12.46', signal: new AbortController().signal,
        beforeSubmit: canSubmit ? async text => { actions.push(`intent ${text}`); } : undefined });
    return { s, actions, reads: () => reads, left: () => views.length };
}

interface DetailState {
    handle?: string;
    follow?: 'follow' | 'following' | 'absent';
    followHint?: string;
    retweet?: Partial<Node> | null;
    quote?: Partial<Node> | null;
    bodyText?: string;
    extra?: Node[];
}

function detailFixture(actor: string, state: DetailState = {}) {
    const suffix = hex(4);
    const id = statusId();
    const baseHandle = state.handle ?? `t${suffix}`;
    const author = `Author ${suffix}`;
    const text = state.bodyText ?? `body ${token()}`;
    const ids = {
        app: `app-${suffix}`, back: `back-${suffix}`, header: `header-${suffix}`, author: `author-${suffix}`,
        follow: `follow-${suffix}`, body: `body-${suffix}`, footer: `footer-${suffix}`,
        retweet: `retweet-${suffix}`, quote: `quote-${suffix}`, field: `field-${suffix}`,
    };
    const view = (s: DetailState = state) => {
        const handle = s.handle ?? baseHandle;
        const bodyText = s.bodyText ?? text;
        const nodes: Node[] = [
            el('', 0, { id: ids.app, role: 'application', label: '', identifier: '', value: '',
                frame: { x: 0, y: 0, w: screen.width, h: screen.height } }),
            el('返回', 67, { id: ids.back, identifier: 'NavigationBackButton', frame: { x: 16, y: 67, w: 44, h: 28 } }),
            el('帖子', 71, { id: ids.header, role: 'header', frame: { x: 80, y: 71, w: 80, h: 26 } }),
            el(`${author}。 @${handle}`, 125, { id: ids.author, frame: { x: 57, y: 125, w: 200, h: 24 } }),
        ];
        const follow = s.follow ?? 'follow';
        if (follow !== 'absent') nodes.push(el(follow === 'following' ? '正在关注' : '关注', 126, {
            id: ids.follow, identifier: 'FollowButton', hint: s.followHint ?? '关注', frame: { x: 326, y: 126, w: 50, h: 24 },
        }));
        nodes.push(
            el('', 170, { id: ids.body, role: 'text', value: bodyText, frame: { x: 16, y: 170, w: 360, h: 20 } }),
            el('时刻', 260, { id: ids.footer, identifier: 'TweetDetailsFooter', role: 'text', frame: { x: 16, y: 260, w: 200, h: 20 } }),
        );
        if (s.retweet) {
            const rt = s.retweet;
            const base = el(rt.label ?? 'Retweet', 285, {
                id: ids.retweet, identifier: 'StatusRetweetButton', role: 'button', label: rt.label ?? 'Retweet',
                value: rt.value ?? '总数为 12。', hint: rt.hint ?? '显示转帖选项', selected: rt.selected ?? false,
                enabled: rt.enabled ?? true, frame: rt.frame ?? { x: 260, y: 285, w: 44, h: 24 },
            });
            nodes.push({ ...base, ...rt, id: rt.id ?? ids.retweet });
        }
        if (s.quote) {
            const q = s.quote;
            const base = el(q.label ?? '引用', 285, {
                id: ids.quote, identifier: 'StatusQuoteButton', role: 'button', label: q.label ?? '引用',
                value: q.value ?? '', hint: q.hint ?? '引用帖子', selected: q.selected ?? false,
                enabled: q.enabled ?? true, frame: q.frame ?? { x: 320, y: 285, w: 40, h: 24 },
            });
            nodes.push({ ...base, ...q, id: q.id ?? ids.quote });
        }
        nodes.push(el('', 727, { id: ids.field, role: 'text', value: '发布你的回复', frame: { x: 16, y: 727, w: 360, h: 24 } }));
        nodes.push(...(s.extra ?? []));
        return page(...nodes);
    };
    const before = view(state);
    const snapshot = otherPostFromTree(before.nodes);
    assert.ok(snapshot.post, 'fixture detail root');
    const target = { ...snapshot.post, id };
    const detail: Detail = { view: before, snapshot: { ...snapshot, post: target }, target, anchor: anchor(before) };
    return { actor, id, handle: baseHandle, author, text, ids, state, view,
        withState: (patch: DetailState) => view({ ...state, ...patch }), before, detail, snapshot, target };
}

interface ProfileState {
    handle?: string;
    follow?: 'follow' | 'following' | 'absent';
    followHint?: string;
    editProfile?: boolean;
    extra?: Node[];
}

function profileFixture(actor: string, targetHandle: string, state: ProfileState = {}) {
    const suffix = hex(4);
    const ids = {
        app: `papp-${suffix}`, back: `pback-${suffix}`, subtitle: `psub-${suffix}`, posts: `pposts-${suffix}`,
        follow: `pfollow-${suffix}`, edit: `pedit-${suffix}`,
    };
    const view = (s: ProfileState = state) => {
        const handle = s.handle ?? targetHandle;
        const follow = s.follow ?? 'follow';
        const nodes: Node[] = [
            el('', 0, { id: ids.app, role: 'application', label: '', identifier: '', value: '',
                frame: { x: 0, y: 0, w: screen.width, h: screen.height } }),
            el('返回', 67, { id: ids.back, identifier: 'NavigationBackButton', frame: { x: 16, y: 67, w: 44, h: 28 } }),
            el('', 125, { id: ids.subtitle, role: 'text', identifier: 'ProfileHeaderSubtitle', value: `@${handle}`,
                frame: { x: 16, y: 125, w: 200, h: 20 } }),
        ];
        if (follow !== 'absent') nodes.push(el(follow === 'following' ? '正在关注' : '关注', 200, {
            id: ids.follow, identifier: 'FollowButton', role: 'button', hint: s.followHint ?? '关注',
            selected: false, frame: { x: 300, y: 200, w: 80, h: 28 },
        }));
        if (s.editProfile) nodes.push(el('编辑个人资料', 250, { id: ids.edit, frame: { x: 16, y: 250, w: 120, h: 24 } }));
        nodes.push(el('帖子', 415, { id: ids.posts, selected: true, frame: { x: 0, y: 415, w: 100, h: 26 } }));
        nodes.push(...(s.extra ?? []));
        return page(...nodes);
    };
    const before = view(state);
    const snapshot = profileFromTree(before.nodes);
    return { actor, targetHandle, ids, state, view,
        withState: (patch: ProfileState) => view({ ...state, ...patch }), before, snapshot };
}

function appIdOf(view: View): string {
    const app = view.nodes.find(n => n.role === 'application');
    assert.ok(app, 'fixture application node');
    return app.id;
}

function replaceNode(view: View, id: string, patch: Partial<Node>): View {
    let found = false;
    const nodes = view.nodes.map(n => {
        if (n.id !== id) return n;
        found = true;
        return { ...n, ...patch };
    });
    assert.ok(found, `fixture node ${id}`);
    return { ...view, nodes };
}

function removeNode(view: View, id: string): View {
    const nodes = view.nodes.filter(n => n.id !== id);
    assert.equal(nodes.length, view.nodes.length - 1, `fixture node ${id}`);
    return { ...view, nodes };
}

const addNodes = (view: View, ...extra: Node[]): View => ({ ...view, nodes: [...view.nodes, ...extra] });

type MenuKind = 'repost' | 'unrepost' | 'quote' | 'unfollow';
interface MenuLabels { cancel?: string; choice?: string; quote?: string; question?: string; }
interface MenuNodes {
    seed: string; container: Node; children: Node[]; all: Node[];
    choice: Node; quote?: Node; question?: Node; cancel: Node;
}

function menuFor(appId: string, kind: MenuKind, opts: { handle?: string; labels?: MenuLabels; pid?: number; seed?: string } = {}): MenuNodes {
    const seed = opts.seed ?? hex(4);
    const nodePid = opts.pid ?? pid;
    const container = el('', 300, {
        id: `menu-${seed}-container`, role: 'other', label: '', value: '', identifier: '', parent: appId,
        frame: { x: 40, y: 300, w: 300, h: 220 }, pid: nodePid,
    });
    const mk = (name: string, label: string, y: number, role = 'button', extra: Partial<Node> = {}) =>
        el(label, y, {
            id: `menu-${seed}-${name}`, role, label, value: '', identifier: '', parent: container.id,
            frame: { x: 56, y, w: 260, h: role === 'button' ? 36 : 30 }, pid: nodePid, ...extra,
        });
    const labels = opts.labels ?? {};
    const cancel = mk('cancel', labels.cancel ?? '取消', 430);
    if (kind === 'unfollow') {
        const handle = (opts.handle ?? '').replace(/^@/, '').toLowerCase();
        const question = mk('question', labels.question ?? `取消关注 @${handle}？`, 316, 'header');
        const choice = mk('choice', labels.choice ?? '取消关注', 380);
        return { seed, container, children: [question, choice, cancel], all: [container, question, choice, cancel],
            question, choice, cancel };
    }
    const choiceLabel = labels.choice ?? (kind === 'unrepost' ? '撤销转帖' : '转帖');
    const choice = mk('choice', choiceLabel, 330);
    const quoteNode = mk('quote', labels.quote ?? '引用', 380);
    return { seed, container, children: [choice, quoteNode, cancel], all: [container, choice, quoteNode, cancel],
        choice, quote: quoteNode, cancel };
}

function menuView(before: View, menu: MenuNodes, opts: { screen?: typeof screen; extra?: Node[] } = {}): View {
    return { ...before, nodes: [...before.nodes, ...menu.all, ...(opts.extra ?? [])],
        ...(opts.screen ? { screen: opts.screen } : {}) };
}

const visitOf = (profile: { before: View; snapshot: Visit['snapshot'] }, source: Detail): Visit =>
    ({ view: profile.before, snapshot: profile.snapshot, source });

function realSession(replies: IphReply[], image: Buffer) {
    const input: string[] = [];
    let index = 0;
    const done: IphReply = { ok: true, outcome: 'done', sent: true, elements: [], errorCode: '', errorMessage: '' };
    const act = async (name: string) => { input.push(name); return done; };
    const phone: Phone = {
        read: async () => replies[Math.min(index++, replies.length - 1)]!,
        screenshot: async () => image,
        tap: selector => act(`tap ${selector}`), type: text => act(`type ${text}`), escape: () => act('escape'),
        scroll: (direction, selector) => act(`scroll ${direction} ${selector}`),
        custom: (id, pidValue, name) => act(`custom ${id} ${pidValue} ${name}`),
        likeRow: (id, pidValue, name) => act(`likeRow ${id} ${pidValue} ${name}`),
    };
    const s = new PageSession(phone, { signal: new AbortController().signal, expectedHandle: `m${hex(4)}`, appVersion: '12.46' });
    return { s, input };
}

function fullReply(elements: Node[], overrides: Partial<IphReply> = {}): IphReply {
    return { ok: true, outcome: 'done', elements, errorCode: '', errorMessage: '',
        apps: [{ bundle_id: 'com.atebits.Tweetie2', pid }], screen, pass: 'full', ...overrides };
}

const screenshot = () => sharp({ create: { width: screen.width, height: screen.height, channels: 3, background: 'black' } })
    .composite([{ input: { create: { width: 120, height: 120, channels: 3, background: 'white' } }, left: 20, top: 20 }])
    .png().toBuffer();

test('menuOnly: 菜单 hint 识别，X 12.46 的转帖按钮也可能先打开菜单', () => {
    for (const hint of ['显示转帖选项', '显示转帖菜单', '显示转帖选项。', 'Show repost options', 'Show retweet menu.',
        '显示取消关注确认', '显示取消关注确认框', '显示取消关注确认框。', 'Show unfollow confirmation.']) {
        assert.equal(menuOnly(el('', 0, { hint })), true, hint);
    }
    for (const hint of ['', '转帖此帖子', 'Repost this post', 'Retweet this tweet', '撤销转帖',
        '取消关注', 'Unfollow', '显示转帖选项之外的说明']) {
        assert.equal(menuOnly(el('', 0, { hint })), false, hint);
    }
    assert.equal(menuOnly(el('', 0, { identifier: 'StatusRetweetButton', hint: '将此帖子转帖' })), true);
    assert.equal(menuOnly(el('', 0, { hint: '将此帖子转帖' })), false);
    assert.equal(menuOnly(el('', 0)), false);
    for (const hint of ['将此帖子转帖', '转帖此帖子', 'Repost this post', 'Retweet this tweet']) {
        assert.equal(repostForward.test(hint), true, hint);
    }
    assert.equal(repostForward.test('显示转帖选项'), false);
});

test('repost/unrepost 菜单: 各一次意图与一次提交，重读确认后才生效', async () => {
    const actor = `m${hex(4)}`;
    const state: DetailState = { follow: 'follow',
        retweet: { label: 'Retweet', value: '总数为 12。', hint: '显示转帖选项' } };
    const base = detailFixture(actor, state);
    const menu = menuFor(appIdOf(base.before), 'repost');
    const menuV = menuView(base.before, menu);
    const after = base.withState({ retweet: { label: 'Retweet', value: '总数为 13。', hint: '显示转帖选项', selected: true } });
    const r = replay([base.before, base.before, menuV, menuV, after], actor);
    const result = await repost(r.s, base.detail, 'menu');
    assert.equal((result.evidence as { change?: string }).change, 'unreposted→reposted');
    assert.deepEqual(r.actions, ['tap id=StatusRetweetButton', 'intent ', 'tap label=转帖']);
    assert.equal(intents(r.actions), 1);
    assert.equal(taps(r.actions, 'label=转帖'), 1);
    assert.equal(r.reads(), 5);
    assert.equal(r.left(), 0);
    assert.equal(r.s.submitted, true);
    assert.ok(r.s.trace.includes('menu:repost'));

    const reposted: DetailState = { follow: 'follow',
        retweet: { label: 'Retweet', value: '总数为 13。', hint: '显示转帖选项', selected: true } };
    const unBase = detailFixture(actor, reposted);
    const unMenu = menuFor(appIdOf(unBase.before), 'unrepost');
    const unMenuV = menuView(unBase.before, unMenu);
    const unAfter = unBase.withState({ retweet: { label: 'Retweet', value: '总数为 12。', hint: '显示转帖选项', selected: false } });
    const u = replay([unBase.before, unBase.before, unMenuV, unMenuV, unAfter], actor);
    const undone = await unrepost(u.s, unBase.detail, 'menu');
    assert.equal((undone.evidence as { change?: string }).change, 'reposted→unreposted');
    assert.deepEqual(u.actions, ['tap id=StatusRetweetButton', 'intent ', 'tap label=撤销转帖']);
    assert.equal(intents(u.actions), 1);
    assert.equal(u.reads(), 5);
    assert.equal(u.left(), 0);
    assert.equal(u.s.submitted, true);
    assert.ok(u.s.trace.includes('menu:unrepost'));

    const done = detailFixture(actor, { follow: 'follow',
        retweet: { label: 'Retweet', value: '总数为 13。', hint: '显示转帖选项', selected: true } });
    const noopRepost = replay([done.before], actor);
    assert.ok((await repost(noopRepost.s, done.detail, 'menu')).noop);
    assert.deepEqual(noopRepost.actions, []);
    assert.equal(noopRepost.reads(), 1);

    const undoneBase = detailFixture(actor, state);
    const noopUnrepost = replay([undoneBase.before], actor);
    assert.ok((await unrepost(noopUnrepost.s, undoneBase.detail, 'menu')).noop);
    assert.deepEqual(noopUnrepost.actions, []);
    assert.equal(noopUnrepost.reads(), 1);
});

test('unfollow 菜单: 详情页与主页各一次意图与一次提交，noop 不触碰', async () => {
    const actor = `m${hex(4)}`;
    const detail = detailFixture(actor, { follow: 'following', followHint: '显示取消关注确认框' });
    const menu = menuFor(appIdOf(detail.before), 'unfollow', { handle: detail.handle });
    const menuV = menuView(detail.before, menu);
    const after = detail.withState({ follow: 'follow' });
    const r = replay([detail.before, detail.before, menuV, menuV, after], actor);
    const result = await unfollow(r.s, detail.detail, 'menu');
    assert.equal((result.evidence as { change?: string }).change, 'following→follow');
    assert.deepEqual(r.actions, ['tap id=FollowButton', 'intent ', 'tap label=取消关注']);
    assert.equal(intents(r.actions), 1);
    assert.equal(taps(r.actions, 'label=取消关注'), 1);
    assert.equal(r.reads(), 5);
    assert.equal(r.left(), 0);
    assert.equal(r.s.submitted, true);
    assert.ok(r.s.trace.includes('menu:unfollow'));

    const source = detailFixture(actor).detail;
    const target = `t${hex(4)}`;
    const profile = profileFixture(actor, target, { follow: 'following', followHint: '显示取消关注确认框' });
    const visit = visitOf(profile, source);
    const pMenu = menuFor(appIdOf(profile.before), 'unfollow', { handle: target });
    const pMenuV = menuView(profile.before, pMenu);
    const pAfter = profile.withState({ follow: 'follow' });
    const p = replay([profile.before, profile.before, pMenuV, pMenuV, pAfter], actor);
    const profResult = await profileFollow(p.s, visit, true, 'menu');
    assert.equal((profResult.evidence as { change?: string }).change, 'following→follow');
    assert.deepEqual(p.actions, ['tap id=FollowButton', 'intent ', 'tap label=取消关注']);
    assert.equal(intents(p.actions), 1);
    assert.equal(taps(p.actions, 'label=取消关注'), 1);
    assert.equal(p.reads(), 5);
    assert.equal(p.left(), 0);
    assert.equal(p.s.submitted, true);
    assert.ok(p.s.trace.includes('menu:unfollow'));

    const noopDetail = detailFixture(actor, { follow: 'follow', followHint: '显示取消关注确认框' });
    const nd = replay([noopDetail.before], actor);
    assert.ok((await unfollow(nd.s, noopDetail.detail, 'menu')).noop);
    assert.deepEqual(nd.actions, []);
    assert.equal(nd.reads(), 1);

    const noopProfile = profileFixture(actor, target, { follow: 'follow', followHint: '显示取消关注确认框' });
    const np = replay([noopProfile.before], actor);
    assert.ok((await profileFollow(np.s, visitOf(noopProfile, source), true, 'menu')).noop);
    assert.deepEqual(np.actions, []);
    assert.equal(np.reads(), 1);
});

test('quote 菜单入口: openActionMenu 选中引用并复核，不提交', async () => {
    const actor = `m${hex(4)}`;
    const base = detailFixture(actor, { follow: 'follow',
        retweet: { label: 'Retweet', value: '总数为 12。', hint: '显示转帖选项' } });
    const menu = menuFor(appIdOf(base.before), 'quote');
    const menuV = menuView(base.before, menu);
    const r = replay([base.before, menuV, menuV], actor);
    const trigger = repostControl(base.before.nodes);
    assert.ok(trigger);
    const choice = await openActionMenu(r.s, base.before, trigger, { action: 'quote' }, v => repostControl(v.nodes));
    assert.equal(choice.selector, 'label=引用');
    await choice.recheck();
    assert.ok(r.s.trace.includes('menu:quote'));
    assert.deepEqual(r.actions, ['tap id=StatusRetweetButton']);
    assert.equal(intents(r.actions), 0);
    assert.equal(r.reads(), 3);
    assert.equal(r.left(), 0);
    assert.equal(r.s.submitted, false);

    // 菜单路由到引用按钮，但完整编辑器不在本文件测试；只证明选择了菜单引用入口且未提交。
    const composer = page(
        el('', 0, { id: `capp-${hex(4)}`, role: 'application', label: '', identifier: '', value: '',
            frame: { x: 0, y: 0, w: screen.width, h: screen.height } }),
        el(`@${actor}`, 80, { id: `cavatar-${hex(4)}`, identifier: `TUIAvatarImageView.${hex(2)}`, label: `@${actor}`,
            frame: { x: 16, y: 80, w: 40, h: 40 } }),
        el('有什么新鲜事?', 160, { id: `cfield-${hex(4)}`, role: 'text_field', label: '有什么新鲜事?', value: '',
            focused: true, frame: { x: 16, y: 160, w: 360, h: 40 } }),
        el('发布', 760, { id: `csend-${hex(4)}`, identifier: 'ComposeSendTweetButton', label: '发布', enabled: false,
            frame: { x: 320, y: 760, w: 60, h: 32 } }),
    );
    const preview = replay([base.before, menuV, menuV, composer], actor, false);
    assert.equal(await openQuoteMenuEditor(preview.s, base.before, trigger, v => repostControl(v.nodes)), composer);
    assert.deepEqual(preview.actions, ['tap id=StatusRetweetButton', 'tap label=引用']);
    assert.equal(preview.s.submitted, false);
    const noAuth = replay([base.before], actor, false);
    await assert.rejects(quote(noAuth.s, base.detail, `quote ${token()}`, undefined, 'menu'), /授权|任务/);
    assert.deepEqual(noAuth.actions, []);

    const q = replay([base.before, base.before, menuV, menuV, composer], actor);
    await assert.rejects(quote(q.s, base.detail, `quote ${token()}`, undefined, 'menu'), /指定帖子|发帖器/);
    assert.deepEqual(q.actions, ['tap id=StatusRetweetButton', 'tap label=引用']);
    assert.equal(intents(q.actions), 0);
    assert.equal(q.s.submitted, false);
    assert.equal(q.reads(), 5);
    assert.equal(q.left(), 0);
});

test('quote menu: accepts X 12.46 two-button sheet without an AX cancel child', async () => {
    const actor = `m${hex(4)}`;
    const base = detailFixture(actor, { follow: 'follow',
        retweet: { label: '转帖', value: '总数为 12。', hint: '将此帖子转帖' } });
    const app = appIdOf(base.before);
    const appNode = base.before.nodes.find(n => n.id === app)!;
    const simple = page(appNode!,
        el('转帖', 708, { parent: app, frame: { x: 8, y: 708, w: 377, h: 56 } }),
        el('引用', 764, { parent: app, frame: { x: 8, y: 764, w: 377, h: 48 } }));
    const r = replay([base.before, simple, simple], actor);
    const trigger = repostControl(base.before.nodes);
    assert.ok(trigger);
    const choice = await openActionMenu(r.s, base.before, trigger, { action: 'quote' }, v => repostControl(v.nodes));
    assert.equal(choice.selector, 'label=引用');
    await choice.recheck();
    assert.deepEqual(r.actions, ['tap id=StatusRetweetButton']);
    assert.equal(r.reads(), 3);

    const wrongApp = replaceNode(simple, app, { label: 'Other' });
    const wrongShape = replaceNode(simple, simple.nodes[2]!.id, { frame: { x: 8, y: 260, w: 377, h: 48 } });
    for (const view of [wrongApp, wrongShape, addNodes(simple, el('取消', 400, { parent: app }))]) {
        const rejected = replay([base.before, view], actor);
        await assert.rejects(openActionMenu(rejected.s, base.before, trigger, { action: 'quote' }, v => repostControl(v.nodes)), /菜单未保留/);
        assert.deepEqual(rejected.actions, ['tap id=StatusRetweetButton']);
        assert.equal(rejected.s.submitted, false);
    }
    const direct = replay([base.before], actor);
    await assert.rejects(repost(direct.s, base.detail), /不能当直接操作提交/);
    assert.deepEqual(direct.actions, []);
});


test('直达与菜单互拒: 真实直达 hint 不能开菜单，菜单入口不能直接提交', async () => {
    const actor = `m${hex(4)}`;
    const directHint: DetailState = { follow: 'follow',
        // No hint is the direct-control fixture. X 12.46 can expose the
        // same visible button with a forwarding hint that actually opens a menu.
        retweet: { label: '转帖', value: '总数为 12。', hint: undefined } };

    const menuRejectsDirect = detailFixture(actor, directHint);
    const m1 = replay([menuRejectsDirect.before], actor);
    await assert.rejects(repost(m1.s, menuRejectsDirect.detail, 'menu'), /当前控件不能证明只打开菜单，未按/);
    assert.deepEqual(m1.actions, []);
    assert.equal(m1.reads(), 1);
    assert.equal(m1.s.submitted, false);

    const spoof = detailFixture(actor, { follow: 'follow',
        retweet: { label: '将此帖子转帖', value: '总数为 12。', hint: '显示转帖选项' } });
    const m2 = replay([spoof.before], actor);
    await assert.rejects(repost(m2.s, spoof.detail, 'menu'), /当前控件不能证明只打开菜单，未按/);
    assert.deepEqual(m2.actions, []);
    assert.equal(m2.reads(), 1);

    const inverseDirect = detailFixture(actor, { follow: 'follow',
        retweet: { label: '撤销转帖', value: '总数为 13。', hint: '撤销转帖' } });
    const m3 = replay([inverseDirect.before], actor);
    await assert.rejects(unrepost(m3.s, inverseDirect.detail, 'menu'), /当前控件不能证明只打开菜单，未按/);
    assert.deepEqual(m3.actions, []);
    assert.equal(m3.reads(), 1);

    const directFollow = detailFixture(actor, { follow: 'following', followHint: '关注' });
    const m4 = replay([directFollow.before], actor);
    await assert.rejects(unfollow(m4.s, directFollow.detail, 'menu'), /当前控件不能证明只打开菜单，未按/);
    assert.deepEqual(m4.actions, []);
    assert.equal(m4.reads(), 1);

    const target = `t${hex(4)}`;
    const source = detailFixture(actor).detail;
    const directProfile = profileFixture(actor, target, { follow: 'following', followHint: '关注' });
    const m5 = replay([directProfile.before], actor);
    await assert.rejects(profileFollow(m5.s, visitOf(directProfile, source), true, 'menu'),
        /当前控件不能证明只打开菜单，未按/);
    assert.deepEqual(m5.actions, []);
    assert.equal(m5.reads(), 1);

    const menuHint: DetailState = { follow: 'follow',
        retweet: { label: 'Retweet', value: '总数为 12。', hint: '显示转帖选项' } };
    const menuRepost = detailFixture(actor, menuHint);
    const d1 = replay([menuRepost.before], actor);
    await assert.rejects(repost(d1.s, menuRepost.detail), /当前是菜单入口，不能当直接操作提交/);
    assert.deepEqual(d1.actions, []);
    assert.equal(d1.reads(), 1);
    assert.equal(d1.s.submitted, false);

    const menuInverse = detailFixture(actor, { follow: 'follow',
        retweet: { label: 'Retweet', value: '总数为 13。', hint: '显示转帖选项', selected: true } });
    const d2 = replay([menuInverse.before], actor);
    await assert.rejects(unrepost(d2.s, menuInverse.detail), /当前是菜单入口，不能当直接操作提交/);
    assert.deepEqual(d2.actions, []);
    assert.equal(d2.reads(), 1);

    const menuUnfollow = detailFixture(actor, { follow: 'following', followHint: '显示取消关注确认框' });
    const d3 = replay([menuUnfollow.before], actor);
    await assert.rejects(unfollow(d3.s, menuUnfollow.detail), /当前是菜单入口，不能当直接操作提交/);
    assert.deepEqual(d3.actions, []);
    assert.equal(d3.reads(), 1);

    const menuProfile = profileFixture(actor, target, { follow: 'following', followHint: '显示取消关注确认框' });
    const d4 = replay([menuProfile.before], actor);
    await assert.rejects(profileFollow(d4.s, visitOf(menuProfile, source), true), /当前是菜单入口，不能当直接操作提交/);
    assert.deepEqual(d4.actions, []);
    assert.equal(d4.reads(), 1);

    const forwardMenu = replay([], actor);
    await assert.rejects(profileFollow(forwardMenu.s, visitOf(menuProfile, source), false, 'menu'),
        /主页关注不支持菜单入口/);
    assert.deepEqual(forwardMenu.actions, []);
    assert.equal(forwardMenu.reads(), 0);

    // 真实直达 hint 仍可直达提交，证明隔离不是禁止直达。
    const directBase = detailFixture(actor, directHint);
    const directAfter = directBase.withState({ retweet: { label: '转帖', value: '总数为 13。', hint: undefined, selected: true } });
    const ok = replay([directBase.before, directBase.before, directAfter], actor);
    const result = await repost(ok.s, directBase.detail);
    assert.equal((result.evidence as { change?: string }).change, 'unreposted→reposted');
    assert.deepEqual(ok.actions, ['intent ', 'tap id=StatusRetweetButton']);
    assert.equal(intents(ok.actions), 1);
    assert.equal(ok.reads(), 3);
    assert.equal(ok.left(), 0);
});

test('重名按钮与重复入口: 菜单/背景按钮不唯一均拒绝且不误发', async () => {
    const actor = `m${hex(4)}`;
    const base = detailFixture(actor, { follow: 'follow',
        retweet: { label: 'Retweet', value: '总数为 12。', hint: '显示转帖选项' } });
    const app = appIdOf(base.before);
    const menu = menuFor(app, 'repost');

    const dupChoice = { ...menu.choice, id: `menu-dup-${hex(4)}`, frame: { ...menu.choice.frame, y: 370 } };
    const dupChoiceMenu: MenuNodes = { ...menu, children: [menu.choice, dupChoice, menu.cancel],
        all: [menu.container, menu.choice, dupChoice, menu.cancel] };
    const r1 = replay([base.before, base.before, menuView(base.before, dupChoiceMenu)], actor);
    await assert.rejects(repost(r1.s, base.detail, 'menu'), /转帖菜单不完整或正反向冲突/);
    assert.equal(taps(r1.actions), 1);
    assert.equal(intents(r1.actions), 0);
    assert.equal(r1.s.submitted, false);
    assert.equal(r1.reads(), 3);

    const dupCancel = { ...menu.cancel, id: `menu-dup-c-${hex(4)}`, frame: { ...menu.cancel.frame, y: 480 } };
    const dupCancelMenu: MenuNodes = { ...menu, children: [menu.choice, dupCancel, menu.cancel],
        all: [menu.container, menu.choice, dupCancel, menu.cancel] };
    const r2 = replay([base.before, base.before, menuView(base.before, dupCancelMenu)], actor);
    await assert.rejects(repost(r2.s, base.detail, 'menu'), /菜单没有可确认的取消入口/);
    assert.equal(taps(r2.actions), 1);
    assert.equal(intents(r2.actions), 0);
    assert.equal(r2.s.submitted, false);

    const dupQuote = { ...menu.quote!, id: `menu-dup-q-${hex(4)}`, frame: { ...menu.quote!.frame, y: 470 } };
    const dupQuoteMenu: MenuNodes = { ...menu, children: [dupQuote, menu.quote!, menu.cancel],
        all: [menu.container, dupQuote, menu.quote!, menu.cancel] };
    const r3 = replay([base.before, base.before, menuView(base.before, dupQuoteMenu)], actor);
    await assert.rejects(repost(r3.s, base.detail, 'menu'), /转帖菜单不完整或正反向冲突/);
    assert.equal(taps(r3.actions), 1);
    assert.equal(intents(r3.actions), 0);
    assert.equal(r3.s.submitted, false);

    // 背景转帖按钮与菜单选择同名：selector 不唯一，拒绝选择。
    const sameLabel = detailFixture(actor, { follow: 'follow',
        retweet: { label: '转帖', value: '总数为 12。', hint: '显示转帖选项' } });
    const sameMenu = menuFor(appIdOf(sameLabel.before), 'repost');
    const r4 = replay([sameLabel.before, sameLabel.before, menuView(sameLabel.before, sameMenu)], actor);
    await assert.rejects(repost(r4.s, sameLabel.detail, 'menu'), /转帖菜单不完整或正反向冲突/);
    assert.equal(taps(r4.actions), 1);
    assert.equal(intents(r4.actions), 0);
    assert.equal(r4.s.submitted, false);

    // 重复 StatusRetweetButton 标识使控件不唯一。
    const rt = base.before.nodes.find(n => n.identifier === 'StatusRetweetButton')!;
    const dupIdView = addNodes(base.before, { ...rt, id: `rt-dup-${hex(4)}`, frame: { ...rt.frame, x: 200 } });
    const r5 = replay([dupIdView], actor);
    await assert.rejects(repost(r5.s, base.detail, 'menu'), /转帖状态不明确/);
    assert.deepEqual(r5.actions, []);
    assert.equal(r5.reads(), 1);
});

test('菜单来源变更: 背景/屏幕/进程/应用节点变化均不误发', async () => {
    const actor = `m${hex(4)}`;
    const base = detailFixture(actor, { follow: 'follow',
        retweet: { label: 'Retweet', value: '总数为 12。', hint: '显示转帖选项' } });
    const app = appIdOf(base.before);
    const menu = menuFor(app, 'repost');
    const clean = menuView(base.before, menu);
    const run = async (candidate: View, pattern: RegExp) => {
        const r = replay([base.before, base.before, candidate], actor);
        await assert.rejects(repost(r.s, base.detail, 'menu'), pattern);
        assert.deepEqual(r.actions, ['tap id=StatusRetweetButton']);
        assert.equal(intents(r.actions), 0);
        assert.equal(r.s.submitted, false);
        assert.equal(r.reads(), 3);
        assert.equal(r.left(), 0);
    };
    await run(replaceNode(clean, base.ids.body, { value: `changed ${token()}` }), /菜单未保留唯一、完整的来源页面/);
    await run(removeNode(clean, base.ids.body), /菜单未保留唯一、完整的来源页面/);
    await run(addNodes(clean, el('额外', 500, { id: `extra-${hex(4)}` })), /菜单未保留唯一、完整的来源页面/);
    await run({ ...clean, screen: { width: screen.width, height: screen.height + 1 } }, /菜单未保留唯一、完整的来源页面/);
    await run(replaceNode(clean, app, { frame: { x: 0, y: 0, w: screen.width, h: screen.height - 1 } }),
        /菜单未保留唯一、完整的来源页面/);
    await run(replaceNode(clean, menu.choice.id, { pid: pid + 1 }), /菜单未保留唯一、完整的来源页面/);

    // 菜单打开前的 fresh 视图进程变化：在按入口前拒绝。
    const fresh = replaceNode(base.before, base.ids.retweet, { pid: pid + 1 });
    const r = replay([base.before, fresh, clean], actor);
    await assert.rejects(repost(r.s, base.detail, 'menu'), /菜单入口或来源已变化/);
    assert.deepEqual(r.actions, []);
    assert.equal(r.s.submitted, false);
    assert.equal(r.reads(), 2);
    assert.equal(r.left(), 1);
});

test('错误账号与本人: 详情/主页/菜单账号不一致均不误发', async () => {
    const actor = `m${hex(4)}`;
    const other = `o${hex(4)}`;

    const detail = detailFixture(actor, { follow: 'following', followHint: '显示取消关注确认框' });
    const wrongMenu = menuFor(appIdOf(detail.before), 'unfollow', { handle: detail.handle,
        labels: { question: `取消关注 @${other}？` } });
    const r1 = replay([detail.before, detail.before, menuView(detail.before, wrongMenu)], actor);
    await assert.rejects(unfollow(r1.s, detail.detail, 'menu'), /取消关注确认框未指明同一账号/);
    assert.equal(taps(r1.actions), 1);
    assert.equal(intents(r1.actions), 0);
    assert.equal(r1.s.submitted, false);
    assert.equal(r1.reads(), 3);

    const target = `t${hex(4)}`;
    const source = detailFixture(actor).detail;
    const visitProfile = profileFixture(actor, target, { follow: 'following', followHint: '显示取消关注确认框' });
    const visit = visitOf(visitProfile, source);
    const switched = profileFixture(actor, target, { handle: other, follow: 'following', followHint: '显示取消关注确认框' });
    const r2 = replay([switched.before], actor);
    await assert.rejects(profileFollow(r2.s, visit, true, 'menu'), /主页账号与要点的人不一致/);
    assert.deepEqual(r2.actions, []);
    assert.equal(r2.s.submitted, false);
    assert.equal(r2.reads(), 1);

    const selfProfile = profileFixture(actor, actor, { follow: 'following', followHint: '显示取消关注确认框' });
    const r3 = replay([], actor);
    await assert.rejects(profileFollow(r3.s, visitOf(selfProfile, source), true, 'menu'), /不能对本人执行关注操作/);
    assert.deepEqual(r3.actions, []);
    assert.equal(r3.reads(), 0);

    const repostBase = detailFixture(actor, { follow: 'follow',
        retweet: { label: 'Retweet', value: '总数为 12。', hint: '显示转帖选项' } });
    const changedAuthor = repostBase.view({ ...repostBase.state, handle: other });
    const r4 = replay([changedAuthor], actor);
    await assert.rejects(repost(r4.s, repostBase.detail, 'menu'), /前后不是同一条帖子/);
    assert.deepEqual(r4.actions, []);
    assert.equal(r4.reads(), 1);

    const selfDetail = detailFixture(actor, { handle: actor, follow: 'follow',
        retweet: { label: 'Retweet', value: '总数为 12。', hint: '显示转帖选项' } });
    const r5 = replay([], actor);
    await assert.rejects(repost(r5.s, selfDetail.detail, 'menu'), /这是自己的帖子/);
    assert.deepEqual(r5.actions, []);
    assert.equal(r5.reads(), 0);

    const profileMenu = menuFor(appIdOf(visitProfile.before), 'unfollow', { handle: target,
        labels: { question: `取消关注 @${other}？` } });
    const r6 = replay([visitProfile.before, visitProfile.before, menuView(visitProfile.before, profileMenu)], actor);
    await assert.rejects(profileFollow(r6.s, visit, true, 'menu'), /取消关注确认框未指明同一账号/);
    assert.equal(taps(r6.actions), 1);
    assert.equal(intents(r6.actions), 0);
    assert.equal(r6.s.submitted, false);
    assert.equal(r6.reads(), 3);
});

test('正反冲突与方向不匹配: 状态冲突、菜单双按钮、反向菜单均拒绝', async () => {
    const actor = `m${hex(4)}`;
    for (const state of [
        { follow: 'follow', retweet: { label: '撤销转帖', value: '总数为 12。', hint: '转帖此帖子', selected: false } },
        { follow: 'follow', retweet: { label: 'Retweet', value: '总数为 12。', hint: '转帖此帖子', selected: true } },
    ] as DetailState[]) {
        const conflict = detailFixture(actor, state);
        for (const op of [repost, unrepost]) {
            for (const via of [undefined, 'menu'] as const) {
                const r = replay([conflict.before], actor);
                await assert.rejects(op(r.s, conflict.detail, via), /转帖状态不明确/);
                assert.deepEqual(r.actions, []);
                assert.equal(r.reads(), 1);
            }
        }
    }

    const base = detailFixture(actor, { follow: 'follow',
        retweet: { label: 'Retweet', value: '总数为 12。', hint: '显示转帖选项' } });
    const app = appIdOf(base.before);
    const menu = menuFor(app, 'repost');
    const inverse = el('撤销转帖', 380, { id: `menu-undo-${hex(4)}`, role: 'button', label: '撤销转帖', value: '',
        identifier: '', parent: menu.container.id, frame: { x: 56, y: 380, w: 260, h: 36 } });
    const conflictMenu: MenuNodes = { ...menu, children: [menu.choice, inverse, menu.cancel],
        all: [menu.container, menu.choice, inverse, menu.cancel] };
    const r1 = replay([base.before, base.before, menuView(base.before, conflictMenu)], actor);
    await assert.rejects(repost(r1.s, base.detail, 'menu'), /转帖菜单不完整或正反向冲突/);
    assert.equal(taps(r1.actions), 1);
    assert.equal(intents(r1.actions), 0);
    assert.equal(r1.s.submitted, false);
    assert.equal(r1.reads(), 3);

    const fiveMenu: MenuNodes = { ...menu, children: [menu.choice, inverse, menu.quote!, menu.cancel],
        all: [menu.container, menu.choice, inverse, menu.quote!, menu.cancel] };
    const r2 = replay([base.before, base.before, menuView(base.before, fiveMenu)], actor);
    await assert.rejects(repost(r2.s, base.detail, 'menu'), /菜单未保留唯一、完整的来源页面/);
    assert.equal(taps(r2.actions), 1);
    assert.equal(intents(r2.actions), 0);
    assert.equal(r2.s.submitted, false);

    const wrongDirection = menuFor(app, 'unrepost');
    const r3 = replay([base.before, base.before, menuView(base.before, wrongDirection)], actor);
    await assert.rejects(repost(r3.s, base.detail, 'menu'), /菜单缺少指定操作/);
    assert.equal(taps(r3.actions), 1);
    assert.equal(intents(r3.actions), 0);
    assert.equal(r3.s.submitted, false);

    const reposted = detailFixture(actor, { follow: 'follow',
        retweet: { label: 'Retweet', value: '总数为 13。', hint: '显示转帖选项', selected: true } });
    const wrongInverse = menuFor(appIdOf(reposted.before), 'repost');
    const r4 = replay([reposted.before, reposted.before, menuView(reposted.before, wrongInverse)], actor);
    await assert.rejects(unrepost(r4.s, reposted.detail, 'menu'), /菜单缺少指定操作/);
    assert.equal(taps(r4.actions), 1);
    assert.equal(intents(r4.actions), 0);
    assert.equal(r4.s.submitted, false);
});

test('未知弹层与系统提示: 来源或菜单视图被遮挡即拒绝', async () => {
    const actor = `m${hex(4)}`;
    const base = detailFixture(actor, { follow: 'follow',
        retweet: { label: 'Retweet', value: '总数为 12。', hint: '显示转帖选项' } });

    const r1 = replay([addNodes(base.before, el('', 400, { id: `sheet-${hex(4)}`, role: 'sheet', label: '未知弹层' }))], actor);
    await assert.rejects(repost(r1.s, base.detail, 'menu'), /有一层挡住了页面：系统弹窗、登录或验证/);
    assert.deepEqual(r1.actions, []);
    assert.equal(r1.reads(), 1);

    const r2 = replay([addNodes(base.before, el('知道了', 400, { id: `know-${hex(4)}`, label: '知道了' }))], actor);
    await assert.rejects(repost(r2.s, base.detail, 'menu'), /有一层挡住了页面：知道了/);
    assert.deepEqual(r2.actions, []);
    assert.equal(r2.reads(), 1);

    const r3 = replay([addNodes(base.before,
        el('关闭', 60, { id: `close-${hex(4)}`, identifier: 'CloseButton', label: '关闭' }))], actor);
    await assert.rejects(repost(r3.s, base.detail, 'menu'), /媒体页或未知浮层/);
    assert.deepEqual(r3.actions, []);
    assert.equal(r3.reads(), 1);

    const r4 = replay([addNodes(base.before, el('取消', 400, { id: `cancel-${hex(4)}`, label: '取消' }))], actor);
    await assert.rejects(repost(r4.s, base.detail, 'menu'), /转帖菜单来源不明确|当前控件不能证明只打开菜单，未按/);
    assert.deepEqual(r4.actions, []);
    assert.equal(r4.reads(), 1);

    const menu = menuFor(appIdOf(base.before), 'repost');
    const overlayMenu = menuView(base.before, menu, { extra: [
        el('', 520, { id: `over-${hex(4)}`, role: 'dialog', label: '未知' }),
    ] });
    const r5 = replay([base.before, base.before, overlayMenu], actor);
    await assert.rejects(repost(r5.s, base.detail, 'menu'), /有一层挡住了页面：系统弹窗、登录或验证/);
    assert.equal(taps(r5.actions), 1);
    assert.equal(intents(r5.actions), 0);
    assert.equal(r5.s.submitted, false);
    assert.equal(r5.reads(), 3);

    const focusedMenu = replaceNode(menuView(base.before, menu), menu.choice.id, { focused: true });
    const r6 = replay([base.before, base.before, focusedMenu], actor);
    await assert.rejects(repost(r6.s, base.detail, 'menu'), /菜单未保留唯一、完整的来源页面/);
    assert.equal(taps(r6.actions), 1);
    assert.equal(intents(r6.actions), 0);
    assert.equal(r6.s.submitted, false);
    assert.equal(r6.reads(), 3);
});

test('PageSession.view(menu): 未知 dialog/系统提示/草稿/媒体/进程均阻断', async () => {
    const image = await screenshot();
    const baseNodes = () => {
        const s = hex(4);
        return [
            el('', 0, { id: `r-app-${s}`, role: 'application', label: '', identifier: '', value: '',
                frame: { x: 0, y: 0, w: screen.width, h: screen.height } }),
            el('返回', 67, { id: `r-back-${s}`, identifier: 'NavigationBackButton', frame: { x: 16, y: 67, w: 44, h: 28 } }),
            el('', 170, { id: `r-body-${s}`, role: 'text', value: `body ${token()}`, frame: { x: 16, y: 170, w: 360, h: 20 } }),
        ];
    };
    const base = baseNodes();
    const valid = realSession([fullReply(base)], image);
    const view = await valid.s.view('menu', () => true);
    assert.equal(view.nodes.length, base.length);
    assert.deepEqual(valid.input, []);

    const cases: [string, IphReply, RegExp][] = [
        ['unknown dialog', fullReply([...base, el('', 400, { role: 'dialog', label: '未知弹窗' })]),
            /有一层挡住了页面：系统弹窗、登录或验证/],
        ['unknown sheet', fullReply([...base, el('', 400, { role: 'sheet', label: '未知弹层' })]),
            /有一层挡住了页面：系统弹窗、登录或验证/],
        ['unknown alert', fullReply([...base, el('', 400, { role: 'alert', label: '提示' })]),
            /有一层挡住了页面：系统弹窗、登录或验证/],
        ['system got it', fullReply([...base, el('知道了', 400, { label: '知道了' })]),
            /有一层挡住了页面：知道了/],
        ['system login', fullReply([...base, el('登录', 400, { label: '登录' })]),
            /有一层挡住了页面：登录/],
        ['springboard', fullReply(base, { apps: [{ bundle_id: 'com.apple.springboard', pid: 12 }] }),
            /当前是系统界面，未操作/],
        ['apple auth', fullReply([...base, el('Apple 账户验证', 400, { role: 'text', label: 'Apple 账户验证' })],
            { apps: [{ bundle_id: 'com.apple.springboard', pid: 12 }] }),
            /系统 Apple 账户验证挡住了 X，未操作弹窗/],
        ['focused draft', fullReply([...base, el('', 400, { role: 'text_field', label: '', focused: true })]),
            /已有草稿或编辑器，未操作/],
        ['draft value', fullReply([...base, el('', 400, { role: 'text_field', label: '', value: `draft ${token()}` })]),
            /已有草稿或编辑器，未操作/],
        ['keyboard', fullReply([...base, el('', 600, { role: 'keyboard', label: '',
            frame: { x: 0, y: 600, w: screen.width, h: 252 } })]), /已有草稿或编辑器，未操作/],
        ['reply send', fullReply([...base, el('回复', 760, { identifier: 'PersistentReplySubmitButton', label: '回复' })]),
            /已有草稿或编辑器，未操作/],
        ['media close', fullReply([...base, el('关闭', 60, { identifier: 'CloseButton', label: '关闭' })]),
            /媒体页或未知浮层/],
        ['external occlusion', fullReply([...base, el('', 300, { role: 'key', label: '', pid: 12 })]),
            /发现外部遮挡/],
        ['locked', fullReply(base, { locked: true }), /屏幕锁着/],
    ];
    for (const [name, reply, expected] of cases) {
        const { s } = realSession([reply], image);
        await assert.rejects(s.view('menu', () => true), expected, name);
    }

    const noCheck = realSession([fullReply(base)], image);
    await assert.rejects(noCheck.s.view('menu'), /菜单不符合预期结构/);
    const falseCheck = realSession([fullReply(base)], image);
    await assert.rejects(falseCheck.s.view('menu', () => false), /菜单不符合预期结构/);
    const tapNoCheck = realSession([fullReply(base)], image);
    await assert.rejects(tapNoCheck.s.tap('id=NavigationBackButton', 'menu'), /缺少菜单结构校验/);
    assert.deepEqual(tapNoCheck.input, []);

    const pidChanged = realSession([fullReply(base), fullReply(base, { apps: [{ bundle_id: 'com.atebits.Tweetie2', pid: pid + 1 }] })], image);
    await pidChanged.s.view('menu', () => true);
    await assert.rejects(pidChanged.s.view('menu', () => true), /X 进程已更换/);

    const black = await sharp({ create: { width: screen.width, height: screen.height, channels: 3, background: 'black' } })
        .png().toBuffer();
    const blackShot = realSession([fullReply(base)], black);
    await assert.rejects(blackShot.s.view('menu', () => true), /黑屏或空屏，不能信任旧栈|黑屏或空屏，不能信任旧树/);
});

test('意图后变化: 菜单/背景/进程/账号/直达控件变化均不发送', async () => {
    const actor = `m${hex(4)}`;
    const base = detailFixture(actor, { follow: 'follow',
        retweet: { label: 'Retweet', value: '总数为 12。', hint: '显示转帖选项' } });
    const menu = menuFor(appIdOf(base.before), 'repost');
    const goodMenu = menuView(base.before, menu);
    const runMenu = async (changed: View, pattern: RegExp) => {
        const r = replay([base.before, base.before, goodMenu, changed], actor);
        await assert.rejects(repost(r.s, base.detail, 'menu'), pattern);
        assert.deepEqual(r.actions, ['tap id=StatusRetweetButton', 'intent ']);
        assert.equal(intents(r.actions), 1);
        assert.equal(taps(r.actions, 'label=转帖'), 0);
        assert.equal(r.s.submitted, false);
        assert.equal(r.reads(), 4);
        assert.equal(r.left(), 0);
    };
    await runMenu(replaceNode(goodMenu, menu.choice.id, { frame: { ...menu.choice.frame, y: menu.choice.frame.y + 1 } }),
        /菜单或确认对象已变化/);
    await runMenu(replaceNode(goodMenu, menu.choice.id, { enabled: false }), /转帖菜单不完整或正反向冲突/);
    await runMenu(replaceNode(goodMenu, menu.choice.id, { label: 'Repost' }), /菜单或确认对象已变化/);
    await runMenu(replaceNode(goodMenu, base.ids.body, { value: `changed ${token()}` }),
        /菜单未保留唯一、完整的来源页面/);
    await runMenu(addNodes(goodMenu, el('额外', 500, { id: `late-${hex(4)}` })),
        /菜单未保留唯一、完整的来源页面/);
    await runMenu(replaceNode(goodMenu, menu.choice.id, { pid: pid + 1 }), /菜单未保留唯一、完整的来源页面/);

    const unf = detailFixture(actor, { follow: 'following', followHint: '显示取消关注确认框' });
    const unfMenu = menuFor(appIdOf(unf.before), 'unfollow', { handle: unf.handle });
    const unfMenuV = menuView(unf.before, unfMenu);
    const other = `o${hex(4)}`;
    const changedQuestion = replaceNode(unfMenuV, unfMenu.question!.id, { label: `取消关注 @${other}？` });
    const rq = replay([unf.before, unf.before, unfMenuV, changedQuestion], actor);
    await assert.rejects(unfollow(rq.s, unf.detail, 'menu'), /取消关注确认框未指明同一账号/);
    assert.deepEqual(rq.actions, ['tap id=FollowButton', 'intent ']);
    assert.equal(intents(rq.actions), 1);
    assert.equal(taps(rq.actions, 'label=取消关注'), 0);
    assert.equal(rq.s.submitted, false);
    assert.equal(rq.reads(), 4);

    const direct = detailFixture(actor, { follow: 'follow',
        retweet: { label: '转帖', value: '总数为 12。', hint: undefined } });
    const directToMenu = replaceNode(direct.before, direct.ids.retweet, { hint: '显示转帖选项' });
    const d1 = replay([direct.before, directToMenu], actor);
    await assert.rejects(repost(d1.s, direct.detail), /记录意图后控件或状态已变化/);
    assert.deepEqual(d1.actions, ['intent ']);
    assert.equal(d1.s.submitted, false);
    assert.equal(d1.reads(), 2);

    const directSelected = replaceNode(direct.before, direct.ids.retweet, { selected: true });
    const d2 = replay([direct.before, directSelected], actor);
    await assert.rejects(repost(d2.s, direct.detail), /记录意图后转帖控件或状态已变化/);
    assert.deepEqual(d2.actions, ['intent ']);
    assert.equal(d2.s.submitted, false);
    assert.equal(d2.reads(), 2);

    const unfDirect = detailFixture(actor, { follow: 'following', followHint: '关注' });
    const hintMenu = replaceNode(unfDirect.before, unfDirect.ids.follow, { hint: '显示取消关注确认框' });
    const d3 = replay([unfDirect.before, hintMenu], actor);
    await assert.rejects(unfollow(d3.s, unfDirect.detail), /记录意图后控件或状态已变化/);
    assert.deepEqual(d3.actions, ['intent ']);
    assert.equal(d3.s.submitted, false);
    assert.equal(d3.reads(), 2);
});
