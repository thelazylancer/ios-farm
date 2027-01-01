import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import sharp from 'sharp';
import { type IphElement, type IphReply } from '../src/x/device/iph-client.js';
import { assertProfileStack } from '../src/x/device/iph-navigation.js';
import { runFlow } from '../src/x/device/iph-flow.js';
import { parsePageCommand } from '../src/x/page-command.js';
import { deferKnownAppleNotice, localAppleNoticeRecovery, recoverKnownAppleNotice } from '../src/x/device/iph-recovery.js';
import { PageSession, type Phone, type View } from '../src/x/device/iph-screen.js';

const screen = { width: 393, height: 852 };
const pid = 23;
const rootId = 'a1000000';
const node = (id: string, role: string, label: string, frame: IphElement['frame']): IphElement => ({
    id, role, label, frame, pid, value: '', identifier: '', onScreen: true, enabled: true, selected: false,
    parent: role === 'application' ? '' : rootId,
});
const full = (elements: IphElement[], bundle_id = 'com.apple.springboard'): IphReply => ({
    ok: true, outcome: 'done', pass: 'full', screen, apps: [{ bundle_id, pid }], elements, errorCode: '', errorMessage: '',
});
const known = full([
    node(rootId, 'application', '', { x: 0, y: 0, w: 393, h: 852 }),
    node('a1000001', 'text', 'Apple账户验证', { x: 60, y: 320, w: 270, h: 28 }),
    node('a1000002', 'text', '请验证绑定的测试账户。', { x: 60, y: 358, w: 260, h: 42 }),
    node('a1000003', 'button', '以后', { x: 60, y: 414, w: 136, h: 44 }),
    node('a1000004', 'button', '设置', { x: 196, y: 414, w: 135, h: 44 }),
]);
function replay(raw: IphReply[], restore = true, hasWriteGate = false) {
    const events: string[] = [];
    const draftFree = { nodes: [], screen, image: Buffer.alloc(0) };
    const unexpected = async () => assert.fail('unexpected input');
    const phone: Phone = {
        read: async () => { events.push('read'); assert(raw.length); return raw.shift()!; },
        tap: async selector => { events.push(selector); return { ...full([]), sent: true, inputMethod: 'ax', axAccepted: true }; },
        custom: unexpected, likeRow: unexpected, scroll: unexpected, escape: unexpected, type: unexpected, screenshot: unexpected,
    };
    class Replay extends PageSession {
        override async view(): Promise<View> { events.push('restore'); if (!restore) throw new Error('仍有系统遮挡'); return draftFree; }
        override async wait() {}
    }
    const s = new Replay(phone, { expectedHandle: 'fixture_me', appVersion: '12.46', signal: new AbortController().signal,
        ...(hasWriteGate ? { beforeSubmit: unexpected } : {}) });
    const claim = async () => { events.push('claim'); };
    const verify = async (view: View) => { assert.equal(view, draftFree); events.push('verify'); };
    return { s, events, claim, verify };
}

const x = full([
    node(rootId, 'application', '', { x: 0, y: 0, w: 393, h: 852 }),
    { ...node('a1000010', 'button', '返回', { x: 5, y: 60, w: 44, h: 44 }), identifier: 'NavigationBackButton' },
], 'com.atebits.Tweetie2');
const compactProfile = { ...x, elements: [...x.elements,
    { ...node('a1000011', 'text', '42 个帖子', { x: 60, y: 60, w: 100, h: 44 }), identifier: 'ProfileHeaderCompressedSubtitle' },
    { ...node('a1000012', 'button', '帖子', { x: 18, y: 220, w: 60, h: 44 }), selected: true },
] };
async function sessionReplay(raw: IphReply[], current = false) {
    const events: string[] = [];
    const unexpected = async () => assert.fail('unexpected input');
    const image = await sharp({ create: { width: 393, height: 792, channels: 3, background: 'white' } })
        .extend({ left: 0, right: 0, top: 60, bottom: 0, background: 'black' }).png().toBuffer();
    const phone: Phone = {
        read: async inspect => { events.push(inspect ? 'inspect' : 'read'); assert(raw.length); return raw.shift()!; },
        tap: async selector => { events.push(selector); return { ...full([]), sent: true, inputMethod: 'ax', axAccepted: true }; },
        custom: unexpected, likeRow: unexpected, scroll: unexpected, escape: unexpected, type: unexpected, screenshot: async () => image,
    };
    class Replay extends PageSession { override async wait() {} }
    const options = { expectedHandle: 'fixture_me', appVersion: '12.46', signal: new AbortController().signal,
        deferAppleNotice: (session: PageSession, first: IphReply) => deferKnownAppleNotice(session, known, first),
    };
    return { s: new Replay(phone, options, current), events };
}

