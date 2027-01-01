import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import test from 'node:test';

import type { IphElement as Node, IphReply } from '../src/x/device/iph-client.js';
import { deleteOwn, inspectThreadDeleteConfirmation, parseDeleteTombstone, parseFinalDeleteConfirmation } from '../src/x/device/iph-delete.js';
import { anchor, type Detail } from '../src/x/device/iph-navigation.js';
import { PageSession, type Phone, type View } from '../src/x/device/iph-screen.js';
import { otherPostFromTree } from '../src/x/device/iph-snapshot.js';
import { deletionConfirmed, type DeletionContext, type DeletionReadback } from '../src/x/pages/deletion.js';

const screen = { width: 393, height: 852 };
const pid = 44;
const hex = (n = 6) => randomBytes(n).toString('hex');
const statusId = () => String(10n ** 18n + BigInt(`0x${hex(8)}`) % (9n * 10n ** 18n));
const token = () => hex(5);

let seq = 0;
function el(label: string, y: number, opts: Partial<Node> = {}): Node {
    return { id: `del-${++seq}`, role: 'button', label, identifier: '', value: '', enabled: true, selected: false,
        onScreen: true, frame: { x: 9, y, w: 100, h: 26 }, pid, ...opts };
}
const page = (...nodes: Node[]): View => ({ nodes, screen, image: Buffer.alloc(0) });
const appOf = (v: Pick<View, 'nodes'>) => {
    const app = v.nodes.find(n => n.role === 'application');
    assert.ok(app, 'fixture application node');
    return app;
};
function appNode(): Node {
    return el('', 0, { id: `app-${hex(4)}`, role: 'application', label: '', identifier: '', value: '',
        frame: { x: 0, y: 0, w: screen.width, h: screen.height } });
}

interface Root { id: string; author: string; handle: string; text: string; fieldId: string; suffix: string; }
function rootFixture(actor: string): Root {
    const suffix = hex(4);
    return { id: statusId(), author: `Root ${suffix}`, handle: actor, text: `body ${token()}`,
        fieldId: `field-${suffix}`, suffix };
}

function profileView(root: Root, actor: string, opts: {
    edit?: boolean; postsSelected?: boolean; rows?: Node[]; extra?: Node[];
} = {}): View {
    const nodes: Node[] = [
        appNode(),
        el('返回', 67, { id: `profile-back-${root.suffix}`, identifier: 'NavigationBackButton',
            frame: { x: 16, y: 67, w: 44, h: 28 } }),
        el('', 125, { id: `subtitle-${root.suffix}`, role: 'text', identifier: 'ProfileHeaderSubtitle',
            value: `@${actor}`, frame: { x: 16, y: 125, w: 200, h: 20 } }),
    ];
    if (opts.edit !== false) nodes.push(el('编辑个人资料', 170, { id: `edit-${root.suffix}`,
        frame: { x: 16, y: 170, w: 120, h: 24 } }));
    nodes.push(el('帖子', 415, { id: `posts-${root.suffix}`, selected: opts.postsSelected ?? true,
        frame: { x: 0, y: 415, w: 100, h: 26 } }));
    if (opts.rows) nodes.push(...opts.rows);
    else nodes.push(el(`${root.author}。 @${actor}。 ${root.text}。 3 小时前。`, 460, {
        id: `row-${root.suffix}`, role: 'text', identifier: root.id,
        frame: { x: 0, y: 460, w: 393, h: 110 } }));
    nodes.push(...(opts.extra ?? []));
    return page(...nodes);
}

function detailView(root: Root, actor: string, opts: {
    backId?: string; includeMore?: boolean; moreId?: string; moreIdentifier?: string;
    moreFrame?: Node['frame']; moreLabel?: string; moreEnabled?: boolean; extra?: Node[];
} = {}): View {
    const nodes: Node[] = [
        appNode(),
        el('返回', 67, { id: opts.backId ?? `detail-back-${root.suffix}`, identifier: 'NavigationBackButton',
            frame: { x: 16, y: 67, w: 44, h: 28 } }),
        el('帖子', 71, { id: `header-${root.suffix}`, role: 'header', frame: { x: 80, y: 71, w: 80, h: 26 } }),
    ];
    if (opts.includeMore !== false) nodes.push(el(opts.moreLabel ?? '更多操作', 68, {
        id: opts.moreId ?? `more-${root.suffix}`, identifier: opts.moreIdentifier ?? '',
        frame: opts.moreFrame ?? { x: 330, y: 68, w: 44, h: 28 }, enabled: opts.moreEnabled ?? true,
    }));
    nodes.push(
        el(`${root.author}。 @${actor}`, 125, { id: `author-${root.suffix}`, frame: { x: 57, y: 125, w: 200, h: 24 } }),
        el('', 170, { id: `body-${root.suffix}`, role: 'text', value: root.text,
            frame: { x: 16, y: 170, w: 360, h: 20 } }),
        el('时刻', 260, { id: `footer-${root.suffix}`, role: 'text', identifier: 'TweetDetailsFooter',
            frame: { x: 16, y: 260, w: 200, h: 20 } }),
        el('', 727, { id: root.fieldId, role: 'text', value: '发布你的回复',
            frame: { x: 16, y: 727, w: 360, h: 24 } }),
        ...(opts.extra ?? []),
    );
    return page(...nodes);
}

function detailOf(root: Root, view: View): Detail {
    const snapshot = otherPostFromTree(view.nodes);
    assert.ok(snapshot.post, 'fixture detail root');
    const target = { ...snapshot.post, id: root.id };
    return { view, snapshot: { ...snapshot, post: target }, target, anchor: anchor(view) };
}

