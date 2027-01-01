import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { parsePageCommand } from '../src/x/page-command.js';
import { decodeIph, freshRead, IphClient, countIphDaemons, type IphReply } from '../src/x/device/iph-client.js';
import { runFlow, sent } from '../src/x/device/iph-flow.js';
import { PageSession, type Phone } from '../src/x/device/iph-screen.js';

const raw = (value: object, exit = 0) => decodeIph(JSON.stringify(value), exit);

test('同一 UDID 的多个 iph daemon 会话被识别为冲突', () => {
    const udid = '00008000-0000000000000001';
    const ps = [
        `/tmp/iph-a/iph daemon --udid ${udid}`,
        `/tmp/iph-b/iph daemon --udid ${udid}`,
        `/tmp/iph-other/iph daemon --udid another-phone`,
        `node iph daemon --udid ${udid}`,
    ].join('\n');
    assert.equal(countIphDaemons(udid, ps), 2);
    assert.equal(countIphDaemons('another-phone', ps), 1);
});

const ok = raw({ ok: true, outcome: 'done' });
const pending = raw({ ok: true, outcome: 'pending', request_id: 'request-1' }, 3);
test('pending 只查询同一请求；不重新发手势，超时、空输出、done + ok:false 均不能算成功', async () => {
    const requests: string[][] = [], results = [pending, pending, ok];
    assert.equal(await freshRead(async args => { requests.push(args); return results.shift()!; }), ok);
    assert.deepEqual(requests, [['read', '--full', '--max-age', '0'], ['read', '--full', '--request-id', 'request-1'], ['read', '--full', '--request-id', 'request-1']]);
    let reads = 0;
    assert.equal((await freshRead(async () => { reads++; return pending; })).outcome, 'pending');
    assert.equal(reads, 3);
    for (const rejected of [pending, raw({ ok: false, outcome: 'done' }), raw({ ok: true, outcome: 'done' }),
        raw({ ok: true, outcome: 'unknown' }),
        raw({ ok: true, outcome: 'done' }, 2), decodeIph('', null), decodeIph('not json', 0), raw({ ok: true, outcome: 'done', sent: false })]) {
        assert.equal(sent(rejected), false);
    }
    const [node] = raw({ elements: [{ label: '喜欢', role: 'button' }] }).elements;
    assert.equal(node.onScreen, false);
    assert.equal(node.enabled, false);
});

test('同票等待读屏：拒绝换票的 pending 或完成回执，超限仅报告等待阶段和时长', async () => {
    for (const outcome of ['pending', 'done']) {
        const replies = [pending, raw({ ok: true, outcome, request_id: 'other' }, outcome === 'pending' ? 3 : 0)];
        const r = await freshRead(async () => replies.shift()!);
        assert.equal(r.ok, false);
        assert.equal(r.errorCode, 'ax_ticket_changed');
        assert.equal(replies.length, 0);
    }
    const ticket = '9f6254c1-a3f0-4a2e-b084-92fa3bdec4c5';
    for (const [request_id, trustworthy, exit] of [[ticket, true, 3], ['not-a-ticket', false, 3], [ticket, false, 1]] as const) {
        const stalled = raw({ ok: true, outcome: 'pending', request_id, ax_state: 'additional_only', ax_pending_ms: 42000 }, exit);
        const { phone, input } = phoneWith(async () => stalled, async () => assert.fail('不应截图'));
        const s = new PageSession(phone, options);
        await assert.rejects(s.view(), (err: Error & { requestId?: string }) => {
            assert.equal(err.message, '读屏失败：pending（additional_only，42000 ms）');
            assert.doesNotMatch(String(err), new RegExp(request_id));
            assert.doesNotMatch(JSON.stringify(err), new RegExp(request_id));
            assert.equal(err.requestId, trustworthy ? ticket : undefined);
            return true;
        });
        assert.deepEqual(input, []);
    }
});

