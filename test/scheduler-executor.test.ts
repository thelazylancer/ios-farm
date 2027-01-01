import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { deviceWaitProblem } from '../src/scheduler/executor.js';

test('connected-only tasks ignore WDA and Appium but still require the registered device online', () => {
    const unavailable = { dependency: 'connected' as const, wdaReady: false, appiumReady: false, wdaPort: 8101, appiumPort: 4725 };
    assert.equal(deviceWaitProblem({ ...unavailable, deviceFound: false }), 'device is offline');
    assert.equal(deviceWaitProblem({ ...unavailable, deviceFound: true }), undefined);
});

test('executor reaches a connected-only task without probing services or creating a WDA client', () => {
    const source = `
        import assert from 'node:assert/strict';
        import { mock } from 'node:test';
        let secrets = 0;
        let wdaClients = 0;
        let probes = 0;
        let executions = 0;
        const device = { udid: 'test-device', name: 'Test device', pluginData: {}, wdaLocalPort: 8911 };
        mock.module(${JSON.stringify(new URL('../src/devices/discovery.ts', import.meta.url).href)}, { namedExports: {
            discoverConnectedDevices: async () => [device],
        } });
        mock.module(${JSON.stringify(new URL('../src/devices/registry.ts', import.meta.url).href)}, { namedExports: {
            loadRegisteredDevices: async () => [device],
        } });
        mock.module(${JSON.stringify(new URL('../src/devices/secrets.ts', import.meta.url).href)}, { namedExports: {
            passcodeForDevice: async () => { secrets++; return undefined; },
        } });
        mock.module(${JSON.stringify(new URL('../src/devices/wda-remote.ts', import.meta.url).href)}, { namedExports: {
            WdaRemoteControl: class { constructor() { wdaClients++; } },
        } });
        globalThis.fetch = async () => { probes++; return { ok: true }; };
        const { executeAutomation } = await import(${JSON.stringify(new URL('../src/scheduler/executor.ts', import.meta.url).href)});
        const repository = {
            appendLogs: async () => {}, executionAssets: async () => [], stopRequested: async () => false,
        };
        const execution = { id: 'task', deviceUdid: device.udid, deadlineAt: new Date(Date.now() + 60_000), payload: {} };
        const plugin = (deviceDependency) => ({ task: () => ({
            deviceDependency,
            async execute(context) {
                executions++;
                assert.equal(context.device.udid, device.udid);
                if (deviceDependency === 'connected') {
                    await assert.rejects(context.automation.tap(1, 1), /does not declare WDA/);
                }
                return { exitCode: 0, stopped: false };
            },
        }) });
        const signal = new AbortController().signal;
        assert.equal((await executeAutomation(repository, plugin('connected'), execution, 1, signal)).exitCode, 0);
        assert.deepEqual([secrets, wdaClients, probes, executions], [0, 0, 0, 1]);
        assert.equal((await executeAutomation(repository, plugin(undefined), execution, 1, signal)).exitCode, 0);
        assert.deepEqual([secrets, wdaClients, probes, executions], [1, 1, 2, 2]);
    `;
    const result = spawnSync(process.execPath, [
        '--experimental-test-module-mocks', '--import', 'tsx', '--input-type=module', '--eval', source,
    ], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', timeout: 30_000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr || result.stdout);
});

test('deviceWaitProblem names the first missing dependency', () => {
    assert.equal(deviceWaitProblem({
        deviceFound: false, wdaReady: false, appiumReady: false, wdaPort: 8101, appiumPort: 4725,
    }), 'device is offline');
    assert.equal(deviceWaitProblem({
        deviceFound: true, wdaReady: false, appiumReady: true, wdaPort: 8101, appiumPort: 4725,
    }), 'WDA is unavailable on port 8101');
    assert.equal(deviceWaitProblem({
        deviceFound: true, wdaReady: true, appiumReady: false, wdaPort: 8101, appiumPort: 4725,
    }), 'Appium is unavailable on port 4725');
    assert.equal(deviceWaitProblem({
        deviceFound: true, wdaReady: true, appiumReady: true, wdaPort: 8101, appiumPort: 4725,
    }), undefined);
});
