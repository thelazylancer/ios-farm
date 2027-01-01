import assert from 'node:assert/strict';
import test from 'node:test';

import {
    XDeviceConfigError,
    X_STRATEGY_PRESETS,
    defaultXStrategy,
    normalizeXHandle,
    parseXDeviceConfig,
    readXStrategyForm,
    resolveXStrategy,
    xStrategySummary,
} from '../src/x/config.js';

test('the three presets match the design table', () => {
    assert.deepEqual(X_STRATEGY_PRESETS.daytime.window, { startHour: 9, endHour: 24, timezone: 'Asia/Shanghai' });
    assert.deepEqual(X_STRATEGY_PRESETS.daytime.session, { perDay: 2, durationMin: 35, durationMax: 55 });
    assert.equal(X_STRATEGY_PRESETS.daytime.post.cap, 3);
    assert.equal(X_STRATEGY_PRESETS.daytime.reply.cap, 10);
    assert.equal(X_STRATEGY_PRESETS.daytime.like.cap, 25);

    assert.deepEqual(X_STRATEGY_PRESETS.light.window, { startHour: 10, endHour: 23, timezone: 'Asia/Shanghai' });
    assert.deepEqual(X_STRATEGY_PRESETS.light.session, { perDay: 1, durationMin: 20, durationMax: 35 });
    assert.equal(X_STRATEGY_PRESETS.light.post.cap, 1);
    assert.equal(X_STRATEGY_PRESETS.light.reply.cap, 4);
    assert.equal(X_STRATEGY_PRESETS.light.like.cap, 10);

    assert.deepEqual(X_STRATEGY_PRESETS.dense.window, { startHour: 8, endHour: 24, timezone: 'Asia/Shanghai' });
    assert.deepEqual(X_STRATEGY_PRESETS.dense.session, { perDay: 3, durationMin: 45, durationMax: 70 });
    assert.equal(X_STRATEGY_PRESETS.dense.post.cap, 6);
    assert.equal(X_STRATEGY_PRESETS.dense.reply.cap, 20);
    assert.equal(X_STRATEGY_PRESETS.dense.like.cap, 40);

    assert.deepEqual(defaultXStrategy(), X_STRATEGY_PRESETS.daytime);
    assert.deepEqual(defaultXStrategy('dense'), X_STRATEGY_PRESETS.dense);
    assert.deepEqual(defaultXStrategy('unknown'), X_STRATEGY_PRESETS.daytime);

    const copy = defaultXStrategy('light');
    copy.post.cap = 9;
    assert.equal(X_STRATEGY_PRESETS.light.post.cap, 1);
});

test('resolve accepts presets, grouped overrides, and the legacy flat shape', () => {
    assert.deepEqual(resolveXStrategy('light'), X_STRATEGY_PRESETS.light);
    assert.deepEqual(resolveXStrategy(null), X_STRATEGY_PRESETS.daytime);

    const grouped = resolveXStrategy({
        preset: 'light',
        window: { startHour: 7, endHour: 22, timezone: 'Asia/Shanghai' },
        session: { perDay: 2, durationMin: 15, durationMax: 30 },
        browse: { flickMinMs: 1_000, flickMaxMs: 2_000, boutMin: 4, boutMax: 9, restMinMs: 5_000, restMaxMs: 9_000, dwellMinMs: 1_000, dwellMaxMs: 3_000 },
        post: { cap: 2, probability: 0.1, maxChars: 300 },
        reply: { cap: 5, until: 0.2, maxChars: 320, minTargetConfidence: 0.8 },
        like: { cap: 12, until: 0.5 },
    });
    assert.equal(grouped.window.startHour, 7);
    assert.equal(grouped.window.endHour, 22);
    assert.equal(grouped.session.perDay, 2);
    assert.equal(grouped.post.cap, 2);
    assert.equal(grouped.post.maxChars, 300);
    assert.equal(grouped.reply.cap, 5);
    assert.equal(grouped.reply.minTargetConfidence, 0.8);
    assert.equal(grouped.like.cap, 12);

    const legacy = resolveXStrategy({
        postProbability: 0.5,
        commentUntil: 0.3,
        likeUntil: 0.6,
        caps: { post: 4, comment: 9, like: 12 },
        browse: {
            startHour: 7, endHour: 20,
            flickMinMs: 1_000, flickMaxMs: 2_000,
            boutMin: 3, boutMax: 6,
            restMinMs: 60_000, restMaxMs: 120_000,
        },
    });
    assert.equal(legacy.post.probability, 0.5);
    assert.equal(legacy.reply.until, 0.3);
    assert.equal(legacy.like.until, 0.6);
    assert.equal(legacy.post.cap, 4);
    assert.equal(legacy.reply.cap, 9);
    assert.equal(legacy.like.cap, 12);
    assert.equal(legacy.window.startHour, 7);
    assert.equal(legacy.browse.restMaxMs, 120_000);
    assert.equal(legacy.browse.dwellMaxMs, X_STRATEGY_PRESETS.daytime.browse.dwellMaxMs);
});