const laterPress = 'label=以后 id=a1000003 role=button';
const status = '1000000000000000001';
const control = (identifier: string, label: string, y: number, extra: Partial<IphElement> = {}) => ({
    ...node(identifier || label, 'button', label, { x: 8, y, w: 120, h: 30 }), identifier, ...extra,
});
const timeline = (action = '喜欢') => full([x.elements[0]!, control('Timelines_tab', '主页', 770, { selected: true }),
    control('', '为你推荐', 105, { selected: true }), control('NavigationBarDashButton', '账号', 55),
    control(status, '作者。 @writer。 正文', 210, { role: 'text', frame: { x: 0, y: 210, w: 393, h: 125 }, customActions: ['回复', action] }),
], 'com.atebits.Tweetie2');
const drawer = full([x.elements[0]!, timeline().elements[1]!, control('TUIAvatarImageView.123', '账号菜单', 72, { value: 'fixture_me' }),
    control('', '@fixture_me', 130), control('ProfileHeaderFollowers', '0 关注者', 172), control('ProfileHeaderFollowing', '0 正在关注', 212),
    control('', '个人资料', 262)], 'com.atebits.Tweetie2');
const homeCommand = (action: string, args = {}) => parsePageCommand({ start: 'current', source: 'home', configRevision: 1, action, ...args });

test('Apple interruption after revealing tabs resumes only the landing read, never a second drag', async () => {
    const home = timeline(), row = home.elements[4]!;
    const hidden = full([x.elements[0]!, control('FabComposeButton', '撰写帖子', 753, { frame: { x: 320, y: 753, w: 56, h: 56 } }),
        { ...row, frame: { ...row.frame, y: 175 } }], 'com.atebits.Tweetie2');
    for (const landing of [home, compactProfile, known]) {
        const { s, events } = await sessionReplay([hidden, hidden, known, known, landing], true);
        s.phone.dragList = (_x, _from, _to, speed) => s.phone.tap(`drag:${speed}`);
        const result = await runFlow(s.phone, homeCommand('recover'), s.options);
        assert.equal(result.ok, landing === home, result.reason);
        assert.deepEqual(events.filter(e => e !== 'read' && e !== 'inspect'), ['drag:slow', laterPress]);
        const diag = (result.data as { diagnostics: PageSession['diagnostics'] }).diagnostics;
        assert.equal(diag.sentCount, 1);
        assert.equal(diag.recoveryInput, 'sent');
    }
});

