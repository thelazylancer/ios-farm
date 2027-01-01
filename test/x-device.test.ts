import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { XDriverError, XUnverifiedError, type XVerificationState } from '../src/x/contracts.js';
import { assertXWriteAllowed, coordinateAllowed } from '../src/x/device/appium-driver.js';
import {
    resolveXCoordinates,
    validateXCoordinateOverrides,
    xCoordinatesForProfile,
} from '../src/x/device/coordinates.js';
import { X_TREE_MARKS, likeStateFromLabel, pageSourceHasAny, pageSourceHasVisibleAny, pageSourceHasVisibleExactText, pageSourceHasVisibleText, pageSourceHasVisibleTextOutside, pageSourceMayShowAny, pageSourceMatches, xLocators } from '../src/x/device/locators.js';
import { verifyXDevice } from '../src/x/device/verify.js';
import { createXTasks, xWorkerStatusError } from '../src/x/tasks.js';
import { FakeXDriver, fakeXPageSource } from './support/fake-x-driver.js';

function runIsolatedDeviceTest(source: string): void {
    const result = spawnSync(process.execPath, [
        '--experimental-test-module-mocks', '--import', 'tsx', '--input-type=module', '--eval', source,
    ], { cwd: fileURLToPath(new URL('..', import.meta.url)), encoding: 'utf8', timeout: 30_000 });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 0, result.stderr || result.stdout);
}

const checkedAt = '2026-11-04T00:00:00.000Z';

function fullVerification(): XVerificationState {
    return {
        appVersion: '11.0',
        handle: { verifiedAt: checkedAt },
        composer: { verifiedAt: checkedAt },
        like: { verifiedAt: checkedAt },
        reply: { verifiedAt: checkedAt },
    };
}

test('writes are refused without the app version and the matching verification', () => {
    assert.doesNotThrow(() => assertXWriteAllowed('send', {
        appVersionVerified: true,
        verification: fullVerification(),
    }));

    assert.throws(
        () => assertXWriteAllowed('send', { appVersionVerified: false, verification: fullVerification() }),
        (error: unknown) => error instanceof XDriverError && error.code === 'unverified',
    );
    assert.throws(
        () => assertXWriteAllowed('send', { appVersionVerified: true, verification: { appVersion: '11.0' } }),
        (error: unknown) => error instanceof XUnverifiedError,
    );
    assert.throws(
        () => assertXWriteAllowed('like', { appVersionVerified: true, verification: { appVersion: '11.0' } }),
        (error: unknown) => error instanceof XUnverifiedError,
    );
    assert.throws(
        () => assertXWriteAllowed('reply', { appVersionVerified: true, verification: { appVersion: '11.0' } }),
        (error: unknown) => error instanceof XUnverifiedError,
    );

    assert.doesNotThrow(() => assertXWriteAllowed('like', {
        appVersionVerified: true,
        verification: { appVersion: '11.0', like: { verifiedAt: checkedAt } },
    }));
    assert.doesNotThrow(() => assertXWriteAllowed('reply', {
        appVersionVerified: true,
        verification: { appVersion: '11.0', reply: { verifiedAt: checkedAt } },
    }));
});

test('verify mode permits only compose entry/input coordinate fallbacks without verification', () => {
    const input = { mode: 'verify' as const, appVersionVerified: false, verification: {} };
    assert.equal(coordinateAllowed('composeButton', input), true);
    assert.equal(coordinateAllowed('composer', input), true);
    for (const group of ['send', 'like', 'reply', 'profile', 'back'] as const) {
        assert.equal(coordinateAllowed(group, input), false, group);
    }
    assert.equal(coordinateAllowed('composeButton', { ...input, mode: 'operate' }), false);
});

test('verify mode retains the sendComposer unverified gate', () => {
    const input = { mode: 'verify' as const, appVersionVerified: true, verification: { appVersion: '11.0' } };
    assert.throws(() => assertXWriteAllowed('send', input), XUnverifiedError);
    assert.throws(() => assertXWriteAllowed('like', input), XUnverifiedError);
    assert.throws(() => assertXWriteAllowed('reply', input), XUnverifiedError);
    assert.throws(
        () => assertXWriteAllowed('send', { ...input, appVersionVerified: false }),
        (error: unknown) => error instanceof XDriverError && error.code === 'unverified',
    );

    // Isolate native ESM module mocks without changing the normal test command.
    runIsolatedDeviceTest(`
        import assert from 'node:assert/strict';
        import { createRequire } from 'node:module';
        import { mock } from 'node:test';
        let taps = 0;
        let closed = 0;
        mock.module('webdriverio', { namedExports: { remote: async () => ({
            setTimeout: async () => {}, updateSettings: async () => {},
            $: async () => ({ isExisting: async () => false }),
            performActions: async () => { taps += 1; }, releaseActions: async () => {},
            pause: async () => {}, execute: async () => {}, deleteSession: async () => { closed += 1; },
        }) } });
        const { createAppiumXDriver } = await import(${JSON.stringify(new URL('../src/x/device/appium-driver.ts', import.meta.url).href)});
        const { xLocators } = await import(${JSON.stringify(new URL('../src/x/device/locators.ts', import.meta.url).href)});
        const driver = await createAppiumXDriver({
            udid: 'x-unit-test', mode: 'verify', appVersionVerified: true,
            verification: { appVersion: '11.0' }, locators: xLocators({ postButton: { x: 10, y: 20 } }),
        });
        try {
            await driver.openComposer();
            assert.equal(taps, 1);
            await assert.rejects(() => driver.sendComposer(), { code: 'unverified' });
            await assert.rejects(() => driver.tapLike(), { code: 'unverified' });
            await assert.rejects(() => driver.openReply(), { code: 'unverified' });
            assert.equal(taps, 1);
        } finally {
            await driver.close();
            await driver.close();
        }
        assert.equal(closed, 1);

        const { services } = createRequire(import.meta.url)('appium-ios-device');
        mock.method(services, 'startInstallationProxyService', async () => { throw new Error('版本读取不可用'); });
        const unreadableVersion = await createAppiumXDriver({
            udid: 'x-unit-test', mode: 'verify', appVersionVerified: true,
            verification: { appVersion: '11.0', composer: { verifiedAt: '2026-11-04T00:00:00.000Z' } },
        });
        try {
            await unreadableVersion.launch();
            assert.equal(unreadableVersion.writesAllowed(), false);
            await assert.rejects(() => unreadableVersion.sendComposer(), { code: 'unverified' });
            assert.equal(taps, 1);
        } finally {
            await unreadableVersion.close();
        }
        assert.equal(closed, 2);
    `);
});

