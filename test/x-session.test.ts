import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import test from 'node:test';

import { defaultXStrategy } from '../src/x/config.js';
import type {
    XActionKind,
    XDayCounts,
    XDeviceConfig,
    XReservedAction,
    XSessionRuntime,
    XSessionStore,
    XStrategyConfig,
} from '../src/x/contracts.js';
import { runXLikeAction } from '../src/x/device/like.js';
import { runXPostAction } from '../src/x/device/post.js';
import { runXReplyAction } from '../src/x/device/reply.js';
import { runXSession } from '../src/x/device/session.js';
import { generateXParagraph } from '../src/x/device/writer.js';
import { providerEnv } from '../src/x/model.js';
import { FakeXDriver } from './support/fake-x-driver.js';

class FakeStore implements XSessionStore {
    readonly counts: XDayCounts = { post: 0, comment: 0, like: 0 };
    readonly calls: string[] = [];
    readonly sessions: Array<{ accountId: string; executionId: string; configRevision: number }> = [];
    readonly finished: Array<{ sessionId: string; outcome: string; haltReason?: string }> = [];
    readonly reservations: Array<{ tickId: string; action: XActionKind; cap: number }> = [];
    readonly commits: Array<{ tickId: string; text: string; readback: string; targetTextHash?: string }> = [];
    readonly sends: Array<{ tickId: string; outcome: 'sent' | 'ambiguous' }> = [];
    readonly observed: Array<{ tickId: string; outcome: 'liked' | 'scrolled' | 'idle'; reason?: string }> = [];
    readonly releases: Array<{ tickId: string; reason: string }> = [];
    readonly unsent: Array<{ tickId: string; reason: string }> = [];
    openAction = false;
    private readonly tickActions = new Map<string, XActionKind>();
    private readonly committed = new Set<string>();
    private sequence = 0;

    constructor(private readonly events?: string[]) {}

    private record(call: string): void {
        this.calls.push(call);
        this.events?.push(call);
    }

    async startSession(input: {
        accountId: string;
        executionId: string;
        configRevision: number;
        now: Date;
    }): Promise<{ sessionId: string }> {
        this.record('startSession');
        this.sessions.push({ accountId: input.accountId, executionId: input.executionId, configRevision: input.configRevision });
        return { sessionId: `session-${this.sessions.length}` };
    }

    async finishSession(input: {
        sessionId: string;
        outcome: string;
        haltReason?: string;
        now: Date;
    }): Promise<void> {
        this.record('finishSession');
        this.finished.push({ sessionId: input.sessionId, outcome: input.outcome, haltReason: input.haltReason });
    }

    async dayCounts(): Promise<XDayCounts> {
        this.record('dayCounts');
        return { ...this.counts };
    }

    async reserveAction(input: {
        sessionId: string;
        accountId: string;
        deviceUdid: string;
        action: XActionKind;
        cap: number;
        now: Date;
    }): Promise<XReservedAction | null> {
        this.record(`reserveAction:${input.action}`);
        if (this.openAction) return null;
        if (this.counts[input.action] >= input.cap) return null;
        const tickId = `tick-${++this.sequence}`;
        this.counts[input.action] += 1;
        this.tickActions.set(tickId, input.action);
        this.reservations.push({ tickId, action: input.action, cap: input.cap });
        return { tickId };
    }

    async commitIntent(input: {
        tickId: string;
        text: string;
        readback: string;
        targetTextHash?: string;
        now: Date;
    }): Promise<void> {
        this.record('commitIntent');
        this.committed.add(input.tickId);
        this.commits.push({
            tickId: input.tickId,
            text: input.text,
            readback: input.readback,
            ...(input.targetTextHash ? { targetTextHash: input.targetTextHash } : {}),
        });
    }

    async completeSend(input: { tickId: string; outcome: 'sent' | 'ambiguous'; now: Date }): Promise<void> {
        this.record(`completeSend:${input.outcome}`);
        this.sends.push({ tickId: input.tickId, outcome: input.outcome });
        if (input.outcome === 'ambiguous') this.openAction = true;
    }