interface DialogOpts {
    kind?: 'post' | 'comment'; prompt?: string; promptRole?: string; promptValue?: string; promptFrame?: Node['frame'];
    promptParent?: string; promptFocused?: boolean; promptSelected?: boolean; promptIdentifier?: string; promptId?: string;
    cancel?: string; cancelValue?: string; cancelFrame?: Node['frame']; cancelParent?: string; cancelEnabled?: boolean;
    confirm?: string; confirmValue?: string; confirmFrame?: Node['frame']; confirmParent?: string; confirmEnabled?: boolean;
    confirmIdentifier?: string; confirmId?: string; confirmFocused?: boolean; confirmSelected?: boolean;
    confirmCustomActions?: string[]; containerRole?: string; containerParent?: string; containerFrame?: Node['frame'];
}
function dialogNodes(appId: string, opts: DialogOpts = {}) {
    const kind = opts.kind ?? 'post';
    const containerId = `dialog-${hex(4)}`;
    const container = el('', 280, { id: containerId, role: opts.containerRole ?? 'other', label: '', value: '',
        identifier: '', parent: opts.containerParent ?? appId, frame: opts.containerFrame ?? { x: 40, y: 280, w: 313, h: 200 } });
    const promptLabel = opts.prompt ?? (kind === 'comment' ? '删除这条回复？' : '删除这条帖子？');
    const prompt = el(promptLabel, 300, { id: opts.promptId ?? `prompt-${hex(4)}`, role: opts.promptRole ?? 'text',
        label: promptLabel, value: opts.promptValue ?? '', parent: opts.promptParent ?? containerId,
        frame: opts.promptFrame ?? { x: 56, y: 300, w: 280, h: 30 }, focused: opts.promptFocused,
        selected: opts.promptSelected ?? false, identifier: opts.promptIdentifier ?? '' });
    const cancel = el(opts.cancel ?? '取消', 420, { id: `cancel-${hex(4)}`, role: 'button', value: opts.cancelValue ?? '',
        parent: opts.cancelParent ?? containerId, frame: opts.cancelFrame ?? { x: 56, y: 420, w: 120, h: 36 },
        enabled: opts.cancelEnabled ?? true });
    const confirm = el(opts.confirm ?? '删除', 420, { id: opts.confirmId ?? `confirm-${hex(4)}`, role: 'button',
        value: opts.confirmValue ?? '', identifier: opts.confirmIdentifier ?? '', parent: opts.confirmParent ?? containerId,
        frame: opts.confirmFrame ?? { x: 200, y: 420, w: 120, h: 36 }, enabled: opts.confirmEnabled ?? true,
        focused: opts.confirmFocused, selected: opts.confirmSelected ?? false, customActions: opts.confirmCustomActions });
    return { container, prompt, cancel, confirm, nodes: [container, prompt, cancel, confirm], containerId };
}

function tombstoneAfter(selfSource: View, targetId: string, opts: {
    markerText?: string; rowId?: string; markerId?: string; markerParent?: string;
    marker?: Partial<Node> | null; row?: Partial<Node>; extra?: Node[];
} = {}): View {
    const old = selfSource.nodes.find(n => n.identifier === targetId);
    assert.ok(old, 'profile target row');
    const app = appOf(selfSource);
    const rowId = opts.rowId ?? `tomb-${hex(4)}`;
    const row = el('', old.frame.y, { id: rowId, role: 'other', label: '', value: '', identifier: targetId,
        frame: old.frame, parent: app.id, ...opts.row });
    let marker: Node | undefined;
    if (opts.marker !== null) {
        const text = opts.markerText ?? '你已删除这条帖子';
        marker = el(text, old.frame.y + 20, { id: opts.markerId ?? `mark-${hex(4)}`, role: 'text', label: text,
            value: '', parent: opts.markerParent ?? rowId, frame: { x: 16, y: old.frame.y + 20, w: 220, h: 24 },
            ...opts.marker });
    }
    const nodes = selfSource.nodes.filter(n => n !== old).concat(row, ...(marker ? [marker] : []), ...(opts.extra ?? []));
    return page(...nodes);
}

function listSurface(row: Node, extras: Node[] = []): View {
    return page(appNode(), el('帖子', 71, { id: `list-head-${hex(4)}`, role: 'header',
        frame: { x: 80, y: 71, w: 80, h: 26 } }), row, ...extras);
}
function statusRow(targetId: string, author: string, text: string, opts: Partial<Node> = {}): Node {
    return el(`${author}。 ${text}。 3 小时前。 3 喜欢`, 180, { id: `row-${hex(4)}`, role: 'text',
        identifier: targetId, frame: { x: 0, y: 180, w: 393, h: 100 }, ...opts });
}
function listTombstone(targetId: string, appId: string, opts: {
    markerText?: string; rowId?: string; row?: Partial<Node>; marker?: Partial<Node> | null;
    markerParent?: string; extra?: Node[]; rowParent?: string;
} = {}) {
    const rowId = opts.rowId ?? `tomb-${hex(4)}`;
    const row = el('', 180, { id: rowId, identifier: targetId, role: 'other', label: '', value: '',
        frame: { x: 0, y: 180, w: 393, h: 100 }, parent: opts.rowParent ?? appId, ...opts.row });
    let marker: Node | undefined;
    if (opts.marker !== null) {
        const text = opts.markerText ?? '你已删除这条帖子';
        marker = el(text, 200, { id: `mark-${hex(4)}`, role: 'text', label: text, value: '',
            parent: opts.markerParent ?? rowId, frame: { x: 16, y: 200, w: 220, h: 24 }, ...opts.marker });
    }
    return { row, marker, nodes: [row, ...(marker ? [marker] : []), ...(opts.extra ?? [])] };
}
function replaceRow(before: View, targetId: string, rows: Node[]): View {
    const old = before.nodes.find(n => n.identifier === targetId);
    assert.ok(old, 'before target row');
    return page(...before.nodes.filter(n => n !== old), ...rows);
}

function replayDelete(views: View[], expectedHandle: string, opts: { beforeSubmit?: boolean; submitted?: boolean } = {}) {
    const actions: string[] = [];
    let reads = 0;
    const done = (): IphReply => ({ ok: true, outcome: 'done', sent: true, elements: [], errorCode: '', errorMessage: '',
        inputMethod: 'ax', axAccepted: true });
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
        override async view() { const v = views.shift(); assert.ok(v, 'unexpected view read'); reads++; return v; }
    }
    const s = new Replay(phone, { expectedHandle, appVersion: '12.46', signal: new AbortController().signal,
        ...(opts.beforeSubmit === false ? {} : { beforeSubmit: async (text: string) => { actions.push(`intent ${text}`); } }) });
    if (opts.submitted) s.submitted = true;
    return { s, actions, reads: () => reads, left: () => views.length };
}
const intents = (actions: string[]) => actions.filter(a => a.startsWith('intent')).length;
const taps = (actions: string[], selector?: string) =>
    actions.filter(a => a.startsWith('tap ') && (!selector || a === `tap ${selector}`)).length;

function deleteFixture(moreIdentifier = '') {
    const actor = `m${hex(4)}`;
    const root = rootFixture(actor);
    const selfSource = profileView(root, actor);
    const detail = detailView(root, actor, { moreIdentifier });
    const d = detailOf(root, detail);
    const app = appOf(detail);
    const dialog = dialogNodes(app.id, { kind: 'post' });
    const menu = page(...detail.nodes, ...dialog.nodes);
    const after = tombstoneAfter(selfSource, root.id, { markerText: '你已删除这条帖子' });
    const moreSelector = moreIdentifier ? `id=${moreIdentifier}` : 'label=更多操作';
    return { actor, root, selfSource, detail, d, app, dialog, menu, after, moreSelector };
}

