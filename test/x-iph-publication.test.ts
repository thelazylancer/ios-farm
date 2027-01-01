import assert from 'node:assert/strict';
import test from 'node:test';
import { randomBytes, randomUUID } from 'node:crypto';
import { PageSession, type Phone, type View } from '../src/x/device/iph-screen.js';
import { quote, publish, previewPost, reviewedQuoteEditorFingerprint, submitReviewedQuote } from '../src/x/device/iph-publish.js';
import { anchor, type Detail, type Visit } from '../src/x/device/iph-navigation.js';
import { blockingNotice, otherPostFromTree, profileFromTree, promotedPostDismiss } from '../src/x/device/iph-snapshot.js';
import type { IphElement, IphReply } from '../src/x/device/iph-client.js';

const idAt = (time: number) => String((BigInt(time) - 1288834974657n) << 22n);
const now = Date.now();
const body = randomUUID();
const id = idAt(now - 100);
const actor = 'self';
function item(identifier: string, label: string, y: number, props: Partial<IphElement> = {}): IphElement {
    return { identifier, label, role: 'button', value: '', id: identifier || 'test-field', pid: 8,
        enabled: true, selected: false, onScreen: true, frame: { x: 10, y, w: 90, h: 20 }, ...props };
}
const page = (...nodes: IphElement[]): View => ({ nodes, image: Buffer.alloc(0), screen: { width: 400, height: 860 } });
const tab = item('Timelines_tab', '', 770, { selected: true, role: 'text' });
const home = page(tab, item('', 'For You', 125, { selected: true }), item('FabComposeButton', 'Compose post', 700),
    item('NavigationBarDashButton', 'Account menu', 60), item(idAt(now - 10000), `User. ${randomUUID()}.`, 190, { role: 'text' }));
const drawer = page(tab, item('TUIAvatarImageView.12', 'Account menu', 75, { value: actor }), item('', `@${actor}`, 125),
    item('ProfileHeaderFollowing', '', 180), item('ProfileHeaderFollowers', '', 240), item('', 'Profile', 290));
const profile = (...rows: IphElement[]) => page(item('NavigationBackButton', 'Back', 64), item('ProfileHeaderSubtitle', `@${actor}`, 120),
    item('', 'Edit profile', 180), item('', 'Posts', 220, { selected: true }), ...rows);
const own = item(id, `Name. @${actor}. ${body}.`, 280, { role: 'text' });
const editor = (value = '') => page(item('', 'Cancel', 70), item('ComposeSendTweetButton', 'Post', 95, { enabled: !!value }),
    item('TUIAvatarImageView.12', `@${actor}`, 140), item('', "What's happening?", 200, { role: 'text_field', focused: true, value }));
function replay(views: View[]) {
    const inputs: string[] = [];
    const input = async (token: string) => {
        inputs.push(token);
        return { ok: true, sent: true, outcome: 'done', elements: [], errorCode: '', errorMessage: '' };
    };
    const unexpected = async () => assert.fail('unexpected command');
    const phone: Phone = { read: unexpected, tap: input, type: input, custom: unexpected, likeRow: unexpected,
        screenshot: unexpected, scroll: unexpected, escape: unexpected };
    class Replay extends PageSession {
        override async view() { const v = views.shift(); assert.ok(v, 'unexpected read'); return v; }
        override async wait() {}
        override now() { return this.submitted ? now : now - 500; }
    }
    const s = new Replay(phone, { appVersion: '12.46', signal: new AbortController().signal, expectedHandle: actor,
        beforeSubmit: async readback => { assert.equal(readback, body); inputs.push('intent'); } });
    return { s, inputs };
}

test('own post detail keeps a stack anchor without the persistent reply placeholder', () => {
    const detail = page(
        item('NavigationBackButton', 'Back', 64),
        item('PostHeader', 'Post', 70, { role: 'header' }),
        item('TweetDetailsFooter', '14:25', 241, { role: 'text' }),
        item('StatusReplyButton', 'Reply', 270),
    );
    assert.equal(anchor(detail), 'NavigationBackButton:TweetDetailsFooter');
});


test('first-post Plus sheet: two exact same-process observations, only one Close; unknown overlays stay blocked', async () => {
    const sheet = page(item('', 'X', 0, { role: 'application' }), item('', '通过 Plus 解锁 已推广帖子', 600, { role: 'header' }),
        item('', '只有 Plus 订阅者才能访问 已推广帖子。升级以继续。', 660, { role: 'text' }),
        item('', '关闭', 555), item('', '马上升级', 720));
    assert.ok(blockingNotice(sheet.nodes));
    const p = replay([sheet, home]);
    assert.equal(await p.s.readOwnPost(sheet), home);
    await assert.rejects(p.s.readOwnPost(sheet), /再次出现/);
    assert.deepEqual(p.inputs, ['label=关闭']);
    for (const patch of [{ label: '同意并继续' }, { enabled: false }, { pid: 42 }, { focused: true }]) {
        const changed = page(...sheet.nodes.map(n => n.label === '关闭' ? { ...n, ...patch } : n));
        assert.equal(promotedPostDismiss(changed.nodes), undefined);
        const fail = replay([changed]);
        await assert.rejects(fail.s.readOwnPost(sheet), /提示已变化/);
        assert.deepEqual(fail.inputs, []);
    }
    assert.equal(promotedPostDismiss([...sheet.nodes, item('', '允许', 780)]), undefined);
});

test('preview cancels an empty composer, never a draft', async () => {
    const p = replay([home, editor(), editor(), home]);
    assert.equal((await previewPost(p.s)).evidence.cancelled, true);
    assert.deepEqual(p.inputs, ['id=FabComposeButton', 'label=Cancel']);
    const draft = replay([home, editor(randomUUID())]);
    await assert.rejects(previewPost(draft.s), /草稿/);
    assert.deepEqual(draft.inputs, ['id=FabComposeButton']);
});

test('publication reads the own account after a delayed editor close, and does not resend for a late row', async () => {
    const p = replay([home, editor(), editor(body), editor(body), editor(body), home, drawer, profile(), profile(own)]);
    assert.equal((await publish(p.s, body)).evidence.id, id);
    assert.deepEqual(p.inputs, ['id=FabComposeButton', body, 'intent', 'id=ComposeSendTweetButton', 'id=NavigationBarDashButton', 'label=Profile']);
});

test('draft change blocks submit; an absent or conflicting new record cannot trigger another input', async () => {
    const changed = replay([home, editor(), editor(body), editor(body + '!')]);
    await assert.rejects(publish(changed.s, body), /不一致/);
    assert.equal(changed.s.submitted, false);
    for (const rows of [[own, own], [{ ...own, label: `Name. @other. ${body}.` }], []]) {
        const p = replay([home, editor(), editor(body), editor(body), home, drawer, ...Array(4).fill(profile(...rows))]);
        await assert.rejects(publish(p.s, body), /新帖/);
        assert.equal(p.s.submitted, true);
        assert.equal(p.inputs.filter(action => action === 'id=ComposeSendTweetButton').length, 1);
    }
});