test('手势后独立取完整树，不继承 iph 内部观察；显式读取一旦 pending 仍只等原请求', async () => {
    const requests: string[][] = [], results = [pending, pending, ok];
    assert.equal(await freshRead(async args => { requests.push(args); return results.shift()!; }, true), ok);
    assert.deepEqual(requests, [['read', '--full', '--reask'], ['read', '--full', '--request-id', 'request-1'],
        ['read', '--full', '--request-id', 'request-1']]);
    const stale = raw({ ok: true, outcome: 'done', superseded: true, elements: [{ label: '前一页' }] });
    assert.equal(stale.ok, false);
    assert.equal(stale.errorCode, 'ax_superseded');
});

test('仅同票完成后被新画面替代时丢弃旧树，额外观察最多一轮；不重发输入', async () => {
    const old = raw({ ok: true, outcome: 'done', superseded: true, elements: [{ role: 'text' }] });
    assert.deepEqual(old.elements, []);
    const calls: string[][] = [], replies = [pending, old, pending, ok];
    assert.equal(await freshRead(async args => { calls.push(args); return replies.shift()!; }, true), ok);
    assert.deepEqual(calls, [['read', '--full', '--reask'], ['read', '--full', '--request-id', 'request-1'],
        ['read', '--full', '--max-age', '0'], ['read', '--full', '--request-id', 'request-1']]);
    for (const [last, expected] of [[old, 3], [raw({ ok: false, outcome: 'done', superseded: true }), 2],
        [raw({ ok: true, outcome: 'done', superseded: true, request_id: 'other' }), 2],
        [raw({ ok: true, outcome: 'done', superseded: true, phone_locked: true }), 2],
        [raw({ ok: true, outcome: 'pending', superseded: true }, 3), 2]] as const) {
        const results = [pending, last, old];
        assert.equal((await freshRead(async () => results.shift()!)).ok, false);
        assert.equal(3 - results.length, expected);
    }
});

