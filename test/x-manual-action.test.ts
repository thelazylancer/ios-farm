import assert from 'node:assert/strict';
import test from 'node:test';

import { PluginRegistry } from '../src/registry.js';
import { createXPlugin } from '../src/x-plugin.js';
import { defaultXStrategy } from '../src/x/config.js';
import type { XSessionStore } from '../src/x/contracts.js';
import type { JsonObject } from '../src/types.js';
import { pageWriteCap, runManualPageAction } from '../src/x/manual-task.js';
import { parsePageCommand, type PageCommand } from '../src/x/page-command.js';
import { sha256, XCommandError } from '../src/x/repository.js';

const configRevision = 9;
const deviceUdid = 'manual-udid';
const post = { source: 'detail', postId: '100', handle: 'post_author', configRevision } as const;
const reply = parsePageCommand({ ...post, action: 'reply', commentId: '101', commentHandle: '@Target_Author', text: 'Correct parent.' });
const publication = { id: '102', parentId: '101', authorVerified: true, bodyVerified: true };
const success = { ok: true, step: 'reply', outcome: 'verified', reason: 'confirmed', data: { evidence: publication } } as const;
const now = new Date('2026-12-28T12:00:00.000Z');

test('a command with a comment ID requires its author alongside the post author', () => {
    for (const action of ['reply', 'thread', 'profile', 'preview']) {
        const command = { ...post, action, commentId: '101', ...(action === 'reply' ? { text: 'Correct parent.' } : {}) };
        assert.throws(() => parsePageCommand(command), /commentHandle/);
        assert.throws(() => parsePageCommand({ ...command, commentHandle: 'Display Name' }), /commentHandle/);
        assert.deepEqual(parsePageCommand({ ...command, commentHandle: '@Target_Author' }), {
            ...command, commentHandle: '@Target_Author',
        });
    }
});

test('x-page-action@1 is a connected-only now task, with no retries or payload authorisation', () => {
    const plugin = createXPlugin();
    const registry = new PluginRegistry([plugin]);
    const task = { pluginId: plugin.id, taskType: 'x-page-action', taskVersion: 1, payload: reply };
    const definition = registry.task(task);
    assert.equal(definition.deviceDependency, 'connected');
    assert.equal(definition.retryPolicy(reply).retryLimit, 0);
    assert.equal(definition.supportsStop(reply), true);
    assert.deepEqual(registry.validate({ deviceUdid, task, timing: { kind: 'now' } }).task.payload, reply);
    assert.throws(() => registry.validate({ deviceUdid, task, timing: { kind: 'once', runAt: '2026-12-30T12:00:00.000Z' } }), /仅支持立即/);
    assert.throws(() => registry.validate({ deviceUdid, task: { ...task, payload: { ...reply, verified: true } }, timing: { kind: 'now' } }), /不接受 verified/);
    for (const legacy of plugin.tasks.filter(({ type }) => type !== task.taskType)) assert.equal(legacy.deviceDependency, undefined);
});

function fixture() {
    const calls: string[] = [];
    const logs: string[] = [];
    const controller = new AbortController();
    const capability = {
        deviceUdid, bindingVersion: 4, expectedHandle: '@BOUND', appVersion: '11.2', followDailyCap: 1,
        entries: { 'detail:reply': { verifiedAt: '2026-12-28T11:00:00.000Z' } },
    };
    const store: XSessionStore = {
        async startSession() { calls.push('session'); return { sessionId: 'session-1' }; },
        async finishSession({ outcome }) { calls.push(`finish:${outcome}`); },
        async dayCounts() { throw new Error('manual quota is not a detached count'); },
        async reserveAction(input) {
            calls.push(`reserve:${input.action}`);
            assert.equal(input.cap, 4);
            assert.equal(input.pageAction?.bindingVersion, capability.bindingVersion);
            assert.equal(input.pageAction?.executionId, 'execution-1');
            assert.match(input.pageAction?.targetFingerprint ?? '', /^[a-f0-9]{64}$/);
            assert.deepEqual(input.pageAction?.evidence, {
                action: 'reply', postId: '100', handle: 'post_author', commentId: '101', commentHandle: 'target_author',
                parentId: '101', source: 'detail', appVersion: '11.2',
            });
            return { tickId: 'tick-1' };
        },
        async commitIntent(input) {
            assert.equal(input.tickId, 'tick-1');
            assert.equal(input.text, 'Correct parent.');
            assert.equal(input.readback, input.text);
            calls.push('commit');
        },
        async completeSend({ outcome, pageResult }) {
            assert.deepEqual(pageResult, outcome === 'sent' ? publication : undefined);
            calls.push(outcome);
        },
        async completeUnsent() { calls.push('completeUnsent'); },
        async completeObserved() { throw new Error('page action uses intent, not observations'); },
        async release() { calls.push('release'); },
    };
    const runtime: Parameters<typeof runManualPageAction>[0] = {
        account: { accountId: 'account-1', bindingVersion: 4, expectedHandle: 'bound', configRevision, strategy: defaultXStrategy('light') },
        deviceUdid, executionId: 'execution-1', signal: controller.signal, store,
        now: () => now,
        log: async (line) => { logs.push(line); },
        halt: async () => { calls.push('halt'); },
        readVersion: async () => '11.2',
        readVerification: async () => [capability],
        assertReadDispatchAllowed: async () => {},
        assertDeviceActive: async () => {},
        async dispatch(_udid, command, { beforeSubmit, expectedHandle }) {
            assert.equal(expectedHandle, 'bound');
            assert.equal(command.handle, 'post_author');
            assert.equal(command.commentHandle, '@Target_Author');
            calls.push('dispatch');
            await beforeSubmit('Correct parent.');
            calls.push('tap');
            return success;
        },
    };
    return { runtime, calls, logs, controller, capability };
}

test('manual reply reserves comment quota and persists exact text and parent before its only tap', async () => {
    const { runtime, calls, logs } = fixture();
    assert.deepEqual(await runManualPageAction(runtime, reply), { exitCode: 0, stopped: false });
    assert.deepEqual(calls, ['session', 'reserve:comment', 'dispatch', 'commit', 'tap', 'sent', 'finish:completed']);
    assert.deepEqual(JSON.parse(logs.at(-1)!), success);
});

test('profile reply retains the source comment and both author handles in ledger evidence', async () => {
    const { runtime, capability } = fixture();
    runtime.readVerification = async () => [{ ...capability, entries: { 'profile:reply': { verifiedAt: now.toISOString() } } }];
    runtime.store.reserveAction = async ({ pageAction }) => {
        assert.deepEqual(pageAction?.evidence, {
            action: 'reply', postId: '100', originId: '90', originCommentId: '91', originHandle: 'source_author',
            commentId: '101', commentHandle: 'target_author', parentId: '101', source: 'profile', handle: 'post_author', appVersion: '11.2',
        });
        return { tickId: 'tick-1' };
    };
    const command = parsePageCommand({ ...reply, source: 'profile', originId: '90', originCommentId: '91',
        originHandle: '@Source_Author' });
    assert.equal((await runManualPageAction(runtime, command)).exitCode, 0);
});