test('xWorkerStatusError gates legacy writes but permits a paused one-shot page task', () => {
    assert.equal(xWorkerStatusError('enabled', true), undefined);
    assert.equal(xWorkerStatusError('paused', true), 'X 运营已暂停，请在设备页重新启用');
    assert.equal(xWorkerStatusError('halted', true), 'X 运营已停止，请在设备页重新启用');
    assert.equal(xWorkerStatusError(undefined, true), 'X 运营已停止，请在设备页重新启用');
    assert.equal(xWorkerStatusError('ambiguous', true), 'X 运营已停止，请在设备页重新启用');
    assert.equal(xWorkerStatusError('enabled', 'manual'), undefined);
    assert.equal(xWorkerStatusError('paused', 'manual'), undefined);
    assert.equal(xWorkerStatusError('halted', 'manual'), 'X 运营已停止，请在设备页重新启用');
    assert.equal(xWorkerStatusError(undefined, 'manual'), 'X 运营已停止，请在设备页重新启用');
    for (const status of ['enabled', 'paused', 'halted', undefined]) {
        assert.equal(xWorkerStatusError(status, false), undefined);
    }
});

test('halted workers reject page commands and writes; paused page tasks run while legacy writes remain blocked', () => {
    runIsolatedDeviceTest(`
        import assert from 'node:assert/strict';
        import { mock } from 'node:test';
        const { defaultXStrategy } = await import(${JSON.stringify(new URL('../src/x/config.ts', import.meta.url).href)});
        let status = 'halted';
        let driverCreates = 0;
        let versionReads = 0;
        let openAction = false;
        let opened = 0;
        let closed = 0;
        let currentReads = 0;
        let missingRevision = false;
        const driverOptions = [];
        const account = { accountId: 'account-1', expectedHandle: 'example', configRevision: 1, config: {
            expectedHandle: 'example', personaText: '数据库人设', provider: 'magpie',
            postPromptText: '', commentPromptText: '', strategy: defaultXStrategy(),
        } };
        mock.module(${JSON.stringify(new URL('../src/database/client.ts', import.meta.url).href)}, { namedExports: {
            createDatabaseConnection: () => {
                opened += 1;
                return { db: { select: () => ({ from: () => ({ where: () => ({
                    limit: async () => [{ status, configRevision: 1 }],
                }) }) }) }, close: async () => { closed += 1; } };
            },
        } });
        mock.module(${JSON.stringify(new URL('../src/x/store.ts', import.meta.url).href)}, { namedExports: {
            createDatabaseXSessionStore: () => ({}),
            loadDeviceAccount: async () => { currentReads += 1; return account; },
            loadDeviceConfigVersion: async () => missingRevision ? null : account,
            setOperatorStatus: async () => {},
            claimNextXQueueItem: async () => null,
            completeXQueueItem: async () => {},
            failXQueueItem: async () => {},
            hasOpenXAction: async () => openAction,
            releaseXQueueItem: async () => {},
        } });
        mock.module(${JSON.stringify(new URL('../src/x/device/appium-driver.ts', import.meta.url).href)}, { namedExports: {
            createAppiumXDriver: async (options) => {
                driverCreates += 1;
                driverOptions.push(options);
                throw new Error('测试驱动边界');
            },
            installedXAppVersion: async () => { versionReads += 1; return '11.0'; },
            pageSourceAvailability: async () => ({ like: false, reply: false }),
        } });
        mock.module(${JSON.stringify(new URL('../src/x/device/iph-dispatch.ts', import.meta.url).href)}, { namedExports: {
            runPageCommand: async (_udid, command) => ({ step: command.action, ok: true, reason: '', outcome: 'verified', data: {} }),
        } });
        const { createXTasks } = await import(${JSON.stringify(new URL('../src/x/tasks.ts', import.meta.url).href)});
        const tasks = createXTasks();
        assert.equal(opened, 0);
        const task = (type) => tasks.find((entry) => entry.type === type);
        const context = {
            device: { udid: 'x-unit-test' }, signal: new AbortController().signal,
            devicePluginData: { verification: { appVersion: '11.0' } }, log: async () => {},
        };
        const pageCommands = [
            { action: 'like', source: 'home', postId: '100', handle: 'other', configRevision: 1 },
            { action: 'dump', source: 'home', configRevision: 1 },
            { action: 'preview', source: 'detail', postId: '100', handle: 'other', configRevision: 1 },
        ];
        for (status of ['halted', 'paused']) {
            for (const [type, payload] of [
                ['x-session', { configRevision: 1, durationMinutes: 10, mode: 'auto' }],
                ['x-session', { configRevision: 1, durationMinutes: 10, mode: 'auto', manual: true }],
                ['x-post', { configRevision: 1 }], ['x-reply', { configRevision: 1 }],
                ...(status === 'halted' ? pageCommands.map((command) => ['x-page-action', command]) : []),
            ]) {
                const result = await task(type).execute(context, payload);
                assert.equal(result.exitCode, 1);
                assert.match(result.error, /请在设备页重新启用/);
                assert.equal(driverCreates, 0);
            }
        }
        status = 'enabled';
        openAction = true;
        for (const command of pageCommands) {
            const result = await task('x-page-action').execute(context, command);
            assert.equal(result.exitCode, 1);
            assert.match(result.error, /有未决 X 写入/);
        }
        assert.equal(versionReads, 0);
        assert.equal(driverCreates, 0);
        status = 'paused';
        openAction = false;
        const pausedDump = await task('x-page-action').execute(context, { action: 'dump', source: 'home', configRevision: 1 });
        assert.equal(pausedDump.exitCode, 0, pausedDump.error);
        assert.equal(driverCreates, 0);
        for (const [type, payload] of [
            ['x-session', { configRevision: 1, durationMinutes: 10, mode: 'browse' }],
            ['x-browse', { durationMinutes: 10 }], ['x-verify', {}],
        ]) {
            const result = await task(type).execute(context, payload);
            assert.equal(result.error, '测试驱动边界');
        }
        assert.equal(driverCreates, 3);
        assert.equal(driverOptions.at(-1).mode, 'verify');
        assert.equal(driverOptions.at(-1).appVersionVerified, true);
        const previousCurrentReads = currentReads;
        missingRevision = true;
        const missing = await task('x-post').execute(context, { configRevision: 99 });
        assert.equal(missing.error, '配置版本不存在，任务作废');
        assert.equal(currentReads, previousCurrentReads);
        assert.equal(driverCreates, 3);

        account.config.verification = {
            appVersion: '11.0', composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
        };
        for (const devicePluginData of [
            undefined, null, 42, 'garbage', [], {},
            { verification: false, coordinates: 'garbage', autopilot: [] },
            { expectedHandle: [], personaText: null, strategy: false,
              verification: { appVersion: [], composer: { verifiedAt: 'garbage' } },
              coordinates: { send: { x: 'invalid', y: null } }, autopilot: 'garbage' },
        ]) {
            const result = await task('x-verify').execute({ ...context, devicePluginData }, {});
            assert.equal(result.error, '测试驱动边界');
            assert.deepEqual(driverOptions.at(-1).verification, {});
            assert.equal(driverOptions.at(-1).appVersionVerified, false);
        }
        assert.equal(closed, opened);
    `);
});