    async completeObserved(input: {
        tickId: string;
        outcome: 'liked' | 'scrolled' | 'idle';
        reason?: string;
        now: Date;
    }): Promise<void> {
        this.record(`completeObserved:${input.outcome}`);
        this.observed.push({ tickId: input.tickId, outcome: input.outcome, ...(input.reason ? { reason: input.reason } : {}) });
        if (input.outcome !== 'liked') {
            const action = this.tickActions.get(input.tickId);
            if (action && this.counts[action] > 0) this.counts[action] -= 1;
        }
    }

    async completeUnsent(input: { tickId: string; reason: string; now: Date }): Promise<void> {
        this.record('completeUnsent');
        if (!this.committed.has(input.tickId)) throw new Error('只有 intent 记录才能标记为明确未发送');
        this.committed.delete(input.tickId);
        this.unsent.push({ tickId: input.tickId, reason: input.reason });
        const action = this.tickActions.get(input.tickId);
        if (action && this.counts[action] > 0) this.counts[action] -= 1;
    }

    async release(input: { tickId: string; reason: string; now: Date }): Promise<void> {
        this.record('release');
        // Mirror the real store: an intent row cannot be released, only
        // closed by `completeUnsent` when the tap provably never happened.
        if (this.committed.has(input.tickId)) throw new Error('已提交发送意图，不能释放配额');
        this.releases.push({ tickId: input.tickId, reason: input.reason });
        const action = this.tickActions.get(input.tickId);
        if (action && this.counts[action] > 0) this.counts[action] -= 1;
    }
}

function baseStrategy(overrides: {
    postProbability?: number;
    replyUntil?: number;
    likeUntil?: number;
    postCap?: number;
    replyCap?: number;
    likeCap?: number;
    minTargetConfidence?: number;
} = {}): XStrategyConfig {
    const strategy = defaultXStrategy('daytime');
    // The session sleeps for real; keep the test clock fast but the same code path.
    strategy.browse = {
        flickMinMs: 1, flickMaxMs: 1,
        boutMin: 1, boutMax: 1,
        restMinMs: 1, restMaxMs: 1,
        dwellMinMs: 1, dwellMaxMs: 1,
    };
    strategy.post.probability = overrides.postProbability ?? 0;
    strategy.reply.until = overrides.replyUntil ?? 0;
    strategy.like.until = overrides.likeUntil ?? 0;
    strategy.post.cap = overrides.postCap ?? 3;
    strategy.reply.cap = overrides.replyCap ?? 10;
    strategy.like.cap = overrides.likeCap ?? 25;
    strategy.reply.minTargetConfidence = overrides.minTargetConfidence ?? 0.7;
    return strategy;
}

function deviceConfig(
    strategy: XStrategyConfig,
    verification: XDeviceConfig['verification'] = {},
): XDeviceConfig {
    return {
        expectedHandle: '@Example',
        provider: 'magpie',
        personaText: '人设',
        postPromptText: '发帖提示',
        commentPromptText: '回帖提示',
        strategy,
        verification,
    };
}

function actionRuntime(input: {
    driver: FakeXDriver;
    store: FakeStore;
    config: XDeviceConfig;
    signal?: AbortSignal;
}): XSessionRuntime {
    return {
        driver: input.driver,
        config: input.config,
        strategy: input.config.strategy,
        accountId: 'account-1',
        deviceUdid: 'udid-1',
        executionId: 'exec-1',
        configRevision: 3,
        sessionId: 'session-1',
        store: input.store,
        signal: input.signal ?? new AbortController().signal,
        mode: 'auto',
        log: async () => {},
        now: () => new Date('2026-11-05T10:00:00+08:00'),
    };
}

function advancingClock(startIso: string, stepMs: number): () => Date {
    let current = new Date(startIso);
    return () => {
        const value = current;
        current = new Date(current.getTime() + stepMs);
        return value;
    };
}