test('a scheduled source-checked preview consumes the visit without a reservation or send grant', async () => {
    const { runtime, calls } = fixture();
    runtime.detailVisits = new Map();
    const open = parsePageCommand({ ...post, source: 'home', start: 'current', action: 'open' });
    const preview = parsePageCommand({ ...post, source: 'detail', start: 'current', action: 'preview' });
    const visits: Array<object | undefined> = [];
    runtime.dispatch = async (_, command, options) => {
        visits.push(options.detailVisit);
        return { ok: true, step: command.action, outcome: 'verified', reason: '' };
    };
    for (const command of [open, preview, preview]) {
        assert.equal((await runManualPageAction(runtime, command)).exitCode, 0);
    }
    assert.ok(visits[0]);
    assert.equal(visits[1], visits[0]);
    assert.equal(visits[2], undefined);
    assert.deepEqual(calls, []);
});

test('a scheduled landing is opaque, scoped to this worker and consumed by the next page task only', async () => {
    for (const scenario of ['same', 'binding', 'account', 'version', 'revision', 'other worker', 'intervening read', 'failed open']) {
        const { runtime, capability, logs } = fixture();
        runtime.detailVisits = new Map();
        const open = parsePageCommand({ ...post, source: 'home', start: 'current', action: 'open' });
        const write = parsePageCommand({ ...reply, start: 'current' });
        let visit: object | undefined;
        const seen: boolean[] = [];
        runtime.dispatch = async (_, command, options) => {
            if (command.action === 'open') visit = options.detailVisit;
            if (command.action === 'reply') seen.push(!!visit && options.detailVisit === visit);
            const ok = command.action !== 'reply' && scenario !== 'failed open';
            return { ok, step: command.action, outcome: ok ? 'verified' : 'not_sent', reason: 'fixture' };
        };
        await runManualPageAction(runtime, open);
        assert.ok(visit, 'navigation must be witnessed by the worker');
        assert.ok(!logs.some(line => line.includes('detailVisit')));
        if (scenario === 'binding') runtime.account.bindingVersion++;
        if (scenario === 'account') runtime.account.accountId = 'other';
        if (scenario === 'revision') write.configRevision = ++runtime.account.configRevision;
        if (scenario === 'other worker') runtime.detailVisits = new Map();
        if (scenario === 'intervening read') await runManualPageAction(runtime, parsePageCommand({ action: 'dump', source: 'detail', start: 'current', configRevision }));
        const appVersion = scenario === 'version' ? '12.46' : '11.2';
        runtime.readVersion = async () => appVersion;
        runtime.readVerification = async () => [{ ...capability, bindingVersion: runtime.account.bindingVersion, appVersion,
            entries: { 'detail:current:reply': { verifiedAt: now.toISOString() } } }];
        runtime.store.reserveAction = async () => ({ tickId: 'tick-1' });
        await runManualPageAction(runtime, write);
        await runManualPageAction(runtime, write);
        assert.deepEqual(seen, [scenario === 'same', false], scenario);
    }
});

test('current social tasks carry one scoped actor, pin a visible comment before quota and require exact confirmation', async () => {
    const home = { ...post, source: 'home', start: 'current' };
    const detail = { ...post, start: 'current' };
    const auth = { source: 'home', start: 'current', action: 'verifyActor', configRevision };
    const open = { ...home, action: 'open' };
    const thread = { source: 'detail', start: 'current', action: 'thread', commentId: '101', commentHandle: 'visitor', configRevision };
    const profile = { source: 'detail', start: 'current', action: 'profile', handle: 'post_author', configRevision };
    const cases: [object[], object, string, string][] = [
        [[], { ...home, action: 'like' }, 'home:current:like', '100'],
        [[open, { source: 'detail', start: 'current', action: 'back', configRevision }], { ...home, action: 'like' }, 'home:current:like', '100'],
        [[], { ...home, action: 'follow' }, 'home:current:follow', 'post_author'],
        [[open], { ...detail, action: 'like' }, 'detail:current:like', '100'],
        [[open], { ...detail, action: 'follow' }, 'detail:current:follow', 'post_author'],
        [[open, profile], { ...profile, source: 'profile', action: 'follow' }, 'profile:current:follow', 'post_author'],
        [[open], { ...detail, action: 'commentLike' }, 'detail:current:commentLike', '101'],
        [[open], { ...detail, action: 'commentLike', commentId: '103' }, 'detail:current:commentLike', '103'],
        [[open, thread], { ...detail, postId: '101', handle: 'visitor', action: 'commentLike', via: 'thread' }, 'detail:current:commentLikeThread', '102'],
    ];
    for (const [nav, args, entry, target] of cases) {
        const command = parsePageCommand(args);
        const quota = command.action === 'follow' ? 'follow' : 'like';
        const { runtime, capability, calls, logs } = fixture();
        runtime.detailVisits = new Map();
        const grant = (key: string) => [{ ...capability, entries: { [key]: { verifiedAt: now.toISOString() } } }];
        for (const key of new Set(cases.map(c => c[2]))) {
            if (key !== entry) assert.throws(() => pageWriteCap({ command, account: runtime.account, appVersion: '11.2', deviceUdid, now, verification: grant(key) }));
        }
        runtime.readVerification = async () => grant(entry);
        runtime.store.reserveAction = async ({ action, pageAction, cap }) => {
            calls.push('reserve');
            assert.equal(action, quota);
            assert.equal(cap, quota === 'follow' ? 1 : runtime.account.strategy.like.cap);
            assert.equal(pageAction?.targetFingerprint, sha256(JSON.stringify([quota, target])));
            if (command.action === 'commentLike') assert.equal(pageAction?.evidence.commentId, target);
            return { tickId: 'tick' };
        };
        runtime.store.commitIntent = async () => { calls.push('intent'); };
        runtime.store.completeSend = async ({ outcome }) => { calls.push(outcome); };
        let actor: object | undefined;
        runtime.dispatch = async (_, c, o) => {
            if (c.action === 'verifyActor') actor = o.actorVisit;
            assert.ok(actor);
            assert.equal(o.actorVisit, actor);
            const result = { ...success, step: c.action };
            if (c.action !== command.action) {
                if (c.action === 'open' || c.action === 'thread') o.actorVisit!.commentId = c.action === 'open' ? '101' : '102';
                return result;
            }
            if (c.action === 'commentLike') assert.equal(c.commentId, target);
            await o.beforeSubmit('');
            calls.push('tap');
            return { ...result, data: { source: c.source, evidence: { id: c.postId, commentId: c.commentId,
                handle: c.handle, commentHandle: 'reader', change: quota === 'like' ? 'unliked→liked' : 'follow→following' } } };
        };
        for (const c of [auth, ...nav, command]) {
            const r = await runManualPageAction(runtime, parsePageCommand(c));
            assert.equal(r.exitCode, 0, r.error ?? entry);
        }
        assert.deepEqual(calls, ['session', 'reserve', 'intent', 'tap', 'sent', 'finish:completed']);
        assert.equal(runtime.detailVisits.size, 0);
        assert.ok(logs.every(l => !l.includes('actorVisit')));
    }
});