test('parseFinalDeleteConfirmation: 接受独立帖子/回复确认弹层并返回确认选择器', () => {
    const actor = `m${hex(4)}`;
    const root = rootFixture(actor);
    const base = detailView(root, actor);
    const app = appOf(base);

    const postDlg = dialogNodes(app.id, { kind: 'post' });
    const post = parseFinalDeleteConfirmation(base, page(...base.nodes, ...postDlg.nodes), 'post');
    assert.ok(post);
    assert.deepEqual(post.nodes.map(n => n.id), [postDlg.container.id, postDlg.prompt.id, postDlg.cancel.id, postDlg.confirm.id]);
    assert.equal(post.selector, 'label=删除');
    assert.equal(post.nodes[3], postDlg.confirm);

    const en = dialogNodes(app.id, { kind: 'post', prompt: 'Delete this post?', cancel: 'Cancel', confirm: 'Delete post' });
    assert.equal(parseFinalDeleteConfirmation(base, page(...base.nodes, ...en.nodes), 'post')?.selector, 'label="Delete post"');
    const liveZh = dialogNodes(app.id, { kind: 'post', prompt: '你确定要删除这个帖子吗？' });
    assert.ok(parseFinalDeleteConfirmation(base, page(...base.nodes, ...liveZh.nodes), 'post'));

    const reply = dialogNodes(app.id, { kind: 'comment' });
    const comment = parseFinalDeleteConfirmation(base, page(...base.nodes, ...reply.nodes), 'comment');
    assert.ok(comment);
    assert.equal(comment.selector, 'label=删除');
});

function replacementDialogs(app: Node) {
    const labels = ['删除帖子', '推广帖子', '查看分析', '查看帖子互动', '置顶到你的个人资料', '添加到亮点', '添加/移除内容披露', '隐藏此对话'];
    const menuItems = labels.map((label, i) => el(label, 79 + 42 * i, { id: hex(4), parent: app.id,
        frame: { x: 127, y: 79 + 42 * i, w: 250, h: 42 } }));
    const dismiss = el('关闭关联菜单', 0, { parent: app.id, frame: app.frame });
    const first = page(app, ...menuItems, dismiss);
    const title = el('删除帖子', 370.5, { role: 'header', identifier: 'xds_alert_title', parent: app.id,
        frame: { x: 64.5, y: 370.5, w: 265, h: 21 } });
    const message = el('你确定要删除这个帖子吗？', 399.5, { role: 'text', identifier: 'xds_alert_message', parent: app.id,
        frame: { x: 64.5, y: 399.5, w: 265, h: 18 } });
    const cancel = el('取消', 441.5, { identifier: 'xds_alert_action_1', parent: app.id,
        frame: { x: 56.5, y: 441.5, w: 136.5, h: 48 } });
    const confirm = el('删除', 441.5, { id: hex(4), identifier: 'xds_alert_action_0', parent: app.id,
        frame: { x: 201, y: 441.5, w: 136.5, h: 48 } });
    const final = page(app, title, message, cancel, confirm);
    return { menuItems, first, title, message, cancel, confirm, final };
}

test('inspectThreadDeleteConfirmation: only the observed replacement sequence exposes Cancel', () => {
    const actor = `m${hex(4)}`;
    const base = detailView(rootFixture(actor), actor);
    const app = { ...appOf(base), label: 'X' };
    base.nodes[0] = app;
    const { menuItems, first, title, message, cancel, confirm, final } = replacementDialogs(app);
    assert.deepEqual(inspectThreadDeleteConfirmation('12.46', base, first, final), { cancelSelector: 'id=xds_alert_action_1' });
    assert.equal(parseFinalDeleteConfirmation(base, final, 'comment'), undefined, 'diagnosis does not authorize submission');
    assert.equal(inspectThreadDeleteConfirmation('12.47', base, first, final), undefined);
    assert.equal(inspectThreadDeleteConfirmation('12.46', base, final, final), undefined, 'missing first-level menu');
    assert.equal(inspectThreadDeleteConfirmation('12.46', base, page(app, ...menuItems), final), undefined, 'missing dismiss backdrop');
    for (const wrong of [
        page(app, title, message, cancel, { ...confirm, id: menuItems[0]!.id }),
        page(app, title, message, cancel, { ...confirm, label: '删除并屏蔽' }),
        page(app, title, message, cancel, { ...confirm, frame: { ...confirm.frame, x: 140 } }),
        page(app, title, message, { ...cancel, pid: pid + 1 }, confirm),
        page(app, title, message, { ...cancel, parent: title.id }, confirm),
        page(app, title, message, { ...cancel, identifier: 'xds_alert_action_0' }, confirm),
        page(app, title, message, cancel, confirm, el('设置', 550)),
    ]) assert.equal(inspectThreadDeleteConfirmation('12.46', base, first, wrong), undefined);
});

function threadDeleteFixture() {
    const actor = `m${hex(4)}`, root = rootFixture('other'), child = rootFixture(actor);
    const app = { ...appNode(), label: 'X' };
    const childRow = statusRow(child.id, `${child.author}。 @${actor}`, child.text, { frame: { x: 0, y: 325, w: 393, h: 100 } });
    const parentRow = statusRow(root.id, `${root.author}。 @${root.handle}`, root.text, { frame: { x: 0, y: 100, w: 393, h: 75 } });
    const parent = detailView(root, root.handle, { extra: [childRow] });
    parent.nodes[0] = app;
    const more = hex(4);
    const thread = detailView(child, actor, { moreId: more, extra: [parentRow] });
    thread.nodes[0] = app;
    thread.nodes = thread.nodes.map(n => n.id === `author-${child.suffix}` ? { ...n, frame: { ...n.frame, y: 180 } }
        : n.id === `body-${child.suffix}` ? { ...n, frame: { ...n.frame, y: 221 } } : n);
    const dialogs = replacementDialogs(app);
    const marker = listTombstone(child.id, app.id, { row: { frame: childRow.frame },
        marker: { frame: { x: 16, y: 345, w: 220, h: 24 } } });
    const after = replaceRow(parent, child.id, marker.nodes);
    return { actor, root, child, parent, thread, more, ...dialogs, after, d: detailOf(root, parent) };
}

