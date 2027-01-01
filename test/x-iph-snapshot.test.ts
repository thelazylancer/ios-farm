import assert from 'node:assert/strict';
import { test } from 'node:test';
import sharp from 'sharp';
import { blockingNotice, composerEvidence, followState, homeFromTree, isLocked, isVideoPlayer, otherPostFromTree, parsePostLabel, profileFromTree, accountFromDrawer } from '../src/x/device/iph-snapshot.js';
import type { IphElement as Node, IphReply } from '../src/x/device/iph-client.js';
import { comment, comments, follow, like, profile, reply } from '../src/x/device/iph-flow.js';
import { cardControl, PageSession, type Phone, type View } from '../src/x/device/iph-screen.js';
import { anchor, back as navigateBack, browse, dwellOnCard, openDetail, profileJourney, returnFromProfile, returnStack, verifiedHome, type Detail } from '../src/x/device/iph-navigation.js';
import { cardAction, createdAfterSubmit, profileComment, proveParent } from '../src/x/device/iph-interactions.js';
import { currentAction } from '../src/x/device/iph-current.js';
import { parsePageCommand } from '../src/x/page-command.js';

test('他人主页卡片直达评论显式指定父帖，不能借用别的入口或来源', () => {
    const command = { action: 'comment', source: 'profile', via: 'card', postId: '1000000000000000001',
        handle: 'root', configRevision: 2, text: '你好！' };
    assert.deepEqual(parsePageCommand(command), command);
    assert.throws(() => parsePageCommand({ ...command, source: 'detail' }));
    assert.throws(() => parsePageCommand({ ...command, originId: '1000000000000000002' }));
    assert.throws(() => parsePageCommand({ ...command, via: undefined }));
});

// Redacted 393×852 AX layout: merged status labels, detail.value, separate drawer and editor identities.
const rootId = '1000000000000000001', parentId = '1000000000000000002', nextId = '1000000000000000003';
function el(label: string, y: number, opts: Partial<Node> = {}): Node {
    return { id: label, role: 'button', identifier: '', label, value: '', enabled: true, selected: false, onScreen: true,
        frame: { x: 9, y, w: 100, h: 26 }, ...opts };
}
function cell(identifier: string, label: string, y: number) {
    return el(label, y, { id: identifier, role: 'text', identifier, frame: { x: 0, y, w: 393, h: 110 } });
}
const forYou = el('为你推荐', 113, { selected: true });
const tab = el('主页 标签', 769, { identifier: 'Timelines_tab', role: 'text', selected: true });
const dash = el('账号菜单', 65, { identifier: 'NavigationBarDashButton', value: 'Display name' });
const fab = el('撰写帖子', 704, { identifier: 'FabComposeButton' });

test('AX 去除徽章、时间、计数与媒体后缀；保留正文中的视频、句号以及无文字媒体', () => {
    assert.deepEqual(parsePostLabel('漫书。 已验证。 我终于明白，为什么有些人即使开着车， 也未必比别人走得更远。 视频。 时长 16秒钟。 9 小时前。 37 回复。 11 个转帖。 195 喜欢。 11万 次查看'),
        { author: '漫书', text: '我终于明白，为什么有些人即使开着车， 也未必比别人走得更远', media: '视频' });
    assert.deepEqual(parsePostLabel('作者🔥。 收获满满，666。 5 张图片。 20 小时前。 1226 回复。'), { author: '作者🔥', text: '收获满满，666', media: '5 张图片' });
    assert.deepEqual(parsePostLabel('⋆。 视频。 时长 6秒钟。 18 小时前。'), { author: '⋆', text: '', media: '视频' });
    assert.equal(parsePostLabel('A。 视频剪辑。 这是图片吗？ 视频。 时长 3秒钟。 1 小时前。')?.text, '视频剪辑。 这是图片吗？');
    assert.deepEqual(parsePostLabel('作者。 正文... 视频。 时长 39秒钟。 18 小时前。 23 回复。'), { author: '作者', text: '正文...', media: '视频', truncated: true });
    assert.equal(parsePostLabel('作者。 我想看... 视频。 3 小时前。')?.text, '我想看... 视频');
    assert.equal(parsePostLabel('A。 头像中的故事… 显示更多。 1 小时前。')?.truncated, true);
    assert.equal(parsePostLabel('Example. Verified. Make a video. Video. 2 hours ago. 12 likes')?.text, 'Make a video');
});

test('置顶帖的作者在置顶标记之后，最新版本提示只在时间后作为元数据', () => {
    assert.deepEqual(parsePostLabel('已置顶。 Rowan。 已验证。 正文内容。 2026年10月12日。 这是该帖子的最新版本。 45 回复。 21 个转帖。 80 喜欢。 1万 次查看'),
        { author: 'Rowan', text: '正文内容' });
    assert.deepEqual(parsePostLabel('Rowan。 已置顶。 这是该帖子的最新版本。 1 天前。 12 回复'),
        { author: 'Rowan', text: '已置顶。 这是该帖子的最新版本' });
    assert.equal(parsePostLabel('已置顶。 Rowan。 2026年10月12日。 这是该帖子的最新版本。 45 回复'), null);
});

test('混合语言卡片正文末的英文句号后可接中文时间，正文里的相似短语不能删除', () => {
    assert.deepEqual(parsePostLabel('作者。 First. Next. 1 天前。 12 回复。 4.1万 喜欢'),
        { author: '作者', text: 'First. Next.' });
    assert.equal(parsePostLabel('作者。 First. 1 天前。 2 小时前。 12 回复')?.text, 'First. 1 天前');
    assert.equal(parsePostLabel('作者。 First. 1 天前发生的事。 2 小时前。 12 回复')?.text, 'First. 1 天前发生的事');
    assert.equal(parsePostLabel('作者。 First. 1 天前')?.text, 'First. 1 天前');
});

test('只有明确的同账号关注控件可以证明状态，私信、缺失和异账号按钮不行', () => {
    for (const label of ['私信', 'Message', 'Message @root'])
        assert.equal(followState(el(label, 126), 'root'), 'absent');
    assert.equal(followState(undefined, 'root'), 'absent');
    assert.equal(followState(el('关注', 126, { identifier: 'FollowButton' }), 'root'), 'follow');
    assert.equal(followState(el('正在关注 @root', 126), 'root'), 'following');
    assert.equal(followState(el('Following @root', 126), 'root'), 'following');
    assert.equal(followState(el('Following @other', 126), 'root'), 'absent');
});

test('For You 不过滤主题；只在连续滑动中承认收起的标签，广告单独标记', () => {
    const rows = [cell(rootId, 'T。 已验证。 杭州滨湖出现车撞人事件。 视频。', 157), cell(parentId, '漫书。 我终于明白。 视频。 9 小时前。', 600)];
    const snapshot = homeFromTree([dash, forYou, tab, ...rows]);
    assert.equal(snapshot.page, 'home');
    assert.equal(snapshot.forYou, true);
    assert.deepEqual(snapshot.posts.map(p => [p.id, p.text]), [[rootId, '杭州滨湖出现车撞人事件'], [parentId, '我终于明白']]);
    assert.equal(homeFromTree([...rows, fab]).page, 'unknown');
    assert.equal(homeFromTree([...rows, fab], true).page, 'home');
    assert.equal(homeFromTree([tab, { ...forYou, selected: false }, el('正在关注', 113, { selected: true }), ...rows], true).forYou, false);
    assert.equal(parsePostLabel('Ad Co。 Demo。 图片。 推荐。 2026年10月1日。 9 喜欢')?.promoted, true);
});

test('账号菜单显示名不能充当 handle；需要独立侧栏双重证据', () => {
    assert.equal(accountFromDrawer([dash]), null);
    const drawer = [el('账号菜单', 71, { identifier: 'TUIAvatarImageView.123', value: 'me' }), el('⁦‪@me‬⁩', 144),
        el('0 正在关注', 174, { identifier: 'ProfileHeaderFollowing' }), el('0 关注者', 174, { identifier: 'ProfileHeaderFollowers' }), el('个人资料', 214)];
    assert.equal(accountFromDrawer(drawer), 'me');
    assert.equal(accountFromDrawer([...drawer, el('@maybe', 150)]), null);
});

test('个人主页选帖回复受限：识别混合语言提示，不把正文认成弹窗', () => {
    const notice = [el('Who can reply?', 694, { role: 'header' }),
        el('', 730, { role: 'text', value: '只有部分账号可以回复。' }), el('收到了', 772), el('查看对话', 772)];
    assert.equal(blockingNotice(notice), '此帖仅允许部分账号回复');
    assert.equal(blockingNotice([cell(rootId, '作者。 只有部分账号可以回复。', 200)]), null);
});

const back = el('返回', 67, { identifier: 'NavigationBackButton', id: 'back' });
const header = el('帖子', 71, { role: 'header' });
const field = el('', 727, { role: 'text', value: '发布你的回复', id: 'inline' });
const rootButton = el('回复', 240, { identifier: 'StatusReplyButton' });
const parent = cell(parentId, '评论作者。 评论正文。 3 小时前。 3 喜欢', 300);
const another = cell(nextId, '另一个人。 另一个评论', 450);
const caption = el('评论正文', 332, { role: 'text', identifier: 'StatusText' });
const avatar = el('头像', 312, { identifier: 'StatusAvatarButton' });
const parentButton = el('回复', 370, { identifier: 'StatusReplyButton', frame: { x: 20, y: 370, w: 30, h: 20 } });
const sentence = '原样发送，有标点。';
const view = (nodes: Node[]): View => ({ nodes, screen: { width: 393, height: 852 }, image: Buffer.alloc(0) });
function detail(extras: Node[] = [], following = false, who = 'root', name = '主帖作者', body = '主帖正文') {
    return view([{ ...back, id: `back-${who}` }, header, el(`头像。 @${who}`, 125, { frame: { x: 9, y: 125, w: 44, h: 44 } }),
        el(`${name}。 @${who}。 已验证`, 125, { frame: { x: 57, y: 125, w: 100, h: 44 } }),
        el(following ? '正在关注' : '关注', 126, { identifier: 'FollowButton', frame: { x: 326, y: 126, w: 50, h: 24 } }),
        el('', 192, { role: 'text', value: body }), field, ...extras]);
}
function start(v = detail()): Detail {
    const snapshot = otherPostFromTree(v.nodes);
    const target = { ...snapshot.post!, id: rootId };
    return { view: v, target, snapshot: { ...snapshot, post: target }, anchor: 'back-root:inline' };
}
const mainCard = cell(rootId, '主帖作者。 主帖正文。 8 小时前。 3 喜欢', 205);
const mainCaption = el('主帖正文', 238, { identifier: 'StatusText', role: 'text' });
const feed = (...nodes: Node[]) => view([dash, forYou, fab, tab, mainCard, mainCaption, ...nodes]);
const done = (outcome = 'done'): IphReply => ({ ok: outcome === 'done', outcome, sent: outcome === 'done', elements: [], errorCode: '', errorMessage: '' });
function replay(screens: View[], outcomes: IphReply[] = []) {
    const actions: string[] = [];
    const act = async (a: string) => { actions.push(a); return outcomes.shift() ?? done(); };
    const phone: Phone = {
        tap: selector => act(`tap ${selector}`), type: text => act(`type ${text}`), escape: () => act('esc'),
        scroll: (direction, selector) => act(`scroll ${direction} ${selector}`),
        custom: (id, pid, name) => act(`custom ${id} ${pid} ${name}`),
        likeRow: (id, pid, name) => act(`likeRow ${id} ${pid} ${name}`),
        read: async () => assert.fail('意外裸读'), screenshot: async () => assert.fail('意外截图'),
    };
    class Replay extends PageSession {
        override now() { return Number((BigInt(nextId) >> 22n) + 1288834974657n) + (this.submitted ? 500 : -500); }
        override async originalVisible() { return true; } // Pixel checks have separate Vision fixtures.
        override async wait(_ms: number) { this.options.signal.throwIfAborted(); }
        override async view() { const v = screens.shift(); assert.ok(v, '未预期的读取'); return v; }
    }
    const s = new Replay(phone, { expectedHandle: 'me', appVersion: '12.46', signal: new AbortController().signal,
        beforeSubmit: async text => { actions.push(`intent ${text}`); } });
    return { s, actions };
}

test('侧栏双重身份核验后只按一次 Esc，错号、焦点输入或未关闭不再触摸', async () => {
    const drawer = view([el('账号菜单', 71, { identifier: 'TUIAvatarImageView.123', value: 'me' }), el('@me', 144),
        el('0 正在关注', 174, { identifier: 'ProfileHeaderFollowing' }), el('0 关注者', 174, { identifier: 'ProfileHeaderFollowers' }),
        el('个人资料', 214), { ...tab, frame: { ...tab.frame, x: 320.3 } }]);
    const p = replay([drawer, feed()]);
    assert.ok(homeFromTree((await verifiedHome(p.s, feed())).nodes).forYou);
    assert.deepEqual(p.actions, ['tap id=NavigationBarDashButton', 'esc']);
    const stuck = replay([drawer, drawer]);
    await assert.rejects(verifiedHome(stuck.s, feed()));
    assert.deepEqual(stuck.actions, p.actions);
    for (const extra of [el('@other', 160), el('输入', 170, { focused: true, role: 'text_field' })]) {
        const bad = replay([view([...drawer.nodes, extra])]);
        await assert.rejects(verifiedHome(bad.s, feed()));
        assert.deepEqual(bad.actions, ['tap id=NavigationBarDashButton']);
    }
});

test('合并行只有打开动作能使用状态 ID，不能把整行当成心形、气泡或头像', async () => {
    const clipped = view([dash, forYou, tab, { ...mainCard, frame: { ...mainCard.frame, y: 620, h: 281 } }]);
    const hidden = replay([clipped]);
    await assert.rejects(openDetail(hidden.s, clipped, rootId, 'root'), /无法排除隐藏媒体/);
    assert.deepEqual(hidden.actions, []);
    const merged = view([dash, forYou, tab, mainCard]);
    const p = replay([merged, detail()]);
    assert.equal((await openDetail(p.s, merged, rootId, 'root')).target.id, rootId);
    assert.deepEqual(p.actions, [`tap id=${rootId}`]);
    for (const kind of ['like', 'comment', 'avatar'] as const) {
        assert.throws(() => cardControl(merged, rootId, kind), /独立控件/);
    }
    const duplicate = view([...merged.nodes, mainCard]);
    assert.throws(() => cardControl(duplicate, rootId, 'caption'), /不唯一/);
    const unchanged = replay([merged, merged]);
    await assert.rejects(openDetail(unchanged.s, merged, rootId, 'root'));
    assert.deepEqual(unchanged.actions, p.actions);
    const player = view([el('关闭', 69, { identifier: 'CloseButton' }), el('视频进度控制', 664)]);
    const wrong = replay([merged, player, player, merged]);
    await assert.rejects(openDetail(wrong.s, merged, rootId, 'root'), /已关闭并复核来源/);
    assert.deepEqual(wrong.actions, [`tap id=${rootId}`, 'tap id=CloseButton']);
});