test('one invalid field or range returns the whole preset', () => {
    assert.deepEqual(resolveXStrategy({ preset: 'light', post: { cap: 11 } }), X_STRATEGY_PRESETS.light);
    assert.deepEqual(
        resolveXStrategy({ preset: 'light', browse: { flickMinMs: 5_000, flickMaxMs: 1_000 } }),
        X_STRATEGY_PRESETS.light,
    );
    assert.deepEqual(
        resolveXStrategy({ preset: 'light', window: { startHour: 18, endHour: 6 } }),
        X_STRATEGY_PRESETS.light,
    );
    assert.deepEqual(
        resolveXStrategy({ preset: 'light', session: { durationMin: 60, durationMax: 30 } }),
        X_STRATEGY_PRESETS.light,
    );
    assert.deepEqual(
        resolveXStrategy({ preset: 'light', window: { timezone: 'Not/AZone' } }),
        X_STRATEGY_PRESETS.light,
    );
    assert.deepEqual(
        resolveXStrategy({ preset: 'nope', post: { cap: 1 } }),
        X_STRATEGY_PRESETS.daytime,
    );
    assert.deepEqual(
        resolveXStrategy({ preset: 'daytime', like: { until: 1.5 } }),
        X_STRATEGY_PRESETS.daytime,
    );
});

test('device config requires handle and strategy but does not invent a persona', () => {
    assert.throws(() => parseXDeviceConfig(undefined), (error: unknown) =>
        error instanceof XDeviceConfigError && /缺少 X 设备配置/.test(error.message));
    assert.throws(
        () => parseXDeviceConfig({ personaText: '人设', strategy: 'daytime' }),
        (error: unknown) => error instanceof XDeviceConfigError && /handle/.test(error.message),
    );
    assert.equal(parseXDeviceConfig({ expectedHandle: '@someone', strategy: 'daytime' }).personaText, '');
    assert.throws(
        () => parseXDeviceConfig({ expectedHandle: '@someone', personaText: '人设' }),
        (error: unknown) => error instanceof XDeviceConfigError && /策略/.test(error.message),
    );
    assert.throws(
        () => parseXDeviceConfig({ expectedHandle: '@someone', personaText: '人设', strategy: 42 }),
        (error: unknown) => error instanceof XDeviceConfigError && /策略/.test(error.message),
    );
});

test('device config defaults the provider and normalizes the handle', () => {
    const config = parseXDeviceConfig({
        expectedHandle: '  @Example_User ',
        personaText: ' 一个人设 ',
        strategy: 'light',
    });
    assert.equal(config.expectedHandle, 'Example_User');
    assert.equal(config.provider, 'magpie');
    assert.equal(config.personaText, ' 一个人设 ');
    assert.equal(config.postPromptText, '');
    assert.equal(config.commentPromptText, '');
    assert.deepEqual(config.strategy, X_STRATEGY_PRESETS.light);
    assert.equal(normalizeXHandle('@@name '), 'name');
});