test('scheduled verification and likes resume the interrupted read, with only one business press before or after Later', async () => {
    await Promise.all(['drawer', 'initial', 'intent', 'after', 'wrong-page'].map(async stage => {
        const home = timeline(), after = timeline('取消喜欢');
        const interrupt = (when: string, restored: IphReply) => stage === when ? [known, known, restored] : [restored];
        const raw = [home, ...interrupt('drawer', drawer), home, ...interrupt('initial', home), home,
            ...stage === 'wrong-page' ? [known, known, compactProfile] : interrupt('intent', home), ...interrupt('after', after)];
        const { s, events } = await sessionReplay(raw, true);
        const options = { ...s.options, actorVisit: {}, beforeSubmit: async () => { events.push('intent'); } };
        s.phone.escape = () => s.phone.tap('escape');
        s.phone.likeRow = (id, _pid, name) => s.phone.tap(`${id}:${name}`);
        const auth = await runFlow(s.phone, homeCommand('verifyActor'), options);
        assert.ok(auth.ok, `${stage}: ${auth.reason}`);
        const result = await runFlow(s.phone, homeCommand('like', { postId: status, handle: 'writer' }), options);
        assert.equal(result.outcome, stage === 'wrong-page' ? 'not_sent' : 'verified', `${stage}: ${result.reason}`);
        const input = events.filter(e => e !== 'read' && e !== 'inspect');
        assert.equal(input.filter(e => e === laterPress).length, 1);
        assert.deepEqual(input.filter(e => e !== laterPress), ['id=NavigationBarDashButton', 'escape', 'intent',
            ...stage === 'wrong-page' ? [] : [`${status}:喜欢`]]);
        const diag = (result.data as { diagnostics: PageSession['diagnostics'] }).diagnostics;
        assert.equal(diag.sentCount, stage === 'wrong-page' ? 0 : 1);
        if (stage !== 'drawer') assert.equal(diag.recovered, true);
    }));
});

test('Apple interruption during a comment resumes only that editor read and never repeats typing or publishing', async () => {
    const text = 'One reply.';
    const editor = (value: string, to = '@writer', actor = 'fixture_me', focused = true) => full([x.elements[0]!,
        control('', '取消', 68), control('ComposeSendTweetButton', '发布', 68, { enabled: !!value, frame: { x: 300, y: 68, w: 60, h: 30 } }),
        control('TUIAvatarImageView.123', `用户。 @${actor}`, 133), control('', '回复接收者', 170, { role: 'text', value: to }),
        control('PersistentComposeTextView', '发布你的回复', 305, { role: 'text_field', value, focused }),
    ], 'com.atebits.Tweetie2');
    const typed = editor(text), empty = editor('');
    const submit = ['回复', 'type', 'intent', 'id=ComposeSendTweetButton'];
    const command = homeCommand('comment', { postId: status, handle: 'writer', text });
    // Keep the composer open after the press: the readback must terminate without a second press.
    const cases: [string, number, IphReply, number][] = [
        ['before typing', 0, empty, 4], ['readback', 1, typed, 4], ['after intent', 2, typed, 4], ['after press', 3, typed, 4],
        ['draft', 0, editor('private draft'), 1], ['actor', 1, editor(text, '@writer', 'other'), 2],
        ['recipient', 2, editor(text, '@other'), 3], ['edited', 2, editor('changed'), 3], ['blurred', 2, editor(text, '@writer', 'fixture_me', false), 3],
    ];
    await Promise.all(cases.map(async ([stage, index, restored, count]) => {
        const frames = [empty, typed, typed, typed, typed, typed];
        frames.splice(index, 1, known, known, restored);
        const { s, events } = await sessionReplay([timeline(), timeline(), ...frames], true);
        s.phone.custom = (_id, _pid, name) => s.phone.tap(name);
        s.phone.type = value => { assert.equal(value, text); return s.phone.tap('type'); };
        const result = await runFlow(s.phone, command, { ...s.options, beforeSubmit: async value => {
            assert.equal(value, text); events.push('intent');
        } });
        const expected = submit.slice(0, count);
        expected.splice(index + 1, 0, laterPress);
        assert.deepEqual(events.filter(e => e !== 'read' && e !== 'inspect'), expected, `${stage}: ${result.reason}`);
        assert.equal(result.outcome, count === 4 ? 'ambiguous' : 'not_sent', stage);
        if (count === 4) assert.match(result.reason!, /编辑器仍未关闭/, stage);
        assert.doesNotMatch(JSON.stringify(result), /private draft|请验证绑定的测试账户/);
    }));
});