test('当前首页留读和打开遇到折叠卡片直接跳过，不按、不等、不换帖', async () => {
    const merged = view([dash, forYou, tab, { ...mainCard, pid: 44 }]);
    const marked = view([dash, forYou, tab, cell(rootId, '主帖作者。 这是一段未完成的正文… 显示更多。 3 喜欢', 205)]);
    for (const action of ['dwell', 'open', 'preview', 'openReply', 'comment']) {
        const command = parsePageCommand({ start: 'current', action, source: 'home', configRevision: 1, postId: rootId,
            ...(action === 'dwell' ? { dwellMs: 1200 } : { handle: 'root' }), ...(action === 'comment' ? { text: sentence } : {}) });
        for (const card of [marked, merged]) {
            const p = replay([card, card]);
            p.s.hasVisibleShowMore = async () => card === merged;
            p.s.wait = async () => assert.fail('不应留读折叠帖');
            const result = await currentAction(p.s, command);
            assert.match(result.noop ?? '', /折叠/);
            assert.deepEqual(result.evidence, { postId: rootId, skipped: 'folded' });
            assert.deepEqual(p.actions, []);
        }
    }
});

test('留读原地展开 AX 已含全文的卡片，只按一次且不进入详情', async () => {
    const merged = (h: number) => view([dash, forYou, tab, { ...mainCard, pid: 44, frame: { ...mainCard.frame, h } }]);
    const start = merged(251), expanded = merged(292);
    const target = homeFromTree(start.nodes).posts[0]!;
    const p = replay([start, expanded, expanded]);
    p.s.hasVisibleShowMore = async v => v === start;
    const waits: number[] = [];
    p.s.wait = async ms => { waits.push(ms); };
    assert.equal((await dwellOnCard(p.s, start, target, 1000)).post.id, rootId);
    assert.deepEqual(p.actions, [`tap id=${rootId}`]);
    assert.deepEqual(waits, [850, 1000]);
    for (const landed of [start, detail(), merged(249)]) {
        const bad = replay([start, landed]);
        bad.s.hasVisibleShowMore = async v => v === start;
        await assert.rejects(dwellOnCard(bad.s, start, target, 1000), /展开/);
        assert.deepEqual(bad.actions, p.actions);
    }
    const normal = replay([start, start]);
    normal.s.hasVisibleShowMore = async () => false;
    await dwellOnCard(normal.s, start, target, 1000);
    assert.deepEqual(normal.actions, []);
});

test('只读打开：长帖先在首页展开，再按同一张卡进入详情', async () => {
    const row = { ...mainCard, pid: 44, frame: { ...mainCard.frame, h: 251 } };
    const collapsed = view([dash, forYou, tab, row]);
    const expanded = view([dash, forYou, tab, { ...row, frame: { ...row.frame, h: 292 } }]);
    const p = replay([collapsed, expanded, expanded, detail()]);
    p.s.hasVisibleShowMore = async (v: View) => v === collapsed;
    const opened = await openDetail(p.s, collapsed, rootId, 'root', undefined, { expandHomeText: true });
    assert.equal(opened.target.id, rootId);
    assert.deepEqual(p.actions, [`tap id=${rootId}`, `tap id=${rootId}`]);
    assert.deepEqual(p.s.trace, [`expand:home:${rootId}`, `detail:${rootId}`]);

    for (const [landed, showsMore, enabled, refreshed] of [
        [collapsed, true, true, expanded], // unchanged Press
        [expanded, false, true, expanded], // grew, but no visible expansion link
        [expanded, true, false, expanded], // not a read-only opt-in
        [view([dash, forYou, tab, { ...row, pid: 55, frame: { ...row.frame, h: 292 } }]), true, true, expanded],
        [view([dash, forYou, tab, { ...row, identifier: nextId, frame: { ...row.frame, h: 292 } }]), true, true, expanded],
        [expanded, true, true, collapsed], // layout changed again before the second press
    ] as const) {
        const stopped = replay([collapsed, landed, refreshed]);
        stopped.s.hasVisibleShowMore = async (v: View) => showsMore && v === collapsed;
        await assert.rejects(openDetail(stopped.s, collapsed, rootId, 'root', undefined, { expandHomeText: enabled }),
            /未进入帖子详情|目标已移动/);
        assert.deepEqual(stopped.actions, [`tap id=${rootId}`]);
    }
});

test('视频和翻译卡片仍可读取，但不从首页、个人页或评论行进入详情', async () => {
    for (const [metadata, reason] of [
        ['视频', /视频/], ['影片', /视频/], ['Video', /视频/], ['时长 16秒钟', /视频/], ['Duration: 01:22', /视频/],
        ['查看原文', /翻译/], ['Show original', /翻译/],
    ] as const) {
        const label = `${mainCard.label}。 ${metadata}`;
        const row = cell(rootId, label, 200);
        const home = view([dash, forYou, tab, row]);
        assert.equal(homeFromTree(home.nodes).posts.length, 1);
        const p = replay([home]);
        await assert.rejects(openDetail(p.s, home, rootId, 'root'), reason);
        assert.deepEqual(p.actions, []);
        assert.throws(() => cardControl(view([...visitor('visitor').nodes, cell(rootId, label, 590)]), rootId, 'caption'), reason);
        assert.throws(() => cardControl(detail([{ ...row, identifier: parentId }]), parentId, 'caption'), reason);
    }
    const banner = el('查看原文', 235);
    assert.throws(() => cardControl(feed(banner), rootId, 'caption'), /翻译/);
    assert.doesNotThrow(() => cardControl(feed(el('查看原文', 510)), rootId, 'caption'));
    const normal = view([dash, forYou, tab, mainCard]);
    assert.equal(cardControl(normal, rootId, 'caption').selector, `id=${rootId}`);
    const uncertain = replay([normal]);
    uncertain.s.originalVisible = async () => false;
    await assert.rejects(openDetail(uncertain.s, normal, rootId, 'root'), /原文/);
    assert.deepEqual(uncertain.actions, []);
});

test('译文卡按同一状态 ID 打开详情，不要求显示原文；错作者不进入后续操作', async () => {
    const translated = view([dash, forYou, tab, mainCard, el('翻译自英语', 235)]);
    const p = replay([translated, detail()]);
    p.s.originalVisible = async () => false;
    p.s.translatedVisible = async (_v, _row, author, handle) => author === '主帖作者' && handle === 'root';
    assert.equal((await openDetail(p.s, translated, rootId, 'root', undefined, { allowTranslatedText: true })).target.id, rootId);
    assert.deepEqual(p.actions, [`tap id=${rootId}`]);

    const wrong = replay([translated]);
    wrong.s.originalVisible = p.s.originalVisible;
    wrong.s.translatedVisible = p.s.translatedVisible;
    await assert.rejects(openDetail(wrong.s, translated, rootId, 'other', undefined, { allowTranslatedText: true }), /截图/);
    assert.deepEqual(wrong.actions, []);

    const after = detail();
    const unproven = replay([translated, view(after.nodes.map(node => node.value === '主帖正文' ? { ...node, value: '另一种显示正文' } : node))]);
    unproven.s.originalVisible = p.s.originalVisible;
    unproven.s.translatedVisible = p.s.translatedVisible;
    await assert.rejects(openDetail(unproven.s, translated, rootId, 'root', undefined, { allowTranslatedText: true }), /详情页对不上/);
    assert.deepEqual(unproven.actions, [`tap id=${rootId}`]);
});

test('合并评论的实名 AX 动作直达指定评论者；只退一层且不误走整行 Press', async () => {
    const name = '查看帖子作者的个人资料';
    const source = detail([{ ...parent, pid: 44, customActions: ['回复', name] }]);
    const account = visitor('visitor');
    const p = replay([source, account, account, source]);
    const visit = await profile(p.s, start(source), 'visitor', parentId);
    assert.equal((await returnFromProfile(p.s, visit)).target.id, rootId);
    assert.deepEqual(p.actions, [`custom ${parentId} 44 ${name}`, 'tap id=NavigationBackButton']);
    for (const wrong of [replay([source, visitor('someone')]), replay([source], [done('unknown')])]) {
        await assert.rejects(profile(wrong.s, start(source), 'visitor', parentId));
        assert.deepEqual(wrong.actions, [p.actions[0]]);
    }
});

test('首页合并行预演直接执行回复；核对收件人及原卡，不进详情、不发送、不补点', async () => {
    const row = { ...mainCard, pid: 44, customActions: ['喜欢', '回复'] };
    const home = view([dash, forYou, tab, row]);
    const p = replay([home, editor(), home]);
    const result = await cardAction(p.s, home, rootId, 'root', 'preview');
    assert.deepEqual(result.evidence, { preview: true, parentId: rootId, empty: true, cancelled: true });
    assert.deepEqual(p.actions, [`custom ${rootId} 44 回复`, 'tap label=取消']);
    for (const bad of [replay([home, editor('已有草稿')]), replay([home, editor('', '回复 @other')]),
        replay([home], [done('unknown')]), replay([home, editor('', '回复 @root', 'someone')])]) {
        await assert.rejects(cardAction(bad.s, home, rootId, 'root', 'preview'));
        assert.deepEqual(bad.actions, [p.actions[0]]);
    }
    for (const next of [{ ...row, customActions: [] }, { ...row, customActions: ['回复', 'Reply'] },
        { ...row, pid: 45 }, { ...row, label: '别人。 主帖正文。' }]) {
        const changed = replay([view([dash, forYou, tab, next])]);
        await assert.rejects(cardAction(changed.s, home, rootId, 'root', 'preview'));
        assert.deepEqual(changed.actions, []);
    }
    const lost = replay([home, editor(), feed(another)]);
    lost.s.options.expectedHandle = 'root';
    await assert.rejects(cardAction(lost.s, home, rootId, 'root', 'preview'));
    assert.deepEqual(lost.actions, []);
    const moved = replay([home, editor(), view([dash, forYou, tab, another])]);
    await assert.rejects(cardAction(moved.s, home, rootId, 'root', 'preview'));
    assert.deepEqual(moved.actions, p.actions);
});

test('合并评论走评论线程 → 作者控件 → 主页，必须两次后退并核对原评论', async () => {
    const source = detail([parent]);
    const thread = detail([], false, 'visitor', '评论作者', '评论正文');
    const account = visitor('visitor');
    const setup = (end: View) => replay([source, source, thread, account, account, thread, end]);
    const p = setup(source);
    const visit = await profile(p.s, start(source), 'visitor', parentId);
    assert.equal((await returnFromProfile(p.s, visit)).target.id, rootId);
    assert.deepEqual(p.actions, [`tap id=${parentId}`, 'tap label="评论作者。 @visitor。 已验证"',
        'tap id=NavigationBackButton', 'tap id=NavigationBackButton']);
    const lost = setup(detail([another]));
    await assert.rejects(returnFromProfile(lost.s, await profile(lost.s, start(source), 'visitor', parentId)), /没有回到刚才那条评论/);
    const wrongThread = replay([source, source, detail([], false, 'other', '评论作者', '评论正文')]);
    await assert.rejects(profile(wrongThread.s, start(source), 'visitor', parentId));
    assert.deepEqual(wrongThread.actions, [`tap id=${parentId}`]);
});

test('follow: 同一账号真实状态变化；不反向操作；未生效或按钮消失不能算成功', async () => {
    const phone = replay([detail(), detail(), detail([], true)]);
    assert.equal((await follow(phone.s, start())).noop, undefined);
    assert.deepEqual(phone.actions, ['intent ', 'tap id=FollowButton']);
    const already = replay([detail([], true)]);
    assert.equal((await follow(already.s, start(detail([], true)))).noop, '已经关注');
    assert.deepEqual(already.actions, []);
    const unchanged = replay([detail(), detail(), detail(), detail(), detail()]);
    await assert.rejects(follow(unchanged.s, start()), /关注没有生效/);
    assert.equal(unchanged.actions.length, 2);
    const missing = view(detail().nodes.filter(n => n.identifier !== 'FollowButton'));
    await assert.rejects(follow(replay([detail(), detail(), missing, missing, missing]).s, start()));
});

test('follow: 私信只触发同一作者主页的独立读回，不是状态，也不会再提交', async () => {
    const replacement = view(detail().nodes.map(n => n.identifier === 'FollowButton'
        ? { ...n, identifier: '', label: '私信' } : n));
    const relation = (handle: string, label: string) => view(visitor(handle).nodes.map(n =>
        n.identifier === 'FollowButton' ? { ...n, label } : n));
    const following = relation('root', '正在关注');
    const profileTap = 'tap label="主帖作者。 @root。 已验证"';
    const p = replay([detail(), detail(), replacement, replacement, following, following, following, replacement]);
    assert.deepEqual((await follow(p.s, start())).evidence, { id: rootId, change: 'follow→following', readback: 'author-profile' });
    assert.deepEqual(p.actions, ['intent ', 'tap id=FollowButton', profileTap, 'tap id=NavigationBackButton']);
    const notFollowing = relation('root', '关注');
    for (const [first, second] of [[following, notFollowing], [notFollowing, notFollowing]]) {
        const mismatch = replay([detail(), detail(), replacement, replacement, first, second, second, replacement]);
        await assert.rejects(follow(mismatch.s, start()), /未独立确认已关注/);
        assert.deepEqual(mismatch.actions, p.actions);
    }
    const wrong = replay([detail(), detail(), replacement, replacement, relation('other', '正在关注')]);
    await assert.rejects(follow(wrong.s, start()), /账号与要点的人不一致/);
    assert.deepEqual(wrong.actions, p.actions.slice(0, 3));
});