test('a halted x-post persists the halted worker status with the reason', () => {
    runIsolatedDeviceTest(`
        import assert from 'node:assert/strict';
        import { mock } from 'node:test';
        const { defaultXStrategy } = await import(${JSON.stringify(new URL('../src/x/config.ts', import.meta.url).href)});
        const statusWrites = [];
        const finished = [];
        let composerText = '';
        const reason = '发送后无法确认帖子已出现，已停止自动发送';
        const account = { accountId: 'account-1', expectedHandle: 'example', configRevision: 1, config: {
            expectedHandle: 'example', personaText: '数据库人设', provider: 'magpie',
            postPromptText: '', commentPromptText: '', strategy: defaultXStrategy(),
        } };
        const driver = {
            launch: async () => {},
            relaunch: async () => {},
            close: async () => {},
            appVersion: async () => '11.0',
            currentScreen: async () => 'feed',
            readHandle: async () => '@example',
            readCurrentPost: async () => null,
            scrollNext: async () => {},
            tapBack: async () => {},
            openComposer: async () => {},
            typeComposer: async (text) => { composerText = text; },
            readComposer: async () => composerText,
            sendComposer: async () => {},
            confirmTextVisible: async () => false,
            cancelComposer: async () => {},
            openReply: async () => {},
            verifyReplyTarget: async () => true,
            tapLike: async () => 'unchanged',
            readLiked: async () => null,
            screenshot: async () => Buffer.from('shot'),
            writesAllowed: () => true,
        };
        mock.module(${JSON.stringify(new URL('../src/database/client.ts', import.meta.url).href)}, { namedExports: {
            createDatabaseConnection: () => ({
                db: { select: () => ({ from: () => ({ where: () => ({
                    limit: async () => [{ status: 'enabled' }],
                }) }) }) },
                close: async () => {},
            }),
        } });
        mock.module(${JSON.stringify(new URL('../src/x/store.ts', import.meta.url).href)}, { namedExports: {
            createDatabaseXSessionStore: () => ({
                startSession: async () => ({ sessionId: 'session-1' }),
                finishSession: async (input) => { finished.push(input); },
                dayCounts: async () => ({ post: 0, comment: 0, like: 0 }),
                reserveAction: async () => ({ tickId: 'tick-1' }),
                commitIntent: async () => {},
                completeSend: async () => {},
                completeObserved: async () => {},
                completeUnsent: async () => {},
                release: async () => {},
            }),
            loadDeviceAccount: async () => account,
            loadDeviceConfigVersion: async () => account,
            claimNextXQueueItem: async () => null,
            completeXQueueItem: async () => {},
            failXQueueItem: async () => {},
            hasOpenXAction: async () => false,
            releaseXQueueItem: async () => {},
            setOperatorStatus: async (_db, accountId, status, writeReason) => {
                statusWrites.push({ accountId, status, reason: writeReason });
            },
        } });
        mock.module(${JSON.stringify(new URL('../src/x/device/appium-driver.ts', import.meta.url).href)}, { namedExports: {
            createAppiumXDriver: async () => driver,
            installedXAppVersion: async () => '11.0',
            pageSourceAvailability: async () => ({ like: false, reply: false }),
        } });
        const { createXTasks } = await import(${JSON.stringify(new URL('../src/x/tasks.ts', import.meta.url).href)});
        const task = createXTasks().find((entry) => entry.type === 'x-post');
        const result = await task.execute({
            device: { udid: 'x-unit-test' },
            devicePluginData: { verification: {
                appVersion: '11.0', composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
            } },
            signal: new AbortController().signal,
            log: async () => {},
        }, { configRevision: 1, text: 'hello' });
        assert.equal(result.exitCode, 1);
        assert.equal(result.stopped, false);
        assert.equal(result.error, reason);
        assert.deepEqual(statusWrites, [{ accountId: 'account-1', status: 'halted', reason }]);
        assert.equal(finished.at(-1).outcome, 'halted');
        assert.equal(finished.at(-1).haltReason, reason);
    `);
});