test('an interrupted open carries the actor and detail only to the same stack for a single follow', async () => {
    const home = timeline();
    const detail = (following = false, back = 'back') => full([x.elements[0]!,
        control('NavigationBackButton', '返回', 67, { id: back }), control('', '帖子', 71, { role: 'header' }),
        control('', '作者。 @writer。 已验证', 125),
        control('FollowButton', following ? '正在关注' : '关注', 126, { frame: { x: 326, y: 126, w: 50, h: 24 } }),
        control('', '', 192, { role: 'text', value: '正文', id: 'body' }), control('StatusReplyButton', '回复', 240),
        control('', '', 727, { role: 'text', value: '发布你的回复', id: 'inline' }),
    ], 'com.atebits.Tweetie2');
    await Promise.all([true, false].map(async sameStack => {
        const { s, events } = await sessionReplay([home, drawer, home, home, home, known, known, detail(),
            detail(false, sameStack ? 'back' : 'other'), detail(), detail(), detail(true)], true);
        s.phone.escape = () => s.phone.tap('escape');
        const options = { ...s.options, actorVisit: {}, detailVisit: {} };
        const target = { postId: status, handle: 'writer' };
        for (const command of [homeCommand('verifyActor'), homeCommand('open', target)]) {
            const result = await runFlow(s.phone, command, options);
            assert.ok(result.ok, result.reason);
        }
        const follow = parsePageCommand({ start: 'current', source: 'detail', action: 'follow', configRevision: 1, ...target });
        const result = await runFlow(s.phone, follow, { ...options, beforeSubmit: async () => { events.push('intent'); } });
        assert.equal(result.outcome, sameStack ? 'verified' : 'not_sent', result.reason);
        assert.deepEqual(events.filter(e => e !== 'read' && e !== 'inspect'), ['id=NavigationBarDashButton', 'escape',
            `id=${status}`, laterPress, ...sameStack ? ['intent', 'id=FollowButton'] : []]);
    }));
});

test('in-flight navigation resumes its read at the same compact X profile without replaying Back', async () => {
    const { s, events } = await sessionReplay([x, known, known, compactProfile]);
    const prior = await s.view();
    const restored = await s.tap('id=NavigationBackButton');
    assertProfileStack(prior, restored);
    assert.ok(restored.nodes.some(n => n.identifier === 'ProfileHeaderCompressedSubtitle'));
    assert.deepEqual(events, ['read', 'id=NavigationBackButton', 'read', 'read', 'label=以后 id=a1000003 role=button', 'read']);
    assert.deepEqual(s.trace, ['system:apple-notice:deferred']);

    const wrongStack = { ...compactProfile, elements: compactProfile.elements.map(n => n.identifier === 'NavigationBackButton'
        ? { ...n, id: 'a1000013' } : n) };
    const wrong = await sessionReplay([x, known, known, wrongStack]);
    const expected = await wrong.s.view();
    const other = await wrong.s.tap('id=NavigationBackButton');
    assert.throws(() => assertProfileStack(expected, other), /个人页返回栈已变化/);
    assert.deepEqual(wrong.events, events);
});

test('integrated recovery: unknown or changed dialog, locked screen, inspection and write sessions do not tap', async () => {
    const changed = full(known.elements.map(n => n.role === 'text' && n.label !== 'Apple账户验证'
        ? { ...n, label: '陌生的验证内容' } : n));
    for (const [raw, mode, writable] of [
        [[changed], 'normal', false],
        [[known, changed], 'normal', false],
        [[{ ...known, locked: true }], 'normal', false],
        [[known], 'inspect', false],
        [[known], 'compose', false],
        [[known], 'normal', true],
    ] as const) {
        const { s, events } = await sessionReplay([...raw]);
        if (writable) s.options.beforeSubmit = async () => assert.fail('unexpected intent');
        await assert.rejects(s.view(mode), /未操作|屏幕锁着/);
        assert.equal(events.length, raw.length);
        assert.ok(events.every(event => event === 'read' || event === 'inspect'));
        assert.deepEqual(s.trace, []);
    }
});