async function runSession(input: {
    driver: FakeXDriver;
    store: FakeStore;
    config: XDeviceConfig;
    mode?: 'auto' | 'browse';
    durationMinutes?: number;
    signal?: AbortSignal;
    now?: () => Date;
}) {
    const logs: string[] = [];
    const result = await runXSession({
        driver: input.driver,
        config: input.config,
        strategy: input.config.strategy,
        accountId: 'account-1',
        deviceUdid: 'udid-1',
        executionId: 'exec-1',
        configRevision: 3,
        store: input.store,
        signal: input.signal ?? new AbortController().signal,
        mode: input.mode ?? 'browse',
        durationMinutes: input.durationMinutes ?? 35,
        log: async (line) => { logs.push(line); },
        now: input.now ?? advancingClock('2026-11-05T10:00:00+08:00', 6 * 60_000),
    });
    return { result, logs };
}

test('browse-only session scrolls until the deadline and never writes', async () => {
    const driver = new FakeXDriver({ handle: '@Example' });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ postProbability: 1 }), {});

    const { result } = await runSession({ driver, store, config, mode: 'browse' });

    assert.equal(result.outcome, 'completed');
    assert.ok(driver.calls.filter((call) => call === 'scrollNext').length >= 1);
    assert.equal(driver.sendCalls, 0);
    assert.equal(driver.composerOpens, 0);
    assert.equal(driver.calls.filter((call) => call === 'tapLike').length, 0);
    assert.equal(store.reservations.length, 0);
    assert.equal(store.sessions[0]?.configRevision, 3);
    assert.equal(store.finished[0]?.outcome, 'completed');
});

test('an auto session with no verification records caps but performs no writes', async () => {
    const driver = new FakeXDriver({ handle: '@Example' });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ postProbability: 1, replyUntil: 1, likeUntil: 1 }), {});

    const { result } = await runSession({ driver, store, config, mode: 'auto' });

    assert.equal(result.outcome, 'completed');
    assert.equal(store.calls.filter((call) => call.startsWith('reserveAction')).length, 0);
    assert.equal(driver.composerOpens, 0);
    assert.equal(driver.calls.filter((call) => call === 'openReply').length, 0);
    assert.equal(driver.calls.filter((call) => call === 'tapLike').length, 0);
});

test('a verified like stays disabled when the composer is not verified', async () => {
    const driver = new FakeXDriver({ handle: '@Example' });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ likeUntil: 1 }), {
        appVersion: '11.0',
        like: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const { result } = await runSession({ driver, store, config, mode: 'auto' });

    assert.equal(result.outcome, 'completed');
    assert.equal(store.reservations.length, 0);
    assert.equal(driver.calls.filter((call) => call === 'tapLike').length, 0);
});

test('an app-version downgrade keeps an auto session read-only', async () => {
    const driver = new FakeXDriver({ handle: '@Example' });
    Object.assign(driver, { writesAllowed: () => false });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ postProbability: 1, likeUntil: 1 }), {
        appVersion: '10.0',
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        like: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const { result, logs } = await runSession({ driver, store, config, mode: 'auto' });

    assert.equal(result.outcome, 'completed');
    assert.equal(store.calls.filter((call) => call.startsWith('reserveAction')).length, 0);
    assert.equal(driver.composerOpens, 0);
    assert.ok(logs.some((line) => line.includes('本场只浏览')));
});

test('a handle mismatch halts before any write', async () => {
    const driver = new FakeXDriver({ handle: '@someone-else' });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ postProbability: 1 }), {
        appVersion: '11.0',
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        like: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        reply: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const { result } = await runSession({ driver, store, config, mode: 'auto' });

    assert.equal(result.outcome, 'halted');
    assert.match(result.reason ?? '', /登录账号与配置不符/);
    assert.equal(store.reservations.length, 0);
    assert.equal(driver.composerOpens, 0);
    assert.equal(store.finished[0]?.outcome, 'halted');
});

test('an already-aborted signal stops the session', async () => {
    const driver = new FakeXDriver({ handle: '@Example' });
    const store = new FakeStore();
    const controller = new AbortController();
    controller.abort();

    const { result } = await runSession({
        driver,
        store,
        config: deviceConfig(baseStrategy()),
        signal: controller.signal,
    });

    assert.equal(result.outcome, 'stopped');
    assert.equal(store.finished[0]?.outcome, 'stopped');
    assert.equal(driver.calls.filter((call) => call === 'scrollNext').length, 0);
});

