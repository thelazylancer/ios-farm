import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, readFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import { scheduleConflictApplies, scheduleTransitionAllowed } from '../src/scheduler/repository.js';
import { mutateRegisteredDevices } from '../src/devices/registry.js';

test('scheduleTransitionAllowed blocks resuming a finished schedule', () => {
    assert.equal(scheduleTransitionAllowed('active', 'paused'), true);
    assert.equal(scheduleTransitionAllowed('paused', 'active'), true);
    assert.equal(scheduleTransitionAllowed('active', 'cancelled'), true);
    assert.equal(scheduleTransitionAllowed('completed', 'cancelled'), true);
    assert.equal(scheduleTransitionAllowed('completed', 'active'), false);
    assert.equal(scheduleTransitionAllowed('cancelled', 'active'), false);
    assert.equal(scheduleTransitionAllowed('cancelled', 'paused'), false);
});

test('manual now tasks are exempt from schedule gap checks', () => {
    const daily = { kind: 'daily', localTime: '16:30', timezone: 'Asia/Shanghai' };
    const now = { kind: 'now' };
    // A manual reply pressed 10 minutes before a daily session must still run;
    // the per-device queue serializes it after/before the session.
    assert.equal(scheduleConflictApplies(now, daily), false);
    assert.equal(scheduleConflictApplies(daily, now), false);
    // Two manual actions may coexist; the queue runs them in order.
    assert.equal(scheduleConflictApplies(now, now), false);
    // Scheduled tasks still protect the gap between each other.
    assert.equal(scheduleConflictApplies(daily, daily), true);
    assert.equal(scheduleConflictApplies(daily, undefined), true);
});

test('mutateRegisteredDevices serializes overlapping writes', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'pf-registry-lock-'));
    const configPath = path.join(dir, 'devices.json');

    // fire 20 concurrent independent mutations; each appends one entry
    await Promise.all(
        Array.from({ length: 20 }, (_, i) => mutateRegisteredDevices(
            (devices) => { devices.push({ name: `d${i}`, udid: `udid-${i}`, pluginData: {} }); },
            configPath,
        )),
    );

    const saved = JSON.parse(await readFile(configPath, 'utf8')) as Array<{ udid: string }>;
    assert.equal(saved.length, 20, 'no write was lost to a race');
    assert.equal(new Set(saved.map((d) => d.udid)).size, 20);
});