test('integrated recovery: persistent or recurring notice does not tap again, and changed X process stops', async () => {
    const { s, events } = await sessionReplay([known, known, known, known]);
    await assert.rejects(s.view(), /没有可靠地回到 X/);
    await assert.rejects(s.view(), /本轮已延后一次/);
    assert.equal(events.filter(event => event.startsWith('label=')).length, 1);
    const anotherPid = { ...x, apps: [{ ...x.apps![0]!, pid: pid + 1 }] };
    const changed = await sessionReplay([x, known, known, anotherPid]);
    await changed.s.view();
    await assert.rejects(changed.s.view(), /X 进程已更换/);
    assert.equal(changed.events.filter(event => event.startsWith('label=')).length, 1);
});

test('Later accepted but still blocked is reported separately from an unsent navigation', async () => {
    const { s, events } = await sessionReplay([known, known, known], true);
    await assert.rejects(s.view(), /没有可靠地回到 X/);
    assert.deepEqual(s.diagnostics, { stage: 'recovery', page: 'blocked', recovered: false,
        input: 'none', sentCount: 0, recoveryInput: 'sent' });
    assert.equal(events.filter(a => a.startsWith('label=')).length, 1);
    assert.ok(!JSON.stringify(s.diagnostics).includes('a1000003'));
    const unknown = await sessionReplay([known, known], true);
    unknown.s.phone.tap = async () => ({ ...full([]), ok: false, outcome: 'unknown' });
    await assert.rejects(unknown.s.view(), /未确认原生/);
    assert.equal(unknown.s.diagnostics.recoveryInput, 'unknown');
    assert.equal(unknown.s.diagnostics.sentCount, 0);
    const refused = await sessionReplay([known, known], true);
    refused.s.phone.tap = async () => ({ ...full([]), ok: false, outcome: 'not_sent' });
    await assert.rejects(refused.s.view(), /手势未发送/);
    assert.equal(refused.s.diagnostics.recoveryInput, 'not_sent');
    const during = await sessionReplay([compactProfile, known, known, known], true);
    await during.s.view();
    await assert.rejects(during.s.tap('id=NavigationBackButton'), /没有可靠地回到 X/);
    assert.deepEqual(during.s.diagnostics, { stage: 'recovery', page: 'profile', landing: 'blocked', recovered: false,
        input: 'sent', sentCount: 1, recoveryInput: 'sent' });
    assert.equal(during.events.filter(a => a === 'id=NavigationBackButton').length, 1);
});

test('a persistent Apple notice is not tapped by a new CLI session until X has been verified again', async t => {
    const home = await mkdtemp(join(tmpdir(), 'x-apple-'));
    const previous = process.env.HOME;
    t.after(async () => {
        if (previous === undefined) delete process.env.HOME;
        else process.env.HOME = previous;
        await rm(home, { recursive: true, force: true });
    });
    process.env.HOME = home;
    const dir = join(home, '.config', 'ios-farm', 'devices', 'fixture-phone');
    await mkdir(dir, { recursive: true });
    const elements = known.elements.map(n => ({ ...n, on_screen: true }));
    await writeFile(join(dir, 'apple-notice.json'), JSON.stringify({ ...known, elements }), { mode: 0o600 });
    async function start(...reads: IphReply[]) {
        const run = await sessionReplay(reads, true);
        const defer = await localAppleNoticeRecovery('fixture-phone');
        assert.ok(defer);
        run.s.options.deferAppleNotice = defer;
        return run;
    }
    const first = await start(known, known, known);
    const racing = await start(known, known, compactProfile);
    await assert.rejects(first.s.view(), /没有可靠地回到 X/);
    assert.equal(first.events.filter(a => a.startsWith('label=')).length, 1);
    for (const other of [racing, await start(known, known, x)]) {
        await assert.rejects(other.s.view(), /未确认.*回到 X/);
        assert.ok(other.events.every(a => a === 'read'));
    }
    const invalid = await start({ ...x, warning: 'unreliable' });
    await assert.rejects(invalid.s.view());
    const still = await start(known, known, x);
    await assert.rejects(still.s.view(), /未确认.*回到 X/);
    assert.ok(still.events.every(a => a === 'read'));
    const clear = await start(compactProfile);
    await clear.s.view();
    const next = await start(known, known, compactProfile);
    await next.s.view();
    assert.equal(next.events.filter(a => a.startsWith('label=')).length, 1);
    assert.ok(next.s.diagnostics.recovered);
});