test('a stop during browse ends the session before any action', async () => {
    const controller = new AbortController();
    const driver = new FakeXDriver({
        handle: '@Example',
        onCall: (call) => { if (call === 'scrollNext') controller.abort(); },
    });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ postProbability: 1 }), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const { result } = await runSession({ driver, store, config, mode: 'auto', signal: controller.signal });

    assert.equal(result.outcome, 'stopped');
    assert.equal(driver.calls.filter((call) => call === 'scrollNext').length, 1);
    assert.equal(store.reservations.length, 0);
});

test('model generation propagates the session stop signal to the request', async (context) => {
    const controller = new AbortController();
    const runtime = actionRuntime({
        driver: new FakeXDriver(), store: new FakeStore(),
        config: deviceConfig(baseStrategy()), signal: controller.signal,
    });
    const names = providerEnv(runtime.config.provider);
    const previous = new Map(Object.values(names).map((name) => [name, process.env[name]]));
    const previousEnvFile = process.env.X_MODEL_ENV_FILE;
    process.env.X_MODEL_ENV_FILE = '/nonexistent/x-model-test.env';
    context.after(() => {
        for (const [name, value] of previous) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        if (previousEnvFile === undefined) delete process.env.X_MODEL_ENV_FILE;
        else process.env.X_MODEL_ENV_FILE = previousEnvFile;
    });
    Object.assign(process.env, {
        [names.baseUrlEnvName]: 'http://localhost:9999/v1',
        [names.apiKeyEnvName]: 'test-key',
        [names.modelEnvName]: 'test-model',
    });
    let requestAborted = false;
    context.mock.method(globalThis, 'fetch', async (_url: unknown, init?: RequestInit) => {
        controller.abort();
        requestAborted = init?.signal?.aborted === true;
        return new Response(JSON.stringify({ choices: [{ message: { content: '测试文案' } }] }), {
            headers: { 'content-type': 'application/json' },
        });
    });

    const empty = { ...runtime, config: { ...runtime.config, personaText: '   ' } };
    assert.equal(await generateXParagraph(empty, [{ role: 'user', content: '测试' }]), null);
    assert.equal(controller.signal.aborted, false, 'no model request before persona setup');
    await generateXParagraph(runtime, [{ role: 'user', content: '测试' }]);

    assert.equal(requestAborted, true);
});

test('posting reserves, commits intent before the send, and reads back exactly', async () => {
    const events: string[] = [];
    const driver = new FakeXDriver({ onCall: (call) => events.push(call) });
    const store = new FakeStore(events);
    const config = deviceConfig(baseStrategy({ postProbability: 1, postCap: 2 }), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });
    const text = '你好 X 👋  两个空格后换行\n第二行 #test';

    const result = await runXPostAction(actionRuntime({ driver, store, config }), { text });

    assert.equal(result.outcome, 'sent');
    assert.equal(store.reservations.length, 1);
    assert.equal(store.reservations[0]?.action, 'post');
    assert.equal(store.commits.length, 1);
    assert.equal(store.commits[0]?.text, text);
    assert.equal(store.commits[0]?.readback, text);
    assert.deepEqual(driver.sentTexts, [text]);
    assert.ok(events.indexOf('commitIntent') >= 0);
    assert.ok(events.indexOf('sendComposer') > events.indexOf('commitIntent'));
    assert.equal(store.sends[0]?.outcome, 'sent');
    assert.equal(store.releases.length, 0);
});