test('deleteOwn: the independently opened own comment uses the two-layer route under one intent', async () => {
    const f = threadDeleteFixture();
    const r = replayDelete([f.parent, f.parent, f.thread, f.thread, f.thread, f.first, f.first, f.first,
        f.final, f.final, f.after, f.after], f.actor);
    const result = await deleteOwn(r.s, f.d, f.child.id, f.actor, undefined, { commentBody: f.child.text });
    assert.deepEqual(result.evidence, { deletedId: f.child.id, commentId: f.child.id, parentId: f.root.id, ownerVerified: true });
    assert.deepEqual(r.actions, [`tap id=${f.child.id}`, `tap label=更多操作 id=${f.more} role=button`, `intent ${f.child.text}`,
        `tap label=删除帖子 id=${f.menuItems[0]!.id} role=button`, `tap label=删除 id=${f.confirm.id} role=button`]);
    assert.equal(r.s.submitted, true);
    assert.equal(r.left(), 0);
});

test('deleteOwn: thread route stops at new menu objects, unclear receipts, and wrong readback', async () => {
    const f = threadDeleteFixture();
    const body = { commentBody: f.child.text };
    const more = `tap label=更多操作 id=${f.more} role=button`;
    const entry = `tap label=删除帖子 id=${f.menuItems[0]!.id} role=button`;
    const confirm = `tap label=删除 id=${f.confirm.id} role=button`;
    const prefix = [`tap id=${f.child.id}`, more, `intent ${f.child.text}`];
    const pre = [f.parent, f.parent, f.thread, f.thread, f.thread, f.first, f.first, f.first];
    const changeId = (v: View, n: Node) => page(...v.nodes.map(m => m === n ? { ...m, id: hex(4) } : m));
    const beforeIntent = replayDelete([f.parent, f.parent, f.thread], f.actor);
    await assert.rejects(deleteOwn(beforeIntent.s, f.d, f.child.id, f.actor, undefined, { commentBody: 'not the same' }), /原写入正文/);
    assert.deepEqual(beforeIntent.actions, [prefix[0]]);

    const missing = page(...f.parent.nodes.filter(n => n.identifier !== f.child.id));
    for (const [views, actions, uncertain, reason] of [
        [[...pre.slice(0, -1), changeId(f.first, f.menuItems[0]!)], prefix, false, /第一层删除菜单已变化/],
        [[...pre, f.final, changeId(f.final, f.confirm)], [...prefix, entry], true, /最终删除确认已变化/],
        [[...pre, f.final, f.final, f.parent], [...prefix, entry, confirm], true, /同一父帖仍能读到指定评论/],
        [[...pre, f.final, f.final, missing], [...prefix, entry, confirm], true, /同一父帖未提供指定评论的明确删除标记/],
        [[...pre, f.final, f.final, f.after, missing], [...prefix, entry, confirm], true, /同一父帖未提供指定评论的明确删除标记/],
    ] as const) {
        const r = replayDelete([...views], f.actor);
        await assert.rejects(deleteOwn(r.s, f.d, f.child.id, f.actor, undefined, body), reason);
        assert.deepEqual(r.actions, actions);
        assert.equal(r.s.submitted, uncertain);
        assert.equal(r.left(), 0);
    }

    const uncertain = replayDelete([...pre, f.final, f.final], f.actor);
    const tap = uncertain.s.phone.tap;
    uncertain.s.phone.tap = async selector => {
        const receipt = await tap(selector);
        return `tap ${selector}` === confirm ? { ...receipt, ok: false, outcome: 'not_sent', sent: false } : receipt;
    };
    await assert.rejects(deleteOwn(uncertain.s, f.d, f.child.id, f.actor, undefined, body), /最终删除未确认/);
    assert.deepEqual(uncertain.actions, [...prefix, entry, confirm]);
    assert.equal(uncertain.s.submitted, true, 'final refusal cannot release the earlier potentially writing input');
});