test('integrated recovery: pending before or after Later preserves the original AX ticket without retrying input', async () => {
    const requestId = '9f6254c1-a3f0-4a2e-b084-92fa3bdec4c5';
    const pending = { ...known, outcome: 'pending', requestId };
    for (const [raw, taps] of [[[pending], 0], [[known, pending], 0], [[known, known, pending], 1]] as const) {
        const { s, events } = await sessionReplay([...raw]);
        await assert.rejects(s.view(), (err: Error & { requestId?: string }) => err.requestId === requestId);
        assert.equal(events.filter(event => event.startsWith('label=')).length, taps);
        assert.equal(events.length, raw.length + taps);
    }
});

test('known Apple verification: repeat proofs, durable claim, exact Later, then verify the restored context', async () => {
    const { s, events, claim, verify } = replay([known, known]);
    assert.equal(await recoverKnownAppleNotice(s, known, claim, verify), 'deferred');
    assert.deepEqual(events, ['read', 'read', 'claim', 'label=以后 id=a1000003 role=button', 'restore', 'verify']);
});

test('known Apple verification: a persistent or changed prompt is never tapped twice or accepted', async () => {
    const stillBlocked = replay([known, known], false);
    await assert.rejects(recoverKnownAppleNotice(stillBlocked.s, known, stillBlocked.claim, stillBlocked.verify), /仍有系统遮挡/);
    assert.equal(stillBlocked.events.filter(x => x.startsWith('label=')).length, 1);
    assert(!stillBlocked.events.includes('verify'));
    for (const second of [
        full([...known.elements, node('a1000005', 'button', '允许', { x: 60, y: 480, w: 100, h: 40 })]),
        full(known.elements.map(n => n.label === '以后' ? { ...n, id: 'b1000003' } : n)),
        full(known.elements.map(n => n.label === '请验证绑定的测试账户。' ? { ...n, label: '未知账户' } : n)),
        full(known.elements, 'another.app'), { ...known, locked: true },
    ]) {
        const f = replay([known, second]);
        await assert.rejects(recoverKnownAppleNotice(f.s, known, f.claim, f.verify));
        assert.deepEqual(f.events, ['read', 'read']);
    }
    const write = replay([], true, true);
    await assert.rejects(recoverKnownAppleNotice(write.s, known, write.claim, write.verify));
    assert.deepEqual(write.events, []);
});

test('known Apple verification: an unclaimed incident or a pending AX ticket cannot trigger Later', async () => {
    const blocked = replay([known, known]);
    await assert.rejects(recoverKnownAppleNotice(blocked.s, known, async () => { throw new Error('already claimed'); }, blocked.verify), /already claimed/);
    assert.deepEqual(blocked.events, ['read', 'read']);
    const ticket = '9f6254c1-a3f0-4a2e-b084-92fa3bdec4c5';
    const pending = replay([known, { ...known, outcome: 'pending', requestId: ticket }]);
    await assert.rejects(recoverKnownAppleNotice(pending.s, known, pending.claim, pending.verify), (err: Error & { requestId?: string }) => err.requestId === ticket);
    assert.deepEqual(pending.events, ['read', 'read']);
});