type PostSpec = { id: string; author: string; handle: string; text: string };

function axNode(id: string, label: string, y: number, props: Partial<IphElement> = {}): IphElement {
    return { id, role: 'button', label, identifier: '', value: '', enabled: true, selected: false, onScreen: true,
        frame: { x: 10, y, w: 90, h: 20 }, pid: 8, ...props };
}
function appNode(tag: string): IphElement {
    return axNode(`${tag}-app`, '', 0, { role: 'application', frame: { x: 0, y: 0, w: 400, h: 860 } });
}
function axHome(tag: string, cards: PostSpec[] = []): View {
    const nodes: IphElement[] = [
        appNode(tag),
        axNode(`${tag}-tab`, '', 770, { identifier: 'Timelines_tab', role: 'text', selected: true, frame: { x: 0, y: 770, w: 100, h: 30 } }),
        axNode(`${tag}-for-you`, 'For You', 125, { selected: true, frame: { x: 0, y: 125, w: 100, h: 24 } }),
        axNode(`${tag}-fab`, 'Compose post', 700, { identifier: 'FabComposeButton', frame: { x: 300, y: 700, w: 60, h: 60 } }),
        axNode(`${tag}-dash`, 'Account menu', 60, { identifier: 'NavigationBarDashButton', frame: { x: 330, y: 60, w: 44, h: 30 } }),
    ];
    cards.forEach((card, i) => nodes.push(axNode(`${tag}-card-${i}`, `${card.author}. @${card.handle}. ${card.text}.`, 200 + i * 110, {
        identifier: card.id, role: 'text', frame: { x: 0, y: 200 + i * 110, w: 400, h: 100 } })));
    return page(...nodes);
}
function axDrawer(tag: string, actor: string): View {
    return page(
        appNode(tag),
        axNode(`${tag}-tab`, '', 770, { identifier: 'Timelines_tab', role: 'text', selected: true, frame: { x: 0, y: 770, w: 100, h: 30 } }),
        axNode(`${tag}-avatar`, 'Account menu', 75, { identifier: 'TUIAvatarImageView.12', value: actor, frame: { x: 10, y: 75, w: 44, h: 44 } }),
        axNode(`${tag}-name`, `@${actor}`, 125, { frame: { x: 60, y: 125, w: 100, h: 24 } }),
        axNode(`${tag}-following`, '', 180, { identifier: 'ProfileHeaderFollowing', frame: { x: 10, y: 180, w: 100, h: 20 } }),
        axNode(`${tag}-followers`, '', 240, { identifier: 'ProfileHeaderFollowers', frame: { x: 10, y: 240, w: 100, h: 20 } }),
        axNode(`${tag}-profile`, 'Profile', 290, { frame: { x: 10, y: 290, w: 100, h: 24 } }),
    );
}
function axSelfProfile(tag: string, actor: string, rows: IphElement[] = [], opts: { backId?: string; handle?: string; edit?: boolean; postsSelected?: boolean } = {}): View {
    const backId = opts.backId ?? `${tag}-self-back`;
    const nodes: IphElement[] = [
        appNode(tag),
        axNode(backId, 'Back', 64, { identifier: 'NavigationBackButton', frame: { x: 16, y: 64, w: 44, h: 28 } }),
        axNode(`${tag}-subtitle`, `@${opts.handle ?? actor}`, 120, { identifier: 'ProfileHeaderSubtitle', role: 'text', frame: { x: 16, y: 120, w: 200, h: 20 } }),
    ];
    if (opts.edit !== false) nodes.push(axNode(`${tag}-edit`, 'Edit profile', 180, { frame: { x: 16, y: 180, w: 120, h: 24 } }));
    nodes.push(axNode(`${tag}-posts`, 'Posts', 220, { selected: opts.postsSelected ?? true, frame: { x: 0, y: 220, w: 100, h: 26 } }));
    nodes.push(...rows);
    return page(...nodes);
}
function axOtherProfile(tag: string, handle: string): View {
    return page(
        appNode(tag),
        axNode(`${tag}-back`, 'Back', 67, { identifier: 'NavigationBackButton', frame: { x: 16, y: 67, w: 44, h: 28 } }),
        axNode(`${tag}-subtitle`, `@${handle}`, 120, { identifier: 'ProfileHeaderSubtitle', role: 'text', frame: { x: 16, y: 120, w: 200, h: 20 } }),
        axNode(`${tag}-follow`, '关注', 160, { identifier: 'FollowButton', frame: { x: 326, y: 160, w: 50, h: 24 } }),
        axNode(`${tag}-tab`, '', 770, { identifier: 'Timelines_tab', role: 'text', selected: true, frame: { x: 0, y: 770, w: 100, h: 30 } }),
    );
}
function axDetail(tag: string, post: PostSpec, opts: {
    trigger?: 'quote' | 'menu'; backId?: string; fieldId?: string;
    change?: { text?: string; handle?: string; author?: string; triggerLabel?: string; triggerHint?: string; triggerId?: string };
} = {}): View {
    const backId = opts.backId ?? `${tag}-back`;
    const fieldId = opts.fieldId ?? `${tag}-reply-field`;
    const authorName = opts.change?.author ?? post.author;
    const handle = opts.change?.handle ?? post.handle;
    const text = opts.change?.text ?? post.text;
    const nodes: IphElement[] = [
        appNode(tag),
        axNode(backId, 'Back', 67, { identifier: 'NavigationBackButton', frame: { x: 16, y: 67, w: 44, h: 28 } }),
        axNode(`${tag}-header`, '帖子', 71, { role: 'header', frame: { x: 150, y: 71, w: 40, h: 28 } }),
        axNode(`${tag}-author`, `${authorName}。 @${handle}`, 125, { frame: { x: 57, y: 125, w: 180, h: 24 } }),
        axNode(`${tag}-follow`, '关注', 126, { identifier: 'FollowButton', frame: { x: 326, y: 126, w: 50, h: 24 } }),
        axNode(`${tag}-body`, '', 170, { role: 'text', value: text, frame: { x: 16, y: 170, w: 360, h: 24 } }),
        axNode(`${tag}-footer`, '时刻', 260, { identifier: 'TweetDetailsFooter', role: 'text', frame: { x: 16, y: 260, w: 120, h: 20 } }),
    ];
    if (opts.trigger === 'quote') {
        nodes.push(axNode(opts.change?.triggerId ?? `${tag}-quote`, opts.change?.triggerLabel ?? '引用帖子', 300, {
            identifier: 'StatusQuoteButton', ...(opts.change?.triggerHint ? { hint: opts.change.triggerHint } : {}),
            frame: { x: 300, y: 300, w: 60, h: 24 } }));
    }
    if (opts.trigger === 'menu') {
        nodes.push(axNode(opts.change?.triggerId ?? `${tag}-retweet`, opts.change?.triggerLabel ?? '转帖', 300, {
            identifier: 'StatusRetweetButton', hint: opts.change?.triggerHint ?? '显示转帖选项', frame: { x: 240, y: 300, w: 50, h: 24 } }));
    }
    nodes.push(axNode(fieldId, '', 727, { role: 'text', value: '发布你的回复', frame: { x: 16, y: 727, w: 360, h: 24 } }));
    return page(...nodes);
}
function detailOf(view: View, postId: string): Detail {
    const snapshot = otherPostFromTree(view.nodes);
    assert.ok(snapshot.post, 'detail fixture must expose a post');
    const target = { ...snapshot.post, id: postId };
    return { view, snapshot: { ...snapshot, post: target }, target, anchor: anchor(view) };
}
function quotedRowNode(tag: string, post: PostSpec, opts: { label?: string; y?: number; h?: number; identifier?: string } = {}): IphElement {
    const y = opts.y ?? 80;
    return axNode(`${tag}-row`, opts.label ?? `${post.author}. @${post.handle}. ${post.text}.`, y, {
        identifier: opts.identifier ?? post.id, role: 'text', frame: { x: 0, y, w: 400, h: opts.h ?? 70 } });
}
function axEditor(tag: string, actor: string, value: string, rows: IphElement[] = [], opts: {
    actorHandle?: string; recipients?: string; fieldLabel?: string; sendLabel?: string; sendEnabled?: boolean;
} = {}): View {
    const nodes: IphElement[] = [
        appNode(tag),
        axNode(`${tag}-cancel`, 'Cancel', 70, { frame: { x: 10, y: 70, w: 60, h: 24 } }),
        axNode(`${tag}-send`, opts.sendLabel ?? 'Post', 60, { identifier: 'ComposeSendTweetButton', enabled: opts.sendEnabled ?? !!value, frame: { x: 320, y: 60, w: 60, h: 30 } }),
        axNode(`${tag}-avatar`, `@${opts.actorHandle ?? actor}`, 130, { identifier: 'TUIAvatarImageView.12', frame: { x: 10, y: 130, w: 30, h: 30 } }),
        axNode(`${tag}-field`, opts.fieldLabel ?? "What's happening?", 200, { role: 'text_field', focused: true, value, frame: { x: 16, y: 200, w: 360, h: 40 } }),
    ];
    if (opts.recipients) nodes.push(axNode(`${tag}-recipients`, '回复接收者', 170, { role: 'text', value: opts.recipients, frame: { x: 16, y: 170, w: 200, h: 20 } }));
    nodes.push(...rows);
    return page(...nodes);
}
function axQuoteMenu(tag: string, base: View, opts: { quote?: boolean; extra?: boolean } = {}): View {
    const app = base.nodes.find(n => n.role === 'application');
    assert.ok(app, 'menu base requires an application node');
    const containerId = `${tag}-menu-container`;
    const container = axNode(containerId, '', 260, { role: 'other', parent: app.id, frame: { x: 40, y: 260, w: 320, h: 300 } });
    const cancel = axNode(`${tag}-menu-cancel`, '取消', 360, { parent: containerId, frame: { x: 60, y: 360, w: 120, h: 40 } });
    const quoteChoice = axNode(`${tag}-menu-quote`, '引用帖子', 360, { parent: containerId, frame: { x: 200, y: 360, w: 120, h: 40 } });
    const repostChoice = axNode(`${tag}-menu-repost`, 'Repost', 420, { parent: containerId, frame: { x: 60, y: 420, w: 120, h: 40 } });
    const extra = opts.extra ? [axNode(`${tag}-menu-extra`, '额外操作', 480, { parent: containerId, frame: { x: 200, y: 420, w: 120, h: 40 } })] : [];
    return page(...base.nodes, container, cancel, ...(opts.quote === false ? [] : [quoteChoice]), repostChoice, ...extra);
}
function replayAx(views: View[], opts: { actor: string; body: string }) {
    const inputs: string[] = [];
    const events: string[] = [];
    const candidates: string[] = [];
    const done = (): IphReply => ({ ok: true, sent: true, outcome: 'done', elements: [], errorCode: '', errorMessage: '' });
    const act = async (token: string) => { inputs.push(token); events.push(token); return done(); };
    const unexpected = async () => assert.fail('unexpected command');
    const phone: Phone = {
        read: unexpected, tap: act, type: act,
        custom: (rowId, pid, name) => act(`custom ${rowId} ${pid} ${name}`),
        likeRow: unexpected, screenshot: unexpected, scroll: unexpected, escape: unexpected,
    };
    class Replay extends PageSession {
        override async view() { const v = views.shift(); assert.ok(v, 'unexpected read'); return v; }
        override async wait() {}
        override now() { return this.submitted ? now : now - 500; }
    }
    const s = new Replay(phone, { appVersion: '12.46', signal: new AbortController().signal, expectedHandle: opts.actor,
        beforeSubmit: async readback => { assert.equal(readback, opts.body); inputs.push('intent'); events.push('intent'); },
        recordCandidate: async id => { candidates.push(id); events.push(`candidate:${id}`); } });
    return { s, inputs, events, candidates, left: () => views.length };
}
function assertNoBodyTap(inputs: string[], rowId: string) {
    assert.ok(!inputs.some(x => x === `id=${rowId}` || x === 'id=StatusText' || x === 'id=StatusAvatarButton' || x === 'id=StatusReplyButton'),
        `unexpected body tap: ${inputs.join(' | ')}`);
}
function assertSingleSubmit(inputs: string[], body: string) {
    assert.equal(inputs.filter(x => x === 'id=ComposeSendTweetButton').length, 1);
    assert.equal(inputs.filter(x => x === 'intent').length, 1);
    assert.equal(inputs.filter(x => x === body).length, 1);
}
function candidateRow(tag: string, actor: string, id: string, body: string, opts: {
    author?: string; action?: string; handle?: string; includeHandle?: boolean; children?: IphElement[];
    frame?: { x: number; y: number; w: number; h: number }; y?: number;
} = {}): IphElement[] {
    const y = opts.y ?? 280;
    const author = opts.author ?? `Writer ${tag}`;
    const handle = opts.handle ?? actor;
    const label = opts.includeHandle === false ? `${author}. ${body}.` : `${author}. @${handle}. ${body}.`;
    const row = axNode(`${tag}-candidate-row`, label, y, {
        identifier: id, role: 'text', frame: opts.frame ?? { x: 0, y, w: 400, h: 120 },
        ...(opts.action ? { customActions: [opts.action] } : {}) });
    return [row, ...(opts.children ?? [])];
}
function quoteChild(tag: string, quoted: PostSpec, opts: { identifier?: string; value?: string; y?: number; h?: number } = {}): IphElement {
    const y = opts.y ?? 320;
    return axNode(`${tag}-quoted-child`, '', y, {
        identifier: opts.identifier ?? `QuotedStatus.${quoted.id}`, role: 'text', value: opts.value ?? quoted.text,
        frame: { x: 20, y, w: 200, h: opts.h ?? 30 } });
}
function visitFixture(tag: string, sourceView: View, source: PostSpec): Visit {
    const profileView = axOtherProfile(tag, source.handle);
    const snapshot = profileFromTree(profileView.nodes);
    assert.equal(snapshot.page, 'profile');
    assert.equal(snapshot.handle, source.handle);
    return { view: profileView, snapshot, source: detailOf(sourceView, source.id) };
}