test('any exact-readback mismatch cancels the draft and never sends', async () => {
    const text = 'Exact  Text with EMOJI 👋 and CAPS';
    const cases: Array<[string, (value: string) => string | null, string]> = [
        ['trailing space', (value) => `${value} `, '回读不一致'],
        ['case folding', (value) => value.toLowerCase(), '回读不一致'],
        ['substring', (value) => value.slice(0, -1), '回读不一致'],
        ['unreadable', () => null, '回读不一致'],
    ];

    for (const [name, readback, expectedRelease] of cases) {
        const driver = new FakeXDriver({ readback });
        const store = new FakeStore();
        const config = deviceConfig(baseStrategy(), {
            composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        });

        const result = await runXPostAction(actionRuntime({ driver, store, config }), { text });

        assert.equal(result.outcome, 'not_sent', name);
        assert.equal(result.halt, true, name);
        assert.equal(driver.sendCalls, 0, name);
        assert.equal(driver.sentTexts.length, 0, name);
        assert.equal(driver.cancels, 1, name);
        assert.equal(store.releases.length, 1, name);
        assert.equal(store.releases[0]?.reason, expectedRelease, name);
        assert.equal(store.commits.length, 0, name);
    }
});

test('an unknown send is ambiguous, counted as not sent, and never retried', async () => {
    const driver = new FakeXDriver({ sendFailure: 'unavailable' });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy(), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });
    const runtime = actionRuntime({ driver, store, config });

    const first = await runXPostAction(runtime, { text: 'hello' });
    assert.equal(first.outcome, 'ambiguous');
    assert.equal(first.halt, true);
    assert.equal(driver.sendCalls, 1);
    assert.equal(store.sends[0]?.outcome, 'ambiguous');
    assert.equal(store.releases.length, 0);
    assert.equal(store.openAction, true);

    const second = await runXPostAction(runtime, { text: 'hello again' });
    assert.equal(second.outcome, 'skipped');
    assert.equal(driver.sendCalls, 1, 'an ambiguous send must never be retried');
    assert.equal(store.reservations.length, 1);
});

test('a proven pre-tap send failure closes the intent as not sent', async () => {
    const driver = new FakeXDriver({ sendFailure: 'ui_not_found' });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy(), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXPostAction(actionRuntime({ driver, store, config }), { text: 'hello' });

    assert.equal(result.outcome, 'not_sent');
    assert.notEqual(result.halt, true);
    assert.equal(store.commits.length, 1, 'intent is committed before the tap attempt');
    assert.equal(store.unsent.length, 1);
    assert.equal(store.releases.length, 0, 'an intent row must never be released');
    assert.equal(store.sends.length, 0);
    assert.equal(store.counts.post, 0);
    assert.equal(driver.cancels, 1, 'the draft must be discarded after a proven pre-tap failure');
});

test('a post whose text never becomes visible is ambiguous, not counted, and never retried', async () => {
    const driver = new FakeXDriver({ sentVisible: false });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy(), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });
    const runtime = actionRuntime({ driver, store, config });

    const first = await runXPostAction(runtime, { text: 'hello' });

    assert.equal(first.outcome, 'ambiguous');
    assert.equal(first.halt, true);
    assert.deepEqual(driver.sentTexts, ['hello'], 'the tap did happen; only confirmation failed');
    assert.equal(store.sends[0]?.outcome, 'ambiguous');
    assert.equal(store.releases.length, 0);

    const second = await runXPostAction(runtime, { text: 'hello again' });
    assert.equal(second.outcome, 'skipped');
    assert.equal(driver.sendCalls, 1, 'an unconfirmed send must never be retried');
});

test('a reply with any exact-readback mismatch cancels the draft and never sends', async () => {
    const target = 'A target post with details';
    const driver = new FakeXDriver({
        currentPost: { text: target, confidence: 0.9 },
        readback: (value) => `${value} `,
    });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ replyUntil: 1 }), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        reply: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXReplyAction(actionRuntime({ driver, store, config }), { text: '同意' });

    assert.equal(result.outcome, 'not_sent');
    assert.equal(result.halt, true);
    assert.equal(driver.sendCalls, 0);
    assert.equal(driver.cancels, 1);
    assert.equal(store.releases.length, 1);
    assert.equal(store.releases[0]?.reason, '回读不一致');
    assert.equal(store.commits.length, 0);
});