test('like: 支持独立标签，已赞不得取消；unknown 后只记录一次意图一次点击', async () => {
    const unliked = detail([el('喜欢', 266)]), liked = detail([el('已赞', 266)]);
    const phone = replay([unliked, unliked, liked]);
    assert.equal((await like(phone.s, start(unliked))).noop, undefined);
    assert.deepEqual(phone.actions, ['intent ', 'tap label=喜欢']);
    const already = replay([liked]);
    assert.equal((await like(already.s, start(liked))).noop, '已经点过赞');
    assert.deepEqual(already.actions, []);
    const changed = replay([unliked, liked]);
    await assert.rejects(like(changed.s, start(unliked)), /记录意图后/);
    assert.deepEqual(changed.actions, ['intent ']);
    const uncertain = replay([unliked, unliked], [done('unknown')]);
    await assert.rejects(like(uncertain.s, start(unliked)), /未重发/);
    assert.equal(uncertain.s.submitted, true);
    assert.deepEqual(uncertain.actions, ['intent ', 'tap label=喜欢']);
});

function visitor(handle: string) {
    return view([back, el('@' + handle, 268, { role: 'text', identifier: 'ProfileHeaderSubtitle' }), el('帖子', 415, { selected: true }),
        el('关注 资料', 367, { identifier: 'FollowButton' }), cell(nextId, '作者。 个人主页帖。 6 喜欢', 459), tab]);
}
test('当前页指定目标只打开一次并停留；评论线程不伪造上级 ID，不经详情绕行作者页', async () => {
    const command = (source: string, action: string, args: object) => parsePageCommand({ source, action, start: 'current', configRevision: 1, ...args });
    const list = view(visitor('visitor').nodes.map(n => ({ ...n, pid: 44 })));
    const p = replay([list, list, detail([], false, 'visitor', '作者', '个人主页帖')]);
    await currentAction(p.s, command('profile', 'open', { postId: nextId, handle: 'visitor' }));
    assert.deepEqual(p.actions, [`tap id=${nextId}`]);
    const home = replay([feed(), feed(), detail()]);
    await currentAction(home.s, command('home', 'open', { postId: rootId, handle: 'root' }));
    assert.deepEqual(home.actions, ['tap id=StatusText']);
    const source = detail([parent, avatar]);
    const author = replay([source, source, visitor('visitor')]);
    const args = { commentId: parentId, commentHandle: 'visitor' };
    await currentAction(author.s, command('detail', 'profile', { handle: 'root', ...args }));
    assert.deepEqual(author.actions, ['tap id=StatusAvatarButton']);
    const thread = replay([source, source, detail([], false, 'visitor', '评论作者', '评论正文')]);
    const result = await currentAction(thread.s, command('detail', 'thread', args));
    assert.deepEqual(thread.actions, [`tap id=${parentId}`]);
    assert.equal((result.evidence as { id: string }).id, parentId);
    assert.equal((result.evidence as { parentId?: string }).parentId, undefined);
    const missing = replay([detail([parent]), detail([parent])]);
    await assert.rejects(currentAction(missing.s, command('detail', 'profile', { handle: 'root', ...args })));
    assert.deepEqual(missing.actions, []);
});

test('profile: 主帖作者行不是头像；指定评论头像与主帖分开，后退必须回到指定评论', async () => {
    const phone = replay([detail(), visitor('root'), visitor('root'), detail()]);
    const visit = await profile(phone.s, start(), 'root');
    assert.equal(visit.snapshot.posts?.[0]?.id, nextId);
    assert.equal((await returnFromProfile(phone.s, visit)).target.id, rootId);
    assert.deepEqual(phone.actions, ['tap label="主帖作者。 @root。 已验证"', 'tap id=NavigationBackButton']);
    const wrong = replay([detail(), visitor('root'), visitor('root'), view([forYou, tab, parent])]);
    await assert.rejects(returnFromProfile(wrong.s, await profile(wrong.s, start(), 'root')), /回到了主页，没有回到来源帖/);
    const source = detail([parent, avatar]);
    const fromComment = replay([source, visitor('visitor'), visitor('visitor'), detail([another])]);
    const second = await profile(fromComment.s, start(source), 'visitor', parentId);
    await assert.rejects(returnFromProfile(fromComment.s, second), /没有回到刚才那条评论/);
    assert.deepEqual(fromComment.actions, ['tap id=StatusAvatarButton', 'tap id=NavigationBackButton']);
});