test('publish readRowAuthor: named profile action opens an independent self stack and returns to the same row', async () => {
    const tag = randomBytes(4).toString('hex');
    const actor = `a${tag}`;
    const bodyText = randomUUID();
    const candidateId = idAt(now - 100);
    const action = "View post author's profile";
    const old = { id: idAt(now - 10000), author: `Old ${tag}`, handle: `o${tag}`, text: randomUUID() };
    const homeView = axHome(`${tag}-home`, [old]);
    const editorTag = `${tag}-editor`;
    const selfTag = `${tag}-self`;
    const rows = candidateRow(`${tag}-source`, actor, candidateId, bodyText, { action, includeHandle: false, y: 790 });
    const source = axSelfProfile(selfTag, actor, rows, { backId: `${tag}-self-back` });
    const fresh = axSelfProfile(selfTag, actor, rows, { backId: `${tag}-self-back` });
    const opened = axSelfProfile(`${tag}-opened`, actor, [], { backId: `${tag}-opened-back` });
    const p = replayAx([
        homeView,
        axEditor(editorTag, actor, '', []),
        axEditor(editorTag, actor, bodyText, []),
        axEditor(editorTag, actor, bodyText, []),
        homeView,
        axDrawer(`${tag}-drawer`, actor),
        source,
        fresh,
        opened,
        source,
    ], { actor, body: bodyText });
    const result = await publish(p.s, bodyText);
    assert.equal(result.evidence.id, candidateId);
    assert.equal(result.evidence.authorVerified, true);
    assert.equal(result.evidence.bodyVerified, true);
    assert.deepEqual(p.candidates, [candidateId]);
    assert.deepEqual(p.inputs, [
        'id=FabComposeButton', bodyText, 'intent', 'id=ComposeSendTweetButton',
        'id=NavigationBarDashButton', 'label=Profile',
        `custom ${candidateId} 8 ${action}`, 'id=NavigationBackButton',
    ]);
    assertSingleSubmit(p.inputs, bodyText);
    assertNoBodyTap(p.inputs, candidateId);
    assert.ok(p.events.indexOf(`candidate:${candidateId}`) < p.events.indexOf(`custom ${candidateId} 8 ${action}`));
    assert.ok(p.s.trace.includes(`post:candidate:${candidateId}`));
    assert.ok(p.s.trace.includes(`ax:profile:${candidateId}`));
    assert.ok(p.s.trace.includes(`post:author:profile:${candidateId}`));
    assert.ok(p.s.trace.includes(`post:verified:${candidateId}`));
    assert.equal(p.left(), 0);
});