test('social intent requires a matching target transition; a stale actor or missing candidate never reaches reservation', async () => {
    for (const mode of ['wrong-id', 'wrong-change', 'wrong-account', 'no-row', 'scope', 'interrupted']) {
        const { runtime, capability, calls } = fixture();
        runtime.detailVisits = new Map();
        const action = mode === 'wrong-account' ? 'follow' : mode === 'no-row' ? 'commentLike' : 'like';
        const source = action === 'commentLike' ? 'detail' : 'home';
        const c = parsePageCommand({ ...post, source, action, start: 'current' });
        runtime.readVerification = async () => [{ ...capability, entries: { [`${source}:current:${action}`]: { verifiedAt: now.toISOString() } } }];
        runtime.store.reserveAction = async () => { calls.push('reserve'); return { tickId: 'tick' }; };
        runtime.store.commitIntent = async () => { calls.push('intent'); };
        runtime.store.completeSend = async ({ outcome }) => { calls.push(outcome); };
        runtime.dispatch = async (_, command, options) => {
            if (command.action !== action) return { ...success, step: command.action };
            await options.beforeSubmit('');
            return { ...success, step: action, data: { source, evidence: {
                id: mode === 'wrong-id' ? '999' : '100', handle: mode === 'wrong-account' ? 'other' : post.handle,
                change: mode === 'wrong-change' ? 'liked→unliked' : action === 'follow' ? 'follow→following' : 'unliked→liked',
            } } };
        };
        const read = (action: string) => parsePageCommand({ action, source: 'home', start: 'current', configRevision });
        await runManualPageAction(runtime, read('verifyActor'));
        if (mode === 'interrupted') await runManualPageAction(runtime, read('dump'));
        if (mode === 'scope') runtime.account.accountId = 'other';
        if (mode === 'no-row') await runManualPageAction(runtime, parsePageCommand({ ...post, action: 'open', source: 'home', start: 'current' }));
        const r = await runManualPageAction(runtime, c);
        assert.equal(r.exitCode, 1, mode);
        assert.deepEqual(calls, mode.startsWith('wrong') ? ['session', 'reserve', 'intent', 'ambiguous', 'halt', 'finish:halted'] : []);
    }
});

test('header-only profile navigation does not pass a source to the next manual action', async () => {
    const command = parsePageCommand({ ...post, source: 'profile', start: 'current', action: 'open' });
    const { runtime, logs } = fixture();
    runtime.detailVisits = new Map();
    runtime.dispatch = async () => ({ ...success, step: 'open', continuation: 'continue', data: {
        source: 'profile', start: 'current', diagnostics: { input: 'sent', sentCount: 1, page: 'profile', landing: 'post' },
        evidence: { page: 'post', sourcePostId: command.postId, handle: command.handle, bodyAvailable: false },
    } });
    await runManualPageAction(runtime, command);
    assert.equal(JSON.parse(logs.at(-1)!).continuation, 'continue');
    assert.equal(runtime.detailVisits.size, 0);
});

test('only a confirmed single home press on the original card can skip after input, without carrying a visit', async () => {
    const command = parsePageCommand({ ...post, source: 'home', start: 'current', action: 'open' });
    for (const mode of ['confirmed', 'wrong card', 'wrong page', 'extra', 'unknown']) {
        const { runtime, logs } = fixture();
        runtime.detailVisits = new Map();
        runtime.dispatch = async () => ({ step: 'open', ok: true, outcome: 'noop', continuation: 'skip', reason: 'stayed',
            data: { source: 'home', start: 'current', diagnostics: { page: 'home', landing: mode === 'wrong page' ? 'post' : 'home',
                input: mode === 'unknown' ? 'unknown' : 'sent', sentCount: mode === 'extra' ? 2 : 1, recovered: false },
            evidence: { skipped: 'stayedOnCard', page: 'home', tab: 'forYou', postId: mode === 'wrong card' ? '101' : command.postId } } });
        await runManualPageAction(runtime, command);
        assert.equal(JSON.parse(logs.at(-1)!).continuation, mode === 'confirmed' ? 'skip' : 'stop', mode);
        assert.equal(runtime.detailVisits.size, 0);
    }
});

test('current task logs the final continuation, drops skipped landings and stops on unresolved writes', async () => {
    const home = { ...post, source: 'home', start: 'current' };
    const auth = parsePageCommand({ source: 'home', start: 'current', action: 'verifyActor', configRevision });
    for (const mode of ['folded', 'no entry', 'release failed', 'lost proof', 'wrong target', 'cancelled', 'verified']) {
        const { runtime, capability, logs, calls, controller } = fixture();
        runtime.detailVisits = new Map();
        runtime.readVerification = async () => [{ ...capability, entries: { 'home:current:follow': { verifiedAt: now.toISOString() } } }];
        runtime.store.reserveAction = async () => ({ tickId: 'tick' });
        runtime.store.commitIntent = async () => { calls.push('intent'); };
        runtime.store.completeSend = async ({ outcome }) => { calls.push(outcome); };
        if (mode === 'release failed') runtime.store.release = async () => { throw new Error('offline'); };
        runtime.dispatch = async (_, c, options) => {
            const data = { source: c.source, start: c.start, diagnostics: { input: 'none', sentCount: 0, recovered: false, page: 'home' } };
            const step = c.action;
            if (step === 'verifyActor') return { ...success, step, data, continuation: 'continue' };
            if (step === 'open') return { ok: true, step, outcome: 'noop', reason: 'folded', continuation: 'skip',
                data: { ...data, evidence: { postId: '100', skipped: 'folded' } } };
            if (mode === 'cancelled') controller.abort();
            if (mode === 'verified' || mode === 'wrong target') {
                await options.beforeSubmit('');
                return { ...success, step, continuation: 'continue', data: { ...data, diagnostics: { ...data.diagnostics, input: 'sent', sentCount: 1 },
                    evidence: { id: mode === 'verified' ? '100' : '101', handle: c.handle, change: 'follow→following' } } };
            }
            return { step, ok: false, outcome: 'not_sent', reason: 'unavailable', continuation: 'skip',
                data: { ...data, unavailable: 'directFollow' } };
        };
        if (mode !== 'lost proof') await runManualPageAction(runtime, auth);
        const action = mode === 'folded' ? 'open' : 'follow';
        const task = await runManualPageAction(runtime, parsePageCommand({ ...home, action }));
        const report = JSON.parse(logs.at(-1)!);
        assert.equal(report.continuation, ['folded', 'no entry'].includes(mode) ? 'skip' : mode === 'verified' ? 'continue' : 'stop', mode);
        assert.equal(task.exitCode, mode === 'folded' || mode === 'verified' ? 0 : 1, mode);
        assert.equal(runtime.detailVisits.size, 0, mode);
        if (mode === 'wrong target') assert.equal(report.outcome, 'ambiguous');
        if (mode === 'no entry') assert.deepEqual(calls, ['session', 'release', 'finish:failed']);
        if (mode === 'folded') {
            await runManualPageAction(runtime, parsePageCommand({ ...home, action: 'follow' }));
            assert.equal(JSON.parse(logs.at(-1)!).continuation, 'stop');
            assert.deepEqual(calls, []);
        }
    }
});