test('parseFinalDeleteConfirmation: 拒绝缺上下文、第一层菜单、任意缺失、越界重叠与菜单变化', () => {
    const actor = `m${hex(4)}`;
    const root = rootFixture(actor);
    const base = detailView(root, actor);
    const app = appOf(base);
    const withDialog = (before: View, opts: DialogOpts = {}) => {
        const dlg = dialogNodes(appOf(before).id, opts);
        return page(...before.nodes, ...dlg.nodes);
    };
    const rejected = (label: string, before: View, menu: View, kind: 'post' | 'comment' = 'post') => {
        assert.equal(parseFinalDeleteConfirmation(before, menu, kind), undefined, label);
    };

    rejected('before 无 application', page(...base.nodes.filter(n => n !== app)),
        page(...base.nodes.filter(n => n !== app), ...dialogNodes(app.id).nodes));
    rejected('before 重复对象 id', page(...base.nodes, { ...base.nodes[2]!, label: 'dup' }),
        page(...base.nodes, ...dialogNodes(app.id).nodes));
    rejected('before pid 混杂', page(...base.nodes.map(n => n === base.nodes[2] ? { ...n, pid: pid + 1 } : n)),
        page(...base.nodes, ...dialogNodes(app.id).nodes));
    const menu = withDialog(base);
    rejected('screen 尺寸变化', base, { ...menu, screen: { width: 400, height: 852 } });
    const changedApp = { ...app, label: 'X' };
    rejected('menu app 变化', base, page(...base.nodes.map(n => n === app ? changedApp : n), ...dialogNodes(app.id).nodes));
    rejected('menu 缺背景节点', base, page(...base.nodes.filter(n => n.identifier !== 'TweetDetailsFooter'), ...dialogNodes(app.id).nodes));
    rejected('menu 改背景节点', base, page(...base.nodes.map(n => n.identifier === 'TweetDetailsFooter' ? { ...n, value: 'changed' } : n),
        ...dialogNodes(app.id).nodes));

    const firstLevel = page(...base.nodes, el('删除', 420, { id: `first-${hex(3)}`, role: 'button', label: '删除',
        parent: app.id, frame: { x: 200, y: 420, w: 120, h: 36 } }));
    rejected('第一层删除按钮', base, firstLevel);
    rejected('无弹层菜单', base, base);

    const full = dialogNodes(app.id, { kind: 'post' });
    for (const [label, node] of [['container', full.container], ['prompt', full.prompt],
        ['cancel', full.cancel], ['confirm', full.confirm]] as const) {
        rejected(`缺少 ${label}`, base, page(...base.nodes, ...full.nodes.filter(n => n !== node)));
    }
    rejected('额外未知节点', base, page(...base.nodes, ...full.nodes,
        el('未知', 500, { id: `extra-${hex(3)}`, role: 'button', label: '未知', parent: full.container.id,
            frame: { x: 56, y: 360, w: 100, h: 24 } })));
    const duplicateLabel = page(...base.nodes, el('删除', 600, { id: `label-${hex(3)}`, role: 'text', label: '删除' }));
    rejected('背景已有同名删除标签', duplicateLabel, withDialog(duplicateLabel));

    const badDialogs: [string, DialogOpts, 'post' | 'comment'][] = [
        ['confirm focused', { confirmFocused: true }, 'post'],
        ['prompt selected', { promptSelected: true }, 'post'],
        ['prompt status identifier', { promptIdentifier: statusId() }, 'post'],
        ['confirm customActions', { confirmCustomActions: ['删除'] }, 'post'],
        ['confirm 越界', { confirmFrame: { x: 350, y: 420, w: 120, h: 36 } }, 'post'],
        ['container 越界', { containerFrame: { x: 300, y: 280, w: 313, h: 200 } }, 'post'],
        ['container 角色 alert', { containerRole: 'alert' }, 'post'],
        ['container 无父级', { containerParent: 'missing' }, 'post'],
        ['confirm 非 container 子级', { confirmParent: app.id }, 'post'],
        ['confirm 不在 container 内', { confirmFrame: { x: 30, y: 420, w: 120, h: 36 } }, 'post'],
        ['帖子确认误用回复文案', { prompt: '删除这条回复？' }, 'post'],
        ['prompt 角色按钮', { promptRole: 'button' }, 'post'],
        ['prompt 标签值冲突', { prompt: '删除这条帖子？', promptValue: '另一个问题' }, 'post'],
        ['cancel 禁用', { cancelEnabled: false }, 'post'],
        ['cancel 错误标签', { cancel: '关闭' }, 'post'],
        ['cancel 带值', { cancelValue: 'x' }, 'post'],
        ['confirm 禁用', { confirmEnabled: false }, 'post'],
        ['confirm 带 identifier', { confirmIdentifier: 'StatusDeleteButton' }, 'post'],
        ['confirm 错误标签', { confirm: '删除并屏蔽' }, 'post'],
        ['confirm 带值', { confirmValue: 'x' }, 'post'],
        ['cancel/confirm 重叠', { cancelFrame: { x: 56, y: 420, w: 120, h: 36 }, confirmFrame: { x: 120, y: 420, w: 120, h: 36 } }, 'post'],
        ['prompt/cancel 重叠', { promptFrame: { x: 56, y: 400, w: 280, h: 40 }, cancelFrame: { x: 56, y: 420, w: 120, h: 36 } }, 'post'],
    ];
    for (const [label, opts, kind] of badDialogs) rejected(label, base, withDialog(base, opts), kind);

    const idleCases: [string, Node[]][] = [
        ['before 有焦点', [el('', 600, { id: `focus-${hex(3)}`, focused: true })]],
        ['before 系统弹窗', [el('提示', 600, { id: `alert-${hex(3)}`, role: 'alert' })]],
        ['before 编辑器打开', [el('draft', 600, { id: `draft-${hex(3)}`, role: 'text_field', value: 'draft', focused: true })]],
        ['before 视频播放器', [el('关闭', 70, { id: `close-${hex(3)}`, identifier: 'CloseButton' }),
            el('视频进度控制', 650, { id: `progress-${hex(3)}` })]],
        ['before 未知关闭按钮', [el('关闭', 600, { id: `overlay-${hex(3)}` })]],
    ];
    for (const [label, extra] of idleCases) {
        const before = page(...base.nodes, ...extra);
        rejected(label, before, withDialog(before));
    }
});