test('device config keeps valid evidence and drops dirty optional values', () => {
    const config = parseXDeviceConfig({
        expectedHandle: '@someone',
        personaText: '人设',
        provider: ' opencode-go ',
        strategy: { preset: 'dense' },
        autopilot: { scheduleIds: ['a', '', 7, 'b'], lastSessionAt: '2026-11-05T01:00:00.000Z' },
        verification: {
            appVersion: ' 11.2 ',
            handle: { verifiedAt: '2026-11-05T01:00:00.000Z' },
            composer: { verifiedAt: 'not-a-date' },
            like: { verifiedAt: null },
        },
        coordinates: {
            home: { x: 10, y: 20 },
            send: { x: '10', y: 20 },
            like: { x: 1, y: 2 },
        },
    });
    assert.equal(config.provider, 'opencode-go');
    assert.deepEqual(config.autopilot, {
        scheduleIds: ['a', 'b'],
        lastSessionAt: '2026-11-05T01:00:00.000Z',
    });
    assert.deepEqual(config.verification, {
        appVersion: '11.2',
        handle: { verifiedAt: '2026-11-05T01:00:00.000Z' },
    });
    assert.deepEqual(config.coordinates, { home: { x: 10, y: 20 }, like: { x: 1, y: 2 } });
});

test('the strategy form converts seconds and minutes and rejects bad ranges', () => {
    const fields: Record<string, string> = {
        preset: 'light',
        windowStart: '10', windowEnd: '22',
        perDay: '2', durationMin: '20', durationMax: '40',
        flickMin: '2.5', flickMax: '6',
        boutMin: '5', boutMax: '9',
        restMin: '3', restMax: '12',
        dwellMin: '1.5', dwellMax: '5',
        postCap: '2', postProbability: '0.2', postMaxChars: '300',
        replyCap: '6', replyUntil: '0.4', replyMaxChars: '320', replyMinConfidence: '0.8',
        likeCap: '12', likeUntil: '0.6',
    };
    const { strategy, error } = readXStrategyForm((key) => fields[key] ?? '');
    assert.equal(error, undefined);
    assert.equal(strategy.preset, 'light');
    assert.equal(strategy.window.startHour, 10);
    assert.equal(strategy.session.perDay, 2);
    assert.equal(strategy.browse.flickMinMs, 2_500);
    assert.equal(strategy.browse.flickMaxMs, 6_000);
    assert.equal(strategy.browse.restMinMs, 3_000);
    assert.equal(strategy.browse.restMaxMs, 12_000);
    assert.equal(strategy.browse.dwellMinMs, 1_500);
    assert.equal(strategy.post.maxChars, 300);
    assert.equal(strategy.reply.minTargetConfidence, 0.8);

    const empty = readXStrategyForm(() => '');
    assert.equal(empty.error, undefined);
    assert.deepEqual(empty.strategy, X_STRATEGY_PRESETS.daytime);

    const badNumber = readXStrategyForm((key) => (key === 'likeCap' ? '很多' : ''));
    assert.match(badNumber.error ?? '', /点赞上限/);
    assert.deepEqual(badNumber.strategy, X_STRATEGY_PRESETS.daytime);

    const badRange = readXStrategyForm((key) => (key === 'windowEnd' ? '8' : ''));
    assert.match(badRange.error ?? '', /结束时间/);
    assert.deepEqual(badRange.strategy, X_STRATEGY_PRESETS.daytime);

    const unknownPreset = readXStrategyForm((key) => (key === 'preset' ? 'turbo' : ''));
    assert.match(unknownPreset.error ?? '', /预设/);
});

test('the strategy summary names the preset, sessions, and window', () => {
    assert.equal(xStrategySummary(X_STRATEGY_PRESETS.daytime), '日间 · 2场 · 09:00–24:00');
    assert.equal(xStrategySummary(X_STRATEGY_PRESETS.light), '轻量 · 1场 · 10:00–23:00');
    assert.equal(xStrategySummary(X_STRATEGY_PRESETS.dense), '密集 · 3场 · 08:00–24:00');
});