test('current detail writes require separate grants and preserve parent, quota and target deduplication', async () => {
    const grants = ['detail:current:comment', 'detail:current:reply', 'detail:current:replyThread'];
    const commands = [{ ...post, action: 'comment', text: reply.text }, reply, { ...reply, via: 'thread' }];
    const fingerprints: string[] = [];
    for (const [i, args] of commands.entries()) {
        const { runtime, capability, calls } = fixture();
        const c = parsePageCommand({ ...args, start: 'current' });
        const parent = c.commentId ?? c.postId;
        const verification = (key: string) => [{ ...capability, entries: { [key]: { verifiedAt: now.toISOString() } } }];
        for (const key of ['detail:comment', 'detail:reply', ...grants]) {
            if (key !== grants[i]) assert.throws(() => pageWriteCap({ account: runtime.account, command: c,
                deviceUdid, now, appVersion: '11.2', verification: verification(key) }), /未校验/);
        }
        runtime.readVerification = async () => verification(grants[i]!);
        runtime.store.reserveAction = async ({ pageAction, action, cap }) => {
            assert.equal(action, 'comment');
            assert.equal(cap, runtime.account.strategy.reply.cap);
            assert.equal(pageAction?.evidence.parentId, parent);
            assert.equal(pageAction?.evidence.start, 'current');
            fingerprints.push(pageAction!.targetFingerprint);
            return { tickId: 'tick-1' };
        };
        runtime.dispatch = async (_, command, { beforeSubmit }) => {
            await beforeSubmit(command.text!);
            return { ...success, step: command.action, data: { evidence: { ...publication, parentId: parent } } };
        };
        runtime.store.completeSend = async ({ outcome, pageResult }) => {
            assert.equal(outcome, 'sent');
            assert.deepEqual(pageResult, { ...publication, parentId: parent });
        };
        assert.equal((await runManualPageAction(runtime, c)).exitCode, 0);
        assert.deepEqual(calls, ['session', 'commit', 'finish:completed']);
    }
    assert.equal(fingerprints[1], fingerprints[2]);
    assert.notEqual(fingerprints[0], fingerprints[1]);
    const current = { ...reply, start: 'current' };
    for (const bad of [{ commentId: post.postId }, { postId: undefined }, { commentHandle: undefined }, { handle: undefined },
        { text: '   ' }, { via: 'card' }, { source: 'profile' }, { source: 'home' }, { action: 'comment' }, { proof: 'old' }]) {
        assert.throws(() => parsePageCommand({ ...current, ...bad }));
    }
});

test('direct profile card comment uses the existing comment quota and cannot borrow detail capability', () => {
    const { runtime, capability } = fixture();
    const source = { ...post, action: 'comment', text: 'Correct parent.' };
    const direct = parsePageCommand({ ...source, source: 'profile', via: 'card' });
    const detail = parsePageCommand(source);
    const cap = (command: PageCommand, key: string) => pageWriteCap({ command, deviceUdid,
        account: runtime.account, appVersion: '11.2', now,
        verification: [{ ...capability, entries: { [key]: { verifiedAt: now.toISOString() } } }] });
    assert.equal(cap(direct, 'profile:commentCard'), runtime.account.strategy.reply.cap);
    assert.throws(() => cap(direct, 'profile:comment'), /未校验/);
    assert.throws(() => cap(detail, 'profile:commentCard'), /未校验/);
    for (const sourcePage of ['profile', 'home']) {
        const current = parsePageCommand({ ...source, source: sourcePage, start: 'current' });
        const old = sourcePage === 'profile' ? direct : parsePageCommand({ ...source, source: 'home' });
        const key = `${sourcePage}:current:comment`;
        assert.throws(() => cap(current, sourcePage === 'profile' ? 'profile:commentCard' : 'home:comment'), /未校验/);
        assert.throws(() => cap(current, `${sourcePage}:comment`), /未校验/);
        assert.throws(() => cap(old, key), /未校验/);
        assert.equal(cap(current, key), runtime.account.strategy.reply.cap);
    }
});

test('current card comments keep the original fingerprint, charge one comment and retain uncertainty', async () => {
    const text = 'Correct parent.';
    const hashes: string[] = [];
    for (const start of [undefined, 'current']) {
        const { runtime, calls, capability } = fixture();
        const entry = start ? 'home:current:comment' : 'home:comment';
        const command = parsePageCommand({ ...post, action: 'comment', source: 'home', text, ...(start ? { start } : {}) });
        runtime.readVerification = async () => [{ ...capability, entries: { [entry]: { verifiedAt: now.toISOString() } } }];
        runtime.store.reserveAction = async input => {
            assert.equal(input.action, 'comment');
            assert.equal(input.pageAction?.evidence.start, start);
            assert.equal(input.pageAction?.evidence.parentId, post.postId);
            hashes.push(input.pageAction!.targetFingerprint);
            return { tickId: 'tick-1' };
        };
        runtime.dispatch = async (_udid, _command, { beforeSubmit }) => {
            await beforeSubmit(text);
            calls.push('press');
            return { step: 'comment', ok: false, outcome: 'ambiguous', reason: 'readback unavailable' };
        };
        await runManualPageAction(runtime, command);
        assert.deepEqual(calls.filter(x => ['commit', 'press', 'ambiguous', 'release'].includes(x)), ['commit', 'press', 'ambiguous']);
    }
    assert.equal(hashes.length, 2);
    assert.equal(hashes[0], hashes[1]);
});

test('changing device, handle, binding, app version or entry cannot borrow a capability', async () => {
    for (const incompatible of [
        { deviceUdid: 'different' }, { expectedHandle: 'someone_else' }, { bindingVersion: 3 },
        { appVersion: '11.1' }, { entries: { 'profile:reply': { verifiedAt: now.toISOString() } } },
        { entries: { 'detail:reply': { verifiedAt: '2026-12-28T15:00:00.000Z' } } },
    ]) {
        const { runtime, calls, capability } = fixture();
        runtime.readVerification = async () => [{ ...capability, ...incompatible }];
        assert.match((await runManualPageAction(runtime, reply)).error ?? '', /^not_sent:/);
        assert.deepEqual(calls, []);
    }
});

test('reviewed quote requires a short-lived host grant for the exact target, text and editor', async () => {
    const { runtime, capability, calls } = fixture();
    const command = parsePageCommand({ ...post, action: 'quote', via: 'reviewedDraft', text: 'Approved quote.' });
    const editorSha256 = 'a'.repeat(64);
    const grant = { verifiedAt: now.toISOString(), expiresAt: now.getTime() + 10000, configRevision,
        postId: post.postId, handle: post.handle, textSha256: sha256(command.text!), editorSha256 };
    const verify = (entry: unknown) => [{ ...capability, entries: { 'detail:quoteReviewedDraft': entry } }];
    const input = { deviceUdid, account: runtime.account, appVersion: '11.2', command, now };
    for (const entry of [{ ...grant, expiresAt: now.getTime() }, { ...grant, postId: '101' },
        { ...grant, textSha256: 'b'.repeat(64) }, { ...grant, configRevision: configRevision - 1 }, { verifiedAt: grant.verifiedAt }]) {
        assert.throws(() => pageWriteCap({ ...input, verification: verify(entry) }), /人工确认/);
    }
    assert.throws(() => parsePageCommand({ ...command, editorSha256 }), /不接受 editorSha256/);
    runtime.readVerification = async () => verify(grant);
    runtime.store.reserveAction = async ({ action, cap }) => {
        assert.equal(action, 'post'); assert.equal(cap, runtime.account.strategy.post.cap);
        calls.push('reserve:post'); return { tickId: 'tick-1' };
    };
    runtime.store.commitIntent = async ({ text, readback }) => {
        assert.equal(text, command.text); assert.equal(readback, text); calls.push('commit');
    };
    runtime.dispatch = async (_udid, _command, { reviewedQuoteDraft, beforeSubmit }) => {
        assert.deepEqual(reviewedQuoteDraft, { editorSha256, expiresAt: grant.expiresAt });
        await beforeSubmit(command.text!);
        return { step: 'quote', ok: false, outcome: 'ambiguous', reason: '待人工验收' };
    };
    assert.match((await runManualPageAction(runtime, command)).error ?? '', /^ambiguous:/);
    assert.deepEqual(calls, ['session', 'reserve:post', 'commit', 'ambiguous', 'halt', 'finish:halted']);
});