test('an unknown reply send is ambiguous and never retried', async () => {
    const target = 'A target post with details';
    const driver = new FakeXDriver({
        currentPost: { text: target, confidence: 0.9 },
        sendFailure: 'unavailable',
    });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ replyUntil: 1 }), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        reply: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });
    const runtime = actionRuntime({ driver, store, config });

    const first = await runXReplyAction(runtime, { text: '同意' });

    assert.equal(first.outcome, 'ambiguous');
    assert.equal(first.halt, true);
    assert.equal(store.sends[0]?.outcome, 'ambiguous');
    assert.equal(store.releases.length, 0);
    assert.equal(store.openAction, true);

    const second = await runXReplyAction(runtime, { text: '再试一次' });
    assert.equal(second.outcome, 'skipped');
    assert.equal(driver.sendCalls, 1, 'an ambiguous send must never be retried');
});

test('a proven pre-tap reply failure closes the intent as not sent', async () => {
    const target = 'A target post with details';
    const driver = new FakeXDriver({
        currentPost: { text: target, confidence: 0.9 },
        sendFailure: 'ui_not_found',
    });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ replyUntil: 1 }), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        reply: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXReplyAction(actionRuntime({ driver, store, config }), { text: '同意' });

    assert.equal(result.outcome, 'not_sent');
    assert.notEqual(result.halt, true);
    assert.equal(store.commits.length, 1);
    assert.equal(store.unsent.length, 1);
    assert.equal(store.releases.length, 0);
    assert.equal(store.sends.length, 0);
    assert.equal(store.counts.comment, 0);
    assert.equal(driver.cancels, 1);
});

test('a reply whose text never becomes visible is ambiguous, not counted, and never retried', async () => {
    const target = 'A target post with details';
    const driver = new FakeXDriver({
        currentPost: { text: target, confidence: 0.9 },
        sentVisible: false,
    });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ replyUntil: 1 }), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        reply: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });
    const runtime = actionRuntime({ driver, store, config });

    const first = await runXReplyAction(runtime, { text: '同意' });

    assert.equal(first.outcome, 'ambiguous');
    assert.equal(first.halt, true);
    assert.deepEqual(driver.sentTexts, ['同意'], 'the tap did happen; only confirmation failed');
    assert.equal(store.sends[0]?.outcome, 'ambiguous');
    assert.equal(store.releases.length, 0);

    const second = await runXReplyAction(runtime, { text: '再试一次' });
    assert.equal(second.outcome, 'skipped');
    assert.equal(driver.sendCalls, 1, 'an unconfirmed send must never be retried');
});

test('a stop during posting cancels the draft before intent and never sends', async () => {
    const controller = new AbortController();
    const driver = new FakeXDriver({
        onCall: (call) => { if (call === 'typeComposer') controller.abort(); },
    });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy(), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXPostAction(
        actionRuntime({ driver, store, config, signal: controller.signal }),
        { text: 'hello' },
    );

    assert.equal(result.outcome, 'not_sent');
    assert.equal(result.halt, undefined);
    assert.equal(store.commits.length, 0);
    assert.equal(driver.sendCalls, 0);
    assert.equal(driver.cancels, 1);
    assert.equal(store.releases.length, 1);
    assert.equal(store.releases[0]?.reason, '已停止');
});

test('a stop during replying cancels the draft before intent and never sends', async () => {
    const controller = new AbortController();
    const target = 'A target post with details';
    const driver = new FakeXDriver({
        currentPost: { text: target, confidence: 0.9 },
        onCall: (call) => { if (call === 'readComposer') controller.abort(); },
    });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ replyUntil: 1 }), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        reply: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXReplyAction(
        actionRuntime({ driver, store, config, signal: controller.signal }),
        { text: '同意' },
    );

    assert.equal(result.outcome, 'not_sent');
    assert.equal(result.halt, undefined);
    assert.equal(store.commits.length, 0);
    assert.equal(driver.sendCalls, 0);
    assert.equal(driver.cancels, 1);
    assert.equal(store.releases[0]?.reason, '已停止');
});

