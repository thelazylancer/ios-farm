import assert from 'node:assert/strict';
import test from 'node:test';

import {
    hourInTimeZone,
    isValidTimeZone,
    shanghaiClock,
    shanghaiDay,
    shanghaiHour,
} from '../src/x/time.js';

test('quota days roll over at Shanghai midnight, not at UTC midnight', () => {
    // 23:59:59 in Shanghai is still the same quota day.
    assert.equal(shanghaiDay(new Date('2026-11-05T15:59:59.000Z')), '2026-11-05');
    // 00:00 Shanghai is the next quota day even though UTC is still 11-05.
    assert.equal(shanghaiDay(new Date('2026-11-05T16:00:00.000Z')), '2026-11-06');
    // Year boundary follows the same rule.
    assert.equal(shanghaiDay(new Date('2025-12-31T15:59:59.000Z')), '2025-12-31');
    assert.equal(shanghaiDay(new Date('2025-12-31T16:00:00.000Z')), '2026-01-01');
});

test('Shanghai clock and hour report midnight as 00, never 24', () => {
    assert.equal(shanghaiClock(new Date('2026-11-05T16:00:00.000Z')), '00:00:00');
    assert.equal(shanghaiClock(new Date('2026-11-05T15:59:59.000Z')), '23:59:59');
    assert.equal(shanghaiHour(new Date('2026-11-05T16:00:00.000Z')), 0);
    assert.equal(shanghaiHour(new Date('2026-11-05T15:00:00.000Z')), 23);
});

test('strategy windows use the named zone and fall back to Shanghai', () => {
    // 05:00Z is 00:00 in New York (EST) during January.
    assert.equal(hourInTimeZone(new Date('2026-01-15T05:00:00.000Z'), 'America/New_York'), 0);
    assert.equal(hourInTimeZone(new Date('2026-01-15T05:00:00.000Z'), undefined), 13);
    assert.equal(hourInTimeZone(new Date('2026-01-15T05:00:00.000Z'), 'Not/AZone'), 13);
    assert.equal(isValidTimeZone('Asia/Shanghai'), true);
    assert.equal(isValidTimeZone('Not/AZone'), false);
});