test('x-post refuses to write when the installed app version is unverified or changed', () => {
    runIsolatedDeviceTest(`
        import assert from 'node:assert/strict';
        import { mock } from 'node:test';
        const { defaultXStrategy } = await import(${JSON.stringify(new URL('../src/x/config.ts', import.meta.url).href)});
        let installed = '12.0';
        let composerOpens = 0;
        let reserves = 0;
        const statusWrites = [];
        const account = { accountId: 'account-1', expectedHandle: 'example', configRevision: 1, config: {
            expectedHandle: 'example', personaText: '数据库人设', provider: 'magpie',
            postPromptText: '', commentPromptText: '', strategy: defaultXStrategy(),
        } };
        const driver = {
            launch: async () => {}, relaunch: async () => {}, close: async () => {}, appVersion: async () => installed,
            currentScreen: async () => 'feed', readHandle: async () => '@example',
            readCurrentPost: async () => null, scrollNext: async () => {}, tapBack: async () => {},
            openComposer: async () => { composerOpens += 1; },
            typeComposer: async () => {}, readComposer: async () => null,
            sendComposer: async () => {}, confirmTextVisible: async () => true,
            cancelComposer: async () => {}, openReply: async () => {}, verifyReplyTarget: async () => true,
            tapLike: async () => 'unchanged',
            readLiked: async () => null, screenshot: async () => Buffer.from('shot'),
            writesAllowed: () => false,
        };
        mock.module(${JSON.stringify(new URL('../src/database/client.ts', import.meta.url).href)}, { namedExports: {
            createDatabaseConnection: () => ({
                db: { select: () => ({ from: () => ({ where: () => ({
                    limit: async () => [{ status: 'enabled' }],
                }) }) }) },
                close: async () => {},
            }),
        } });
        mock.module(${JSON.stringify(new URL('../src/x/store.ts', import.meta.url).href)}, { namedExports: {
            createDatabaseXSessionStore: () => ({
                startSession: async () => ({ sessionId: 'session-1' }),
                finishSession: async () => {},
                dayCounts: async () => ({ post: 0, comment: 0, like: 0 }),
                reserveAction: async () => { reserves += 1; return { tickId: 'tick-1' }; },
                commitIntent: async () => {}, completeSend: async () => {},
                completeObserved: async () => {}, completeUnsent: async () => {}, release: async () => {},
            }),
            loadDeviceAccount: async () => account,
            loadDeviceConfigVersion: async () => account,
            claimNextXQueueItem: async () => null,
            completeXQueueItem: async () => {},
            failXQueueItem: async () => {},
            hasOpenXAction: async () => false,
            releaseXQueueItem: async () => {},
            setOperatorStatus: async (_db, accountId, status, reason) => {
                statusWrites.push({ accountId, status, reason });
            },
        } });
        mock.module(${JSON.stringify(new URL('../src/x/device/appium-driver.ts', import.meta.url).href)}, { namedExports: {
            createAppiumXDriver: async () => driver,
            installedXAppVersion: async () => installed,
            pageSourceAvailability: async () => ({ like: false, reply: false }),
        } });
        const { createXTasks } = await import(${JSON.stringify(new URL('../src/x/tasks.ts', import.meta.url).href)});
        const task = createXTasks().find((entry) => entry.type === 'x-post');
        const context = {
            device: { udid: 'x-unit-test' },
            devicePluginData: { verification: {
                appVersion: '11.0', composer: { verifiedAt: '2026-11-04T00:00:00.000Z' },
            } },
            signal: new AbortController().signal,
            log: async () => {},
        };
        for (const version of ['12.0', null]) {
            installed = version;
            const result = await task.execute(context, { configRevision: 1, text: 'hello' });
            assert.equal(result.exitCode, 1);
            assert.match(result.error, /应用版本未校验或已变化/);
        }
        assert.equal(composerOpens, 0);
        assert.equal(reserves, 0);
        assert.deepEqual(statusWrites, []);
    `);
});

test('x-verify proves the composer with a sentinel and always cancels', async () => {
    const driver = new FakeXDriver({
        handle: '@Example',
        appVersion: '11.2',
        pageSource: fakeXPageSource({ like: true, reply: true, send: true }),
    });

    const result = await verifyXDevice({ driver, expectedHandle: '@example', log: async () => {} });

    assert.equal(result.appVersion, '11.2');
    assert.equal(result.handle, '@Example');
    assert.equal(result.handleMatches, true);
    assert.equal(result.composerReadable, true);
    assert.equal(result.likeAvailable, true);
    assert.equal(result.replyAvailable, true);
    // The fake detail navigation does not return a post, but a found control
    // is still positive proof.
    assert.equal(result.likeProbed, true);
    assert.equal(result.replyProbed, true);
    assert.equal(result.checkedAt.length > 0, true);
    assert.equal(driver.typedTexts.length, 1);
    assert.match(driver.typedTexts[0] ?? '', /^x-verify-[0-9a-f]{8}$/);
    assert.equal(driver.cancels, 1);
    assert.equal(driver.sendCalls, 0);
    assert.ok(result.notes.some((note) => note.includes('逐字回读')));
});

test('x-verify reports an unreadable composer and never sends', async () => {
    const driver = new FakeXDriver({
        handle: '@Example',
        readback: () => null,
        pageSource: fakeXPageSource({ like: true, reply: true }),
    });

    const result = await verifyXDevice({ driver, expectedHandle: '@example', log: async () => {} });

    assert.equal(result.composerReadable, false);
    assert.equal(driver.cancels, 1);
    assert.equal(driver.sendCalls, 0);
    assert.ok(result.notes.some((note) => note.includes('读不到完整文本')));
});