test('控件只走原生 AX；无回执、拒绝或超时不补发触摸，坐标在调用 iph 前拒绝', async t => {
    const dir = await mkdtemp(join(tmpdir(), 'x-ax-'));
    t.after(() => rm(dir, { recursive: true, force: true }));
    const bin = join(dir, 'iph');
    await writeFile(bin, `#!/usr/bin/env node
const fs = require('node:fs');
fs.appendFileSync(__dirname + '/calls', JSON.stringify(process.argv.slice(2)) + '\\n');
process.stdout.write(fs.readFileSync(__dirname + '/reply'));
`, { mode: 0o700 });
    const p = new IphClient(bin, 'phone');
    const accepted = { ok: true, outcome: 'done', sent: true, input_method: 'ax', ax_accepted: true };
    const respond = (r: object) => writeFile(join(dir, 'reply'), JSON.stringify(r));
    await respond(accepted);
    const b = await p.tap('id=NavigationBackButton');
    assert.equal(sent(b), true);
    assert.equal(b.inputMethod, 'ax');
    assert.equal(b.axAccepted, true);
    assert.equal(sent(await p.tap('label="Cancel reply"')), true);
    const rejected = [{ ...accepted, ax_accepted: false }, { ...accepted, input_method: 'hid' },
        { ...accepted, sent: undefined }, { ok: true, outcome: 'done', sent: true }, { ...accepted, outcome: 'unknown' },
        { ok: false, outcome: 'not_sent', sent: false, error: { code: 'ax_timeout' } }];
    for (const response of rejected) {
        await respond(response);
        const actual = await p.tap('id=123');
        assert.equal(sent(actual), false);
        assert.equal(actual.outcome === 'not_sent', response.outcome === 'not_sent');
    }
    await assert.rejects(async () => p.tap('120,190'), /选择器/);
    await respond(accepted);
    assert.equal(sent(await p.scroll('up', 'id=TweetDetailsFooter')), true);
    await respond({ ok: true, outcome: 'done', sent: true });
    assert.equal(sent(await p.scroll('down', 'id=123')), false);
    assert.equal(sent(await p.escape()), true);
    assert.equal(sent(await p.dragList(195, 550, 350, 'slow')), true);
    assert.equal(sent(await p.dragList(195, 350, 550, 'fast')), true);
    assert.throws(() => p.dragList(195, 350, 351, 'slow'));
    assert.throws(() => p.dragList(195, 350, 550, 'flick' as 'fast'));
    await p.read(true);
    await p.read();
    const id = '1000000000000000001';
    const named = { ...accepted, pid: 44, action: '回复' };
    await respond(named);
    assert.equal(sent(await p.custom(id, 44, '回复')), true);
    for (const r of [{ ...named, pid: 45 }, { ...named, action: '喜欢' }, { ...named, ax_accepted: false }, accepted]) {
        await respond(r);
        assert.equal((await p.custom(id, 44, '回复')).outcome, 'unknown');
    }
    for (const [target, pid, name] of [['1,2', 44, '回复'], [id, 0, '回复'], [id, 44, '喜欢'], [id, 44, 'Reply now']] as const) {
        await assert.rejects(async () => p.custom(target, pid, name), /自定义动作/);
    }
    await respond({ ...named, action: '喜欢' });
    assert.equal(sent(await p.likeRow(id, 44, '喜欢')), true);
    assert.equal((await p.likeRow(id, 44, 'Like')).outcome, 'unknown');
    for (const inverse of ['撤销喜欢', '取消喜欢', 'Unlike']) {
        await assert.rejects(async () => p.likeRow(id, 44, inverse as 'Like'), /自定义动作/);
        await assert.rejects(async () => p.custom(id, 44, inverse), /自定义动作/);
    }
    await assert.rejects(async () => p.likeRow('1,2', 44, 'Like'), /自定义动作/);
    const calls = (await readFile(join(dir, 'calls'), 'utf8')).trim().split('\n').map(line => JSON.parse(line));
    assert.deepEqual(calls, [
        ...['id=NavigationBackButton', 'label="Cancel reply"', ...rejected.map(() => 'id=123')]
            .map(sel => ['--udid', 'phone', 'tap', sel, '--ax', '--no-wait']),
        ['--udid', 'phone', 'scroll', 'up', '--ax-at', 'id=TweetDetailsFooter'],
        ['--udid', 'phone', 'scroll', 'down', '--ax-at', 'id=123'],
        ['--udid', 'phone', 'key', 'esc'],
        ['--udid', 'phone', 'swipe', '195,550,195,350', '--drag', '--duration', '650'],
        ['--udid', 'phone', 'swipe', '195,350,195,550', '--drag', '--duration', '190'],
        ['--udid', 'phone', 'read', '--full', '--reask', '--raw'],
        ['--udid', 'phone', 'read', '--full', '--max-age', '0'],
        ...Array.from({ length: 5 }, () => ['--udid', 'phone', 'ax-actions', `id=${id}`, '--pid', '44', '--perform', '回复']),
        ...['喜欢', 'Like'].map(name => ['--udid', 'phone', 'ax-actions', `id=${id}`, '--pid', '44', '--perform', name]),
    ]);
});

test('命令拒绝隐式目标、非法源、无效停留、同一父子、空文案及注入的授权', () => {
    const home = { source: 'home', configRevision: 1 };
    const post = { ...home, source: 'detail', postId: '123', handle: '@author' };
    const reply = { ...post, action: 'reply', text: '原样', commentId: '124', commentHandle: 'recipient' };
    assert.deepEqual(parsePageCommand(reply), reply);
    for (const bad of [undefined, {}, { ...home, action: 'open' }, { ...post, action: 'like', text: 'no' },
        { ...reply, commentHandle: undefined }, { ...reply, commentId: '123' }, { ...reply, source: 'home' },
        { ...reply, text: ' ' }, { ...reply, postId: 123 }, { ...reply, handle: '@a.b' }, { ...reply, verified: true },
        { ...home, action: 'dwell', postId: '123', dwellMs: 0 }, { ...home, action: 'browse', limit: 11 },
        { ...post, source: 'profile', action: 'open' }, { ...post, action: 'toString' }]) assert.throws(() => parsePageCommand(bad));
});