test('parseDeleteTombstone: 接受同进程同目标帖子/回复墓碑并拒绝缺项、错父级与错标记', () => {
    const author = `Author ${hex(3)}`;
    const text = `post ${token()}`;
    const targetId = statusId();
    const before = listSurface(statusRow(targetId, author, text));
    const app = appOf(before);
    const old = before.nodes.find(n => n.identifier === targetId)!;

    const t = listTombstone(targetId, app.id, { markerText: '你已删除这条帖子' });
    const after = replaceRow(before, targetId, t.nodes);
    const proof = parseDeleteTombstone(before, after, targetId, 'post');
    assert.ok(proof);
    assert.equal(proof.row, t.row);
    assert.deepEqual(proof.marker, { kind: 'status-tombstone', statusId: targetId });
    assert.equal(parseDeleteTombstone(before, replaceRow(before, targetId,
        listTombstone(targetId, app.id, { markerText: 'This post was deleted by you.' }).nodes), targetId, 'post')?.marker.kind,
    'status-tombstone');

    const container = el('', 150, { id: `wrap-${hex(3)}`, role: 'other', label: '', value: '',
        parent: app.id, frame: { x: 0, y: 150, w: 393, h: 160 } });
    const nested = listTombstone(targetId, app.id, { rowParent: container.id, markerText: '你已删除这条帖子' });
    assert.equal(parseDeleteTombstone(before, replaceRow(before, targetId, [container, ...nested.nodes]), targetId, 'post')?.row,
        nested.row);

    for (const markerText of ['你已删除这条回复', 'This reply was deleted by you.']) {
        const comment = listTombstone(targetId, app.id, { markerText });
        assert.equal(parseDeleteTombstone(before, replaceRow(before, targetId, comment.nodes), targetId, 'comment')?.marker.statusId,
            targetId, markerText);
    }

    const reject = (label: string, makeAfter: (appId: string) => View, opts: {
        before?: View; targetId?: string; kind?: 'post' | 'comment';
    } = {}) => {
        const prior = opts.before ?? before;
        assert.equal(parseDeleteTombstone(prior, makeAfter(app.id), opts.targetId ?? targetId, opts.kind ?? 'post'),
            undefined, label);
    };
    const good = (appId: string, opts: Parameters<typeof listTombstone>[2] = {}) =>
        replaceRow(before, targetId, listTombstone(targetId, appId, opts).nodes);

    reject('无效 targetId', appId => good(appId), { targetId: '123' });
    reject('目标 ID 不一致', appId => replaceRow(before, targetId,
        listTombstone(statusId(), appId).nodes));
    const noRow = page(...before.nodes.filter(n => n !== old));
    reject('before 无目标行', appId => page(...noRow.nodes, ...listTombstone(targetId, appId).nodes), { before: noRow });
    const badRow = statusRow(targetId, author, text, { label: '没有分隔符' });
    const badBefore = listSurface(badRow);
    reject('before 行不可解析', appId => replaceRow(badBefore, targetId, listTombstone(targetId, appId).nodes), { before: badBefore });
    reject('after 无目标行', () => noRow);
    reject('after 仍是原行', () => before);
    reject('after 旧行与新墓碑并存', appId => page(...before.nodes, ...listTombstone(targetId, appId).nodes));
    const duplicate = listTombstone(targetId, app.id);
    reject('after 重复墓碑行', appId => page(...replaceRow(before, targetId, duplicate.nodes).nodes,
        ...listTombstone(targetId, appId).nodes));
    reject('app 变化', appId => page(...good(appId).nodes.map(n => n === app ? { ...app, label: 'X' } : n)));
    const noAppBefore = page(...before.nodes.filter(n => n !== app));
    reject('before 无 application', appId => page(...noAppBefore.nodes, ...listTombstone(targetId, appId).nodes),
        { before: noAppBefore });
    reject('after 无 application', appId => page(...good(appId).nodes.filter(n => n.role !== 'application')));

    for (const [label, row] of [
        ['row 角色 text', { role: 'text' }], ['row 带标签', { label: 'x' }], ['row 带值', { value: 'x' }],
        ['row 带 hint', { hint: 'x' }], ['row selected', { selected: true }], ['row focused', { focused: true }],
        ['row customActions', { customActions: ['删除'] }], ['row 越界', { frame: { x: 350, y: 180, w: 100, h: 100 } }],
    ] as [string, Partial<Node>][]) {
        reject(label, appId => good(appId, { row }));
    }
    const tab = el('', 250, { id: `tab-${hex(3)}`, role: 'text', identifier: 'Timelines_tab', label: '', value: '',
        frame: { x: 0, y: 250, w: 393, h: 20 } });
    reject('row 被底部裁切', appId => page(...replaceRow(before, targetId, listTombstone(targetId, appId).nodes).nodes, tab));

    reject('marker 缺失', appId => good(appId, { marker: null }));
    for (const [label, marker] of [
        ['marker 角色 button', { role: 'button' }], ['marker 带 identifier', { identifier: 'x' }],
        ['marker focused', { focused: true }], ['marker selected', { selected: true }],
        ['marker customActions', { customActions: ['删除'] }],
        ['marker 越界', { frame: { x: 380, y: 200, w: 100, h: 24 } }],
        ['marker 不在 row 内', { frame: { x: 0, y: 100, w: 100, h: 20 } }],
    ] as [string, Partial<Node>][]) {
        reject(label, appId => good(appId, { marker }));
    }
    const rowId = `tomb-${hex(3)}`;
    const markerId = `mark-${hex(3)}`;
    reject('marker 有子节点', appId => good(appId, { rowId, marker: { id: markerId },
        extra: [el('', 220, { id: `child-${hex(3)}`, role: 'text', parent: markerId,
            frame: { x: 16, y: 220, w: 100, h: 20 } })] }));
    reject('marker 非 row 子级', appId => good(appId, { markerParent: appId }));
    reject('row 多个子节点', appId => good(appId, { rowId,
        extra: [el('', 230, { id: `extra-${hex(3)}`, role: 'text', parent: rowId,
            frame: { x: 16, y: 230, w: 100, h: 20 } })] }));
    reject('marker id 与旧行冲突', appId => good(appId, { marker: { id: old.id } }));
    for (const markerText of ['帖子不可用', '此帖子不可用', '出了点问题', 'This post is unavailable',
        'This post was deleted', '你已删除这条回复', text]) {
        reject(`错误墓碑文案 ${markerText}`, appId => good(appId, { markerText }));
    }

    reject('row 无父级', appId => good(appId, { row: { parent: undefined } }));
    reject('row 父级缺失', appId => good(appId, { rowParent: 'missing-id' }));
    const header = before.nodes.find(n => n.role === 'header')!;
    reject('row 父级不是 other', appId => good(appId, { rowParent: header.id }));
    const statusParent = el('', 150, { id: `p-${hex(3)}`, role: 'other', label: '', value: '',
        identifier: statusId(), parent: app.id, frame: { x: 0, y: 150, w: 393, h: 150 } });
    reject('row 父级带 status id', appId => replaceRow(before, targetId,
        [statusParent, ...listTombstone(targetId, appId, { rowParent: statusParent.id }).nodes]));
    const cycleId = `cycle-${hex(3)}`;
    const cycle = el('', 150, { id: cycleId, role: 'other', label: '', value: '', parent: cycleId,
        frame: { x: 0, y: 150, w: 393, h: 150 } });
    reject('row 父级循环', appId => replaceRow(before, targetId,
        [cycle, ...listTombstone(targetId, appId, { rowParent: cycleId }).nodes]));
});

test('deletionConfirmed: 严格校验同上下文、目标仍在与明确删除标记', () => {
    const actor = `m${hex(4)}`;
    const other = `o${hex(4)}`;
    const stack = `back-${hex(3)}`;
    const targetId = statusId();
    const parentId = statusId();
    const post: DeletionContext = { kind: 'post', actor, stack, pid, targetId };
    const comment: DeletionContext = { kind: 'comment', actor, stack, pid, targetId, parentId };
    const readback = (ctx: DeletionContext, patch: Partial<DeletionReadback> = {}): DeletionReadback => ({
        context: { ...ctx }, marker: { kind: 'status-tombstone', statusId: ctx.targetId },
        targetStillPresent: false, ...patch,
    });
    const failReason = (result: ReturnType<typeof deletionConfirmed>) => {
        assert.equal(result.ok, false);
        return result.ok ? '' : result.reason;
    };

    assert.deepEqual(deletionConfirmed(post, readback(post)), { ok: true });
    assert.deepEqual(deletionConfirmed(comment, readback(comment)), { ok: true });
    assert.deepEqual(deletionConfirmed(post, readback(post, {
        context: { ...post, actor: `@${actor.toUpperCase()}` },
    })), { ok: true });
    assert.match(failReason(deletionConfirmed(post, undefined)), /删除后无法核对同一页面上下文/);

    const badContexts: [DeletionContext, DeletionContext, string][] = [
        [post, { ...post, actor: other }, '错账号'],
        [post, { ...post, actor: '' }, '空账号'],
        [post, { ...post, stack: `${stack}-other` }, '错栈'],
        [post, { ...post, stack: '   ' }, '空栈'],
        [post, { ...post, pid: pid + 1 }, '错进程'],
        [post, { ...post, pid: 0 }, '非法进程'],
        [post, { ...post, targetId: statusId() }, '错目标'],
        [post, { ...post, targetId: '123' }, '非法目标'],
        [post, { kind: 'comment', actor, stack, pid, targetId, parentId: statusId() } as DeletionContext, 'kind 不符'],
        [post, { ...post, parentId: statusId() } as unknown as DeletionContext, 'post 带父级'],
        [comment, { ...comment, parentId: statusId() }, '错父级'],
        [comment, { ...comment, parentId: targetId }, '父级等于目标'],
        [comment, { ...comment, parentId: '123' } as DeletionContext, '非法父级'],
        [comment, { kind: 'comment', actor, stack, pid, targetId } as unknown as DeletionContext, 'comment 缺父级'],
    ];
    for (const [before, actual, label] of badContexts) {
        assert.match(failReason(deletionConfirmed(before, readback(before, { context: actual }))),
            /删除后无法核对同一页面上下文/, label);
    }

    for (const value of [true, undefined, 0] as unknown as boolean[]) {
        assert.match(failReason(deletionConfirmed(post, readback(post, { targetStillPresent: value }))),
            /删除后仍能读到目标/);
    }
    for (const kind of ['unavailable', 'toast', 'missing', 'count', 'unknown'] as const) {
        assert.match(failReason(deletionConfirmed(post, readback(post, { marker: { kind } }))),
            /页面没有对应此目标的明确已删除标记/, kind);
    }
    for (const marker of [
        { kind: 'status-tombstone', statusId: statusId() },
        { kind: 'status-tombstone', statusId: undefined as unknown as string },
    ] as DeletionReadback['marker'][]) {
        assert.match(failReason(deletionConfirmed(post, readback(post, { marker }))),
            /页面没有对应此目标的明确已删除标记/);
    }
});