test('x-verify rejects a readback that differs even by case', async () => {
    const driver = new FakeXDriver({
        handle: '@Example',
        readback: (text) => text.toUpperCase(),
        pageSource: fakeXPageSource({ like: true, reply: true }),
    });

    const result = await verifyXDevice({ driver, expectedHandle: '@example', log: async () => {} });

    assert.equal(result.composerReadable, false);
    assert.equal(driver.cancels, 1);
    assert.equal(driver.sendCalls, 0);
});

test('x-verify fails closed on a handle mismatch and missing controls', async () => {
    const driver = new FakeXDriver({
        handle: '@other',
        pageSource: fakeXPageSource({}),
    });

    const result = await verifyXDevice({ driver, expectedHandle: '@example', log: async () => {} });

    assert.equal(result.handleMatches, false);
    assert.equal(result.likeAvailable, false);
    assert.equal(result.replyAvailable, false);
    assert.ok(result.notes.some((note) => note.includes('登录账号与配置不符')));
});

test('x-verify treats an unproven detail surface as inconclusive, not a missing control', async () => {
    const driver = new FakeXDriver({
        handle: '@Example',
        pageSource: fakeXPageSource({}),
        postDetailUnavailable: true,
    });

    const result = await verifyXDevice({ driver, expectedHandle: '@example', log: async () => {} });

    assert.equal(result.detailProven, false);
    assert.equal(result.likeProbed, false);
    assert.equal(result.replyProbed, false);
    assert.equal(result.likeAvailable, false);
    assert.equal(result.replyAvailable, false);
    assert.ok(result.notes.some((note) => note.includes('本次不判定')));
});

test('x-verify survives a composer that cannot be opened', async () => {
    const driver = new FakeXDriver({
        handle: '@Example',
        openComposerThrows: true,
        pageSource: fakeXPageSource({}),
    });

    const result = await verifyXDevice({ driver, expectedHandle: '@example', log: async () => {} });

    assert.equal(result.composerReadable, false);
    assert.equal(driver.sendCalls, 0);
    assert.ok(result.notes.some((note) => note.includes('打开发帖器失败')));
});

test('locator candidates are matched conservatively against the page source', () => {
    const locators = xLocators();
    assert.ok(locators.composeButton.some((candidate) => candidate.accessibilityId === 'FabComposeButton'));
    assert.ok(locators.composeButton.some((candidate) => candidate.predicate === 'label == "Compose post"'));
    assert.ok(locators.profile.some((candidate) => candidate.predicate === 'label == "Account Menu"'));
    assert.ok(locators.profile.some((candidate) => candidate.predicate === 'name == "NavigationBarDashButton"'));
    assert.equal(pageSourceMatches(
        '<XCUIElementTypeButton name="NavigationBarDashButton" label="Account Menu" value="Argo Sild" />',
        { predicate: 'label == "Account Menu"' },
    ), true);
    assert.equal(pageSourceMatches(
        '<XCUIElementTypeButton name="FabComposeButton" label="Compose post" />',
        { predicate: 'label == "Compose post"' },
    ), true);
    const discardedComposer = '<XCUIElementTypeTextView name="PersistentComposeTextView" value="x-verify" visible="false" />';
    assert.equal(pageSourceHasAny(discardedComposer, xLocators().composer), true);
    assert.equal(pageSourceHasVisibleAny(discardedComposer, xLocators().composer), false);
    const openComposer = '<XCUIElementTypeTextView name="PersistentComposeTextView" value="x-verify" visible="true" />';
    assert.equal(pageSourceHasVisibleAny(openComposer, xLocators().composer), true);
    const sheetComposer = '<XCUIElementTypeTextView label="What&#39;s happening?" visible="true" />';
    assert.equal(pageSourceHasVisibleAny(sheetComposer, xLocators().composer), true);
    // Live 12.40.1 modal compose sheet: curly apostrophe, question mark and
    // trailing space in the empty-state name.
    const modalComposer = '<XCUIElementTypeTextView name="What’s happening? " label="What’s happening? " value="" visible="true" />';
    assert.equal(pageSourceHasVisibleAny(modalComposer, xLocators().composer), true);
    assert.equal(pageSourceMatches(
        '<XCUIElementTypeTextView name="Amazing, what\'s happening here" visible="true" />',
        { predicate: 'name BEGINSWITH "What’s happening"' },
    ), false);
    const modalContainer = `<XCUIElementTypeOther name="${X_TREE_MARKS.composerContainer}"><XCUIElementTypeTextView name="What’s happening? " visible="true" /></XCUIElementTypeOther>`;
    assert.equal(pageSourceMayShowAny(modalContainer, xLocators().composer), true);
    assert.ok(locators.send.some((candidate) => candidate.predicate === 'label == "Post"'));
    assert.ok(locators.like.length > 0);
    assert.ok(locators.reply.length > 0);

    assert.equal(pageSourceMatches(
        '<XCUIElementTypeButton name="FabComposeButton" label="Compose" />',
        { accessibilityId: 'FabComposeButton' },
    ), true);
    assert.equal(pageSourceMatches(
        '<XCUIElementTypeButton label="Post" name="Post" />',
        { predicate: 'label == "Post"' },
    ), true);
    assert.equal(pageSourceMatches(
        '<XCUIElementTypeButton label="Reply" name="Reply" />',
        { predicate: 'label == "Post"' },
    ), false);
    assert.equal(pageSourceMatches(
        '<XCUIElementTypeTextView label="What&#39;s happening?" />',
        { predicate: 'label CONTAINS "What\'s happening"' },
    ), true);
    assert.equal(pageSourceMatches(
        '<XCUIElementTypeTextView label="What&#x27;s happening?" />',
        { predicate: 'label CONTAINS "What\'s happening"' },
    ), true);
    assert.equal(pageSourceMatches(
        '<XCUIElementTypeStaticText label="Liked by someone" />',
        { predicate: 'label == "Like"' },
    ), false);
    assert.equal(pageSourceMatches(
        '<XCUIElementTypeButton label="Like" />',
        { predicate: 'label == "Like"' },
    ), true);
    assert.equal(pageSourceMatches(
        '<XCUIElementTypeButton name="Like" />',
        { predicate: 'label == "Like"' },
    ), false);
    assert.equal(pageSourceMatches(
        '<XCUIElementTypeButton label="Post your reply" />',
        { predicate: 'label CONTAINS "reply"' },
    ), true);
    assert.equal(pageSourceMatches(
        '<XCUIElementTypeStaticText label="@example" />',
        { predicate: 'label BEGINSWITH "@"' },
    ), true);
    assert.equal(pageSourceMatches('Like', { predicate: 'label == "Like"' }), false);
    assert.equal(pageSourceMatches(
        '<XCUIElementTypeStaticText hint="label=\'Like\'" />',
        { predicate: 'label == "Like"' },
    ), false);
    assert.equal(pageSourceMatches('<XCUIElementTypeButton />', { predicate: 'type == "XCUIElementTypeTextView"' }), false);
    assert.equal(pageSourceHasAny(fakeXPageSource({ like: true }), locators.like), true);
    assert.equal(pageSourceHasAny(fakeXPageSource({}), locators.reply), false);
});