test('publish verifies the exact text detail without using the non-navigating profile action', async () => {
    const bodyText = 'A fixed publication readback fixture';
    const candidate = { id: idAt(now - 100), author: 'Writer', handle: actor, text: bodyText };
    const action = '查看帖子作者的个人资料';
    const rows = candidateRow('no-op-author', actor, candidate.id, bodyText, { author: candidate.author, action, includeHandle: false });
    const profileView = axSelfProfile('source', actor, rows);
    const prefix = [home, axEditor('no-op-editor', actor, ''), axEditor('no-op-editor', actor, bodyText),
        axEditor('no-op-editor', actor, bodyText), home, axDrawer('drawer', actor), profileView, profileView];
    const p = replayAx([...prefix, axDetail('own-detail', candidate)], { actor, body: bodyText });
    p.s.originalVisible = async (view, element, text) => {
        assert.equal(view, profileView);
        assert.equal(element.identifier, candidate.id);
        assert.equal(text, bodyText);
        return true;
    };
    assert.deepEqual((await publish(p.s, bodyText)).evidence, { id: candidate.id, authorVerified: true, bodyVerified: true });
    assert.deepEqual(p.inputs, ['id=FabComposeButton', bodyText, 'intent', 'id=ComposeSendTweetButton',
        'id=NavigationBarDashButton', 'label=Profile', `id=${candidate.id}`]);
    assert.equal(p.left(), 0);

    const wrong = replayAx([...prefix, axDetail('wrong-detail', { ...candidate, handle: 'other' })], { actor, body: bodyText });
    wrong.s.originalVisible = p.s.originalVisible;
    await assert.rejects(publish(wrong.s, bodyText), /目标作者与指定 handle 不符/);
    assert.deepEqual(wrong.inputs, p.inputs);

    const obscured = { ...profileView, visualMedia: new Set([candidate.id]) };
    const blocked = replayAx([...prefix.map(view => view === profileView ? obscured : view), obscured], { actor, body: bodyText });
    await assert.rejects(publish(blocked.s, bodyText), /未独立打开新帖作者主页/);
    assert.deepEqual(blocked.inputs, [...p.inputs.slice(0, -1), `custom ${candidate.id} 8 ${action}`]);
});