test('a reply skips a target below the confidence floor', async () => {
    const driver = new FakeXDriver({ currentPost: { text: 'a shaky OCR line', confidence: 0.5 } });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ replyUntil: 1, minTargetConfidence: 0.7 }), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        reply: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXReplyAction(actionRuntime({ driver, store, config }), {});

    assert.equal(result.outcome, 'skipped');
    assert.match(result.reason ?? '', /置信度/);
    assert.equal(store.reservations.length, 0);
    assert.equal(driver.calls.filter((call) => call === 'openReply').length, 0);
});

test('an explicit reply target must match the post the driver actually sees', async () => {
    const driver = new FakeXDriver({ currentPost: { text: 'the current post on screen', confidence: 0.9 } });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ replyUntil: 1 }), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        reply: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXReplyAction(
        actionRuntime({ driver, store, config }),
        { targetText: 'a different post elsewhere on the page', text: '同意' },
    );

    assert.equal(result.outcome, 'skipped');
    assert.match(result.reason ?? '', /不一致/);
    assert.equal(store.reservations.length, 0);
    assert.equal(driver.calls.filter((call) => call === 'openReply').length, 0);
});

test('a reply whose target disappears after opening the sheet cancels before typing', async () => {
    const target = 'A target post with details';
    const driver = new FakeXDriver({
        currentPost: { text: target, confidence: 0.9 },
        replyTargetVisible: false,
    });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ replyUntil: 1 }), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        reply: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXReplyAction(actionRuntime({ driver, store, config }), { text: '同意' });

    assert.equal(result.outcome, 'not_sent');
    assert.match(result.reason ?? '', /看不到目标帖/);
    assert.equal(driver.cancels, 1);
    assert.deepEqual(driver.typedTexts, []);
    assert.equal(store.commits.length, 0);
    assert.equal(store.releases[0]?.reason, '回复目标不在页面上');
});

test('a stop while reading the reply target never reserves or opens the sheet', async () => {
    const controller = new AbortController();
    const driver = new FakeXDriver({
        currentPost: { text: 'A target post with details', confidence: 0.9 },
        onCall: (call) => { if (call === 'readCurrentPost') controller.abort(); },
    });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ replyUntil: 1 }), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        reply: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXReplyAction(
        actionRuntime({ driver, store, config, signal: controller.signal }),
        { text: '同意' },
    );

    assert.equal(result.outcome, 'skipped');
    assert.equal(result.reason, '已停止');
    assert.equal(store.reservations.length, 0);
    assert.equal(driver.calls.filter((call) => call === 'openReply').length, 0);
});

test('a reply stores the target hash and reads back exactly', async () => {
    const target = 'A target post with details';
    const driver = new FakeXDriver({ currentPost: { text: target, confidence: 0.9 } });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ replyUntil: 1 }), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        reply: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });
    const reply = '同意，细节在这里 👍';

    const result = await runXReplyAction(actionRuntime({ driver, store, config }), { text: reply });

    assert.equal(result.outcome, 'sent');
    assert.equal(store.commits.length, 1);
    assert.equal(store.commits[0]?.text, reply);
    assert.equal(store.commits[0]?.readback, reply);
    assert.equal(store.commits[0]?.targetTextHash, createHash('sha256').update(target).digest('hex'));
    assert.deepEqual(driver.sentTexts, [reply]);
});

test('a like is skipped when the post is already liked', async () => {
    const driver = new FakeXDriver({ liked: true });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ likeUntil: 1 }), {
        like: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXLikeAction(actionRuntime({ driver, store, config }));

    assert.equal(result.outcome, 'skipped');
    assert.equal(driver.calls.filter((call) => call === 'tapLike').length, 0);
    assert.equal(store.reservations.length, 0);
});

test('a like is counted only after the state change is observed', async () => {
    const driver = new FakeXDriver({ liked: false });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ likeUntil: 1 }), {
        like: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXLikeAction(actionRuntime({ driver, store, config }));

    assert.equal(result.outcome, 'sent');
    // One pre-read, one tap; the post-tap state comes from the same bound
    // control, never from a second global locator pass.
    assert.deepEqual(
        driver.calls.filter((call) => call === 'readLiked' || call === 'tapLike'),
        ['readLiked', 'tapLike'],
    );
    assert.equal(store.observed[0]?.outcome, 'liked');
    assert.equal(store.counts.like, 1);
});