test('live post-detail identifiers bind the like and reply controls', () => {
    const locators = xLocators();
    // Shape captured from X 12.40.1 on the post detail page: the action bar
    // below the fold, the inline composer, and the reply entry.
    const detail = [
        '<XCUIElementTypeCell name="1000000000000000001" visible="true" x="0" y="135" width="390" height="850">',
        '<XCUIElementTypeButton name="StatusReplyButton" label="Reply" visible="false" x="1" y="824" width="36" height="37" />',
        '<XCUIElementTypeButton name="StatusFavoriteButton" label="Like" value="48 in total." visible="false" x="177" y="824" width="70" height="37" />',
        '<XCUIElementTypeTextView name="Post your reply" visible="true" x="9" y="719" width="372" height="34" />',
        '</XCUIElementTypeCell>',
        '<XCUIElementTypeTextView name="PersistentComposeTextView" value="" visible="true" x="0" y="467" width="300" height="30" />',
        '<XCUIElementTypeButton name="PersistentReplySubmitButton" label="Reply" visible="true" x="300" y="511" width="70" height="30" />',
    ].join('');
    assert.equal(pageSourceHasAny(detail, locators.like), true);
    assert.equal(pageSourceHasAny(detail, locators.reply), true);
    assert.equal(pageSourceHasVisibleAny(detail, locators.composer), true);
    assert.equal(pageSourceHasVisibleAny(detail, locators.send), true);
    assert.equal(pageSourceHasVisibleAny(detail, locators.replyEntry), true);
    // The like control is bound by its stable name, never by tweet prose that
    // happens to contain the word "like".
    assert.equal(pageSourceMatches(
        '<XCUIElementTypeStaticText label="I like this post" visible="true" />',
        locators.like[0]!,
    ), false);
});

test('like state comes from the verified detail-page labels', () => {
    // Captured live: "Like" before, "Undo like" after, count +1.
    assert.equal(likeStateFromLabel('Like'), false);
    assert.equal(likeStateFromLabel('Undo like'), true);
    assert.equal(likeStateFromLabel('Liked'), true);
    assert.equal(likeStateFromLabel('Unlike'), true);
    assert.equal(likeStateFromLabel('Favourite'), false);
    assert.equal(likeStateFromLabel('Repost'), null);
    assert.equal(likeStateFromLabel('48 in total.'), null);
    assert.equal(likeStateFromLabel(''), null);
});

test('sent text must be visible to count as on-page proof', () => {
    // A visible static text containing the exact sent string is proof.
    assert.equal(pageSourceHasVisibleText(
        '<XCUIElementTypeStaticText label="准时发布 你好 X 👋" visible="true" />',
        '你好 X 👋',
    ), true);
    // The discarded composer keeps the text in the tree; it must not count.
    assert.equal(pageSourceHasVisibleText(
        '<XCUIElementTypeTextView value="你好 X 👋" visible="false" />',
        '你好 X 👋',
    ), false);
    // XML entities in the page source decode before comparison.
    assert.equal(pageSourceHasVisibleText(
        '<XCUIElementTypeStaticText label="What&#39;s up" />',
        "What's up",
    ), true);
    // Absent or empty text proves nothing.
    assert.equal(pageSourceHasVisibleText(
        '<XCUIElementTypeStaticText label="something else" visible="true" />',
        '你好 X 👋',
    ), false);
    assert.equal(pageSourceHasVisibleText('<XCUIElementTypeStaticText label="x" />', ''), false);
});