test('publish readRowAuthor stops on an unproven no-op, a wrong person, or a different returned stack', async () => {
    const tag = randomBytes(4).toString('hex');
    const actor = `a${tag}`;
    const other = `x${tag}`;
    const bodyText = randomUUID();
    const candidateId = idAt(now - 110);
    const action = '查看帖子作者的个人资料';
    const editorTag = `${tag}-editor`;
    const selfTag = `${tag}-self`;
    const old = { id: idAt(now - 10000), author: `Old ${tag}`, handle: `o${tag}`, text: randomUUID() };
    const homeView = axHome(`${tag}-home`, [old]);
    const rows = candidateRow(`${tag}-source`, actor, candidateId, bodyText, { action, includeHandle: false, y: 790 });
    const source = axSelfProfile(selfTag, actor, rows, { backId: `${tag}-self-back` });
    const fresh = axSelfProfile(selfTag, actor, rows, { backId: `${tag}-self-back` });
    const prefix = (tail: View[]) => [
        homeView, axEditor(editorTag, actor, '', []), axEditor(editorTag, actor, bodyText, []),
        axEditor(editorTag, actor, bodyText, []), homeView, axDrawer(`${tag}-drawer`, actor), source, fresh, ...tail,
    ];
    const unchanged = replayAx(prefix([
        axSelfProfile(`${tag}-opened`, actor, [], { backId: `${tag}-self-back` }),
    ]), { actor, body: bodyText });
    await assert.rejects(publish(unchanged.s, bodyText), /未独立打开新帖作者主页/);
    assert.equal(unchanged.s.submitted, true);
    assert.deepEqual(unchanged.candidates, [candidateId]);
    assert.deepEqual(unchanged.inputs.filter(x => x.startsWith('custom ')), [`custom ${candidateId} 8 ${action}`]);
    assertSingleSubmit(unchanged.inputs, bodyText);
    assertNoBodyTap(unchanged.inputs, candidateId);
    assert.equal(unchanged.inputs.includes('id=NavigationBackButton'), false);
    assert.equal(unchanged.left(), 0);

    const wrong = replayAx(prefix([
        axSelfProfile(`${tag}-opened`, actor, [], { backId: `${tag}-opened-back`, handle: other, edit: false }),
    ]), { actor, body: bodyText });
    await assert.rejects(publish(wrong.s, bodyText), /无法确认本账号的帖子页/);
    assert.equal(wrong.s.submitted, true);
    assert.deepEqual(wrong.candidates, [candidateId]);
    assert.deepEqual(wrong.inputs.filter(x => x.startsWith('custom ')), [`custom ${candidateId} 8 ${action}`]);
    assertSingleSubmit(wrong.inputs, bodyText);
    assertNoBodyTap(wrong.inputs, candidateId);
    assert.equal(wrong.inputs.includes('id=NavigationBackButton'), false);
    assert.equal(wrong.left(), 0);

    const otherStack = replayAx(prefix([
        axSelfProfile(`${tag}-opened`, actor, [], { backId: `${tag}-opened-back` }),
        axSelfProfile(selfTag, actor, rows, { backId: `${tag}-other-back` }),
    ]), { actor, body: bodyText });
    await assert.rejects(publish(otherStack.s, bodyText), /本人帖子或所在页面已变化/);
    assert.equal(otherStack.s.submitted, true);
    assert.deepEqual(otherStack.candidates, [candidateId]);
    assert.equal(otherStack.inputs.filter(x => x === 'id=NavigationBackButton').length, 1);
    assertSingleSubmit(otherStack.inputs, bodyText);
    assertNoBodyTap(otherStack.inputs, candidateId);
    assert.equal(otherStack.left(), 0);

    const movedRow = candidateRow(`${tag}-source`, actor, candidateId, bodyText, { action, includeHandle: false, y: 300 });
    const moved = replayAx(prefix([
        axSelfProfile(`${tag}-opened`, actor, [], { backId: `${tag}-opened-back` }),
        axSelfProfile(selfTag, actor, movedRow, { backId: `${tag}-self-back` }),
    ]), { actor, body: bodyText });
    await assert.rejects(publish(moved.s, bodyText), /目标已移动或正文变化/);
    assert.equal(moved.s.submitted, true);
    assert.deepEqual(moved.candidates, [candidateId]);
    assert.equal(moved.inputs.filter(x => x === 'id=NavigationBackButton').length, 1);
    assertSingleSubmit(moved.inputs, bodyText);
    assertNoBodyTap(moved.inputs, candidateId);
    assert.equal(moved.left(), 0);
});

test('publish readRowAuthor stops when the named author action is missing and never presses the body', async () => {
    const tag = randomBytes(4).toString('hex');
    const actor = `a${tag}`;
    const bodyText = randomUUID();
    const candidateId = idAt(now - 120);
    const editorTag = `${tag}-editor`;
    const selfTag = `${tag}-self`;
    const old = { id: idAt(now - 10000), author: `Old ${tag}`, handle: `o${tag}`, text: randomUUID() };
    const homeView = axHome(`${tag}-home`, [old]);
    const rows = candidateRow(`${tag}-source`, actor, candidateId, bodyText, { includeHandle: false });
    const media = axNode(`${tag}-media`, '', 320, { identifier: 'StatusImageView', frame: { x: 20, y: 320, w: 200, h: 30 } });
    const source = axSelfProfile(selfTag, actor, [...rows, media], { backId: `${tag}-self-back` });
    const fresh = axSelfProfile(selfTag, actor, [...rows, media], { backId: `${tag}-self-back` });
    const p = replayAx([
        homeView, axEditor(editorTag, actor, '', []), axEditor(editorTag, actor, bodyText, []),
        axEditor(editorTag, actor, bodyText, []), homeView, axDrawer(`${tag}-drawer`, actor), source, fresh,
    ], { actor, body: bodyText });
    await assert.rejects(publish(p.s, bodyText), /媒体卡片没有独立正文控件，不按整行|没有正文入口/);
    assert.equal(p.s.submitted, true);
    assert.deepEqual(p.candidates, [candidateId]);
    assert.deepEqual(p.inputs, ['id=FabComposeButton', bodyText, 'intent', 'id=ComposeSendTweetButton', 'id=NavigationBarDashButton', 'label=Profile']);
    assertSingleSubmit(p.inputs, bodyText);
    assertNoBodyTap(p.inputs, candidateId);
    assert.equal(p.inputs.some(x => x.startsWith('custom ')), false);
    assert.equal(p.left(), 0);

    const movedRow = candidateRow(`${tag}-source`, actor, candidateId, bodyText, { includeHandle: false, y: 300 });
    const moved = replayAx([
        homeView, axEditor(editorTag, actor, '', []), axEditor(editorTag, actor, bodyText, []),
        axEditor(editorTag, actor, bodyText, []), homeView, axDrawer(`${tag}-drawer`, actor), source,
        axSelfProfile(selfTag, actor, movedRow, { backId: `${tag}-self-back` }),
    ], { actor, body: bodyText });
    await assert.rejects(publish(moved.s, bodyText), /目标已移动或正文变化/);
    assert.equal(moved.s.submitted, true);
    assert.deepEqual(moved.candidates, [candidateId]);
    assert.deepEqual(moved.inputs, ['id=FabComposeButton', bodyText, 'intent', 'id=ComposeSendTweetButton', 'id=NavigationBarDashButton', 'label=Profile']);
    assertSingleSubmit(moved.inputs, bodyText);
    assertNoBodyTap(moved.inputs, candidateId);
    assert.equal(moved.left(), 0);
});