test('follow has its own local bounded quota, independent of the like and comment caps', () => {
    const { runtime, capability } = fixture();
    const follow = parsePageCommand({ ...post, action: 'follow' });
    const entries = { 'detail:follow': { verifiedAt: now.toISOString() } };
    for (const cap of [undefined, 0, -1, 1, 10, 11, 2.5, '2']) {
        const verification = [{ ...capability, followDailyCap: cap, entries }];
        assert.equal(pageWriteCap({ command: follow, deviceUdid, account: runtime.account, appVersion: '11.2', verification, now }),
            cap === 1 || cap === 10 ? cap : 0);
    }
});

test('new page actions use independent capability entries but the correct quota buckets', () => {
    const { runtime, capability } = fixture();
    const reversal = crypto.randomUUID();
    const cases = [
        { command: { action: 'publish', source: 'home', configRevision, text: 'A post.' }, entry: 'home:post', cap: runtime.account.strategy.post.cap },
        { command: { action: 'publish', source: 'home', configRevision, mediaPath: '/tmp/test.jpg', mediaType: 'image', mediaSha256: 'a'.repeat(64) }, entry: 'home:postImage', cap: runtime.account.strategy.post.cap },
        { command: { action: 'publish', source: 'home', configRevision, mediaPath: '/tmp/test.mp4', mediaType: 'video', mediaSha256: 'b'.repeat(64) }, entry: 'home:postVideo', cap: runtime.account.strategy.post.cap },
        { command: { ...post, action: 'profileFollow' }, entry: 'detail:profileFollow', cap: capability.followDailyCap },
        { command: { ...post, action: 'profileUnfollow', commentId: '101', commentHandle: '@Target_Author', reversesExecutionId: reversal }, entry: 'detail:profileFollow', cap: capability.followDailyCap },
        { command: { ...post, action: 'quote', text: 'A quote.' }, entry: 'detail:quote', cap: runtime.account.strategy.post.cap },
        { command: { ...post, action: 'comment', text: 'A comment.' }, entry: 'detail:comment', cap: runtime.account.strategy.reply.cap },
        { command: reply, entry: 'detail:reply', cap: runtime.account.strategy.reply.cap },
        { command: { ...post, action: 'repost' }, entry: 'detail:repost', cap: runtime.account.strategy.like.cap },
        { command: { ...post, action: 'unrepost', reversesExecutionId: reversal }, entry: 'detail:repost', cap: runtime.account.strategy.like.cap },
        { command: { ...post, action: 'bookmark' }, entry: 'detail:bookmark', cap: runtime.account.strategy.like.cap },
        { command: { ...post, action: 'unbookmark', reversesExecutionId: reversal }, entry: 'detail:bookmark', cap: runtime.account.strategy.like.cap },
        { command: { ...post, action: 'commentLike', commentId: '101', commentHandle: '@Target_Author' }, entry: 'detail:commentLike', cap: runtime.account.strategy.like.cap },
        { command: { source: 'self', action: 'delete', postId: '100', handle: 'post_author', reversesExecutionId: reversal, configRevision }, entry: 'self:delete', cap: runtime.account.strategy.post.cap },
        { command: { ...post, action: 'delete', commentId: '101', commentHandle: '@Target_Author', reversesExecutionId: reversal }, entry: 'detail:delete', cap: runtime.account.strategy.reply.cap },
        { command: { ...post, action: 'delete', via: 'thread', commentId: '101', commentHandle: '@Target_Author', commentBody: 'Exact comment.', reversesExecutionId: reversal }, entry: 'detail:deleteThread', cap: runtime.account.strategy.reply.cap },
        { command: { source: 'profile', originId: '90', action: 'delete', postId: '100', handle: 'post_author', commentId: '101', commentHandle: '@Target_Author', reversesExecutionId: reversal, configRevision }, entry: 'profile:delete', cap: runtime.account.strategy.reply.cap },
        { command: { ...post, action: 'repost', via: 'menu' }, entry: 'detail:repostMenu', cap: runtime.account.strategy.like.cap },
        { command: { ...post, action: 'unrepost', reversesExecutionId: reversal, via: 'menu' }, entry: 'detail:repostMenu', cap: runtime.account.strategy.like.cap },
        { command: { ...post, action: 'quote', text: 'A menu quote.', via: 'menu' }, entry: 'detail:quoteMenu', cap: runtime.account.strategy.post.cap },
        { command: { ...post, action: 'unfollow', reversesExecutionId: reversal, via: 'menu' }, entry: 'detail:unfollowMenu', cap: capability.followDailyCap },
        { command: { ...post, action: 'profileUnfollow', commentId: '101', commentHandle: '@Target_Author', reversesExecutionId: reversal, via: 'menu' }, entry: 'detail:profileUnfollowMenu', cap: capability.followDailyCap },
    ].map(({ command, entry, cap }) => ({ command: parsePageCommand(command), entry, cap }));
    const allEntries = [
        'home:post', 'home:postImage', 'home:postVideo', 'detail:like', 'detail:commentLike', 'detail:follow',
        'detail:profileFollow', 'detail:comment', 'detail:reply', 'detail:quote', 'detail:repost', 'detail:bookmark',
        'detail:delete', 'detail:deleteThread', 'profile:delete', 'self:delete', 'detail:repostMenu', 'detail:quoteMenu',
        'detail:unfollowMenu', 'detail:profileUnfollowMenu',
    ];

    for (const { command, entry, cap } of cases) {
        const verification = [{ ...capability, entries: { [entry]: { verifiedAt: now.toISOString() } } }];
        const input = { command, deviceUdid, account: runtime.account, appVersion: '11.2', verification, now };
        assert.equal(pageWriteCap(input), cap, `${command.action} must use ${entry}`);
        for (const other of allEntries) {
            if (entry === other) continue;
            assert.throws(() => pageWriteCap({ ...input, verification: [{ ...capability, entries: { [other]: { verifiedAt: now.toISOString() } } }] }), /未校验/);
        }
    }

    const follow = parsePageCommand({ ...post, action: 'follow' });
    const followVerification = [{ ...capability, followDailyCap: 3, entries: { 'detail:follow': { verifiedAt: now.toISOString() } } }];
    assert.equal(pageWriteCap({ command: follow, deviceUdid, account: runtime.account, appVersion: '11.2', verification: followVerification, now }), 3);
});