test('composer presence treats unknown visibility as still open', () => {
    const composer = xLocators().composer;
    // The composer must be proven closed before a send counts. A real
    // composer node without a visible attribute is unknown, so it counts as
    // possibly open.
    assert.equal(pageSourceMayShowAny(
        '<XCUIElementTypeTextView name="PersistentComposeTextView" value="hello" />',
        composer,
    ), true);
    assert.equal(pageSourceMayShowAny(
        '<XCUIElementTypeTextView name="PersistentComposeTextView" value="hello" visible="true" />',
        composer,
    ), true);
    // An explicitly hidden discarded composer is genuinely closed.
    assert.equal(pageSourceMayShowAny(
        '<XCUIElementTypeTextView name="PersistentComposeTextView" value="hello" visible="false" />',
        composer,
    ), false);
    assert.equal(pageSourceMayShowAny(
        '<XCUIElementTypeStaticText label="hello" visible="true" />',
        composer,
    ), false);
    // A bare TextView is the post's own body on the detail page, not a draft
    // field. Treating every TextView as a composer would either block all
    // sends as ambiguous or let the post text masquerade as the readback.
    assert.equal(pageSourceMayShowAny(
        '<XCUIElementTypeTextView type="XCUIElementTypeTextView" value="post body" visible="true" />',
        composer,
    ), false);
    // The same holds for the always-visible reply entry on the detail page.
    assert.equal(pageSourceMayShowAny(
        '<XCUIElementTypeTextView name="Post your reply" label="Post your reply" visible="true" />',
        composer,
    ), true);
    // The named counter-case: a send tap that failed to close the composer
    // (TextView with no visible attribute) plus an older post carrying the
    // same text. The text check passes, but sendComposer's closure gate
    // (waitUntil(!composerOpen)) still sees an unproven composer and returns
    // ambiguous — never sent.
    const lingering = '<XCUIElementTypeTextView name="PersistentComposeTextView" value="hello world" />'
        + '<XCUIElementTypeStaticText label="hello world" visible="true" />';
    assert.equal(pageSourceHasVisibleTextOutside(lingering, 'hello world', composer), true);
    assert.equal(pageSourceMayShowAny(lingering, composer), true);
});

test('account identity is refused unless both navigations really happen', () => {
    // A feed can show the account entry and exactly one other handle; without
    // proof that the drawer and the profile actually opened, that handle is
    // not evidence of the signed-in account.
    runIsolatedDeviceTest(`
        import assert from 'node:assert/strict';
        import { mock } from 'node:test';
        const button = (label) => '<XCUIElementTypeButton type="XCUIElementTypeButton" label="' + label + '" visible="true" />';
        const text = (label) => '<XCUIElementTypeStaticText type="XCUIElementTypeStaticText" label="' + label + '" visible="true" />';
        const FEED = button('Account Menu') + text('@alice');
        const DRAWER = button('Profile') + text('@alice');
        // Live 12.40.1 spells this control "Edit Profile" (capital P).
        const PROFILE = text('@Alice') + button('Edit Profile');
        const WITHOUT_OWN_MARKERS = text('@alice') + text('For you');
        const AMBIGUOUS_DRAWER = button('Profile') + text('@alice') + text('@bob');
        // A feed that mutates between reads, carries a Profile-looking row,
        // and even a real Edit profile Button, but never leaves the timeline.
        const MUTATING_FEED = button('Account Menu') + button('Profile') + text('@alice')
            + button('Edit profile')
            + '<XCUIElementTypeOther type="XCUIElementTypeOther" identifier="THFHomeTimelineItems" visible="true" />';
        const pages = { feed: FEED, drawer: DRAWER, profile: PROFILE };
        let screen = 'feed';
        let clicks = 0;
        let mode = 'navigate';
        mock.module('webdriverio', { namedExports: { remote: async () => ({
            setTimeout: async () => {}, updateSettings: async () => {},
            getPageSource: async () => pages[screen]
                + (mode === 'mutate' && screen === 'feed' ? text('12:0' + clicks) : ''),
            $: async () => ({
                isExisting: async () => true,
                getAttribute: async () => 'true',
                click: async () => {
                    clicks += 1;
                    if (mode === 'throw') throw new Error('tap failed');
                    if (mode === 'navigate' || mode === 'navigate-throw') {
                        screen = screen === 'feed' ? 'drawer' : 'profile';
                    }
                    if (mode === 'navigate-throw') throw new Error('tap timed out after landing');
                },
            }),
            performActions: async () => {}, releaseActions: async () => {},
            pause: async () => {}, execute: async () => {},
            back: async () => { screen = 'feed'; },
            deleteSession: async () => {},
        }) } });
        const { createAppiumXDriver } = await import(${JSON.stringify(new URL('../src/x/device/appium-driver.ts', import.meta.url).href)});
        async function readWith(setup) {
            screen = 'feed';
            clicks = 0;
            setup();
            const driver = await createAppiumXDriver({
                udid: 'x-unit-test', mode: 'verify', appVersionVerified: false, verification: {},
            });
            try {
                return await driver.readHandle();
            } finally {
                await driver.close();
            }
        }

        // The tap lands but nothing changes: the same feed is read twice.
        assert.equal(await readWith(() => { mode = 'noop'; }), null);
        // The tap throws and is swallowed; the tree stays on the feed.
        assert.equal(await readWith(() => { mode = 'throw'; }), null);
        // Both navigations happen, but the final screen is not an own profile.
        assert.equal(await readWith(() => {
            mode = 'navigate';
            pages.profile = WITHOUT_OWN_MARKERS;
        }), null);
        // The drawer shows two handles: ownership is ambiguous.
        assert.equal(await readWith(() => {
            mode = 'navigate';
            pages.profile = PROFILE;
            pages.drawer = AMBIGUOUS_DRAWER;
        }), null);
        // The feed mutates between reads without navigating; the timeline
        // container on screen disqualifies it even with an Edit profile
        // Button and a Profile row present.
        assert.equal(await readWith(() => {
            mode = 'mutate';
            pages.feed = MUTATING_FEED;
            pages.drawer = DRAWER;
            pages.profile = PROFILE;
        }), null);
        // WDA often times out after the tap already landed; the destination
        // structure is the evidence, so a thrown click that really navigated
        // still reads the account.
        assert.equal(await readWith(() => {
            mode = 'navigate-throw';
            pages.feed = FEED;
            pages.drawer = DRAWER;
            pages.profile = PROFILE;
        }), '@alice');
        // Only a real navigation sequence ending on the own profile counts.
        assert.equal(await readWith(() => {
            mode = 'navigate';
            pages.feed = FEED;
            pages.drawer = DRAWER;
            pages.profile = PROFILE;
        }), '@alice');
    `);
});

