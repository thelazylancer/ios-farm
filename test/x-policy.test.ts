import assert from 'node:assert/strict';
import test from 'node:test';

import { X_STRATEGY_PRESETS, defaultXStrategy } from '../src/x/config.js';
import {
    boutLength,
    decideXAction,
    dwellWaitMs,
    flickWaitMs,
    inXWindow,
    restWaitMs,
    sessionDurationMinutes,
} from '../src/x/policy.js';

const at = (iso: string) => new Date(iso);
const daytime = X_STRATEGY_PRESETS.daytime;

function counts(post = 0, comment = 0, like = 0) {
    return { post, comment, like };
}

test('the window is evaluated in Shanghai time', () => {
    assert.equal(inXWindow(at('2026-11-04T08:59:59+08:00'), daytime), false);
    assert.equal(inXWindow(at('2026-11-04T09:00:00+08:00'), daytime), true);
    assert.equal(inXWindow(at('2026-11-04T23:59:59+08:00'), daytime), true);
    assert.equal(inXWindow(at('2026-11-05T00:00:00+08:00'), daytime), false);
    assert.equal(inXWindow(at('2026-11-04T01:00:00Z'), daytime), true);
    assert.equal(inXWindow(at('2026-11-04T00:59:00Z'), daytime), false);
    assert.equal(inXWindow(at('2026-11-04T09:30:00+08:00'), X_STRATEGY_PRESETS.light), false);
    assert.equal(inXWindow(at('2026-11-04T10:30:00+08:00'), X_STRATEGY_PRESETS.light), true);
    assert.equal(inXWindow(at('2026-11-04T23:00:00+08:00'), X_STRATEGY_PRESETS.light), false);
});

test('a non-Shanghai strategy window follows its own zone', () => {
    const utc = defaultXStrategy();
    utc.window = { startHour: 9, endHour: 17, timezone: 'UTC' };
    assert.equal(inXWindow(at('2026-11-04T10:00:00Z'), utc), true);
    assert.equal(inXWindow(at('2026-11-04T18:00:00Z'), utc), false);
});

test('the decision walks post, reply, like, then browse', () => {
    const now = at('2026-11-04T14:00:00+08:00');
    const decide = (roll: number, dayCounts = counts()) =>
        decideXAction({ now, counts: dayCounts, strategy: daytime, roll });

    assert.equal(decide(0.1), 'post');
    assert.equal(decide(0.3), 'comment');
    assert.equal(decide(0.5), 'like');
    assert.equal(decide(0.9), 'browse');
    assert.equal(decide(1), 'browse');
    assert.equal(decide(Number.NaN), 'browse');
});

test('caps skip a module and let the roll fall through', () => {
    const now = at('2026-11-04T14:00:00+08:00');
    const decide = (roll: number, dayCounts: ReturnType<typeof counts>) =>
        decideXAction({ now, counts: dayCounts, strategy: daytime, roll });

    assert.equal(decide(0.1, counts(3, 0, 0)), 'comment');
    assert.equal(decide(0.3, counts(3, 10, 0)), 'like');
    assert.equal(decide(0.5, counts(3, 10, 25)), 'browse');
    assert.equal(decide(0.1, counts(0, 10, 25)), 'post');
    assert.equal(decide(0.1, counts(3, 10, 25)), 'browse');
});

test('outside the window the answer is always browse', () => {
    assert.equal(decideXAction({
        now: at('2026-11-04T03:00:00+08:00'),
        counts: counts(),
        strategy: daytime,
        roll: 0,
    }), 'browse');
});

test('waits and counts stay inside the configured range', () => {
    assert.equal(flickWaitMs(daytime, 0), daytime.browse.flickMinMs);
    assert.equal(flickWaitMs(daytime, 0.999_999), daytime.browse.flickMaxMs);
    assert.equal(restWaitMs(daytime, 0), daytime.browse.restMinMs);
    assert.equal(restWaitMs(daytime, 0.999_999), daytime.browse.restMaxMs);
    assert.equal(dwellWaitMs(daytime, 0), daytime.browse.dwellMinMs);
    assert.equal(dwellWaitMs(daytime, 0.999_999), daytime.browse.dwellMaxMs);
    assert.equal(boutLength(daytime, 0), daytime.browse.boutMin);
    assert.equal(boutLength(daytime, 0.999_999), daytime.browse.boutMax);
    assert.equal(sessionDurationMinutes(daytime, 0), 35);
    assert.equal(sessionDurationMinutes(daytime, 0.999_999), 55);

    for (const roll of [0, 0.1, 0.5, 0.9, 0.999_999]) {
        const flick = flickWaitMs(daytime, roll);
        assert.ok(flick >= daytime.browse.flickMinMs && flick <= daytime.browse.flickMaxMs);
        const session = sessionDurationMinutes(X_STRATEGY_PRESETS.dense, roll);
        assert.ok(session >= 45 && session <= 70);
    }
});
