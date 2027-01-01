import assert from 'node:assert/strict';
import test from 'node:test';

import { builtinPlugins } from '../src/builtins.js';
import { PluginRegistry } from '../src/registry.js';
import type { JsonObject } from '../src/types.js';
import { createXPlugin } from '../src/x-plugin.js';

const once = { kind: 'once' as const, runAt: '2026-11-05T10:00:00+08:00' };
const deviceUdid = '00008000-0000000000000001';
const configRevision = 3;

function registry() {
    const plugin = createXPlugin();
    return { plugin, registry: new PluginRegistry([plugin]) };
}

test('X is a normal device plugin with the real-device tasks', () => {
    const { plugin } = registry();
    assert.equal(plugin.id, 'local.x');
    assert.deepEqual(plugin.tasks.map((task) => task.type), [
        'x-session', 'x-browse', 'x-post', 'x-queue-drain', 'x-reply', 'x-verify', 'x-page-action',
    ]);
    assert.equal(plugin.tasks.some((task) => task.type === 'operate'), false);
    assert.ok(plugin.devicePanels?.some((panel) => panel.id === 'x-controls'));
    assert.match(plugin.devicePanels?.[0]?.fragmentPath ?? '', /static\/x\/device-panel\.html$/);
    for (const task of plugin.tasks) {
        assert.equal(task.version, 1);
        assert.equal(task.retryPolicy({}).retryLimit, 0);
    }
});

test('session validation is strict about duration, revision, mode, and unknown keys', () => {
    const { plugin, registry: plugins } = registry();
    const valid = plugins.validate({
        deviceUdid,
        task: {
            pluginId: plugin.id, taskType: 'x-session', taskVersion: 1,
            payload: { configRevision, durationMinutes: 35, mode: 'auto' },
        },
        timing: once,
    });
    assert.deepEqual(valid.task.payload, { configRevision, durationMinutes: 35, mode: 'auto' });

    const bad: JsonObject[] = [
        { configRevision, durationMinutes: 5, mode: 'auto' },
        { configRevision, durationMinutes: 95, mode: 'auto' },
        { configRevision: 0, durationMinutes: 35, mode: 'auto' },
        { configRevision, durationMinutes: 35, mode: 'manual' },
        { configRevision, durationMinutes: 35, mode: 'auto', extra: true },
        { durationMinutes: 35, mode: 'auto' },
    ];
    for (const payload of bad) {
        assert.throws(() => plugins.validate({
            deviceUdid,
            task: { pluginId: plugin.id, taskType: 'x-session', taskVersion: 1, payload },
            timing: once,
        }));
    }
});

test('browse, post, reply, and verify payloads are device tasks', () => {
    const { plugin, registry: plugins } = registry();
    const cases: Array<[string, JsonObject, JsonObject]> = [
        ['x-browse', { durationMinutes: 10 }, { durationMinutes: 10 }],
        ['x-post', { configRevision }, { configRevision }],
        ['x-post', { configRevision, text: '一句' }, { configRevision, text: '一句' }],
        ['x-queue-drain', { configRevision }, { configRevision }],
        ['x-reply', { configRevision }, { configRevision }],
        ['x-reply', { configRevision, targetText: '原帖', text: '回复' }, { configRevision, targetText: '原帖', text: '回复' }],
        ['x-verify', {}, {}],
    ];
    for (const [taskType, payload, expected] of cases) {
        const value = plugins.validate({
            deviceUdid,
            task: { pluginId: plugin.id, taskType, taskVersion: 1, payload },
            timing: once,
        });
        assert.deepEqual(value.task.payload, expected);
    }
    assert.throws(() => plugins.validate({
        deviceUdid,
        task: { pluginId: plugin.id, taskType: 'x-browse', taskVersion: 1, payload: { durationMinutes: 0 } },
        timing: once,
    }));
    assert.throws(() => plugins.validate({
        deviceUdid,
        task: { pluginId: plugin.id, taskType: 'x-post', taskVersion: 1, payload: { configRevision, extra: 1 } },
        timing: once,
    }));
});

test('social plugins stay unloaded unless requested', async () => {
    const previousSocial = process.env.PHONE_FARM_SOCIAL;
    const previousExtra = process.env.PHONE_FARM_PLUGINS;
    delete process.env.PHONE_FARM_SOCIAL;
    delete process.env.PHONE_FARM_PLUGINS;
    try {
        const plugins = await builtinPlugins();
        assert.deepEqual(plugins.map((plugin) => plugin.id), ['local.x']);
    } finally {
        if (previousSocial === undefined) delete process.env.PHONE_FARM_SOCIAL;
        else process.env.PHONE_FARM_SOCIAL = previousSocial;
        if (previousExtra === undefined) delete process.env.PHONE_FARM_PLUGINS;
        else process.env.PHONE_FARM_PLUGINS = previousExtra;
    }
});