test('send proof ignores the composer even when it lacks a visible attribute', () => {
    const composer = xLocators().composer;
    // A failed tap leaves the inline composer in the tree. Its value must
    // never prove the post exists, whether or not `visible` is present.
    assert.equal(pageSourceHasVisibleTextOutside(
        '<XCUIElementTypeTextView name="PersistentComposeTextView" value="hello world" />',
        'hello world',
        composer,
    ), false);
    assert.equal(pageSourceHasVisibleTextOutside(
        '<XCUIElementTypeTextView name="PersistentComposeTextView" value="hello world" visible="false" />',
        'hello world',
        composer,
    ), false);
    // The full-screen sheet identifies itself by its placeholder.
    assert.equal(pageSourceHasVisibleTextOutside(
        '<XCUIElementTypeTextView label="What&#39;s happening?" visible="true" />',
        'hello world',
        composer,
    ), false);
    // The published post is a static text outside the composer.
    assert.equal(pageSourceHasVisibleTextOutside(
        '<XCUIElementTypeStaticText label="hello world" visible="true" />',
        'hello world',
        composer,
    ), true);
    // A plain TextView carrying the same text is the post body on the detail
    // page; it must count as page proof rather than being excluded as a draft.
    assert.equal(pageSourceHasVisibleTextOutside(
        '<XCUIElementTypeTextView name="hello world" visible="true" />',
        'hello world',
        composer,
    ), true);
});

test('a reply target matches only the exact visible post text', () => {
    assert.equal(pageSourceHasVisibleExactText(
        '<XCUIElementTypeStaticText label="A target post with details" visible="true" />',
        'A target post with details',
    ), true);
    // A different post that contains the target as a substring must not count.
    assert.equal(pageSourceHasVisibleExactText(
        '<XCUIElementTypeStaticText label="A target post with details and more" visible="true" />',
        'A target post with details',
    ), false);
    // Hidden quoted text proves nothing.
    assert.equal(pageSourceHasVisibleExactText(
        '<XCUIElementTypeStaticText label="A target post with details" visible="false" />',
        'A target post with details',
    ), false);
    // Empty text never matches.
    assert.equal(pageSourceHasVisibleExactText(
        '<XCUIElementTypeStaticText label="" visible="true" />',
        '',
    ), false);
});

test('calibrated coordinates attach only to the surfaces they belong to', () => {
    const defaultLocators = xLocators();
    assert.equal(defaultLocators.like.some((candidate) => candidate.point), false);

    const calibrated = xLocators({ like: { x: 10, y: 20 }, send: { x: 30, y: 40 } });
    assert.ok(calibrated.like.every((candidate) => candidate.point?.x === 10 && candidate.point?.y === 20));
    assert.ok(calibrated.send.every((candidate) => candidate.point?.x === 30));
    assert.equal(calibrated.reply.some((candidate) => candidate.point), false);
    assert.equal(calibrated.handle.some((candidate) => candidate.point), false);
});

test('X task definitions cover the expected task versions with retry disabled', () => {
    const tasks = createXTasks();
    assert.deepEqual(
        tasks.map((task) => `${task.type}@${task.version}`),
        ['x-session@1', 'x-browse@1', 'x-post@1', 'x-queue-drain@1', 'x-reply@1', 'x-verify@1', 'x-page-action@1'],
    );
    for (const task of tasks) assert.equal(task.retryPolicy({}).retryLimit, 0, task.type);
});

test('X task validation rejects bad numbers, unknown keys, and unconfirmed recurring posts', () => {
    const tasks = createXTasks();
    const byType = (type: string) => tasks.find((task) => task.type === type)!;
    const now = { timingKind: 'now' as const, devicePluginData: {} };
    const daily = { timingKind: 'daily' as const, devicePluginData: {} };

    assert.throws(() => byType('x-session').validate(
        { configRevision: 1, durationMinutes: 5, mode: 'auto' }, now,
    ), /durationMinutes/);
    assert.throws(() => byType('x-session').validate(
        { configRevision: 1, durationMinutes: 30, mode: 'auto', extra: true }, now,
    ), /不接受参数/);
    assert.throws(() => byType('x-session').validate(
        { configRevision: 0, durationMinutes: 30, mode: 'auto' }, now,
    ), /configRevision/);
    assert.throws(() => byType('x-post').validate(
        { configRevision: 1 }, daily,
    ), /recurringPublishConfirmed/);
    assert.doesNotThrow(() => byType('x-post').validate(
        { configRevision: 1, recurringPublishConfirmed: true }, daily,
    ));
    assert.throws(() => byType('x-verify').validate({ anything: 1 }, now), /不接受参数/);
    assert.deepEqual(byType('x-verify').validate({}, now), {});
});

test('x coordinate overrides validate bounds and preserve the profile seed', () => {
    const override = validateXCoordinateOverrides({ like: { x: 10.6, y: 20.2 } }, 'iphone8');
    assert.deepEqual(override.like, { x: 11, y: 20 });
    assert.throws(() => validateXCoordinateOverrides({ nope: { x: 1, y: 1 } }, 'iphone8'), /Unknown/);
    assert.throws(() => validateXCoordinateOverrides({ like: { x: -1, y: 1 } }, 'iphone8'), /outside/);
    assert.throws(() => validateXCoordinateOverrides({ like: { x: '1', y: 1 } }, 'iphone8'), /point/);

    const resolved = resolveXCoordinates('iphone8', override);
    assert.deepEqual(resolved.like, { x: 11, y: 20 });
    assert.ok(resolved.home.x > 0 && resolved.home.y > 0);

    const small = xCoordinatesForProfile('iphone8');
    const large = xCoordinatesForProfile('iphone13');
    assert.ok(large.postButton.x > small.postButton.x);
    assert.ok(large.swipe.startY > small.swipe.startY);
});