test('an unconfirmed like is observed once and never retried', async () => {
    const driver = new FakeXDriver({ liked: false, tapLikeNoop: true });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ likeUntil: 1 }), {
        like: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXLikeAction(actionRuntime({ driver, store, config }));

    assert.equal(result.outcome, 'not_sent');
    assert.equal(driver.calls.filter((call) => call === 'tapLike').length, 1);
    assert.equal(store.observed[0]?.outcome, 'idle');
    assert.equal(store.counts.like, 0);
});

test('a stop during liking releases the reservation before any tap', async () => {
    const controller = new AbortController();
    const driver = new FakeXDriver({
        liked: false,
        onCall: (call) => { if (call === 'readLiked') controller.abort(); },
    });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ likeUntil: 1 }), {
        like: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXLikeAction(
        actionRuntime({ driver, store, config, signal: controller.signal }),
    );

    assert.equal(result.outcome, 'not_sent');
    assert.equal(result.reason, '已停止');
    assert.equal(driver.calls.filter((call) => call === 'tapLike').length, 0);
    assert.equal(store.releases[0]?.reason, '已停止');
    assert.equal(store.counts.like, 0);
});

test('a like whose bound control goes stale is recorded unknown, not counted, and not retried', async () => {
    const driver = new FakeXDriver({ liked: false, tapLikeUnknown: true });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ likeUntil: 1 }), {
        like: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXLikeAction(actionRuntime({ driver, store, config }));

    assert.equal(result.outcome, 'not_sent');
    assert.equal(driver.calls.filter((call) => call === 'tapLike').length, 1);
    assert.equal(store.observed[0]?.outcome, 'idle');
    assert.equal(store.observed[0]?.reason, '点赞状态读不到');
    assert.equal(store.counts.like, 0);
});

test('a like opens the post detail page when the feed exposes no like control', async () => {
    const driver = new FakeXDriver({
        readLikedReturnsNull: true,
        likedAfterDetail: false,
        currentPost: { text: 'A post whose action bar is collapsed in the feed', confidence: 0.9 },
    });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ likeUntil: 1 }), {
        like: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXLikeAction(actionRuntime({ driver, store, config }));

    assert.equal(result.outcome, 'sent');
    // One read on the feed (no control), one detail navigation, one read on
    // the detail page, one tap. The control is never guessed.
    assert.deepEqual(
        driver.calls.filter((call) => ['readLiked', 'openPostDetail', 'tapLike'].includes(call)),
        ['readLiked', 'openPostDetail', 'readLiked', 'tapLike'],
    );
    assert.equal(store.counts.like, 1);
});

test('a like is skipped when the post detail page cannot be proven', async () => {
    const driver = new FakeXDriver({
        readLikedReturnsNull: true,
        postDetailUnavailable: true,
        currentPost: { text: 'A post', confidence: 0.9 },
    });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ likeUntil: 1 }), {
        like: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXLikeAction(actionRuntime({ driver, store, config }));

    assert.equal(result.outcome, 'skipped');
    assert.equal(result.reason, '读不到点赞状态');
    assert.equal(store.reservations.length, 0);
    assert.equal(driver.calls.filter((call) => call === 'tapLike').length, 0);
});

test('a reply is skipped when the post detail page cannot be proven', async () => {
    const driver = new FakeXDriver({
        postDetailUnavailable: true,
        currentPost: { text: 'A target post with details', confidence: 0.9 },
    });
    const store = new FakeStore();
    const config = deviceConfig(baseStrategy({ replyUntil: 1 }), {
        composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        reply: { verifiedAt: '2026-11-04T00:00:00.000Z' },
    });

    const result = await runXReplyAction(actionRuntime({ driver, store, config }), { text: '同意' });

    assert.equal(result.outcome, 'skipped');
    assert.equal(result.reason, '无法打开并确认目标帖详情');
    assert.equal(driver.calls.filter((call) => call === 'openReply').length, 0);
    assert.equal(store.reservations.length, 0);
});