test('via menu is only accepted by the four menu actions and never borrows a direct capability', () => {
    for (const action of ['repost', 'unrepost', 'quote', 'unfollow', 'profileUnfollow'] as const) {
        const base: JsonObject = { ...post, action, ...(action === 'quote' ? { text: 'A quote.' } : {}),
            ...(action === 'unrepost' || action === 'unfollow' || action === 'profileUnfollow'
                ? { reversesExecutionId: crypto.randomUUID() } : {}),
            ...(action === 'profileUnfollow' ? { commentId: '101', commentHandle: '@Target_Author' } : {}) };
        assert.throws(() => parsePageCommand({ ...base, via: 'direct' }), /via/);
        assert.equal(parsePageCommand({ ...base, via: 'menu' }).via, 'menu');
    }
    for (const command of [
        { ...post, action: 'like', via: 'menu' },
        { ...post, action: 'follow', via: 'menu' },
        { ...post, action: 'comment', text: 'A comment.', via: 'menu' },
        { source: 'self', action: 'delete', postId: '100', handle: 'post_author', configRevision,
            reversesExecutionId: crypto.randomUUID(), via: 'menu' },
        { source: 'home', action: 'publish', configRevision, text: 'A post.', via: 'menu' },
    ]) {
        assert.throws(() => parsePageCommand(command), /via/);
    }
    assert.throws(() => parsePageCommand({ ...post, action: 'quote', text: 'A quote.', via: 'menu', source: 'self' }),
        /未知页面操作或不支持的来源/);
});

test('menu evidence records via menu without changing its action or quota', async () => {
    const { runtime, calls, capability } = fixture();
    const reversal = crypto.randomUUID();
    const command = parsePageCommand({ ...post, action: 'repost', via: 'menu' });
    runtime.readVerification = async () => [{ ...capability, entries: { 'detail:repostMenu': { verifiedAt: now.toISOString() } } }];
    runtime.store.reserveAction = async (input) => {
        calls.push(`reserve:${input.action}`);
        assert.equal(input.action, 'like');
        assert.equal(input.cap, runtime.account.strategy.like.cap);
        assert.deepEqual(input.pageAction?.evidence, {
            action: 'repost', source: 'detail', via: 'menu', postId: '100', handle: 'post_author', appVersion: '11.2',
        });
        return { tickId: 'tick-1' };
    };
    runtime.store.commitIntent = async () => { calls.push('commit'); };
    runtime.store.completeSend = async ({ outcome, pageResult }) => {
        assert.equal(outcome, 'sent');
        assert.equal(pageResult, undefined);
        calls.push(outcome);
    };
    runtime.dispatch = async (_udid, dispatched, { beforeSubmit }) => {
        assert.equal(dispatched.via, 'menu');
        calls.push('dispatch');
        await beforeSubmit('');
        calls.push('tap');
        return { ok: true, step: 'repost', outcome: 'verified', reason: 'confirmed', data: { source: 'detail' } };
    };
    assert.equal((await runManualPageAction(runtime, command)).exitCode, 0);
    assert.deepEqual(calls, ['session', 'reserve:like', 'dispatch', 'commit', 'tap', 'sent', 'finish:completed']);

    for (const [action, entry, reverse] of [
        ['unrepost', 'detail:repostMenu', true],
        ['quote', 'detail:quoteMenu', false],
        ['unfollow', 'detail:unfollowMenu', true],
        ['profileUnfollow', 'detail:profileUnfollowMenu', true],
    ] as const) {
        const { runtime: r, capability: c } = fixture();
        const menuCommand = parsePageCommand({ ...post, action, via: 'menu',
            ...(action === 'quote' ? { text: 'A quote.' } : {}),
            ...(action === 'profileUnfollow' ? { commentId: '101', commentHandle: '@Target_Author' } : {}),
            ...(reverse ? { reversesExecutionId: reversal } : {}) });
        r.readVerification = async () => [{ ...c, entries: { [entry]: { verifiedAt: now.toISOString() } } }];
        r.store.reserveAction = async (input) => {
            assert.equal(input.pageAction?.evidence.via, 'menu');
            assert.equal(input.pageAction?.evidence.action, action);
            return { tickId: 'tick-1' };
        };
        r.store.commitIntent = async () => {};
        r.store.completeSend = async ({ outcome, pageResult }) => {
            assert.equal(outcome, 'sent');
            assert.deepEqual(pageResult, action === 'quote'
                ? { id: '102', authorVerified: true, bodyVerified: true, quotedId: '100' } : undefined);
        };
        r.dispatch = async (_udid, dispatched, { beforeSubmit }) => {
            assert.equal(dispatched.via, 'menu');
            await beforeSubmit(dispatched.text ?? '');
            return { ok: true, step: action, outcome: 'verified', reason: 'confirmed',
                data: { source: 'detail', ...(action === 'quote'
                    ? { evidence: { id: '102', authorVerified: true, bodyVerified: true, quotedId: '100' } } : {}) } };
        };
        const outcome = await runManualPageAction(r, menuCommand);
        assert.equal(outcome.exitCode, 0, `${action}: ${outcome.error ?? 'no error'}`);
    }
});

test('recordCandidate logs only the first valid new ID after authorization and never settles the send', async () => {
    const { runtime, calls, logs } = fixture();
    let captured: ((id: string) => Promise<void>) | undefined;
    runtime.dispatch = async (_udid, command, { beforeSubmit, recordCandidate }) => {
        assert.ok(recordCandidate);
        captured = recordCandidate;
        await recordCandidate('1234567890123456');
        calls.push('dispatch');
        await beforeSubmit('Correct parent.');
        calls.push('tap');
        for (const invalid of ['123', '12345678901234', '0123456789012345', 'abc', '123456789012345678901']) {
            await recordCandidate(invalid);
        }
        await recordCandidate('1234567890123456');
        await recordCandidate('9999999999999999');
        return success;
    };
    const result = await runManualPageAction(runtime, reply);
    assert.deepEqual(result, { exitCode: 0, stopped: false });
    assert.deepEqual(calls, ['session', 'reserve:comment', 'dispatch', 'commit', 'tap', 'sent', 'finish:completed']);
    assert.deepEqual(logs.map((line) => JSON.parse(line)), [
        { step: 'reply', candidateStatusId: '1234567890123456', verified: false },
        success,
    ]);
    await captured!('8888888888888888');
    assert.equal(logs.length, 2, 'recordCandidate after dispatch settled is ignored');
});