test('quote direct: designated quote editor publishes a new post with the exact quoted status', async () => {
    const tag = randomBytes(4).toString('hex');
    const actor = `a${tag}`;
    const bodyText = randomUUID();
    const quoted: PostSpec = { id: idAt(now - 10000), author: `Quoted ${tag}`, handle: `b${tag}`, text: randomUUID() };
    const candidateId = idAt(now - 100);
    const detailView = axDetail(`${tag}-detail`, quoted, { trigger: 'quote', backId: `${tag}-detail-back`, fieldId: `${tag}-detail-field` });
    const d = detailOf(detailView, quoted.id);
    assert.equal(d.snapshot.follow, 'follow');
    assert.equal(d.snapshot.post?.handle, quoted.handle);
    const editorTag = `${tag}-editor`;
    const rows = candidateRow(`${tag}-new`, actor, candidateId, bodyText, { children: [quoteChild(`${tag}-child`, quoted)] });
    const homeReturn = axHome(`${tag}-home`, [quoted]);
    const p = replayAx([
        detailView,
        axEditor(editorTag, actor, '', [quotedRowNode(editorTag, quoted)]),
        axEditor(editorTag, actor, bodyText, [quotedRowNode(editorTag, quoted)]),
        axEditor(editorTag, actor, bodyText, [quotedRowNode(editorTag, quoted)]),
        detailView,
        detailView,
        homeReturn,
        axDrawer(`${tag}-drawer`, actor),
        axSelfProfile(`${tag}-self`, actor, rows, { backId: `${tag}-self-back` }),
    ], { actor, body: bodyText });
    const result = await quote(p.s, d, bodyText);
    assert.equal(result.evidence.id, candidateId);
    assert.equal(result.evidence.quotedId, quoted.id);
    assert.equal(result.evidence.authorVerified, true);
    assert.equal(result.evidence.bodyVerified, true);
    assert.deepEqual(p.candidates, [candidateId]);
    assert.deepEqual(p.inputs, [
        'id=StatusQuoteButton', bodyText, 'intent', 'id=ComposeSendTweetButton',
        'id=NavigationBackButton', 'id=NavigationBarDashButton', 'label=Profile',
    ]);
    assertSingleSubmit(p.inputs, bodyText);
    assertNoBodyTap(p.inputs, candidateId);
    assert.ok(p.s.trace.includes(`back:home:${quoted.id}`));
    assert.ok(p.s.trace.includes(`post:candidate:${candidateId}`));
    assert.ok(p.s.trace.includes(`post:verified:${candidateId}`));
    assert.equal(p.s.trace.some(t => t.startsWith('ax:profile:')), false);
    assert.equal(p.left(), 0);
});

test('quote via menu with Visit: menu only opens the designated quote editor, returnStack walks profile and source detail, and readRowAuthor verifies the new post', async () => {
    const tag = randomBytes(4).toString('hex');
    const actor = `a${tag}`;
    const bodyText = randomUUID();
    const quoted: PostSpec = { id: idAt(now - 10000), author: `Quoted ${tag}`, handle: `b${tag}`, text: randomUUID() };
    const sourcePost: PostSpec = { id: idAt(now - 20000), author: `Source ${tag}`, handle: `c${tag}`, text: randomUUID() };
    const candidateId = idAt(now - 100);
    const action = '查看帖子作者的个人资料';
    const detailTag = `${tag}-detail`;
    const detailView = axDetail(detailTag, quoted, { trigger: 'menu', backId: `${tag}-detail-back`, fieldId: `${tag}-detail-field` });
    const d = detailOf(detailView, quoted.id);
    const sourceView = axDetail(`${tag}-source`, sourcePost, { backId: `${tag}-source-back`, fieldId: `${tag}-source-field` });
    const visit = visitFixture(`${tag}-visit`, sourceView, sourcePost);
    const menu = axQuoteMenu(`${tag}-menu`, detailView);
    const editorTag = `${tag}-editor`;
    const rows = candidateRow(`${tag}-new`, actor, candidateId, bodyText, {
        action, includeHandle: false, children: [quoteChild(`${tag}-child`, quoted)] });
    const homeReturn = axHome(`${tag}-home`, [sourcePost]);
    const p = replayAx([
        detailView,
        detailView,
        menu,
        menu,
        axEditor(editorTag, actor, '', [quotedRowNode(editorTag, quoted)], { sendEnabled: true }),
        axEditor(editorTag, actor, bodyText, [quotedRowNode(editorTag, quoted)]),
        axEditor(editorTag, actor, bodyText, [quotedRowNode(editorTag, quoted)]),
        detailView,
        detailView,
        visit.view,
        visit.view,
        sourceView,
        sourceView,
        homeReturn,
        axDrawer(`${tag}-drawer`, actor),
        axSelfProfile(`${tag}-self`, actor, rows, { backId: `${tag}-self-back` }),
        axSelfProfile(`${tag}-self`, actor, rows, { backId: `${tag}-self-back` }),
        axSelfProfile(`${tag}-opened`, actor, [], { backId: `${tag}-opened-back` }),
        axSelfProfile(`${tag}-self`, actor, rows, { backId: `${tag}-self-back` }),
    ], { actor, body: bodyText });
    const result = await quote(p.s, d, bodyText, visit, 'menu');
    assert.equal(result.evidence.id, candidateId);
    assert.equal(result.evidence.quotedId, quoted.id);
    assert.equal(result.evidence.authorVerified, true);
    assert.equal(result.evidence.bodyVerified, true);
    assert.deepEqual(p.candidates, [candidateId]);
    assert.deepEqual(p.inputs, [
        'id=StatusRetweetButton', 'label=引用帖子', bodyText, 'intent', 'id=ComposeSendTweetButton',
        'id=NavigationBackButton', 'id=NavigationBackButton', 'id=NavigationBackButton',
        'id=NavigationBarDashButton', 'label=Profile',
        `custom ${candidateId} 8 ${action}`, 'id=NavigationBackButton',
    ]);
    assertSingleSubmit(p.inputs, bodyText);
    assertNoBodyTap(p.inputs, candidateId);
    assert.ok(p.s.trace.includes('menu:quote'));
    assert.ok(p.s.trace.includes('back:profile'));
    assert.ok(p.s.trace.includes(`back:detail:${sourcePost.id}`));
    assert.ok(p.s.trace.includes(`back:home:${sourcePost.id}`));
    assert.ok(p.s.trace.includes(`post:candidate:${candidateId}`));
    assert.ok(p.s.trace.includes(`ax:profile:${candidateId}`));
    assert.ok(p.s.trace.includes(`post:author:profile:${candidateId}`));
    assert.ok(p.s.trace.includes(`post:verified:${candidateId}`));
    assert.equal(p.left(), 0);
});

test('quote via menu rejects an incomplete, extra, or wrong quote menu before opening any editor', async () => {
    const tag = randomBytes(4).toString('hex');
    const actor = `a${tag}`;
    const bodyText = randomUUID();
    const quoted: PostSpec = { id: idAt(now - 10000), author: `Quoted ${tag}`, handle: `b${tag}`, text: randomUUID() };
    const detailTag = `${tag}-menu-detail`;
    const detailView = axDetail(detailTag, quoted, { trigger: 'menu', backId: `${tag}-detail-back`, fieldId: `${tag}-detail-field` });
    const d = detailOf(detailView, quoted.id);
    const variants: Array<{ name: string; menu: View }> = [
        { name: 'missing quote', menu: axQuoteMenu(`${tag}-missing`, detailView, { quote: false }) },
        { name: 'extra child', menu: axQuoteMenu(`${tag}-extra`, detailView, { extra: true }) },
    ];
    for (const variant of variants) {
        const p = replayAx([detailView, detailView, variant.menu], { actor, body: bodyText });
        await assert.rejects(quote(p.s, d, bodyText, undefined, 'menu'), /菜单|来源|操作/);
        assert.equal(p.s.submitted, false, variant.name);
        assert.deepEqual(p.inputs, ['id=StatusRetweetButton'], variant.name);
        assert.equal(p.left(), 0, variant.name);
    }
    const wrongChoice = axQuoteMenu(`${tag}-wrong`, detailView);
    const choiceNode = wrongChoice.nodes.find(n => n.label === '引用帖子');
    assert.ok(choiceNode);
    choiceNode.label = '分享';
    const wrong = replayAx([detailView, detailView, wrongChoice], { actor, body: bodyText });
    await assert.rejects(quote(wrong.s, d, bodyText, undefined, 'menu'), /菜单|来源|操作/);
    assert.equal(wrong.s.submitted, false);
    assert.deepEqual(wrong.inputs, ['id=StatusRetweetButton']);
    assert.equal(wrong.left(), 0);
});