test('资料页横幅位于返回键下方：只接受可见的白色左箭头，其他按钮遮挡仍拒绝', async () => {
    const banner = el('横幅照片', 0, { frame: { x: 0, y: 0, w: 393, h: 157.3 } });
    const nav = { ...back, frame: { x: 16, y: 67, w: 40, h: 40 } };
    const layer = visitor('visitor');
    const photo = async (path: string, disk = '#343037') => sharp(Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" width="393" height="852">
      <rect width="393" height="852" fill="#895f61"/><circle cx="36" cy="87" r="20" fill="${disk}"/>
      <path d="${path}" stroke="white" stroke-width="2" fill="none"/></svg>`)).removeAlpha().png().toBuffer();
    const current = { ...layer, nodes: [banner, nav, ...layer.nodes.slice(1)], image: await photo('M38 80 L31 87 L38 94') };
    const phone = replay([detail()]);
    await navigateBack(phone.s, current);
    assert.deepEqual(phone.actions, ['tap id=NavigationBackButton']);
    const tinted = { ...current, image: await photo('M38 80 L31 87 L38 94', '#886e78') };
    const rose = replay([detail()]);
    await navigateBack(rose.s, tinted);
    assert.deepEqual(rose.actions, ['tap id=NavigationBackButton']);
    for (const blocked of [{ ...current, image: await photo('M31 80 L38 87 L31 94') },
        { ...tinted, image: await photo('M31 80 L38 87 L31 94', '#886e78') },
        { ...tinted, image: await photo('M38 80 L31 87 L38 94', '#b8b8b8') },
        { ...tinted, nodes: [...tinted.nodes, el('头像', 55.7, { frame: { x: 13, y: 55.7, w: 72, h: 72 } })] },
        { ...current, nodes: [...current.nodes, { ...banner, label: '其他遮挡' }] },
        { ...current, nodes: [banner, nav] }]) {
        const bad = replay([]);
        await assert.rejects(navigateBack(bad.s, blocked));
        assert.deepEqual(bad.actions, []);
    }
});

function editor(value = '', recipients = '回复 @root', actor = 'me') {
    return view([el('取消', 65), el('发布', 65, { identifier: 'ComposeSendTweetButton', enabled: !!value, frame: { x: 319, y: 65, w: 58, h: 32 } }),
        el('回复接收者', 218, { role: 'text', value: recipients }), el(`用户。 @${actor}`, 244, { identifier: 'TUIAvatarImageView.123' }),
        el('发布你的回复', 250, { role: 'text_field', id: 'draft', value, focused: true })]);
}
test('当前首页评论只走指定卡片，编辑器核对绑定与收件对象，发送后只读不重发', async () => {
    const c = parsePageCommand({ source: 'home', action: 'comment', start: 'current', configRevision: 1,
        postId: rootId, handle: 'root', text: sentence });
    const card = view([forYou, tab, { ...mainCard, pid: 44, customActions: ['回复'] }, mainCaption]);
    const p = replay([card, card, editor(), editor(sentence), editor(sentence), editor(sentence), editor(sentence), editor(sentence)]);
    await assert.rejects(currentAction(p.s, c), /未重发/);
    assert.deepEqual(p.actions, [`custom ${rootId} 44 回复`, `type ${sentence}`, `intent ${sentence}`, 'tap id=ComposeSendTweetButton']);
    assert.equal(p.s.submitted, true);
    for (const bad of [editor('', '回复 @wrong'), editor('', '回复 @root', 'other'), editor('草稿')]) {
        const no = replay([card, card, bad]);
        await assert.rejects(currentAction(no.s, c));
        assert.deepEqual(no.actions, [p.actions[0]]);
    }
});

test('主页卡片回复只提交一次；正文不一致或回复对象不同则不提交', async () => {
    const list = visitor('root');
    const card = view([...list.nodes.filter(n => n.identifier !== nextId),
        { ...mainCard, pid: 44, frame: { ...mainCard.frame, y: 459 }, customActions: ['回复'] },
        { ...mainCaption, pid: 44, frame: { ...mainCaption.frame, y: 496 } }]);
    const restored = view(card.nodes.map(n => n === back ? { ...n, id: 'new-stack' } : n));
    const p = replay([card, editor(), editor(sentence), editor(sentence), restored]);
    await assert.rejects(profileComment(p.s, card, rootId, 'root', sentence), /返回栈已变化/);
    assert.deepEqual(p.actions, [`custom ${rootId} 44 回复`, `type ${sentence}`, `intent ${sentence}`, 'tap id=ComposeSendTweetButton']);
    assert.ok(p.s.trace.includes('comment:editor-closed'));
    for (const wrong of [editor(sentence.slice(0, -1)), editor(sentence, '回复 @other')]) {
        const blocked = replay([card, editor(), wrong]);
        await assert.rejects(profileComment(blocked.s, card, rootId, 'root', sentence));
        assert.deepEqual(blocked.actions, p.actions.slice(0, 2));
        assert.equal(blocked.s.submitted, false);
    }
});

test('当前首页与他人主页卡片直达，提交后才读详情确认新评论和直接父级', async () => {
    for (const source of ['home', 'profile']) {
        const profile = source === 'profile';
        const list = profile ? visitor('root').nodes.filter(n => n.identifier !== nextId) : [forYou, tab];
        const card = view([...list, { ...mainCard, pid: 44, customActions: ['回复'],
            frame: { ...mainCard.frame, y: profile ? 459 : 205 } },
        { ...mainCaption, pid: 44, frame: { ...mainCaption.frame, y: profile ? 496 : 238 } }]);
        const c = parsePageCommand({ ...currentDetail, source, action: 'comment' });
        const after = detail([rootButton, landed, landedCaption]);
        const p = replay([card, card, editor(), editor(sentence), editor(sentence), card, card, after, after, after, child(mainCard)]);
        const result = await currentAction(p.s, c);
        assert.deepEqual(result.evidence, { id: nextId, parentId: rootId, authorVerified: true, bodyVerified: true });
        assert.deepEqual(p.actions, [`custom ${rootId} 44 回复`, `type ${sentence}`, `intent ${sentence}`,
            'tap id=ComposeSendTweetButton', 'tap id=StatusText', 'tap id=StatusText']);
    }
});

test('他人主页合并引用卡发布后：从同一卡只读打开一次，不能把引用内容、别的作者或替换行当成原帖', async () => {
    const list = visitor('root').nodes.filter(n => n.identifier !== nextId);
    const row = { ...mainCard, label: '主帖作者。 已验证 引用了 别人。 已验证。 引用内容 主帖正文。 2 小时前。 3 喜欢',
        frame: { ...mainCard.frame, y: 459 }, customActions: ['回复'] };
    const card = live(view([...list, row]));
    const c = parsePageCommand({ ...currentDetail, source: 'profile', action: 'comment' });
    const comments = [rootButton, landed, landedCaption];
    const after = liveDetail([landed, landedCaption]);
    for (const [fresh, opened, ok] of [
        [card, after, true], [card, live(detail(comments, false, 'other')), false],
        [card, live(detail(comments, false, 'root', '主帖作者', '引用内容')), false],
        [live(view([...list, { ...row, label: '主帖作者。 另一条内容。 3 喜欢' }])), after, false],
        [live(view([...list, { ...row, identifier: parentId }])), after, false],
        [live(view([...list, { ...row, frame: { ...row.frame, y: 470 } }])), after, false],
    ] as const) {
        const p = replay([card, card, editor(), editor(sentence), editor(sentence), card, fresh, opened, opened, opened, live(child(mainCard))]);
        p.s.originalVisible = p.s.translatedVisible = async () => false;
        p.s.hasVisibleShowMore = async () => false;
        const result = currentAction(p.s, c);
        if (ok) assert.deepEqual((await result).evidence, { id: nextId, parentId: rootId, authorVerified: true, bodyVerified: true });
        else await assert.rejects(result);
        assert.equal(p.actions.filter(x => x === 'tap id=ComposeSendTweetButton').length, 1);
        assert.equal(p.actions.filter(x => x === `tap id=${rootId}`).length, fresh === card ? 1 : 0);
    }
});

test('回读不能把刚滚入视口的旧同文当成新发送的状态', () => {
    const created = Number((BigInt(nextId) >> 22n) + 1288834974657n);
    assert.equal(createdAfterSubmit(nextId, created + 1, created + 100), false);
    assert.equal(createdAfterSubmit(nextId, undefined, created + 100), false);
    assert.equal(createdAfterSubmit(nextId, created - 500, created - 1), false);
    assert.equal(createdAfterSubmit(nextId, created - 100, created + 100), true);
});
const landed = cell(nextId, `用户。 ${sentence} 1 秒钟前。`, 410);
const landedCaption = el(sentence.slice(0, -1), 450, { role: 'text', identifier: 'StatusText' });
function ancestor(row: Node) { return { ...row, frame: { ...row.frame, y: 60, h: 56 } }; }
const child = (row: Node) => detail([ancestor(row)], false, 'me', '用户', sentence);

test('父帖上滚后子帖正文被 AX 省略：须连续读到同一作者对象和唯一直接父帖', async () => {
    const initial = detail([el('时间', 225, { identifier: 'TweetDetailsFooter', role: 'text' }), rootButton], false, 'me', '用户', sentence);
    const snapshot = otherPostFromTree(initial.nodes);
    const target = { ...snapshot.post!, id: nextId };
    const thread: Detail = { view: initial, snapshot: { ...snapshot, post: target }, target, anchor: anchor(initial) };
    const post = { ...mainCard, frame: { ...mainCard.frame, y: 113, h: 150 } };
    const partial = view([post, ...initial.nodes.filter(n => !['TweetDetailsFooter', 'StatusReplyButton'].includes(n.identifier) && n.value !== sentence)
        .map(n => n.frame.y === 125 ? { ...n, pid: 44, frame: { ...n.frame, y: 275 } } : n)]);
    // Real AX identifies the same author object and process across a scroll.
    initial.nodes = initial.nodes.map(n => n.frame.y === 125 ? { ...n, pid: 44 } : n);
    const expected = start().target;
    const yes = replay([partial, partial]);
    assert.equal(await proveParent(yes.s, thread, expected, false), thread);
    assert.deepEqual(yes.actions, ['scroll up id=TweetDetailsFooter']);
    assert.deepEqual(yes.s.trace, [`parent:ax:continued:${rootId}`]);
    const others = [view(partial.nodes.map(n => n.label.includes('用户。') ? { ...n, id: 'different-author-object' } : n)),
        view(partial.nodes.map(n => n.identifier === rootId ? { ...n, identifier: parentId } : n)),
        view(partial.nodes.map(n => n.identifier === 'NavigationBackButton' ? { ...n, id: 'different-stack' } : n))];
    for (const changed of others) {
        const no = replay([partial, changed]);
        await assert.rejects(proveParent(no.s, thread, expected, false), /无法证明/);
        assert.deepEqual(no.actions, yes.actions);
    }
});

const currentDetail = { source: 'detail', start: 'current', configRevision: 1, postId: rootId, handle: 'root', text: sentence };
const liveDetail = (extra: Node[] = []) => view(detail([rootButton, ...extra]).nodes.map(n => ({ ...n, pid: 44 })));
async function fromCard(initial: View) {
    const source = view(feed().nodes.map(n => ({ ...n, pid: 44 })));
    const p = replay([source, source, initial]);
    p.s.hasVisibleShowMore = async () => false;
    const visit: NonNullable<typeof p.s.options.detailVisit> = {};
    p.s.options.detailVisit = visit;
    await currentAction(p.s, parsePageCommand({ action: 'open', source: 'home', start: 'current', configRevision: 1, postId: rootId, handle: 'root' }));
    assert.deepEqual(p.actions, ['tap id=StatusText']);
    return visit;
}

test('当前详情评论消费同一设备会话的真实落点，不回首页、不信任调用者的帖子 ID 或旧栈', async () => {
    const c = parsePageCommand({ ...currentDetail, action: 'comment' });
    const initial = liveDetail(), after = liveDetail([landed, landedCaption]);
    const p = replay([initial, initial, editor(), editor(sentence), editor(sentence), after, after, child(mainCard)]);
    p.s.options.detailVisit = await fromCard(initial);
    const result = await currentAction(p.s, c);
    assert.deepEqual(result.evidence, { id: nextId, parentId: rootId, authorVerified: true, bodyVerified: true });
    assert.deepEqual(p.actions, ['tap id=StatusReplyButton', `type ${sentence}`, `intent ${sentence}`, 'tap id=ComposeSendTweetButton', 'tap id=StatusText']);
    const changed = view(initial.nodes.map(n => n.identifier === 'NavigationBackButton' ? { ...n, id: 'different' } : n));
    for (const failure of ['untrusted', 'expired', 'consumed', 'stack', 'id', 'actor', 'input', 'reordered']) {
        const q = replay([failure === 'stack' ? changed : initial, failure === 'reordered' ? changed : initial]);
        q.s.trace.push(`detail:${rootId}`);
        if (failure !== 'untrusted') q.s.options.detailVisit = failure === 'consumed' ? p.s.options.detailVisit : await fromCard(initial);
        if (failure === 'expired') q.s.now = () => p.s.now() + 61000;
        if (failure === 'actor') q.s.options.expectedHandle = 'changed';
        if (failure === 'input') q.s.diagnostics.sentCount++;
        await assert.rejects(currentAction(q.s, failure === 'id' ? { ...c, postId: parentId } : c), /来源|详情|落点|视图栈/);
        assert.deepEqual(q.actions, [], failure);
    }
});

test('已提交的主帖直评：子页上滑仍无父行，只能返回原栈复核同一新 ID，不再提交', async () => {
    const c = parsePageCommand({ ...currentDetail, action: 'comment' });
    const initial = liveDetail(), listing = liveDetail([landed, landedCaption]);
    const own = live(detail([el('时间', 260, { identifier: 'TweetDetailsFooter', role: 'text' })], false, 'me', '用户', sentence));
    const replaced = live(detail([another], false, 'root'));
    const changedStack = view(listing.nodes.map(n => n === listing.nodes[0] ? { ...n, id: 'different' } : n));
    for (const [up, stable, returned, last, ok] of [
        [own, own, listing, listing, true], [own, own, replaced, listing, false],
        [own, own, listing, changedStack, false], [own, own, listing, liveDetail([landed, landed]), false],
        [own, live(child(parent)), listing, listing, false], [live(child(parent)), own, listing, listing, false],
    ] as const) {
        const p = replay([initial, initial, editor(), editor(sentence), editor(sentence), listing, listing, own, up, stable, returned, last]);
        p.s.options.detailVisit = await fromCard(initial);
        const result = currentAction(p.s, c);
        if (ok) {
            assert.deepEqual((await result).evidence, { id: nextId, parentId: rootId, authorVerified: true, bodyVerified: true });
            assert.ok(p.s.trace.includes(`parent:return:${rootId}`));
        } else await assert.rejects(result);
        assert.equal(p.actions.filter(x => x === 'tap id=ComposeSendTweetButton').length, 1);
        assert.equal(p.actions.filter(x => x === 'tap id=NavigationBackButton').length, up === own && stable === own ? 1 : 0);
    }
});

test('带来源的详情预演消耗同一个落点，不能借给正式发送；第二帧换作者对象即停止', async () => {
    const initial = liveDetail();
    const preview = parsePageCommand({ action: 'preview', source: 'detail', start: 'current', configRevision: 1, postId: rootId, handle: 'root' });
    const write = parsePageCommand({ ...currentDetail, action: 'comment' });
    const visit = await fromCard(initial);
    const check = replay([initial, initial, editor(), editor(), initial]);
    check.s.options.detailVisit = visit;
    const result = await currentAction(check.s, preview);
    assert.deepEqual(result.evidence, { preview: true, empty: true, cancelled: true, parentId: rootId, sourceVerified: true });
    assert.deepEqual(check.actions, ['tap id=StatusReplyButton', 'tap label=取消']);
    const changed = view(initial.nodes.map(n => n.frame.y === 125 ? { ...n, id: 'different-author' } : n));
    for (const c of [preview, write]) {
        for (const stale of [true, false]) {
            const blocked = replay([initial, stale ? initial : changed]);
            blocked.s.options.detailVisit = stale ? visit : await fromCard(initial);
            await assert.rejects(currentAction(blocked.s, c), /来源|详情/);
            assert.deepEqual(blocked.actions, []);
        }
    }
    assert.throws(() => parsePageCommand({ ...preview, via: 'thread' }));
    assert.throws(() => parsePageCommand({ ...preview, text: sentence }));
});

test('原帖作者自己追加评论时 X 只列一名收件人，直接父级仍是指定行', async () => {
    const row = { ...parent, label: '主帖作者。 评论正文。 3 小时前。 3 喜欢', customActions: ['回复'] };
    const source = liveDetail([row, caption]);
    const command = parsePageCommand({ ...currentDetail, action: 'reply', commentId: parentId, commentHandle: '@ROOT' });
    const target = detail([landed, landedCaption], false, 'root', '主帖作者', '评论正文');
    target.nodes = target.nodes.map(n => n.identifier === 'NavigationBackButton' ? { ...n, id: 'back-follow-up' } : n);
    const p = replay([source, source, editor(), editor(sentence), editor(sentence), source, source, target, target, target, child(row)]);
    p.s.options.detailVisit = await fromCard(source);
    const result = await currentAction(p.s, command);
    assert.deepEqual(result.evidence, { id: nextId, parentId, authorVerified: true, bodyVerified: true });
    assert.deepEqual(p.actions.slice(0, 4), [`custom ${parentId} 44 回复`, `type ${sentence}`, `intent ${sentence}`, 'tap id=ComposeSendTweetButton']);
    for (const recipients of ['回复 @visitor', '回复 @root 和 @visitor', '回复 @root 和 @root']) {
        const bad = replay([source, source, editor('', recipients)]);
        bad.s.options.detailVisit = await fromCard(source);
        await assert.rejects(currentAction(bad.s, command), /回复对象/);
        assert.deepEqual(bad.actions, [`custom ${parentId} 44 回复`]);
    }
});

test('当前一级评论和楼中回复从指定行直达，提交后才打开目标核对新回复及直接父级', async () => {
    const row = { ...parent, customActions: ['回复'] };
    const source = liveDetail([row, caption]);
    const target = detail([landed, landedCaption], false, 'visitor', '评论作者', '评论正文');
    const form = (value = '') => editor(value, '回复 @visitor 和 @root');
    const args = { ...currentDetail, action: 'reply', commentId: parentId, commentHandle: 'visitor' };
    async function fromThread() {
        const ancestorPage = view(detail([{ ...mainCard, frame: { ...mainCard.frame, y: 300 } }], false, 'ancestor')
            .nodes.map(n => ({ ...n, pid: 44 })));
        const r = replay([ancestorPage, ancestorPage, source]);
        r.s.hasVisibleShowMore = async () => false;
        const visit = {};
        r.s.options.detailVisit = visit;
        await currentAction(r.s, parsePageCommand({ action: 'thread', source: 'detail', start: 'current', configRevision: 1,
            commentId: rootId, commentHandle: 'root' }));
        assert.deepEqual(r.actions, [`tap id=${rootId}`]);
        return visit;
    }
    for (const nested of [false, true]) {
        const c = parsePageCommand(nested ? { ...args, via: 'thread' } : args);
        const p = replay([source, source, form(), form(sentence), form(sentence), source, source, target, target, target, child(parent)]);
        p.s.options.detailVisit = nested ? await fromThread() : await fromCard(source);
        const result = await currentAction(p.s, c);
        assert.deepEqual(result.evidence, { id: nextId, parentId, authorVerified: true, bodyVerified: true });
        assert.deepEqual(p.actions, [`custom ${parentId} 44 回复`, `type ${sentence}`, `intent ${sentence}`,
            'tap id=ComposeSendTweetButton', 'tap id=StatusText', 'tap id=StatusText']);
        const wrong = replay([source]);
        wrong.s.options.detailVisit = nested ? await fromCard(source) : await fromThread();
        await assert.rejects(currentAction(wrong.s, c), /来源/);
        assert.deepEqual(wrong.actions, []);
    }
    const command = parsePageCommand(args);
    for (const changed of [liveDetail(), liveDetail([row, row]), liveDetail([parent]), liveDetail([{ ...row, label: '另一个人。 变更' }])]) {
        const p = replay([source, changed]);
        p.s.options.detailVisit = await fromCard(source);
        await assert.rejects(currentAction(p.s, command));
        assert.deepEqual(p.actions, []);
    }
    for (const bad of [editor('', '回复 @root 和 @visitor'), editor('', '回复 @visitor'), editor('草稿', '回复 @visitor 和 @root')]) {
        const p = replay([source, source, bad]);
        p.s.options.detailVisit = await fromCard(source);
        await assert.rejects(currentAction(p.s, command), /对象|草稿/);
        assert.deepEqual(p.actions, [`custom ${parentId} 44 回复`]);
    }
});

test('已提交的楼中回复：上滑只剩原帖和直接父行，退回同一讨论双读新 ID，拒绝错层和断栈', async () => {
    const source = liveDetail([{ ...parent, customActions: ['回复'] }, caption]);
    const discussion = (row: Node) => live(detail([row, landedCaption], false, 'visitor', '评论作者', '评论正文'));
    const target = discussion(landed);
    const form = (value = '') => editor(value, '回复 @visitor 和 @root');
    const c = parsePageCommand({ ...currentDetail, action: 'reply', commentId: parentId, commentHandle: 'visitor' });
    const own = live(detail([el('时间', 260, { identifier: 'TweetDetailsFooter', role: 'text' })], false, 'me', '用户', sentence));
    const upper = { ...mainCard, frame: { ...mainCard.frame, y: 75.3, h: 87 } };
    const lower = { ...parent, frame: { ...parent.frame, y: 162.3, h: 202 } };
    const chain = (last = lower, first = upper, stack = 'back-me') => live(view([{ ...back, id: stack }, header, first, last, field]));
    const up = chain();
    for (const [stable, returned, ok] of [
        [up, target, true], [chain({ ...lower, identifier: '1000000000000000009' }), target, false],
        [chain(lower, { ...upper, identifier: '1000000000000000009' }), target, false],
        [chain({ ...lower, frame: { ...lower.frame, y: 185 } }), target, false],
        [chain({ ...lower, label: '别人。 评论正文。 3 小时前。' }), target, false],
        [chain(lower, upper, 'other-stack'), target, false], [up, source, false],
        [up, discussion({ ...landed, identifier: '1000000000000000009' }), false],
    ] as const) {
        const p = replay([source, source, form(), form(sentence), form(sentence), source, source, target, target, target,
            own, up, stable, target, returned]);
        p.s.options.detailVisit = await fromCard(source);
        const result = currentAction(p.s, c);
        if (ok) assert.deepEqual((await result).evidence, { id: nextId, parentId, authorVerified: true, bodyVerified: true });
        else await assert.rejects(result);
        assert.equal(p.actions.filter(x => x === 'tap id=ComposeSendTweetButton').length, 1);
        assert.equal(p.actions.filter(x => x === 'tap id=NavigationBackButton').length, stable === up ? 1 : 0);
    }
});

test('提交后候选行把相对时间拼到问号后：允许时间滚动，详情必须逐字一致', async () => {
    const initial = detail([rootButton]);
    const text = '是这个时间吗？';
    const listing = (suffix: string) => detail([rootButton, cell(nextId, `用户。 ${text} ${suffix}。`, 410)]);
    for (const actual of [text, `${text} 46 秒前`]) {
        const own = detail([ancestor(mainCard)], false, 'me', '用户', actual);
        const p = replay([initial, editor(), editor(text), editor(text), listing('46 秒前'), listing('47 秒前'), own]);
        const result = comment(p.s, start(initial), text);
        if (actual === text) assert.deepEqual((await result).evidence, { id: nextId, parentId: rootId, authorVerified: true, bodyVerified: true });
        else await assert.rejects(result, /逐字|正文|详情/);
        assert.deepEqual(p.actions, ['tap id=StatusReplyButton', `type ${text}`, `intent ${text}`, 'tap id=ComposeSendTweetButton', `tap id=${nextId}`]);
    }
});

test('comment: 一次输入，逐字回读，提交一次；等编辑器关闭并进入新评论核实本账号和父级', async () => {
    const initial = detail([rootButton]);
    const after = detail([landed, landedCaption]);
    const phone = replay([initial, editor(), editor(sentence), editor(sentence), after, after, child(mainCard)]);
    assert.equal((await comment(phone.s, start(initial), sentence)).noop, undefined);
    assert.deepEqual(phone.actions, ['tap id=StatusReplyButton', `type ${sentence}`, `intent ${sentence}`, 'tap id=ComposeSendTweetButton', 'tap id=StatusText']);
});

test('comment: 草稿、错账号、错对象和输入不一致均不提交；提交后仍打开、无新评论不重试', async () => {
    const initial = detail([rootButton]);
    for (const form of [editor('旧草稿'), editor('', '回复 @other'), editor('', '回复 @root', 'other')]) {
        const p = replay([initial, form]);
        await assert.rejects(comment(p.s, start(initial), sentence));
        assert.deepEqual(p.actions, ['tap id=StatusReplyButton']);
    }
    const mismatch = replay([initial, editor(), editor(sentence.trim().slice(0, -1))]);
    await assert.rejects(comment(mismatch.s, start(initial), sentence), /回读/);
    assert.equal(mismatch.s.submitted, false);
    const open = replay([initial, editor(), editor(sentence), editor(sentence), ...Array<View>(5).fill(editor(sentence))]);
    await assert.rejects(comment(open.s, start(initial), sentence), /发帖器还开着，不能当成已发出/);
    assert.equal(open.actions.filter(a => a.startsWith('type ')).length, 1);
    assert.equal(open.actions.filter(a => a.includes('ComposeSendTweetButton')).length, 1);
    const missing = replay([initial, editor(), editor(sentence), editor(sentence), ...Array<View>(5).fill(detail([another]))]);
    await assert.rejects(comment(missing.s, start(initial), sentence), /页面上没有这条评论/);
    assert.equal(missing.actions.filter(a => a.includes('ComposeSendTweetButton')).length, 1);
});

test('评论输入各阶段拒绝附件、引用与编辑器替换，意图后变化也不按发送', async () => {
    const initial = detail([rootButton]);
    const attachment = el('删除照片', 380, { identifier: 'ComposeAttachmentRemoveButton' });
    const quote = el('引用', 420, { identifier: 'QuotedStatusView' });
    for (const stage of [0, 1, 2]) {
        for (const extra of [attachment, quote]) {
            const frames = [editor(), editor(sentence), editor(sentence)];
            frames[stage]!.nodes.push(extra);
            const p = replay([initial, ...frames]);
            await assert.rejects(comment(p.s, start(initial), sentence), /附件或引用/);
            assert.deepEqual(p.actions, ['tap id=StatusReplyButton', `type ${sentence}`, `intent ${sentence}`].slice(0, stage + 1));
            assert.equal(p.s.submitted, false);
        }
    }
    for (const change of [{ parent: 'replacement' }, { id: '' }, { focused: false }]) {
        const final = editor(sentence);
        Object.assign(final.nodes.at(-1)!, change);
        const p = replay([initial, editor(), editor(sentence), final]);
        await assert.rejects(comment(p.s, start(initial), sentence), /编辑器/);
        assert.deepEqual(p.actions, ['tap id=StatusReplyButton', `type ${sentence}`, `intent ${sentence}`]);
    }
});

test('comments: 先滚到评论，再滚到一条全新评论；停在原处不能通过', async () => {
    const footer = (y: number) => el('时刻', y, { identifier: 'TweetDetailsFooter', role: 'text' });
    const first = detail([footer(280), parent]);
    const moved = detail([footer(240), { ...parent, frame: { ...parent.frame, y: 260 } }, another]);
    const phone = replay([first, moved]);
    const result = await comments(phone.s, start(detail([footer(550)])));
    assert.deepEqual(result.records.map(p => p.id), [parentId, nextId]);
    assert.deepEqual(phone.actions, Array<string>(2).fill('scroll down id=TweetDetailsFooter'));
    await assert.rejects(comments(replay([first]).s, start(first)), /评论没有往下走/);
});

test('评论翻页跨大幅广告：广告只证明位移，不计为评论；收起的返回键必须先露出', async () => {
    const hidden = { ...back, id: 'back-root', frame: { x: 16, y: 13, w: 44, h: 28 } };
    const ad = (y: number) => ({ ...cell('1000000000000000099', '品牌。 推广正文。 推荐。 2 小时前。', y), frame: { x: 0, y, w: 393, h: 564 } });
    const first = view([hidden, header, field, parent, ad(422)]);
    const next = view([hidden, header, field, ad(20), { ...another, frame: { ...another.frame, y: 584 } }]);
    const revealed = view([{ ...back, id: 'back-root' }, header, field, parent, ad(422)]);
    const standalone = otherPostFromTree(first.nodes);
    assert.deepEqual(standalone.comments, []);
    assert.deepEqual(standalone.unplaced?.map(p => p.id), [parentId]);
    const initial = { ...start(), view: first, snapshot: { ...otherPostFromTree(first.nodes, 'continued'), post: start().target } };
    const phone = replay([next, next, revealed, feed()]);
    const result = await comments(phone.s, initial);
    assert.deepEqual(result.records.map(p => p.id), [parentId, nextId]);
    await returnStack(phone.s, result.current);
    assert.deepEqual(phone.actions, [`scroll down id=${parentId}`, `scroll up id=${nextId}`, 'tap id=NavigationBackButton']);
    const stillHidden = replay([first, first]);
    await assert.rejects(returnStack(stillHidden.s, initial));
    assert.deepEqual(stillHidden.actions, [`scroll up id=${parentId}`]);
    const changed = view(next.nodes.map(n => n.identifier === ad(20).identifier ? { ...n, label: '品牌。 另一条文案。 推荐。 2 小时前。' } : n));
    await assert.rejects(comments(replay([changed]).s, initial), /无连续内容锚点/);
    const wrongStack = view(next.nodes.map(n => n === hidden ? { ...n, id: 'other-back' } : n));
    await assert.rejects(comments(replay([wrongStack]).s, initial), /视图栈已更换/);
});

test('真机 AX 翻一页超过广告高度，跨页位移仍须在评论视口内；到指定行才可执行个人页动作', async () => {
    const ad = (y: number) => ({ ...cell('1000000000000000099', '品牌。 同一条广告。 推荐。 1 天前。 2 喜欢', y),
        frame: { x: 0, y, w: 393, h: 501.3 } });
    const name = '查看帖子作者的个人资料';
    const first = detail([parent, ad(686.7)]);
    const row = { ...cell(nextId, '评论作者。 目标。 1 天前。 7 喜欢', 582), pid: 44, customActions: ['回复', name] };
    const next = view([first.nodes[0], header, field, ad(80.7), row]);
    const peer = visitor('visitor');
    const p = replay([next, next, peer, peer, next]);
    const visit = await profile(p.s, start(first), 'visitor', nextId);
    assert.equal((await returnFromProfile(p.s, visit)).target.id, rootId);
    assert.deepEqual(p.actions, [`scroll down id=${parentId}`, `custom ${nextId} 44 ${name}`, 'tap id=NavigationBackButton']);
    for (const jump of [ad(-20), ad(-100)]) {
        const bad = replay([view([first.nodes[0], header, field, jump, row])]);
        await assert.rejects(profile(bad.s, start(first), 'visitor', nextId), /无连续内容锚点/);
        assert.deepEqual(bad.actions, [`scroll down id=${parentId}`]);
    }
});

test('评论区首次后退只回到主帖顶部时，重新确认同一栈和完整主帖后才可离开', async () => {
    const below = view([{ ...back, id: 'back-root' }, header, field, parent]);
    const original = start();
    const scrolled = { ...original, view: below, snapshot: { ...otherPostFromTree(below.nodes, 'continued'), post: original.target } };
    const p = replay([below, detail(), detail(), feed()]);
    await returnStack(p.s, scrolled);
    assert.deepEqual(p.actions, ['tap id=NavigationBackButton', 'tap id=NavigationBackButton']);
    assert.deepEqual(p.s.trace, [`back:top:${rootId}`, `back:home:${rootId}`]);
    for (const after of [below, detail([], false, 'unknown'), detail([], false, 'root', '主帖作者', '其他内容')]) {
        const failed = replay([below, after]);
        await assert.rejects(returnStack(failed.s, scrolled));
        assert.deepEqual(failed.actions, ['tap id=NavigationBackButton']);
    }
    const didNotMove = replay([detail(), detail()]);
    await assert.rejects(returnStack(didNotMove.s, original));
    assert.deepEqual(didNotMove.actions, ['tap id=NavigationBackButton']);
    const late = replay([below, detail(), feed()]);
    await returnStack(late.s, scrolled);
    assert.deepEqual(late.actions, ['tap id=NavigationBackButton']);
});

test('reply: 显式打开指定评论线程而非主帖，核对收件顺序和新记录直接父级；错楼拒绝', async () => {
    const before = detail([rootButton, parent, caption, parentButton]);
    // The selected comment was entered through its exact row. The original
    // post need not be visible again in that independent thread.
    const thread = (extra: Node[] = []) => detail([rootButton, ...extra], false, 'visitor', '评论作者', '评论正文');
    const form = (value = '') => editor(value, '回复 @visitor 和 @root');
    const run = (last: View) => replay([before, thread(), thread(), form(), form(sentence), form(sentence), thread([landed, landedCaption]), thread([landed, landedCaption]), last]);
    const p = run(child(parent));
    assert.equal((await reply(p.s, start(before), parentId, 'visitor', sentence)).noop, undefined);
    assert.deepEqual(p.actions, ['tap id=StatusText', 'tap id=StatusReplyButton', `type ${sentence}`, `intent ${sentence}`, 'tap id=ComposeSendTweetButton', 'tap id=StatusText']);
    const wrong = run(child(mainCard));
    await assert.rejects(reply(wrong.s, start(before), parentId, 'visitor', sentence), /无法证明新记录的直接父级/);
    assert.equal(wrong.actions.filter(a => a.includes('ComposeSendTweetButton')).length, 1);
    const wrongRecipient = replay([before, thread(), thread(), editor('', '回复 @root')]);
    await assert.rejects(reply(wrongRecipient.s, start(before), parentId, 'visitor', sentence), /回复对象不匹配/);
    assert.deepEqual(wrongRecipient.actions, ['tap id=StatusText', 'tap id=StatusReplyButton']);
    const wrongThread = replay([before, detail([rootButton], false, 'other', '评论作者', '评论正文')]);
    await assert.rejects(reply(wrongThread.s, start(before), parentId, 'visitor', sentence), /目标作者与指定 handle 不符/);
    assert.deepEqual(wrongThread.actions, ['tap id=StatusText']);
});

test('1: 留读展开目标，停留后重认；滑动按新状态 ID 验证，隐藏标签要恢复', async () => {
    const more = el('显示更多', 254);
    const start = view([dash, forYou, tab, cell(rootId, '主帖作者。 主帖… 显示更多。 2 小时前。', 205), more]);
    const p = replay([start, feed(), feed()]);
    const read = await dwellOnCard(p.s, start, homeFromTree(start.nodes).posts[0]!, 500);
    assert.equal(read.post.text, '主帖正文');
    assert.deepEqual(p.actions, ['tap label=显示更多']);
    const next = cell(nextId, '其他作者。 下一个。 1 小时前', 350);
    const moved = replay([view([fab, next]), view([dash, forYou, tab, next])]);
    assert.equal((await browse(moved.s, feed())).pages[1][0]?.id, nextId);
    assert.deepEqual(moved.actions, [`scroll down id=${rootId}`, `scroll up id=${nextId}`]);
    const prev = cell(parentId, '已有作者。 已有帖子。', 620);
    const overlap = { ...prev, frame: { ...prev.frame, y: 150 } };
    const restoredOld = replay([view([fab, overlap, next]), feed(prev)]);
    await assert.rejects(browse(restoredOld.s, feed(prev)), /没有滑到下一条|恢复标签/);
    const adjusted = { ...next, frame: { ...next.frame, y: 400 } };
    const margin = replay([view([fab, overlap, next]), view([fab, { ...next, frame: { ...next.frame, y: 120 } }]), view([dash, forYou, tab, adjusted])]);
    await browse(margin.s, feed({ ...prev, frame: { ...prev.frame, y: 500 } }));
    assert.deepEqual(margin.actions, [`scroll down id=${rootId}`, `scroll down id=${parentId}`, `scroll up id=${nextId}`]);
    const final = replay([view([fab, overlap, next]), view([dash, forYou, tab, adjusted])]);
    assert.deepEqual((await browse(final.s, feed(prev))).pages.at(-1)?.map(p => p.id), [nextId]);
    await assert.rejects(browse(replay([feed()]).s, feed()), /没有观察到/);
});

test('首页整屏或连续广告直接原生下滑，不停留、不按行、不计页，直到新普通帖', async () => {
    const ad = (id: string) => view([dash, forYou, tab, { ...cell(id, `${mainCard.label}。 推荐`, 171),
        customActions: ['回复', '喜欢'], frame: { x: 0, y: 171, w: 393, h: 590 } }]);
    const first = ad(rootId), middle = ad(parentId), end = view([dash, forYou, tab, { ...another, frame: { ...another.frame, y: 220 } }]);
    const actual = replay([middle, end]);
    actual.s.wait = async ms => assert.notEqual(ms, 2500, '广告不能留读');
    const result = await browse(actual.s, first, 1, 2500);
    assert.deepEqual(result.pages.map(rows => rows.map(p => p.id)), [[], [nextId]]);
    assert.deepEqual(actual.actions, [`scroll down id=${rootId}`, `scroll down id=${parentId}`]);
    const mixed = view([...feed().nodes, ...middle.nodes.slice(-1).map(ad => ({ ...ad, frame: { ...ad.frame, y: 325 } }))]);
    const q = replay([end]);
    assert.deepEqual((await browse(q.s, mixed)).pages.map(rows => rows.map(p => p.id)), [[rootId], [nextId]]);
    const noTarget = replay([]);
    await assert.rejects(cardAction(noTarget.s, first, rootId, 'ad', 'preview'), /未找到/);
    assert.deepEqual(noTarget.actions, []);
});

test('原生翻页遇到只有数字 ID 但作者正文没有分隔的整屏行：只作连续滚动锚点', async () => {
    const raw = (y: number) => ({ ...cell(parentId, '未知名字 一段话？ 视频。 时长 3分钟23秒钟。 16 小时前。 142 回复。', y),
        frame: { x: 0, y, w: 393, h: 602 } });
    const first = feed(raw(581));
    const bridge = view([dash, forYou, tab, raw(107)]);
    const end = view([dash, forYou, tab, raw(-367), { ...another, frame: { ...another.frame, y: 235 } }]);
    assert.equal(homeFromTree(bridge.nodes).posts.length, 0);
    const p = replay([bridge, end]);
    assert.deepEqual((await browse(p.s, first)).pages.map(page => page.map(n => n.id)), [[rootId], [nextId]]);
    assert.deepEqual(p.actions, [`scroll down id=${rootId}`, `scroll down id=${parentId}`]);
    for (const other of [first, view([tab, forYou, raw(581)]), view([forYou, tab, { ...raw(107), identifier: nextId }])]) {
        const wrong = replay([other]);
        await assert.rejects(browse(wrong.s, first));
        assert.deepEqual(wrong.actions, [`scroll down id=${rootId}`]);
    }
});

test('2.1 / 4.1: 误入播放器只退出一次并复核原帖，过期卡片不找替身', async () => {
    const player = view([el('关闭', 69, { identifier: 'CloseButton' }), el('视频进度控制', 664)]);
    const p = replay([feed(), player, player, feed()]);
    await assert.rejects(openDetail(p.s, feed(), rootId, 'root'), /已关闭并复核来源/);
    assert.deepEqual(p.actions, ['tap id=StatusText', 'tap id=CloseButton']);
    const stale = replay([view([dash, tab, forYou, parent])]);
    await assert.rejects(openDetail(stale.s, feed(), rootId, 'root'), /指定帖子/);
    assert.deepEqual(stale.actions, []);
});

test('2.2–2.4: 先只读核对作者，回原卡才允许直点；已有状态、不可见或缺按钮时无写入', async () => {
    const run = (initial: View, ...extra: View[]) => replay([initial, detail(), detail(), initial, initial, ...extra]);
    const followable = feed(el('关注', 282, { identifier: 'FollowButton' }));
    const f = run(followable, followable, feed(el('正在关注', 282, { identifier: 'FollowButton' })));
    await cardAction(f.s, followable, rootId, 'root', 'follow');
    assert.deepEqual(f.actions, ['tap id=StatusText', 'tap id=NavigationBackButton', 'intent ', 'tap id=FollowButton']);
    const absent = run(feed());
    await assert.rejects(cardAction(absent.s, feed(), rootId, 'root', 'follow'), /没有独立关注入口/);
    assert.deepEqual(absent.actions, ['tap id=StatusText', 'tap id=NavigationBackButton']);
    const unliked = feed(el('喜欢', 282, { identifier: 'StatusFavoriteButton' }));
    const liked = feed(el('已赞', 282, { identifier: 'StatusFavoriteButton' }));
    const l = run(unliked, unliked, liked);
    await cardAction(l.s, unliked, rootId, 'root', 'like');
    assert.deepEqual(l.actions, ['tap id=StatusText', 'tap id=NavigationBackButton', 'intent ', 'tap id=StatusFavoriteButton']);
    const old = run(liked);
    assert.equal((await cardAction(old.s, liked, rootId, 'root', 'like')).noop, '已经点过赞');
    assert.ok(!old.actions.some(a => a.startsWith('intent')));
    const replyable = feed(el('回复', 282, { identifier: 'StatusReplyButton' }));
    const landedDetail = detail([landed, landedCaption]);
    const c = run(replyable, editor(), editor(sentence), editor(sentence), replyable, replyable, landedDetail, landedDetail, child(mainCard));
    await cardAction(c.s, replyable, rootId, 'root', 'comment', sentence);
    assert.deepEqual(c.actions, ['tap id=StatusText', 'tap id=NavigationBackButton', 'tap id=StatusReplyButton', `type ${sentence}`,
        `intent ${sentence}`, 'tap id=ComposeSendTweetButton', 'tap id=StatusText', 'tap id=StatusText']);
    const named = view([dash, tab, forYou, { ...mainCard, customActions: ['Reply'], pid: 44 }, mainCaption]);
    const direct = run(named, editor(), editor(sentence), editor(sentence), named, named, landedDetail, landedDetail, child(mainCard));
    await cardAction(direct.s, named, rootId, 'root', 'comment', sentence);
    assert.deepEqual(direct.actions, c.actions.map(a => a === 'tap id=StatusReplyButton' ? `custom ${rootId} 44 Reply` : a));
    const wrong = run(named, editor('', '回复 @another'));
    await assert.rejects(cardAction(wrong.s, named, rootId, 'root', 'comment', sentence), /回复对象/);
    assert.deepEqual(wrong.actions, direct.actions.slice(0, 3));
});

test('视频或图片卡片点赞不进播放器：作者资料动作核身后回原卡提交一次并读回反向动作', async () => {
    const card = (actions: string[]) => ({
        ...cell(rootId, '主帖作者。 主帖正文。 视频。 8 小时前。', 205),
        customActions: actions, frame: { x: 0, y: 205, w: 393, h: 360 }, pid: 44,
    });
    const profile = view([
        { ...back, id: 'profile-back' },
        el('@other', 239, { identifier: 'ProfileHeaderSubtitle', role: 'text' }),
        el('关注', 282, { identifier: 'FollowButton', value: '@other' }),
        el('帖子', 414, { selected: true }),
    ]);
    const home = (actions: string[]) => view([dash, forYou, tab, fab, card(actions)]);
    const before = home(['查看帖子作者的个人资料', '喜欢']);
    const after = home(['查看帖子作者的个人资料', '取消喜欢']);
    const p = replay([home(['查看帖子作者的个人资料', '喜欢']), profile, home(['查看帖子作者的个人资料', '喜欢']),
        home(['查看帖子作者的个人资料', '喜欢']), home(['查看帖子作者的个人资料', '喜欢']),
        home(['查看帖子作者的个人资料', '喜欢']), after]);
    const result = await cardAction(p.s, before, rootId, 'other', 'like');
    assert.equal(result.noop, undefined);
    assert.deepEqual(p.actions, [
        `custom ${rootId} 44 查看帖子作者的个人资料`, 'tap id=NavigationBackButton', 'intent ',
        `likeRow ${rootId} 44 喜欢`,
    ]);
});

test('当前本人主页仅打开指定本人帖，不打开侧栏；错号、错来源均不触摸', async () => {
    const mine = view([back, el('@me', 268, { role: 'text', identifier: 'ProfileHeaderSubtitle' }), el('帖子', 415, { selected: true }),
        el('编辑个人资料', 367), cell(nextId, '作者。 我的帖子。 6 喜欢', 459), tab]);
    const command = { start: 'current', source: 'self', action: 'open', postId: nextId, handle: 'me', configRevision: 1 };
    const p = replay([mine, mine, detail([], false, 'me', '作者', '我的帖子')]);
    await currentAction(p.s, parsePageCommand(command));
    assert.deepEqual(p.actions, [`tap id=${nextId}`]);
    for (const bad of [{ handle: 'other' }, { source: 'profile' }]) {
        const stopped = replay([mine]);
        await assert.rejects(currentAction(stopped.s, parsePageCommand({ ...command, ...bad })));
        assert.deepEqual(stopped.actions, []);
    }
});

const live = (v: View) => view(v.nodes.map(n => ({ ...n, pid: 44 })));
const socialHome = (name = '喜欢') => live(view([dash, forYou, tab, { ...mainCard,
    label: '主帖作者。 @root。 主帖正文。 3 喜欢', customActions: [name] }, mainCaption,
    el('关注 @root', 282, { identifier: 'FollowButton' })]));
const socialCommand = (source: string, action: string, args: object = {}) =>
    parsePageCommand({ start: 'current', source, action, configRevision: 1, ...args });
const rootArgs = { postId: rootId, handle: 'root' };
async function socialActor(home = socialHome()) {
    const drawer = live(view([el('账号菜单', 71, { identifier: 'TUIAvatarImageView.123', value: 'me' }), el('@me', 144),
        el('0 正在关注', 174, { identifier: 'ProfileHeaderFollowing' }), el('0 关注者', 174, { identifier: 'ProfileHeaderFollowers' }),
        el('个人资料', 214), tab]));
    const p = replay([home, drawer, home]);
    const key = {};
    p.s.options.actorVisit = key;
    await currentAction(p.s, socialCommand('home', 'verifyActor'));
    assert.deepEqual(p.actions, ['tap id=NavigationBarDashButton', 'esc']);
    return key;
}

test('当前核身任务只允许相邻的同屏首页点赞或关注，不从目标作者推断登录者', async () => {
    const home = socialHome();
    for (const action of ['like', 'follow']) {
        const key = await socialActor();
        const after = action === 'like' ? socialHome('取消喜欢') : view(home.nodes.map(n => n.identifier === 'FollowButton'
            ? { ...n, label: '正在关注 @root' } : n));
        const p = replay([home, home, home, after]);
        p.s.options.actorVisit = key;
        const command = socialCommand('home', action, rootArgs);
        await currentAction(p.s, command);
        assert.deepEqual(p.actions, ['intent ', action === 'like' ? `likeRow ${rootId} 44 喜欢` : 'tap id=FollowButton']);
        const again = replay([home]);
        again.s.options.actorVisit = key;
        await assert.rejects(currentAction(again.s, command), /登录账号/);
        assert.deepEqual(again.actions, []);
    }
    for (const bad of ['pid', 'expired', 'actor', 'instance']) {
        const p = replay([view(home.nodes.map(n => bad === 'pid' ? { ...n, pid: 45 } : bad === 'instance'
            && n.identifier === rootId ? { ...n, id: 'changed' } : n))]);
        p.s.options.actorVisit = await socialActor();
        if (bad === 'actor') p.s.options.expectedHandle = 'other';
        if (bad === 'expired') { const now = p.s.now(); p.s.now = () => now + 60001; }
        await assert.rejects(currentAction(p.s, socialCommand('home', 'like', rootArgs)), /登录账号/);
        assert.deepEqual(p.actions, []);
    }
});

async function socialOpen(initial: View, home = socialHome()) {
    const actorVisit = await socialActor(home), detailVisit = {};
    const p = replay([home, home, initial]);
    Object.assign(p.s.options, { actorVisit, detailVisit });
    await currentAction(p.s, socialCommand('home', 'open', rootArgs));
    assert.deepEqual(p.actions, ['tap id=StatusText']);
    return { actorVisit, detailVisit };
}

test('首页合并卡片仅在显式打开同帖并返回原屏后可原地点赞，不能换作者、换卡或复用', async () => {
    const merged = (action: string) => live(view([dash, forYou, tab, { ...mainCard, customActions: [action] }, mainCaption]));
    const home = merged('喜欢'), detail = liveDetail();
    const like = socialCommand('home', 'like', rootArgs);
    for (const mode of ['ok', 'wrong handle', 'different row', 'different detail', 'no open', 'expired']) {
        const actorVisit = mode === 'no open' ? await socialActor(home) : (await socialOpen(detail, home)).actorVisit;
        const changed = view(home.nodes.map(n => n.identifier === rootId ? { ...n, id: 'new-cell' } : n));
        if (mode !== 'no open') {
            const source = mode === 'different detail' ? live(view(detail.nodes.map(n => n.identifier === 'NavigationBackButton'
                ? { ...n, id: 'other-back' } : n))) : detail;
            const ret = replay([source, source, mode === 'different row' ? changed : home]);
            ret.s.options.actorVisit = actorVisit;
            await currentAction(ret.s, socialCommand('detail', 'back'));
            assert.deepEqual(ret.actions, ['tap id=NavigationBackButton']);
        }
        const p = replay([mode === 'different row' ? changed : home, home, home, merged('取消喜欢')]);
        p.s.options.actorVisit = actorVisit;
        if (mode === 'expired') { const now = p.s.now(); p.s.now = () => now + 60001; }
        if (mode === 'ok') {
            await currentAction(p.s, like);
            assert.deepEqual(p.actions, ['intent ', `likeRow ${rootId} 44 喜欢`]);
            const again = replay([home]);
            again.s.options.actorVisit = actorVisit;
            await assert.rejects(currentAction(again.s, like), /登录账号/);
        } else {
            await assert.rejects(currentAction(p.s, mode === 'wrong handle' ? { ...like, handle: 'other' } : like), /登录账号|作者证据/);
            assert.deepEqual(p.actions, []);
        }
    }
});

test('详情返回时 X 可重建被打开那一行的 AX 实例；必须有稳定邻行，返回后不能再换实例', async () => {
    const card = (id: string, name = '喜欢', peer = 'peer') => live(view([dash, forYou, tab,
        { ...mainCard, id, customActions: [name] }, mainCaption, { ...another, id: peer }]));
    const home = card('old'), detail = liveDetail();
    for (const mode of ['rebuilt', 'other changed', 'changed again']) {
        const { actorVisit } = await socialOpen(detail, home);
        const restored = card('new', '喜欢', mode === 'other changed' ? 'changed' : 'peer');
        const ret = replay([detail, detail, restored]);
        ret.s.options.actorVisit = actorVisit;
        await currentAction(ret.s, socialCommand('detail', 'back'));
        const current = mode === 'changed again' ? card('third') : restored;
        const p = replay([current, current, current, card('new', '取消喜欢')]);
        p.s.options.actorVisit = actorVisit;
        const action = currentAction(p.s, socialCommand('home', 'like', rootArgs));
        if (mode === 'rebuilt') {
            await action;
            assert.deepEqual(p.actions, ['intent ', `likeRow ${rootId} 44 喜欢`]);
        } else {
            await assert.rejects(action, /登录账号/);
            assert.deepEqual(p.actions, []);
        }
    }
});

test('首页仅有一张可读卡：两条稳定的未解析数字行可证明返回原屏，广告和孤行不算', async () => {
    const a = cell(parentId, '合并行甲', 85), b = cell(nextId, '合并行乙', 195);
    const ad = cell('1000000000000000099', '品牌。 商品。 推荐。 1 天前。 2 喜欢', 700);
    const card = (id: string, peers: Node[], action = '喜欢', patch: Partial<Node> = {}) => live(view([
        dash, forYou, tab, ...peers, { ...cell(rootId, mainCard.label.replace('3 喜欢', id === 'old' ? '3 喜欢' : '4 喜欢'), 305),
            id, customActions: [action], ...patch }, { ...mainCaption, frame: { ...mainCaption.frame, y: 338 } }, ad,
    ]));
    const detail = liveDetail(), overlap = { ...a, frame: { ...a.frame, y: 105 } };
    const cases: [string, Node[], Node[], Partial<Node>?][] = [
        ['overlap', [overlap, b], [overlap, b]], ['follow', [a, b], [a, b]],
        ['before open', [a, b], [a, b]],
        ['count only', [a, b], [a, b]], ['instance only', [a, b], [a, b], { label: mainCard.label }],
        ['stable', [a, b], [a, b]], ['ad only', [], []], ['one', [b], [b]],
        ['same AX', [a, { ...b, id: a.id }], [a, { ...b, id: a.id }]],
        ['same status', [a, { ...b, identifier: parentId }], [a, { ...b, identifier: parentId }]],
        ['replaced', [a, b], [a, { ...b, id: 'new-peer' }]], ['relabelled', [a, b], [{ ...a, label: '合并行丙' }, b]],
        ['moved', [a, b], [a, { ...b, frame: { ...b.frame, y: 196 } }]],
        ['swapped', [a, b], [{ ...b, frame: a.frame }, { ...a, frame: b.frame }]],
        ['pid', [a, b], [a, b]], ['changed again', [a, b], [a, b]], ['before intent', [a, b], [a, b]],
        ['after intent', [a, b], [a, b]], ['lost peer', [a, b], [a, b]],
        ['unparsed ad', [a, { ...b, label: '广告' }], [a, { ...b, label: '广告' }]],
        ['body', [a, b], [a, b], { label: '主帖作者。 另一正文' }],
        ['author', [a, b], [a, b], { label: '另一作者。 主帖正文' }],
        ['status', [a, b], [a, b], { identifier: '1000000000000000098' }],
    ];
    for (const [mode, before, after, patch] of cases) {
        const home = card('old', before);
        assert.deepEqual(homeFromTree(home.nodes).posts.filter(p => !p.promoted).map(p => p.id), [rootId]);
        const actorVisit = await socialActor(mode === 'before open' ? card('old', [{ ...a, id: 'previous' }, b]) : home);
        const open = replay([home, home, detail]);
        Object.assign(open.s.options, { actorVisit, detailVisit: {} });
        await currentAction(open.s, socialCommand('home', 'open', rootArgs));
        assert.deepEqual(open.actions, ['tap id=StatusText']);
        const restored = card('new', after, '喜欢', mode === 'count only' ? { id: 'old' } : patch);
        if (mode === 'pid') restored.nodes.find(n => n.identifier === parentId)!.pid = 45;
        const ret = replay([detail, detail, restored]);
        ret.s.options.actorVisit = actorVisit;
        await currentAction(ret.s, socialCommand('detail', 'back'));
        const changed = card('third', after);
        const current = mode === 'changed again' ? changed : mode === 'lost peer' ? card('new', [b]) : restored;
        const p = replay([current, mode === 'before intent' ? changed : current,
            mode === 'after intent' ? changed : current, card('new', after, '取消喜欢')]);
        p.s.options.actorVisit = actorVisit;
        const action = currentAction(p.s, socialCommand('home', mode === 'follow' ? 'follow' : 'like', rootArgs));
        if (['stable', 'count only', 'instance only'].includes(mode)) {
            await assert.doesNotReject(action, mode);
            assert.deepEqual(p.actions, ['intent ', `likeRow ${rootId} 44 喜欢`]);
        } else {
            await assert.rejects(action, mode === 'follow' ? /仅适用于原卡点赞/ : /登录账号|卡片|原帖/, mode);
            assert.deepEqual(p.actions, mode === 'after intent' ? ['intent '] : [], mode);
        }
    }
});

test('当前详情点赞和关注只按主帖控件；缺核身、按钮不可用、状态不明和已操作均不点击', async () => {
    const before = liveDetail([el('喜欢', 273, { identifier: 'StatusFavoriteButton' })]);
    for (const action of ['like', 'follow']) {
        const c = socialCommand('detail', action, rootArgs);
        const identifier = action === 'like' ? 'StatusFavoriteButton' : 'FollowButton';
        const after = view(before.nodes.map(n => n.identifier === identifier ? { ...n, label: action === 'like' ? '取消喜欢' : '正在关注' } : n));
        const p = replay([before, before, before, after]);
        Object.assign(p.s.options, await socialOpen(before));
        await currentAction(p.s, c);
        assert.deepEqual(p.actions, ['intent ', `tap id=${identifier}`]);
        const q = replay([after, after]);
        Object.assign(q.s.options, await socialOpen(after));
        assert.ok((await currentAction(q.s, c)).noop);
        assert.deepEqual(q.actions, []);
        for (const mode of ['actor', 'disabled', 'gone', 'changed', 'unknown']) {
            const initial = view(before.nodes.filter(n => mode !== 'gone' || n.identifier !== identifier).map(n =>
                n.identifier !== identifier ? n : mode === 'disabled' ? { ...n, enabled: false } : mode === 'unknown' ? { ...n, label: '?' } : n));
            const fresh = mode === 'changed' ? view(initial.nodes.map(n => n.identifier === identifier ? { ...n, id: 'replacement' } : n)) : initial;
            const r = replay([initial, fresh]);
            Object.assign(r.s.options, mode === 'actor' ? { detailVisit: await fromCard(initial) } : await socialOpen(initial));
            await assert.rejects(currentAction(r.s, c), /账号|控件|状态|按钮/);
            assert.deepEqual(r.actions, []);
        }
        const missing = view(before.nodes.filter(n => n.identifier !== identifier));
        const gone = replay([before, before, before, missing, missing, missing]);
        Object.assign(gone.s.options, await socialOpen(before));
        await assert.rejects(currentAction(gone.s, c), /关注没有生效|点赞状态/);
        assert.deepEqual(gone.actions, p.actions);
    }
});

test('详情关注可显式选择在按钮消失后只读同一作者主页并返回，不能把消失本身当成成功', async () => {
    const args = { ...rootArgs, readback: 'profile' };
    assert.throws(() => socialCommand('home', 'follow', args));
    assert.throws(() => socialCommand('detail', 'like', args));
    const command = socialCommand('detail', 'follow', args);
    const before = liveDetail(), gone = view(before.nodes.filter(n => n.identifier !== 'FollowButton'));
    const relation = (who: string) => live(view(visitor(who).nodes.map(n => n.identifier === 'FollowButton'
        ? { ...n, label: '正在关注' } : n)));
    const following = relation('root');
    for (const mode of ['ok', 'wrong person', 'not following', 'conflict']) {
        const first = mode === 'wrong person' ? relation('other') : following;
        const fresh = mode === 'not following' ? live(visitor('root')) : following;
        const p = replay([before, before, before, gone, gone, first, fresh, fresh, mode === 'conflict' ? before : gone]);
        Object.assign(p.s.options, await socialOpen(before));
        const action = currentAction(p.s, command);
        if (mode === 'ok') assert.deepEqual((await action).evidence,
            { id: rootId, handle: 'root', change: 'follow→following', readback: 'author-profile' });
        else await assert.rejects(action, /账号与要点的人不一致|未独立确认已关注/);
        assert.deepEqual(p.actions, ['intent ', 'tap id=FollowButton', 'tap label="主帖作者。 @root。 已验证"',
            ...mode === 'wrong person' ? [] : ['tap id=NavigationBackButton']]);
    }
});

test('当前作者主页关注承接已核身的详情直达，不在写入时返回或重开主页', async () => {
    const before = liveDetail(), landing = live(visitor('root'));
    const { actorVisit } = await socialOpen(before);
    const p = replay([before, before, landing]);
    p.s.options.actorVisit = actorVisit;
    await currentAction(p.s, socialCommand('detail', 'profile', { handle: 'root' }));
    const after = view(landing.nodes.map(n => n.identifier === 'FollowButton' ? { ...n, label: '正在关注' } : n));
    const q = replay([landing, landing, landing, after]);
    q.s.options.actorVisit = actorVisit;
    await currentAction(q.s, socialCommand('profile', 'follow', { handle: 'root' }));
    assert.deepEqual(q.actions, ['intent ', 'tap id=FollowButton']);
});

test('当前资料页已关注或关注按钮换实例时不发送，核身过期也不按', async () => {
    for (const mode of ['already', 'replacement', 'expired']) {
        const before = liveDetail();
        const landing = live(view(visitor('root').nodes.map(n => mode === 'already' && n.identifier === 'FollowButton'
            ? { ...n, label: '正在关注' } : n)));
        const { actorVisit } = await socialOpen(before);
        const p = replay([before, before, landing]);
        p.s.options.actorVisit = actorVisit;
        await currentAction(p.s, socialCommand('detail', 'profile', { handle: 'root' }));
        const fresh = view(landing.nodes.map(n => mode === 'replacement' && n.identifier === 'FollowButton'
            ? { ...n, id: 'different' } : n));
        const q = replay([landing, fresh, fresh]);
        q.s.options.actorVisit = actorVisit;
        if (mode === 'expired') q.s.options.beforeSubmit = async () => {
            const t = q.s.now(); q.s.now = () => t + 60001;
        };
        const result = currentAction(q.s, socialCommand('profile', 'follow', { handle: 'root' }));
        if (mode === 'already') assert.ok((await result).noop);
        else await assert.rejects(result, /变化|过期/);
        assert.deepEqual(q.actions, []);
    }
});

test('一级和楼中各选一条可见未赞评论，跳过本人和已赞，指定 ID 不替换也不翻页', async () => {
    const list = (name: string, nested: boolean) => live(detail([
        { ...cell('1000000000000000004', '本人。 @me。 我的评论', 260), customActions: ['喜欢'] },
        { ...cell('1000000000000000005', '他人。 @other。 旧评论', 380), customActions: ['取消喜欢'] },
        { ...cell(nextId, '回复者。 @child。 目标评论', 510), customActions: [name] },
    ], false, nested ? 'visitor' : 'root', nested ? '评论作者' : '主帖作者'));
    for (const nested of [false, true]) {
        const before = list('喜欢', nested), after = list('撤销喜欢', nested);
        const args = nested ? { via: 'thread', postId: parentId, handle: 'visitor' } : rootArgs;
        async function enter() {
            if (!nested) return socialOpen(before);
            const source = liveDetail([parent, caption]);
            const { actorVisit } = await socialOpen(source), detailVisit = {};
            const p = replay([source, source, before]);
            Object.assign(p.s.options, { actorVisit, detailVisit });
            await currentAction(p.s, socialCommand('detail', 'thread', { commentId: parentId, commentHandle: 'visitor' }));
            return { actorVisit, detailVisit };
        }
        for (const target of [{}, { commentId: nextId, commentHandle: 'child' }]) {
            const p = replay([before, before, before, after]);
            Object.assign(p.s.options, await enter());
            assert.equal(p.s.options.actorVisit?.commentId, nextId);
            const result = await currentAction(p.s, socialCommand('detail', 'commentLike', { ...args, ...target }));
            assert.deepEqual(result.evidence, { id: args.postId, commentId: nextId, commentHandle: 'child', change: 'unliked→liked' });
            assert.deepEqual(p.actions, ['intent ', `likeRow ${nextId} 44 喜欢`]);
        }
        const already = replay([before, before]);
        Object.assign(already.s.options, await enter());
        assert.ok((await currentAction(already.s, socialCommand('detail', 'commentLike', { ...args, commentId: '1000000000000000005' }))).noop);
        assert.deepEqual(already.actions, []);
        const replaced = view(before.nodes.map(n => n.identifier === nextId ? { ...n, identifier: '1000000000000000006' } : n));
        for (const mode of ['missing', 'foreign', 'changed', 'wrong-level']) {
            const p = replay([mode === 'missing' ? replaced : before, before, replaced]);
            Object.assign(p.s.options, await enter());
            const c = socialCommand('detail', 'commentLike', { ...args, ...(mode === 'foreign' ? { commentId: nextId, commentHandle: 'other' } : {}) });
            if (mode === 'wrong-level') { if (nested) delete c.via; else c.via = 'thread'; }
            await assert.rejects(currentAction(p.s, c));
            assert.deepEqual(p.actions, mode === 'changed' ? ['intent '] : []);
        }
    }
});

test('合并评论缺账号时仅打开固定行核对作者，原位返回后点赞；本人和回错楼不写', async () => {
    const source = (name: string) => liveDetail([{ ...parent, customActions: [name] }, caption]);
    const before = source('喜欢');
    for (const mode of ['ok', 'self', 'wrong-stack', 'changed']) {
        const child = live(detail([], false, mode === 'self' ? 'me' : 'visitor', '评论作者', '评论正文'));
        const returned = mode === 'wrong-stack' ? live(detail([parent], false, 'other')) : before;
        const reread = mode === 'changed' ? source('取消喜欢') : before;
        const p = replay([before, before, child, child, returned, reread, before, source('取消喜欢')]);
        Object.assign(p.s.options, await socialOpen(before));
        assert.equal(p.s.options.actorVisit?.commentId, parentId);
        const result = currentAction(p.s, socialCommand('detail', 'commentLike', rootArgs));
        if (mode === 'ok') {
            assert.deepEqual((await result).evidence, { id: rootId, commentId: parentId, commentHandle: 'visitor', change: 'unliked→liked' });
            assert.deepEqual(p.actions, ['tap id=StatusText', 'tap id=NavigationBackButton', 'intent ', `likeRow ${parentId} 44 喜欢`]);
        } else {
            await assert.rejects(result);
            assert.ok(p.actions.every(a => ['tap id=StatusText', 'tap id=NavigationBackButton'].includes(a)));
        }
    }
});

test('当前首页独立按钮不能在读屏或记录意图后换实例；折叠卡跳过', async () => {
    for (const action of ['like', 'follow']) {
        const c = socialCommand('home', action, rootArgs);
        const original = socialHome();
        const button = action === 'like' ? 'StatusFavoriteButton' : 'FollowButton';
        const before = action === 'follow' ? original : live(view([...original.nodes.filter(n => n.identifier !== 'FollowButton')
            .map(n => n.identifier === rootId ? { ...n, customActions: [] } : n), el('喜欢', 282, { identifier: button })]));
        const changed = view(before.nodes.map(n => n.identifier === button ? { ...n, id: 'replacement' } : n));
        for (const late of [true, false]) {
            const p = replay([before, late ? before : changed, changed]);
            p.s.options.actorVisit = await socialActor(before);
            await assert.rejects(currentAction(p.s, c), /变化/);
            assert.deepEqual(p.actions, late ? ['intent '] : []);
        }
        const folded = view(before.nodes.map(n => n.identifier === rootId ? { ...n, label: '主帖作者。 @root。 主帖正文…' } : n));
        const q = replay([folded, folded]);
        q.s.options.actorVisit = await socialActor(folded);
        assert.deepEqual((await currentAction(q.s, c)).evidence, { postId: rootId, skipped: 'folded' });
        assert.deepEqual(q.actions, []);
    }
});

test('同一受控会话核身后可以在原首页卡片点赞，独立会话不能借用身份', async () => {
    const drawer = view([el('账号菜单', 71, { identifier: 'TUIAvatarImageView.123', value: 'me' }), el('@me', 144),
        el('0 正在关注', 174, { identifier: 'ProfileHeaderFollowing' }), el('0 关注者', 174, { identifier: 'ProfileHeaderFollowers' }),
        el('个人资料', 214), tab]);
    const card = (name: string) => view([dash, forYou, tab, { ...mainCard, pid: 44, label: '主帖作者。 @root。 主帖正文。 3 喜欢', customActions: [name] }]);
    const before = card('喜欢');
    const c = parsePageCommand({ start: 'current', source: 'home', action: 'like', postId: rootId, handle: 'root', configRevision: 1 });
    const p = replay([drawer, before, before, before, before, before, card('取消喜欢')]);
    await verifiedHome(p.s, before);
    const start = p.actions.length;
    await currentAction(p.s, c);
    assert.deepEqual(p.actions.slice(start), ['intent ', `likeRow ${rootId} 44 喜欢`]);
    const newSession = replay([before, before]);
    newSession.s.trace.push('account:verified');
    await assert.rejects(currentAction(newSession.s, c), /登录账号/);
    assert.deepEqual(newSession.actions, []);

    const prior = visitor('root');
    const following = view(prior.nodes.map(n => n.identifier === 'FollowButton' ? { ...n, label: '正在关注' } : n));
    const q = replay([drawer, before, before, detail(), detail(), prior, prior, prior, prior, following]);
    const landing = await verifiedHome(q.s, before);
    const d = await openDetail(q.s, landing, rootId, 'root');
    await profile(q.s, d, 'root');
    const atProfile = q.actions.length;
    await currentAction(q.s, parsePageCommand({ start: 'current', source: 'profile', action: 'follow', handle: 'root', configRevision: 1 }));
    assert.deepEqual(q.actions.slice(atProfile), ['intent ', 'tap id=FollowButton']);
});

test('当前首页关注只按原卡独立按钮；缺入口、错账号、已有状态不按，按钮消失不能确认', async () => {
    const drawer = view([el('账号菜单', 71, { identifier: 'TUIAvatarImageView.123', value: 'me' }), el('@me', 144),
        el('0 正在关注', 174, { identifier: 'ProfileHeaderFollowing' }), el('0 关注者', 174, { identifier: 'ProfileHeaderFollowers' }),
        el('个人资料', 214), tab]);
    const card = (label?: string, y = 282) => view([dash, forYou, tab,
        { ...mainCard, pid: 44, label: '主帖作者。 @root。 主帖正文。 3 喜欢' },
        ...(label ? [el(label, y, { identifier: 'FollowButton', pid: 44 })] : [])]);
    const before = card('关注 @root'), after = card('正在关注 @root');
    const command = parsePageCommand({ start: 'current', source: 'home', action: 'follow', postId: rootId, handle: 'root', configRevision: 1 });
    async function session(initial: View, ...frames: View[]) {
        const p = replay([drawer, initial, initial, initial, ...frames]);
        await verifiedHome(p.s, initial);
        p.actions.length = 0;
        return p;
    }
    const p = await session(before, before, after);
    const result = await currentAction(p.s, command);
    assert.deepEqual(result.evidence, { id: rootId, direct: true, handle: 'root', change: 'follow→following' });
    assert.deepEqual(p.actions, ['intent ', 'tap id=FollowButton']);
    const already = await session(after);
    assert.equal((await currentAction(already.s, command)).noop, '已经关注');
    assert.deepEqual(already.actions, []);
    const wrong = card('关注 @other');
    assert.equal(homeFromTree(wrong.nodes).posts[0]?.handle, 'root');
    const onlyButton = view([dash, forYou, tab, mainCard, el('关注 @root', 282, { identifier: 'FollowButton' })]);
    assert.equal(homeFromTree(onlyButton.nodes).posts[0]?.handle, undefined);
    const noAuthor = await session(onlyButton);
    await assert.rejects(currentAction(noAuthor.s, command), /没有独立作者证据/);
    assert.deepEqual(noAuthor.actions, []);
    for (const bad of [card(), wrong, card('关注 @root', 500)]) {
        const blocked = await session(bad);
        await assert.rejects(currentAction(blocked.s, command), /没有独立关注入口/);
        assert.deepEqual(blocked.actions, []);
    }
    const gone = await session(before, before, card(), card(), card());
    await assert.rejects(currentAction(gone.s, command), /关注状态没有变成已关注/);
    assert.deepEqual(gone.actions, p.actions);
});

test('2.4: 合并行只允许在意图后按名喜欢一次；同帖出现反向动作才算成功', async () => {
    const card = (customActions: string[], pid = 44) => view([dash, forYou, tab, { ...mainCard, customActions, pid }]);
    const before = card(['回复', '喜欢']), after = card(['回复', '取消喜欢']);
    const baseline = detail([el('喜欢', 282, { identifier: 'StatusFavoriteButton' })]);
    const seq = (initial: View, ...extra: View[]) => [initial, baseline, baseline, initial, initial, ...extra];
    const run = (p: ReturnType<typeof replay>, v = before) => cardAction(p.s, v, rootId, 'root', 'like');
    const ok = replay(seq(before, before, before, after));
    assert.equal((await run(ok)).noop, undefined);
    const once = [`tap id=${rootId}`, 'tap id=NavigationBackButton', 'intent ', `likeRow ${rootId} 44 喜欢`];
    assert.deepEqual(ok.actions, once);
    const old = replay(seq(after));
    assert.equal((await run(old, after)).noop, '已经点过赞');
    assert.deepEqual(old.actions, once.slice(0, 2));
    for (const names of [['喜欢', 'Like'], ['喜欢', '取消喜欢'], ['喜欢', '喜欢']]) {
        const dup = card(names), p = replay(seq(dup));
        await assert.rejects(run(p, dup));
        assert.deepEqual(p.actions, once.slice(0, 2));
    }
    const noGate = replay(seq(before, before));
    noGate.s.options.beforeSubmit = undefined;
    await assert.rejects(run(noGate), /授权/);
    assert.deepEqual(noGate.actions, once.slice(0, 2));
    for (const changed of [after, card(['喜欢'], 45), card(['回复']), card(['Like'])]) {
        const p = replay(seq(before, changed));
        await assert.rejects(run(p));
        assert.equal(p.s.submitted, false);
        assert.deepEqual(p.actions, once.slice(0, 3));
    }
    for (const p of [replay(seq(before, before), [done(), done(), done('unknown')]),
        replay(seq(before, before, before, before, before)), replay(seq(before, before, card(['回复']), card([]), card([])))]) {
        await assert.rejects(run(p));
        assert.equal(p.s.submitted, true);
        assert.deepEqual(p.actions, once);
    }
});

test('4.2 / 4.3: 评论头像 → 对方主页另一帖 → 原个人页 → 原评论 → For You，全程逐级后退', async () => {
    const thread = detail([parent, avatar]);
    const account = visitor('visitor');
    account.nodes.push(el('个人主页帖', 507, { role: 'text', identifier: 'StatusText' }));
    const post = detail([], false, 'visitor', '作者', '个人主页帖');
    const p = replay([thread, account, account, post, post, account, account, thread, thread, feed()]);
    const visit = await profile(p.s, start(thread), 'visitor', parentId);
    const opened = await openDetail(p.s, visit.view, nextId, 'visitor', visit.snapshot);
    const home = await returnStack(p.s, opened, visit);
    assert.equal(homeFromTree(home.nodes).forYou, true);
    assert.deepEqual(p.actions, ['tap id=StatusAvatarButton', 'tap id=StatusText', ...Array<string>(3).fill('tap id=NavigationBackButton')]);
    assert.ok(p.s.trace.includes(`back:detail:${rootId}:${parentId}`));
});

test('4.3: 一键越过置顶图，资料标题收起后仍只打开指定帖子并逐层后退', async () => {
    const thread = detail([parent, avatar]);
    const nav = { ...back, pid: 44 };
    const posts = el('帖子', 220, { selected: true, pid: 44 });
    const pinned = { ...cell('1000000000000000004', '置顶。 图片。 8 喜欢', 430), pid: 44,
        frame: { x: 0, y: 430, w: 393, h: 240 } };
    const top = view([nav, el('@visitor', 160, { role: 'text', identifier: 'ProfileHeaderSubtitle' }), posts,
        el('关注', 188, { identifier: 'FollowButton' }), pinned, tab]);
    const collapsed = view([nav, posts, tab, el('42 个帖子', 89, { role: 'text', pid: 44,
        identifier: 'ProfileHeaderCompressedSubtitle' }),
        { ...cell(nextId, '作者。 个人主页帖。 6 喜欢', 507), pid: 44 }]);
    const post = detail([], false, 'visitor', '作者', '个人主页帖');
    const find = { start: 'current', action: 'findOpen', source: 'profile', postId: nextId, handle: 'visitor', configRevision: 1, limit: 1 };
    assert.throws(() => parsePageCommand({ ...find, limit: 6 }));
    const direct = replay([top, top, collapsed, collapsed, post]);
    direct.s.phone.dragProfilePosts = async () => { direct.actions.push('drag profile'); return done(); };
    await currentAction(direct.s, parsePageCommand(find));
    assert.deepEqual(direct.actions, ['drag profile', `tap id=${nextId}`]);
    const noSearch = replay([top]);
    await assert.rejects(currentAction(noSearch.s, parsePageCommand({ start: 'current', action: 'open', source: 'profile',
        postId: nextId, handle: 'visitor', configRevision: 1 })));
    assert.deepEqual(noSearch.actions, []);
    const p = replay([thread, top, top, collapsed, collapsed, post, post, collapsed, collapsed, thread, thread, feed()]);
    p.s.phone.dragProfilePosts = async () => { p.actions.push('drag profile'); return done(); };
    const visit = await profile(p.s, start(thread), 'visitor', parentId);
    const result = await profileJourney(p.s, visit, nextId);
    assert.equal(result.id, nextId);
    assert.equal(profileFromTree(collapsed.nodes).page, 'unknown');
    assert.deepEqual(p.actions, ['tap id=StatusAvatarButton', 'drag profile', `tap id=${nextId}`,
        ...Array<string>(3).fill('tap id=NavigationBackButton')]);
    assert.ok(p.s.trace.includes(`back:detail:${rootId}:${parentId}`));

    for (const bad of [top, view(collapsed.nodes.map(n => n === nav ? { ...n, id: 'different' } : n)),
        view(collapsed.nodes.map(n => n === posts ? { ...n, selected: false } : n))]) {
        const stopped = replay([thread, top, top, bad]);
        stopped.s.phone.dragProfilePosts = async () => { stopped.actions.push('drag profile'); return done(); };
        const incoming = await profile(stopped.s, start(thread), 'visitor', parentId);
        await assert.rejects(profileJourney(stopped.s, incoming, nextId));
        assert.deepEqual(stopped.actions, ['tap id=StatusAvatarButton', 'drag profile']);
    }
});

test('详情合并同一列内紧邻的正文行，并保留空行的双空格', () => {
    const text = (value: string, y: number, x = 9) => el('', y, { role: 'text', value, frame: { x, y, w: 180, h: 23.3 } });
    const base = detail().nodes.filter(n => n.value !== '主帖正文');
    const footer = el('时间', 311.7, { identifier: 'TweetDetailsFooter', role: 'text' });
    const blocks = [text('正文第一行', 192), text('正文第二行', 215.3), text('另起一段正文', 261.8)];
    assert.equal(otherPostFromTree([...base, ...blocks, footer]).post?.text, '正文第一行 正文第二行  另起一段正文');
    assert.equal(otherPostFromTree([...base, ...blocks.slice(0, 2), text('别列内容', 261.8, 250), footer]).post, null);
});

test('异常页不误认播放器、作者与操作栏；锁屏/条款阻断，不把正文当弹层', () => {
    const close = el('关闭', 70, { identifier: 'CloseButton' });
    assert.equal(isVideoPlayer([close, el('视频进度控制', 650)]), true);
    assert.equal(isVideoPlayer([close]), false);
    assert.equal(isVideoPlayer([header]), false);
    assert.equal(isLocked([el('手电筒', 700, { identifier: 'flashlight-orb-button' })]), true);
    assert.equal(blockingNotice([el('收到了', 300)]), '收到了');
    assert.equal(blockingNotice([forYou, cell(rootId, 'A。 收到了。 服务条款更新', 234)]), null);
    const post = otherPostFromTree(detail([parent, el('喜欢', 376, { identifier: 'StatusFavoriteButton' })]).nodes);
    assert.equal(post.page, 'post');
    assert.deepEqual(post.post, { author: '主帖作者', handle: 'root', text: '主帖正文' });
    assert.equal(post.follow, 'follow');
    assert.equal(post.like, 'unknown');
    assert.equal(post.editProfile, false);
    assert.equal(otherPostFromTree([close, el('视频进度控制', 520)]).page, 'unknown');
    assert.equal(profileFromTree(detail().nodes).page, 'unknown');
    assert.deepEqual(composerEvidence(editor('', '回复 ⁦‪@visitor‬⁩ 和 ⁦‪@root‬⁩').nodes).handles, ['@visitor', '@root']);
});