test('deleteOwn: 只开一次 More 并仅一次提交，按同上下文墓碑回读成功', async () => {
    for (const moreIdentifier of ['', 'StatusMoreButton']) {
        const { actor, root, selfSource, detail, d, menu, after, moreSelector } = deleteFixture(moreIdentifier);
        const r = replayDelete([detail, detail, menu, menu, after], actor);
        const result = await deleteOwn(r.s, d, undefined, undefined, selfSource);
        assert.equal(result.noop, undefined);
        assert.deepEqual(result.evidence, { deletedId: root.id, ownerVerified: true });
        assert.deepEqual(r.actions, [`tap ${moreSelector}`, 'intent ', 'tap label=删除']);
        assert.equal(taps(r.actions, moreSelector), 1);
        assert.equal(taps(r.actions, 'label=删除'), 1);
        assert.equal(intents(r.actions), 1);
        assert.equal(r.reads(), 5);
        assert.equal(r.left(), 0);
        assert.equal(r.s.submitted, true);
    }
});

test('deleteOwn: 未核实本人来源或 More 不稳定时不开菜单不提交', async () => {
    const actor = `m${hex(4)}`;
    const root = rootFixture(actor);
    const selfSource = profileView(root, actor);
    const detail = detailView(root, actor);
    const d = detailOf(root, detail);
    const other = `o${hex(4)}`;

    let r = replayDelete([], actor, { beforeSubmit: false });
    await assert.rejects(deleteOwn(r.s, d, undefined, undefined, selfSource), /未取得一次性删除授权/);
    assert.deepEqual(r.actions, []);
    assert.equal(r.reads(), 0);

    r = replayDelete([], actor, { submitted: true });
    await assert.rejects(deleteOwn(r.s, d, undefined, undefined, selfSource), /未取得一次性删除授权/);
    assert.deepEqual(r.actions, []);
    assert.equal(r.reads(), 0);

    r = replayDelete([], actor);
    await assert.rejects(deleteOwn(r.s, d, undefined, undefined, undefined), /删除本人新帖必须从核实过的本人帖子页打开/);
    assert.deepEqual(r.actions, []);
    assert.equal(r.reads(), 0);

    const wrongHandleTarget = { ...d.target, handle: other };
    const wrongHandle = { ...d, target: wrongHandleTarget, snapshot: { ...d.snapshot, post: wrongHandleTarget } };
    r = replayDelete([], actor);
    await assert.rejects(deleteOwn(r.s, wrongHandle, undefined, undefined, selfSource), /删除本人新帖必须从核实过的本人帖子页打开/);
    assert.deepEqual(r.actions, []);
    assert.equal(r.reads(), 0);

    const parentId = statusId();
    const parentTarget = { ...d.target, parentId };
    const withParent = { ...d, target: parentTarget, snapshot: { ...d.snapshot, post: parentTarget } };
    r = replayDelete([], actor);
    await assert.rejects(deleteOwn(r.s, withParent, undefined, undefined, selfSource), /删除本人新帖必须从核实过的本人帖子页打开/);
    assert.deepEqual(r.actions, []);
    assert.equal(r.reads(), 0);

    const wrongProfile = profileView(root, other);
    r = replayDelete([], actor);
    await assert.rejects(deleteOwn(r.s, d, undefined, undefined, wrongProfile), /无法确认本账号的帖子页/);
    assert.deepEqual(r.actions, []);
    assert.equal(r.reads(), 0);

    for (const opts of [{ edit: false }, { postsSelected: false }]) {
        const profile = profileView(root, actor, opts);
        r = replayDelete([], actor);
        await assert.rejects(deleteOwn(r.s, d, undefined, undefined, profile), /无法确认本账号的帖子页/);
        assert.deepEqual(r.actions, []);
        assert.equal(r.reads(), 0);
    }

    const focusedProfile = page(...selfSource.nodes, el('', 600, { id: `focus-${hex(3)}`, focused: true }));
    r = replayDelete([], actor);
    await assert.rejects(deleteOwn(r.s, d, undefined, undefined, focusedProfile), /有未知弹层或编辑器/);
    assert.deepEqual(r.actions, []);
    assert.equal(r.reads(), 0);

    const emptyProfile = profileView(root, actor, { rows: [] });
    r = replayDelete([], actor);
    await assert.rejects(deleteOwn(r.s, d, undefined, undefined, emptyProfile), /本人帖子页没有同一条新帖/);
    assert.deepEqual(r.actions, []);
    assert.equal(r.reads(), 0);

    const sameStackDetail = detailView(root, actor, { backId: `profile-back-${root.suffix}` });
    const sameStack = detailOf(root, sameStackDetail);
    r = replayDelete([], actor);
    await assert.rejects(deleteOwn(r.s, sameStack, undefined, undefined, selfSource), /没有独立的本人帖子详情栈/);
    assert.deepEqual(r.actions, []);
    assert.equal(r.reads(), 0);

    const noMoreDetail = detailView(root, actor, { includeMore: false });
    const noMore = detailOf(root, noMoreDetail);
    r = replayDelete([noMoreDetail, noMoreDetail], actor);
    await assert.rejects(deleteOwn(r.s, noMore, undefined, undefined, selfSource), /没有稳定且归属明确的主帖更多按钮/);
    assert.deepEqual(r.actions, []);
    assert.equal(r.reads(), 2);
    assert.equal(r.left(), 0);
    assert.equal(r.s.submitted, false);

    for (const [label, first, second] of [
        ['More frame 变化', detailView(root, actor), detailView(root, actor, { moreFrame: { x: 328, y: 68, w: 44, h: 28 } })],
        ['More id 变化', detailView(root, actor), detailView(root, actor, { moreId: `more-other-${hex(3)}` })],
    ] as const) {
        const target = detailOf(root, first);
        r = replayDelete([first, second], actor);
        await assert.rejects(deleteOwn(r.s, target, undefined, undefined, selfSource), /没有稳定且归属明确的主帖更多按钮/, label);
        assert.deepEqual(r.actions, []);
        assert.equal(r.reads(), 2);
        assert.equal(r.left(), 0);
        assert.equal(r.s.submitted, false);
    }

    const changedStack = detailView(root, actor, { backId: `other-back-${hex(3)}` });
    r = replayDelete([changedStack], actor);
    await assert.rejects(deleteOwn(r.s, d, undefined, undefined, selfSource), /详情视图栈已更换/);
    assert.deepEqual(r.actions, []);
    assert.equal(r.reads(), 1);
    assert.equal(r.left(), 0);
});