test('a verified publication with an incomplete or mismatched proof is forced ambiguous', async () => {
    const valid = {
        reply: { id: '102', parentId: '101', authorVerified: true, bodyVerified: true },
        comment: { id: '102', parentId: '100', authorVerified: true, bodyVerified: true },
        quote: { id: '102', quotedId: '100', authorVerified: true, bodyVerified: true },
        publish: { id: '102', authorVerified: true, bodyVerified: true },
        media: { id: '102', authorVerified: true, bodyVerified: true, mediaVerified: true, mediaSha256: 'a'.repeat(64) },
    } as const;
    const invalid: Record<keyof typeof valid, unknown[]> = {
        reply: [
            undefined,
            { ...valid.reply, authorVerified: false },
            { ...valid.reply, bodyVerified: false },
            { id: '102', authorVerified: true, bodyVerified: true },
            { ...valid.reply, parentId: '100' },
            { ...valid.reply, id: '100' },
            { ...valid.reply, extra: true },
        ],
        comment: [
            undefined,
            { ...valid.comment, authorVerified: false },
            { ...valid.comment, bodyVerified: false },
            { id: '102', authorVerified: true, bodyVerified: true },
            { ...valid.comment, parentId: '101' },
            { ...valid.comment, id: '100' },
        ],
        quote: [
            undefined,
            { ...valid.quote, authorVerified: false },
            { ...valid.quote, bodyVerified: false },
            { id: '102', authorVerified: true, bodyVerified: true },
            { ...valid.quote, quotedId: '999' },
            { ...valid.quote, id: '100' },
        ],
        publish: [
            undefined,
            { ...valid.publish, authorVerified: false },
            { ...valid.publish, bodyVerified: false },
            { id: '102', authorVerified: true },
            { ...valid.publish, extra: true },
        ],
        media: [
            undefined,
            { ...valid.media, mediaVerified: false },
            { ...valid.media, mediaVerified: undefined },
            { ...valid.media, mediaSha256: 'b'.repeat(64) },
            { id: '102', authorVerified: true, bodyVerified: true, mediaVerified: true },
            { ...valid.media, authorVerified: false },
        ],
    };
    const commands = {
        reply,
        comment: parsePageCommand({ ...post, action: 'comment', text: 'A comment.' }),
        quote: parsePageCommand({ ...post, action: 'quote', text: 'A quote.' }),
        publish: parsePageCommand({ action: 'publish', source: 'home', configRevision, text: 'A post.' }),
        media: parsePageCommand({ action: 'publish', source: 'home', configRevision, text: 'A media post.',
            mediaPath: '/tmp/test.jpg', mediaType: 'image', mediaSha256: 'a'.repeat(64) }),
    };
    const entries = {
        reply: 'detail:reply', comment: 'detail:comment', quote: 'detail:quote',
        publish: 'home:post', media: 'home:postImage',
    };
    for (const kind of ['reply', 'comment', 'quote', 'publish', 'media'] as const) {
        for (const evidence of invalid[kind]) {
            const { runtime, calls, capability } = fixture();
            const command = commands[kind];
            runtime.readVerification = async () => [{ ...capability, entries: { [entries[kind]]: { verifiedAt: now.toISOString() } } }];
            runtime.store.reserveAction = async ({ action }) => {
                calls.push(`reserve:${action}`);
                return { tickId: 'tick-1' };
            };
            runtime.store.commitIntent = async () => { calls.push('commit'); };
            runtime.store.completeSend = async ({ outcome, pageResult }) => {
                assert.equal(outcome, 'ambiguous', `${kind}: ${JSON.stringify(evidence)}`);
                assert.equal(pageResult, undefined);
                calls.push(outcome);
            };
            runtime.dispatch = async (_udid, dispatched, { beforeSubmit }) => {
                await beforeSubmit(dispatched.text ?? '');
                return { ok: true, step: kind, outcome: 'verified', reason: 'confirmed',
                    data: { source: dispatched.source, evidence } };
            };
            const outcome = await runManualPageAction(runtime, command);
            assert.match(outcome.error ?? '', /^ambiguous:/, `${kind}: ${JSON.stringify(evidence)}`);
            assert.deepEqual(calls, ['session', `reserve:${kind === 'reply' || kind === 'comment' ? 'comment' : 'post'}`,
                'commit', 'ambiguous', 'halt', 'finish:halted']);
        }
    }
});

test('a dispatch that never passed the intent gate is denied, not booked as an attempted tap', async () => {
    type Report = { ok: boolean; step: string; reason: string;
        outcome: 'verified' | 'noop' | 'not_sent' | 'failed' | 'ambiguous'; data?: JsonObject };
    const comment = parsePageCommand({ ...post, action: 'comment', text: 'A comment.' });
    const denials: { label: string; report: Report; error: RegExp }[] = [
        { label: 'claims ambiguity', error: /^not_sent:/,
            report: { ok: false, step: 'comment', outcome: 'ambiguous', reason: '驱动自行中止', data: { source: 'detail' } } },
        { label: 'claims success', error: /^failed:/,
            report: { ok: true, step: 'comment', outcome: 'verified', reason: 'confirmed',
                data: { source: 'detail', evidence: { id: '102', parentId: '100', authorVerified: true, bodyVerified: true } } } },
        { label: 'proves non-send', error: /^not_sent:/,
            report: { ok: false, step: 'comment', outcome: 'not_sent', reason: '控件不可用', data: { source: 'detail' } } },
    ];
    for (const { label, report, error } of denials) {
        const { runtime, calls, capability } = fixture();
        runtime.readVerification = async () => [{ ...capability, entries: { 'detail:comment': { verifiedAt: now.toISOString() } } }];
        runtime.store.reserveAction = async ({ action }) => { calls.push(`reserve:${action}`); return { tickId: 'tick-1' }; };
        runtime.store.commitIntent = async () => { calls.push('commit'); };
        runtime.store.completeSend = async ({ outcome }) => { calls.push(`send:${outcome}`); };
        runtime.store.completeUnsent = async () => { calls.push('completeUnsent'); };
        runtime.store.release = async () => { calls.push('release'); };
        runtime.dispatch = async () => { calls.push('dispatch'); return report; };
        const result = await runManualPageAction(runtime, comment);
        assert.match(result.error ?? '', error, label);
        // No intent row, no settlement of a tap, no halt: the reservation is simply given back.
        assert.deepEqual(calls, ['session', 'reserve:comment', 'dispatch', 'release', 'finish:failed'], label);
    }

    // The one exception the driver may report before authorisation is an already
    // mutated media paste: it must stay ambiguous and halt, yet still book no send.
    const { runtime, calls, capability } = fixture();
    const media = parsePageCommand({ action: 'publish', source: 'home', configRevision, text: 'Draft media.',
        mediaPath: '/tmp/test.jpg', mediaType: 'image', mediaSha256: 'a'.repeat(64) });
    runtime.readVerification = async () => [{ ...capability, entries: { 'home:postImage': { verifiedAt: now.toISOString() } } }];
    runtime.store.reserveAction = async ({ action }) => { calls.push(`reserve:${action}`); return { tickId: 'tick-1' }; };
    runtime.store.commitIntent = async () => { calls.push('commit'); };
    runtime.store.completeSend = async ({ outcome }) => { calls.push(`send:${outcome}`); };
    runtime.store.completeUnsent = async () => { calls.push('completeUnsent'); };
    runtime.store.release = async () => { calls.push('release'); };
    runtime.dispatch = async () => { calls.push('dispatch');
        return { ok: false, step: 'publish', outcome: 'ambiguous', reason: '附件粘贴结果不明，未重试',
            data: { source: 'home', mediaPasteUnconfirmed: true } }; };
    const mediaResult = await runManualPageAction(runtime, media);
    assert.match(mediaResult.error ?? '', /^ambiguous:/);
    assert.deepEqual(calls, ['session', 'reserve:post', 'dispatch', 'release', 'halt', 'finish:halted']);
});