const options = { signal: new AbortController().signal, expectedHandle: 'fixture_me', appVersion: '12.46' };
function phoneWith(read: () => Promise<IphReply>, screenshot: () => Promise<Buffer>) {
    const input: string[] = [];
    const gesture = async (what: string) => { input.push(what); return ok; };
    const phone: Phone = { read, screenshot, tap: gesture, type: gesture, custom: gesture, likeRow: gesture, scroll: gesture, escape: () => gesture('esc') };
    return { phone, input };
}
const ax = {
    ok: true, outcome: 'done', pass: 'full', apps: [{ bundle_id: 'com.atebits.Tweetie2', pid: 44 }], screen: { width: 393, height: 852 },
    elements: [
        { identifier: 'Timelines_tab', role: 'text', selected: true, frame: { x: 0, y: 769, w: 79, h: 49 } },
        { label: '为你推荐', role: 'button', selected: true, frame: { x: 8, y: 113, w: 110, h: 44 } },
        { label: 'A。 已验证。 这是一条视频。 视频。 15 小时前。 36 回复。', role: 'text', identifier: '1000000000000000001', frame: { x: 0, y: 235, w: 393, h: 582 } },
    ].map(n => ({ ...n, pid: 44, enabled: true, on_screen: true })),
};
const command = parsePageCommand({ action: 'dump', source: 'home', configRevision: 1 });
test('fork 普通完整树按名称发现，不丢弃同名动作，也不转发原始属性', () => {
    const row = { ...ax.elements[2], custom_actions: ['回复', '回复', 'Like', '未知'],
        raw: { 13: [{ AXPCustomActionName: '关注', AXPCustomActionIdentifier: 'private-id' }] } };
    const reply = raw({ ...ax, elements: [row] });
    assert.deepEqual(reply.elements[0].customActions, ['回复', '回复', 'Like']);
    assert.doesNotMatch(JSON.stringify(reply), /未知|private-id|关注/);
});

test('反向动作可用于同一进程的裁切行回读，但不能授权点击或反向执行', async () => {
    const { rowLikeAction, rowLikeReadback } = await import('../src/x/device/iph-screen.js');
    const original = ax.elements[2];
    const id = original.identifier!;
    const row = { ...original, frame: { ...original.frame, y: 0 } };
    const view = (names: string[], extra = false) => {
        const e = { ...row, custom_actions: names };
        return { nodes: raw({ ...ax, elements: [...ax.elements.slice(0, 2), e, ...(extra ? [e] : [])] }).elements,
            screen: ax.screen, image: Buffer.alloc(0) };
    };
    for (const name of ['撤销喜欢', '取消喜欢', 'Unlike']) {
        const v = view([name]);
        assert.deepEqual(v.nodes[2].customActions, [name]);
        assert.throws(() => rowLikeAction(v, id), /不可见/);
        const forward = name === 'Unlike' ? 'Like' : '喜欢';
        assert.equal(rowLikeReadback(v, id, 44, forward), 'liked');
        assert.throws(() => rowLikeReadback(v, id, 45, forward));
        assert.throws(() => rowLikeReadback(view([name], true), id, 44, forward));
        assert.throws(() => rowLikeReadback(view([name, forward]), id, 44, forward));
        assert.throws(() => rowLikeReadback(view([name, name]), id, 44, forward));
    }
    for (const names of [[], ['回复'], ['喜欢'], ['Unlike']]) {
        assert.notEqual(rowLikeReadback(view(names), id, 44, '喜欢'), 'liked');
    }
});

