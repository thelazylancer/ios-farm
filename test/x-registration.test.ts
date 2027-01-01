import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { DeviceRegistrationService, type RegistrationSnapshot } from '../src/devices/registration.js';

test('physical registration rejects a fake UDID before discovery or network access', async (context) => {
    const discovery = context.mock.fn(async () => { throw new Error('Discovery must not run'); });
    const hardwareFetch = context.mock.fn(async () => { throw new Error('WDA must not be contacted'); });
    const service = new DeviceRegistrationService({ discoverDevices: discovery, fetchImpl: hardwareFetch });
    await assert.rejects(service.createPhysical(`fake:test-${randomUUID()}`), /假机不能进行真机注册/);
    await assert.rejects(service.create(`fake:test-${randomUUID()}`), /假机不能进行真机注册/);
    assert.equal(discovery.mock.callCount(), 0);
    assert.equal(hardwareFetch.mock.callCount(), 0);
});

test('disabled platforms stay skipped and do not block a ready physical draft', async () => {
    const stateDirectory = await mkdtemp(path.join(os.tmpdir(), 'x-registration-disabled-'));
    const udid = `test-physical-${randomUUID()}`;
    const passed = { state: 'passed' as const, message: 'Ready', updatedAt: new Date(0).toISOString() };
    const blocked = { ...passed, state: 'blocked' as const, message: 'Not installed' };
    const draft: RegistrationSnapshot = {
        id: udid, device: { udid, name: 'Physical fixture', osVersion: '16.7' }, name: 'Physical fixture',
        availableProfiles: [], coordinateProfile: 'iphone8', wdaLocalPort: 8199, mjpegLocalPort: 9199,
        tiktokAccounts: ['@unused'], instagramAccounts: ['@unused'], hasPasscode: false, busy: false,
        checks: {
            host: passed, connection: passed, signing: passed, developer: passed, wda: passed,
            appium: passed, video: passed, touch: blocked, accounts: blocked, tiktok: blocked, instagram: blocked,
        },
        logs: [], canFinalize: false, finalized: false,
    };
    await writeFile(path.join(stateDirectory, `${udid}.json`), JSON.stringify(draft));
    const service = new DeviceRegistrationService({ stateDirectory, enabledPluginIds: [] });
    try {
        await service.start();
        const hooks = service as unknown as {
            inspectTikTok(session: RegistrationSnapshot): Promise<void>;
            inspectInstagram(session: RegistrationSnapshot): Promise<void>;
        };
        await hooks.inspectTikTok(draft);
        await hooks.inspectInstagram(draft);
        assert.equal(draft.checks.tiktok.state, 'skipped');
        assert.equal(draft.checks.instagram.state, 'skipped');
        const updated = await service.update(udid, { name: 'Still ready' });
        assert.equal(updated.canFinalize, true);
        for (const name of ['tiktok', 'instagram', 'touch', 'accounts'] as const) {
            assert.equal(updated.checks[name].state, 'skipped');
        }
        assert.equal(updated.checks.wda.state, 'passed');
    } finally {
        await service.close();
        await rm(stateDirectory, { recursive: true, force: true });
    }
});

test('fake-account drafts are not restored as devices', async () => {
    const stateDirectory = await mkdtemp(path.join(os.tmpdir(), 'x-registration-fake-'));
    const udid = `fake:test-${randomUUID()}`;
    const draft = {
        id: udid, device: { udid, name: '假机账号', osVersion: 'fake' }, name: '假机账号',
        availableProfiles: [], wdaLocalPort: 0, mjpegLocalPort: 0,
        tiktokAccounts: [], instagramAccounts: [], hasPasscode: false, busy: false,
        checks: {}, logs: [], canFinalize: false, finalized: false,
    };
    await writeFile(path.join(stateDirectory, `${udid.replace(/[^a-zA-Z0-9_-]/g, '_')}.json`), JSON.stringify(draft));
    const service = new DeviceRegistrationService({ stateDirectory, enabledPluginIds: [] });
    try {
        await service.start();
        assert.equal(await service.get(udid), undefined);
    } finally {
        await service.close();
        await rm(stateDirectory, { recursive: true, force: true });
    }
});