test('deleteOwn: 第一层菜单、弹层缺项与意图后确认变化均不提交', async () => {
    const { actor, selfSource, detail, d, app } = deleteFixture();
    const full = dialogNodes(app.id, { kind: 'post' });
    const extraNode = el('额外', 500, { id: `extra-${hex(3)}`, role: 'button', label: '额外', parent: full.container.id,
        frame: { x: 56, y: 360, w: 100, h: 24 } });
    const firstLevel = page(...detail.nodes, el('删除', 420, { id: `first-${hex(3)}`, role: 'button', label: '删除',
        parent: app.id, frame: { x: 200, y: 420, w: 120, h: 36 } }));
    const badMenus: [string, View][] = [
        ['无弹层菜单', detail],
        ['第一层删除按钮', firstLevel],
        ['缺少 cancel', page(...detail.nodes, ...full.nodes.filter(n => n !== full.cancel))],
        ['缺少 prompt', page(...detail.nodes, ...full.nodes.filter(n => n !== full.prompt))],
        ['缺少 confirm', page(...detail.nodes, ...full.nodes.filter(n => n !== full.confirm))],
        ['额外未知节点', page(...detail.nodes, ...full.nodes, extraNode)],
        ['错误回复提示', page(...detail.nodes, ...dialogNodes(app.id, { kind: 'post', prompt: '删除这条回复？' }).nodes)],
        ['背景变化', page(...detail.nodes.map(n => n.identifier === 'TweetDetailsFooter' ? { ...n, value: 'changed' } : n),
            ...full.nodes)],
    ];
    for (const [label, badMenu] of badMenus) {
        const r = replayDelete([detail, detail, badMenu], actor);
        await assert.rejects(deleteOwn(r.s, d, undefined, undefined, selfSource),
            /没有独立且归属明确的删除确认；未点第一层删除/, label);
        assert.deepEqual(r.actions, ['tap label=更多操作'], label);
        assert.equal(intents(r.actions), 0, label);
        assert.equal(taps(r.actions, 'label=删除'), 0, label);
        assert.equal(r.s.submitted, false, label);
        assert.equal(r.reads(), 3, label);
        assert.equal(r.left(), 0, label);
    }

    const good = page(...detail.nodes, ...full.nodes);
    const freshMenus: [string, View, RegExp][] = [
        ['confirm id 变化', page(...detail.nodes,
            ...dialogNodes(app.id, { kind: 'post', confirmId: `confirm-other-${hex(3)}` }).nodes),
        /记录意图后删除确认或其归属已变化/],
        ['confirm 标签变化', page(...detail.nodes,
            ...dialogNodes(app.id, { kind: 'post', confirm: 'Delete' }).nodes),
        /记录意图后删除确认或其归属已变化/],
        ['意图后多出节点', page(...detail.nodes, ...full.nodes, extraNode),
        /没有独立且归属明确的删除确认/],
    ];
    for (const [label, freshMenu, reason] of freshMenus) {
        const r = replayDelete([detail, detail, good, freshMenu], actor);
        await assert.rejects(deleteOwn(r.s, d, undefined, undefined, selfSource), reason, label);
        assert.deepEqual(r.actions, ['tap label=更多操作', 'intent '], label);
        assert.equal(intents(r.actions), 1, label);
        assert.equal(taps(r.actions, 'label=删除'), 0, label);
        assert.equal(r.s.submitted, false, label);
        assert.equal(r.reads(), 4, label);
        assert.equal(r.left(), 0, label);
    }
});

test('deleteOwn: 提交后墓碑缺失、仍为原页、错账号或错栈均判失败且不重试', async () => {
    const { actor, root, selfSource, detail, d, menu } = deleteFixture();
    const header = el('帖子', 71, { id: `header-${hex(3)}`, role: 'header', frame: { x: 80, y: 71, w: 80, h: 26 } });
    const wrongProfile = page(...tombstoneAfter(selfSource, root.id).nodes, header);
    const wrongStack = page(...tombstoneAfter(selfSource, root.id).nodes.map(n =>
        n.identifier === 'NavigationBackButton' ? { ...n, id: `other-back-${hex(3)}` } : n));
    const cases: [string, View, RegExp][] = [
        ['仍是原页面', selfSource, /删除后无法核对同一页面上下文/],
        ['回复墓碑用于帖子', tombstoneAfter(selfSource, root.id, { markerText: '你已删除这条回复' }),
            /删除后无法核对同一页面上下文/],
        ['缺少墓碑子节点', tombstoneAfter(selfSource, root.id, { marker: null }),
            /删除后无法核对同一页面上下文/],
        ['删除后账号变化', wrongProfile, /无法确认本账号的帖子页/],
        ['删除后详情栈变化', wrongStack, /删除后无法核对同一页面上下文/],
    ];
    for (const [label, after, reason] of cases) {
        const r = replayDelete([detail, detail, menu, menu, after], actor);
        await assert.rejects(deleteOwn(r.s, d, undefined, undefined, selfSource), reason, label);
        assert.deepEqual(r.actions, ['tap label=更多操作', 'intent ', 'tap label=删除'], label);
        assert.equal(taps(r.actions, 'label=更多操作'), 1, label);
        assert.equal(taps(r.actions, 'label=删除'), 1, label);
        assert.equal(intents(r.actions), 1, label);
        assert.equal(r.s.submitted, true, label);
        assert.equal(r.reads(), 5, label);
        assert.equal(r.left(), 0, label);
    }
});