test('dump 分开列出可见按钮 ID 和行上的自定义动作名称，不带地址、任意名称或临时对象 ID', async () => {
    const button = { ...ax.elements[1], selected: false, identifier: 'NavigationBarDashButton', label: '账号菜单' };
    const row = { ...ax.elements[2], id: 'temporary-object', raw: { 13: [
        { AXPCustomActionName: '回复', AXPCustomActionIdentifier: 'Target:0xdeadcafe' },
        { AXPCustomActionName: '喜欢' }, { AXPCustomActionName: '查看帖子作者的个人资料' },
        { AXPCustomActionName: '任意私有文本' }, null,
    ] } };
    const reply = raw({ ...ax, elements: [...ax.elements.slice(0, 2), row, button] });
    const im = await sharp(Buffer.from('<svg width="393" height="852" xmlns="http://www.w3.org/2000/svg"><rect width="393" height="400" fill="white"/></svg>')).png().toBuffer();
    const p = phoneWith(async () => reply, async () => im);
    const result = await runFlow(p.phone, command, options);
    assert.equal(result.ok, true);
    assert.deepEqual((result.data as { evidence: { ax: unknown } }).evidence.ax, {
        buttonIds: ['NavigationBarDashButton'],
        rows: [{ statusId: '1000000000000000001', customActions: ['回复', '喜欢', '查看帖子作者的个人资料'] }],
    });
    assert.doesNotMatch(JSON.stringify(result), /temporary-object|私有文本|deadcafe/);
    assert.deepEqual(p.input, []);
});

test('dump: 锁屏、黑屏旧树、系统授权、外部遮挡和进程更换均无输入', async () => {
    const black = await sharp({ create: { width: 393, height: 852, channels: 3, background: 'black' } }).png().toBuffer();
    for (const input of [ax, { ...ax, phone_locked: true }, { ...ax, apps: [{ bundle_id: 'com.apple.springboard', pid: 12 }] },
        { ...ax, elements: [...ax.elements, { ...ax.elements[0], role: 'alert' }] }, { ...ax, elements: [...ax.elements, { ...ax.elements[0], pid: 12 }] }]) {
        const p = phoneWith(async () => raw(input), async () => black);
        const result = await runFlow(p.phone, command, options);
        assert.equal(result.outcome, 'failed');
        if (input === ax) assert.match(result.reason, /黑屏/);
        assert.deepEqual(p.input, []);
    }
    const image = await sharp(black).composite([{ input: { create: { width: 80, height: 100, channels: 3, background: 'white' } } }]).png().toBuffer();
    const p = phoneWith(async () => raw(ax), async () => image);
    assert.equal((await runFlow(p.phone, command, options)).outcome, 'verified');
    const session = new PageSession(p.phone, options);
    await session.view();
    p.phone.read = async () => raw({ ...ax, apps: [{ ...ax.apps[0], pid: 45 }] });
    await assert.rejects(session.view(), /进程/);
    assert.deepEqual(p.input, []);
});

test('没有回调、版本未验证或被取消时在读屏前停止；写后断开不可重发', async () => {
    const write = parsePageCommand({ action: 'like', source: 'home', postId: '111', handle: 'other', configRevision: 1 });
    const p = phoneWith(async () => assert.fail('不应读取'), async () => assert.fail('不应截图'));
    const closed = await runFlow(p.phone, write, options);
    assert.equal(closed.outcome, 'not_sent');
    assert.match(closed.reason, /手动设备任务/);
    for (const extra of [{ appVersion: 'different' }, { signal: AbortSignal.abort() }]) {
        const result = await runFlow(p.phone, write, { ...options, ...extra, beforeSubmit: async () => assert.fail('不应提交') });
        assert.equal(result.outcome, 'not_sent');
        assert.doesNotMatch(result.reason, /不应读取/);
    }
    assert.deepEqual(p.input, []);
    let intents = 0;
    const s = new PageSession(p.phone, { ...options, beforeSubmit: async () => { intents++; } });
    for (const selector of ['id=1000000000000000001', '160,630']) {
        await assert.rejects(s.submit(selector, '', async () => {}), /独立控件/);
        assert.equal(s.submitted, false);
    }
    assert.equal(intents, 0);
    assert.deepEqual(p.input, []);
    p.phone.tap = async () => { throw new Error('设备掉线'); };
    await assert.rejects(s.submit('id=StatusFavoriteButton', '', async () => {}), /设备掉线/);
    assert.equal(s.submitted, true);
    await assert.rejects(s.submit('id=StatusFavoriteButton', '', async () => {}), /一次性/);
    assert.equal(intents, 1);
});