test('media publication reserves by attachment digest across paths', async () => {
    const { runtime, capability } = fixture();
    const fingerprints: string[] = [];
    runtime.readVerification = async () => [{ ...capability, entries: { 'home:postImage': { verifiedAt: now.toISOString() } } }];
    runtime.store.reserveAction = async ({ action, pageAction }) => {
        assert.equal(action, 'post');
        assert.ok(pageAction);
        fingerprints.push(pageAction.targetFingerprint);
        return null;
    };
    for (const [path, digest] of [['/tmp/a.jpg', 'a'], ['/tmp/copied.jpg', 'a'], ['/tmp/a.jpg', 'b']]) {
        const command = parsePageCommand({ action: 'publish', source: 'home', configRevision,
            mediaType: 'image', mediaPath: path, mediaSha256: digest!.repeat(64) });
        assert.match((await runManualPageAction(runtime, command)).error ?? '', /配额/);
    }
    assert.equal(fingerprints[0], fingerprints[1]);
    assert.notEqual(fingerprints[1], fingerprints[2]);
});

test('a driver report for a different operation or source cannot settle a manual action as sent', async () => {
    for (const wrongReport of [{ ...success, step: 'comment' }, { ...success, data: { ...success.data, source: 'home' } }]) {
        const { runtime, calls } = fixture();
        runtime.dispatch = async (_udid, _command, { beforeSubmit }) => {
            await beforeSubmit('Correct parent.');
            return wrongReport;
        };
        assert.match((await runManualPageAction(runtime, reply)).error ?? '', /^ambiguous:/);
        assert.deepEqual(calls, ['session', 'reserve:comment', 'commit', 'ambiguous', 'halt', 'finish:halted']);
    }
});

test('read-only command does not require write credentials and cannot reserve or authorise a tap', async () => {
    const { runtime, calls } = fixture();
    runtime.readVerification = async () => { assert.fail('read must not load write credentials'); };
    runtime.dispatch = async (_udid, _command) => ({ ...success, step: 'dump' });
    const dump = parsePageCommand({ action: 'dump', source: 'home', configRevision });
    assert.equal((await runManualPageAction(runtime, dump)).exitCode, 0);
    runtime.dispatch = async (_udid, _command, { beforeSubmit }) => {
        await assert.rejects(beforeSubmit(''), /没有可用/);
        return success;
    };
    assert.equal((await runManualPageAction(runtime, dump)).exitCode, 1);
    assert.deepEqual(calls, []);
});

test('an open write discovered after the version probe still blocks read-only dispatch', async () => {
    const { runtime, calls } = fixture();
    runtime.readVersion = async () => { calls.push('version'); return '11.2'; };
    runtime.assertReadDispatchAllowed = async () => { throw new Error('有未决 X 写入'); };
    const dump = parsePageCommand({ action: 'dump', source: 'home', configRevision });
    assert.match((await runManualPageAction(runtime, dump)).error ?? '', /有未决 X 写入/);
    assert.deepEqual(calls, ['version']);
});

test('pre-tap failures release only an unsent reservation and do not touch the target', async () => {
    for (const gate of ['readback', 'version', 'policy', 'stop'] as const) {
        const { runtime, calls, controller, capability } = fixture();
        if (gate === 'version') {
            let reads = 0;
            runtime.readVersion = async () => ++reads === 1 ? '11.2' : '11.3';
        } else if (gate === 'policy') {
            let reads = 0;
            runtime.readVerification = async () => ++reads === 1 ? [capability] : [];
        }
        runtime.dispatch = async (_udid, _command, { beforeSubmit }) => {
            if (gate === 'stop') controller.abort();
            await beforeSubmit(gate === 'readback' ? 'correct parent.' : 'Correct parent.');
            calls.push('tap');
            return success;
        };
        const result = await runManualPageAction(runtime, reply);
        assert.match(result.error ?? '', /^not_sent:/);
        assert.equal(result.stopped, gate === 'stop');
        assert.deepEqual(calls, ['session', 'reserve:comment', 'release', ...(gate === 'readback'
            ? ['halt', 'finish:halted'] : [gate === 'stop' ? 'finish:stopped' : 'finish:failed'])]);
    }
});

test('same execution, exhausted quota, unresolved writes and stopped DB work refuse dispatch', async () => {
    for (const cause of ['quota', 'duplicate', 'stopped'] as const) {
        const { runtime, calls } = fixture();
        runtime.store.reserveAction = async () => {
            if (cause === 'quota') return null;
            throw new XCommandError(cause, cause);
        };
        const result = await runManualPageAction(runtime, reply);
        assert.match(result.error ?? '', /^not_sent:/);
        assert.equal(result.stopped, cause === 'stopped');
        assert.deepEqual(calls, ['session', cause === 'stopped' ? 'finish:stopped' : 'finish:failed']);
    }
});

test('after the intent only a proved non-send releases quota; throw/stop/duplicate callback stays ambiguous', async () => {
    for (const result of ['not_sent', 'ambiguous', 'failed', 'aborted', 'double'] as const) {
        const { runtime, calls, controller } = fixture();
        runtime.dispatch = async (_udid, _command, { beforeSubmit }) => {
            await beforeSubmit('Correct parent.');
            if (result === 'double') await beforeSubmit('Correct parent.');
            if (result === 'aborted') { controller.abort(); throw new Error('timeout'); }
            return { ...success, ok: false, outcome: result as 'not_sent' | 'ambiguous' | 'failed' };
        };
        const outcome = await runManualPageAction(runtime, reply);
        const proven = result === 'not_sent';
        assert.match(outcome.error ?? '', proven ? /^not_sent:/ : /^ambiguous:/);
        assert.deepEqual(calls, ['session', 'reserve:comment', 'commit', ...(proven
            ? ['completeUnsent', 'finish:failed'] : ['ambiguous', 'halt', 'finish:halted'])]);
    }
});

test('concurrent attempts to enter the submit callback deny both before the intent', async () => {
    const { runtime, calls } = fixture();
    runtime.dispatch = async (_udid, _command, { beforeSubmit }) => {
        const both = await Promise.allSettled([beforeSubmit('Correct parent.'), beforeSubmit('Correct parent.')]);
        assert.deepEqual(both.map(({ status }) => status), ['rejected', 'rejected']);
        return { ...success, ok: false, outcome: 'not_sent' };
    };
    assert.match((await runManualPageAction(runtime, reply)).error ?? '', /^not_sent:/);
    assert.deepEqual(calls, ['session', 'reserve:comment', 'release', 'finish:failed']);
});

test('a stop just after the DB commit denies the tap and completes the intent as unsent', async () => {
    const { runtime, calls, controller } = fixture();
    const realCommit = runtime.store.commitIntent;
    runtime.store.commitIntent = async (input) => { await realCommit(input); controller.abort(); };
    const result = await runManualPageAction(runtime, reply);
    assert.equal(result.stopped, true);
    assert.match(result.error ?? '', /^not_sent:/);
    assert.deepEqual(calls, ['session', 'reserve:comment', 'dispatch', 'commit', 'completeUnsent', 'finish:stopped']);
});