test('quote refuses to write when the target changes before quoting, directly or through the menu', async () => {
    const tag = randomBytes(4).toString('hex');
    const actor = `a${tag}`;
    const bodyText = randomUUID();
    const quoted: PostSpec = { id: idAt(now - 10000), author: `Quoted ${tag}`, handle: `b${tag}`, text: randomUUID() };
    const detailTag = `${tag}-detail`;
    const detailView = axDetail(detailTag, quoted, { trigger: 'quote', backId: `${tag}-detail-back`, fieldId: `${tag}-detail-field` });
    const d = detailOf(detailView, quoted.id);
    const changedDirect = axDetail(detailTag, quoted, { trigger: 'quote', backId: `${tag}-detail-back`, fieldId: `${tag}-detail-field`, change: { text: randomUUID() } });
    const direct = replayAx([changedDirect], { actor, body: bodyText });
    await assert.rejects(quote(direct.s, d, bodyText), /前后不是同一条帖子/);
    assert.equal(direct.s.submitted, false);
    assert.deepEqual(direct.inputs, []);
    assert.equal(direct.left(), 0);

    const menuDetail = axDetail(`${tag}-menu-detail`, quoted, { trigger: 'menu', backId: `${tag}-detail-back`, fieldId: `${tag}-detail-field` });
    const menuDetailD = detailOf(menuDetail, quoted.id);
    const changedFresh = axDetail(`${tag}-menu-detail`, quoted, { trigger: 'menu', backId: `${tag}-detail-back`, fieldId: `${tag}-detail-field`, change: { text: randomUUID() } });
    const changedTrigger = axDetail(`${tag}-menu-detail`, quoted, { trigger: 'menu', backId: `${tag}-detail-back`, fieldId: `${tag}-detail-field`, change: { triggerLabel: '转帖', triggerHint: '显示转帖菜单', triggerId: `${tag}-changed-retweet` } });
    for (const fresh of [changedFresh, changedTrigger]) {
        const menuChanged = replayAx([menuDetail, fresh], { actor, body: bodyText });
        await assert.rejects(quote(menuChanged.s, menuDetailD, bodyText, undefined, 'menu'), /前后不是同一条帖子|菜单入口或来源已变化/);
        assert.equal(menuChanged.s.submitted, false);
        assert.deepEqual(menuChanged.inputs, []);
        assert.equal(menuChanged.left(), 0);
    }
    const changedAnchor = axDetail(`${tag}-menu-detail`, quoted, { trigger: 'menu', backId: `${tag}-other-back`, fieldId: `${tag}-detail-field` });
    const menuAnchor = replayAx([menuDetail, changedAnchor], { actor, body: bodyText });
    await assert.rejects(quote(menuAnchor.s, menuDetailD, bodyText, undefined, 'menu'), /详情视图栈已更换/);
    assert.equal(menuAnchor.s.submitted, false);
    assert.deepEqual(menuAnchor.inputs, []);
    assert.equal(menuAnchor.left(), 0);
});

test('quote refuses a wrong quote editor before any typing or submission', async () => {
    const tag = randomBytes(4).toString('hex');
    const actor = `a${tag}`;
    const bodyText = randomUUID();
    const quoted: PostSpec = { id: idAt(now - 10000), author: `Quoted ${tag}`, handle: `b${tag}`, text: randomUUID() };
    const detailView = axDetail(`${tag}-detail`, quoted, { trigger: 'quote', backId: `${tag}-detail-back`, fieldId: `${tag}-detail-field` });
    const d = detailOf(detailView, quoted.id);
    const editorTag = `${tag}-editor`;
    const wrongText = quotedRowNode(editorTag, quoted, { label: `Quoted ${tag}. @${quoted.handle}. ${randomUUID()}.` });
    const wrongId = quotedRowNode(editorTag, quoted, { identifier: idAt(now - 9000) });
    const extra = quotedRowNode(editorTag, { ...quoted, id: idAt(now - 9000), text: randomUUID() }, { y: 150, h: 40 });
    const forms: Array<{ name: string; view: View; reject: RegExp }> = [
        { name: 'missing quoted row', view: axEditor(editorTag, actor, '', []), reject: /指定帖子|发帖器没有指定的引用原帖/ },
        { name: 'wrong quoted id', view: axEditor(editorTag, actor, '', [wrongId]), reject: /指定帖子|发帖器没有指定的引用原帖/ },
        { name: 'wrong quoted text', view: axEditor(editorTag, actor, '', [wrongText]), reject: /发帖器没有指定的引用原帖/ },
        { name: 'extra status row', view: axEditor(editorTag, actor, '', [quotedRowNode(editorTag, quoted), extra]), reject: /发帖器没有指定的引用原帖/ },
        { name: 'recipient', view: axEditor(editorTag, actor, '', [quotedRowNode(editorTag, quoted)], { recipients: '@someone' }), reject: /发帖器身份、焦点或收件对象不明确/ },
        { name: 'wrong actor', view: axEditor(editorTag, actor, '', [quotedRowNode(editorTag, quoted)], { actorHandle: `z${tag}` }), reject: /发帖器身份、焦点或收件对象不明确/ },
        { name: 'existing draft', view: axEditor(editorTag, actor, randomUUID(), [quotedRowNode(editorTag, quoted)]), reject: /草稿/ },
    ];
    for (const form of forms) {
        const p = replayAx([detailView, form.view], { actor, body: bodyText });
        await assert.rejects(quote(p.s, d, bodyText), form.reject);
        assert.equal(p.s.submitted, false, form.name);
        assert.deepEqual(p.inputs, ['id=StatusQuoteButton'], form.name);
        assert.equal(p.left(), 0, form.name);
    }
    const draft = replayAx([
        detailView,
        axEditor(editorTag, actor, '', [quotedRowNode(editorTag, quoted)]),
        axEditor(editorTag, actor, bodyText + '!', [quotedRowNode(editorTag, quoted)]),
    ], { actor, body: bodyText });
    await assert.rejects(quote(draft.s, d, bodyText), /不一致/);
    assert.equal(draft.s.submitted, false);
    assert.deepEqual(draft.inputs, ['id=StatusQuoteButton', bodyText]);
    assert.equal(draft.left(), 0);
});

test('an unlabeled-ID QuotedStatusView is neither an empty editor nor proof of the quoted post', async () => {
    const tag = randomBytes(4).toString('hex');
    const actor = `a${tag}`, body = randomUUID();
    const quoted: PostSpec = { id: idAt(now - 10000), author: `Quoted ${tag}`, handle: `b${tag}`, text: randomUUID() };
    const detail = axDetail(`${tag}-detail`, quoted, { trigger: 'quote' });
    const editorTag = `${tag}-editor`;
    const unknown = quotedRowNode(editorTag, quoted, { identifier: 'QuotedStatusView', y: 248 });
    const home = axHome(`${tag}-home`, [quoted]);
    const plain = replayAx([home, axEditor(editorTag, actor, '', [unknown])], { actor, body });
    await assert.rejects(publish(plain.s, body), /检测到未知引用/);
    assert.deepEqual(plain.inputs, ['id=FabComposeButton']);
    assert.equal(plain.s.submitted, false);

    const enabledEditor = axEditor(editorTag, actor, '', [unknown], { sendEnabled: true });
    const quoteDraft = replayAx([detail, enabledEditor], { actor, body });
    await assert.rejects(quote(quoteDraft.s, detailOf(detail, quoted.id), body), /发帖器没有指定的引用原帖/);
    assert.deepEqual(quoteDraft.inputs, ['id=StatusQuoteButton']);
    assert.equal(quoteDraft.s.submitted, false);
});

test('manual quote approval applies only to the same empty editor, and uses the normal intent gate once', async () => {
    const tag = 'manual-quote';
    const quoted: PostSpec = { id: idAt(now - 10000), author: 'Other', handle: 'other', text: 'A quote.' };
    const preview = quotedRowNode(tag, quoted, { identifier: 'QuotedStatusView', y: 248 });
    const empty = axEditor(tag, actor, '', [preview], { sendEnabled: true });
    const filled = axEditor(tag, actor, body, [preview]);
    const approval = { editorSha256: reviewedQuoteEditorFingerprint(empty, actor), expiresAt: now + 10000 };
    const p = replayAx([empty, filled, filled, home], { actor, body });
    p.s.options.reviewedQuoteDraft = approval;
    await assert.rejects(submitReviewedQuote(p.s, body), /编辑器已关闭/);
    assert.deepEqual(p.inputs, [body, 'intent', 'id=ComposeSendTweetButton']);
    assert.equal(p.s.submitted, true);

    const changed = axEditor(tag, actor, '', [{ ...preview, id: 'different-attachment' }], { sendEnabled: true });
    for (const [first, permit] of [[changed, approval], [filled, approval], [empty, undefined],
        [empty, { ...approval, expiresAt: now - 10000 }]] as const) {
        const r = replayAx([first], { actor, body });
        r.s.options.reviewedQuoteDraft = permit;
        await assert.rejects(submitReviewedQuote(r.s, body));
        assert.deepEqual(r.inputs, []);
    }
});

test('quote verifies the new post quote attachment; wrong or extra quotes fail and non-quote posts cannot attach one', async () => {
    const tag = randomBytes(4).toString('hex');
    const actor = `a${tag}`;
    const bodyText = randomUUID();
    const quoted: PostSpec = { id: idAt(now - 10000), author: `Quoted ${tag}`, handle: `b${tag}`, text: randomUUID() };
    const otherQuoted: PostSpec = { id: idAt(now - 9000), author: `Other ${tag}`, handle: `d${tag}`, text: randomUUID() };
    const candidateId = idAt(now - 130);
    const detailView = axDetail(`${tag}-detail`, quoted, { trigger: 'quote', backId: `${tag}-detail-back`, fieldId: `${tag}-detail-field` });
    const d = detailOf(detailView, quoted.id);
    const editorTag = `${tag}-editor`;
    const basePrefix = () => [
        detailView,
        axEditor(editorTag, actor, '', [quotedRowNode(editorTag, quoted)]),
        axEditor(editorTag, actor, bodyText, [quotedRowNode(editorTag, quoted)]),
        axEditor(editorTag, actor, bodyText, [quotedRowNode(editorTag, quoted)]),
        detailView,
        detailView,
        axHome(`${tag}-home`, [quoted]),
        axDrawer(`${tag}-drawer`, actor),
    ];
    const variants: Array<{ name: string; children: IphElement[] }> = [
        { name: 'wrong quote id', children: [quoteChild(`${tag}-child`, quoted, { identifier: `QuotedStatus.${otherQuoted.id}` })] },
        { name: 'wrong quote text', children: [quoteChild(`${tag}-child`, quoted, { value: otherQuoted.text })] },
        { name: 'extra quote child', children: [quoteChild(`${tag}-child`, quoted), quoteChild(`${tag}-extra`, otherQuoted, { y: 350 })] },
    ];
    for (const variant of variants) {
        const rows = candidateRow(`${tag}-new`, actor, candidateId, bodyText, { children: variant.children });
        const p = replayAx([
            ...basePrefix(),
            axSelfProfile(`${tag}-self`, actor, rows, { backId: `${tag}-self-back` }),
        ], { actor, body: bodyText });
        await assert.rejects(quote(p.s, d, bodyText), /新帖未提供可验证的引用原帖 ID 和正文/);
        assert.equal(p.s.submitted, true, variant.name);
        assert.deepEqual(p.candidates, [candidateId], variant.name);
        assert.deepEqual(p.inputs, [
            'id=StatusQuoteButton', bodyText, 'intent', 'id=ComposeSendTweetButton',
            'id=NavigationBackButton', 'id=NavigationBarDashButton', 'label=Profile',
        ], variant.name);
        assertSingleSubmit(p.inputs, bodyText);
        assertNoBodyTap(p.inputs, candidateId);
        assert.equal(p.left(), 0, variant.name);
    }

    const old = { id: idAt(now - 10000), author: `Old ${tag}`, handle: `o${tag}`, text: randomUUID() };
    const homeView = axHome(`${tag}-home`, [old]);
    const rows = candidateRow(`${tag}-new`, actor, candidateId, bodyText, { children: [quoteChild(`${tag}-child`, quoted)] });
    const publishUnexpected = replayAx([
        homeView,
        axEditor(editorTag, actor, '', []),
        axEditor(editorTag, actor, bodyText, []),
        axEditor(editorTag, actor, bodyText, []),
        homeView,
        axDrawer(`${tag}-drawer`, actor),
        axSelfProfile(`${tag}-self`, actor, rows, { backId: `${tag}-self-back` }),
    ], { actor, body: bodyText });
    await assert.rejects(publish(publishUnexpected.s, bodyText), /新帖包含非预期引用/);
    assert.equal(publishUnexpected.s.submitted, true);
    assert.deepEqual(publishUnexpected.candidates, [candidateId]);
    assert.deepEqual(publishUnexpected.inputs, ['id=FabComposeButton', bodyText, 'intent', 'id=ComposeSendTweetButton', 'id=NavigationBarDashButton', 'label=Profile']);
    assertSingleSubmit(publishUnexpected.inputs, bodyText);
    assertNoBodyTap(publishUnexpected.inputs, candidateId);
    assert.equal(publishUnexpected.left(), 0);
});
