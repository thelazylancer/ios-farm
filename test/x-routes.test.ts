import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import { runInNewContext } from 'node:vm';

import formbody from '@fastify/formbody';
import { eq } from 'drizzle-orm';
import Fastify from 'fastify';

import { createApp } from '../src/api/app.js';
import { createDatabaseConnection, type DatabaseConnection } from '../src/database/client.js';
import { xAccounts, xConfigVersions, xEvents, xSessions, xTicks, xWorkers } from '../src/database/schema.js';
import { defaultDashboardTheme } from '../src/dashboard-theme.js';
import type { JsonObject } from '../src/types.js';
import type { RegisteredDevice } from '../src/devices/registry.js';
import type { PluginRouteContext } from '../src/plugin.js';
import { PluginRegistry } from '../src/registry.js';
import type { SchedulerRepository } from '../src/scheduler/repository.js';
import { dailySessionTimes, registerXRoutes } from '../src/x/routes.js';
import { createDatabaseXSessionStore } from '../src/x/store.js';
import { shanghaiDay } from '../src/x/time.js';
import { inject } from './support.js';

function loadDatabaseUrl(): void {
    if (process.env.DATABASE_URL) return;
    const text = readFileSync(new URL('../.env', import.meta.url), 'utf8');
    const line = text.split('\n').find((item) => item.startsWith('DATABASE_URL='));
    if (!line) throw new Error('DATABASE_URL is required');
    process.env.DATABASE_URL = line.slice('DATABASE_URL='.length).replace(/^["']|["']$/g, '');
}

interface FakeSchedule {
    id: string;
    deviceUdid: string;
    pluginId: string;
    taskType: string;
    taskVersion: number;
    payload: Record<string, unknown>;
    timing: unknown;
    runWindowMinutes: number;
    status: 'active' | 'paused' | 'cancelled' | 'completed';
    nextRunAt: Date | null;
    createdAt: Date;
}

interface FakeExecution {
    pluginId: string;
    taskType: string;
    status: string;
}

function fakeScheduler(connection: DatabaseConnection) {
    const schedules: FakeSchedule[] = [];
    const cancelled: string[] = [];
    const cleared: Array<{ deviceUdid: string; filter: { pluginId?: string } }> = [];
    let executions: FakeExecution[] = [];
    return {
        connection,
        schedules,
        cancelled,
        cleared,
        setExecutions(list: FakeExecution[]) { executions = list; },
        async clearDeviceQueue(
            deviceUdid: string,
            filter: { pluginId?: string; taskType?: string; onlyQueued?: boolean } = {},
        ) {
            cleared.push({ deviceUdid, filter });
            let queued = 0;
            let stopping = 0;
            for (const execution of executions) {
                if (filter.pluginId && execution.pluginId !== filter.pluginId) continue;
                if (filter.taskType && execution.taskType !== filter.taskType) continue;
                if (execution.status === 'queued') {
                    execution.status = 'cancelled';
                    queued += 1;
                } else if (execution.status === 'running') {
                    execution.status = 'stopping';
                    stopping += 1;
                }
            }
            return { cancelled: queued, stopping };
        },
        async createTask(input: {
            deviceUdid: string;
            task: { pluginId: string; taskType: string; taskVersion: number; payload: Record<string, unknown> };
            timing: unknown;
            runWindowMinutes?: number;
        }) {
            const row: FakeSchedule = {
                id: crypto.randomUUID(),
                deviceUdid: input.deviceUdid,
                pluginId: input.task.pluginId,
                taskType: input.task.taskType,
                taskVersion: input.task.taskVersion,
                payload: input.task.payload,
                timing: input.timing,
                runWindowMinutes: input.runWindowMinutes ?? 30,
                status: 'active',
                nextRunAt: new Date(),
                createdAt: new Date(),
            };
            schedules.push(row);
            return row;
        },
        async listSchedules(limit = 100, deviceUdid?: string) {
            return schedules.filter((row) => !deviceUdid || row.deviceUdid === deviceUdid).slice(0, limit);
        },
        async listExecutions() { return executions; },
        async setScheduleStatus(id: string, status: 'active' | 'paused' | 'cancelled') {
            const row = schedules.find((item) => item.id === id);
            if (!row) return null;
            row.status = status;
            if (status === 'cancelled') cancelled.push(id);
            return row;
        },
    };
}

function deviceRow(udid: string, name = 'Farm 1'): RegisteredDevice {
    return { udid, name, pluginData: {} };
}

async function harness(context: TestContext, initialDevices: RegisteredDevice[] = []) {
    loadDatabaseUrl();
    const connection = createDatabaseConnection();
    const app = Fastify({ logger: false });
    await app.register(formbody);
    let devices = structuredClone(initialDevices);
    const scheduler = fakeScheduler(connection);
    const pluginContext: PluginRouteContext = {
        app,
        routePrefix: '/plugins/local.x',
        scheduler: scheduler as unknown as SchedulerRepository,
        remote: {} as PluginRouteContext['remote'],
        loadDevices: async () => structuredClone(devices),
        saveDevices: async (next) => { devices = structuredClone(next); },
        mutateDevices: async (mutate) => {
            const copy = structuredClone(devices);
            const result = await mutate(copy);
            devices = copy;
            return result;
        },
        renderActivity: async () => '',
    };
    registerXRoutes(pluginContext);
    context.after(async () => {
        await app.close();
        await connection.close();
    });
    const post = (url: string, body: Record<string, string>) => inject(app, {
        method: 'POST',
        url,
        headers: { 'content-type': 'application/x-www-form-urlencoded' },
        payload: new URLSearchParams(body).toString(),
    });
    return { app, connection, scheduler, post, devices: () => devices };
}

async function cleanup(connection: DatabaseConnection, udid: string): Promise<void> {
    await connection.pool.query(`delete from scheduler.x_queue_items where device_udid = $1`, [udid]);
    await connection.pool.query(
        `delete from scheduler.x_events where account_id in (select id from scheduler.x_accounts where device_udid = $1)`,
        [udid],
    );
    await connection.pool.query(
        `delete from scheduler.x_ticks where account_id in (select id from scheduler.x_accounts where device_udid = $1)`,
        [udid],
    );
    await connection.pool.query(
        `delete from scheduler.x_sessions where account_id in (select id from scheduler.x_accounts where device_udid = $1)`,
        [udid],
    );
    await connection.pool.query(
        `delete from scheduler.x_config_versions where account_id in (select id from scheduler.x_accounts where device_udid = $1)`,
        [udid],
    );
    await connection.pool.query(
        `delete from scheduler.x_workers where account_id in (select id from scheduler.x_accounts where device_udid = $1)`,
        [udid],
    );
    await connection.pool.query(`delete from scheduler.x_accounts where device_udid = $1`, [udid]);
    await connection.pool.query(`delete from scheduler.executions where device_udid = $1`, [udid]);
}

function strategyBody(overrides: Record<string, string> = {}): Record<string, string> {
    return {
        expectedHandle: '@tester',
        provider: 'magpie',
        personaText: '一个只聊独立开发的账号。',
        postPromptText: '写短帖，不发链接。',
        commentPromptText: '只回技术问题，语气平和。',
        preset: 'daytime',
        windowStart: '9',
        windowEnd: '24',
        perDay: '2',
        durationMin: '35',
        durationMax: '55',
        flickMin: '0.9',
        flickMax: '2.2',
        boutMin: '8',
        boutMax: '20',
        restMin: '4',
        restMax: '15',
        dwellMin: '1.5',
        dwellMax: '8',
        postCap: '3',
        postProbability: '0.25',
        postMaxChars: '280',
        replyCap: '10',
        replyUntil: '0.45',
        replyMaxChars: '280',
        replyMinConfidence: '0.7',
        likeCap: '25',
        likeUntil: '0.7',
        ...overrides,
    };
}

async function accountId(connection: DatabaseConnection, udid: string): Promise<string> {
    const result = await connection.pool.query<{ id: string }>(
        `select id from scheduler.x_accounts where device_udid = $1`, [udid],
    );
    const id = result.rows[0]?.id;
    assert.ok(id, 'account should exist');
    return id;
}

async function verifyDevice(devices: () => RegisteredDevice[], udid: string): Promise<void> {
    const now = new Date().toISOString();
    const device = devices().find((entry) => entry.udid === udid);
    assert.ok(device);
    device.pluginData['local.x'] = {
        ...device.pluginData['local.x'],
        verification: {
            appVersion: '11.2',
            handle: { verifiedAt: now },
            composer: { verifiedAt: now },
            like: { verifiedAt: now },
            reply: { verifiedAt: now },
        },
    };
}

test('the home page is a neutral device list with no X-only surface', async (context) => {
    loadDatabaseUrl();
    const app = await createApp({
        plugins: new PluginRegistry([{
            id: 'local.x', version: '0.2.0', displayName: 'X', tasks: [],
            registerRoutes: registerXRoutes,
        }]),
        scheduler: { connection: { db: {} } } as unknown as SchedulerRepository,
        dashboardTheme: defaultDashboardTheme,
    });
    context.after(() => app.close());

    const page = await inject(app, { method: 'GET', url: '/' });
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /已注册<em>设备<\/em>/);
    assert.match(page.body, /id="device-list"/);
    assert.match(page.body, /hx-get="\/api\/fragments\/devices"/);
    assert.doesNotMatch(page.body, /x-overview/);
    assert.doesNotMatch(page.body, /id="x-model"/);
    assert.doesNotMatch(page.body, /plugins\/local\.x/);
    assert.doesNotMatch(page.body, /假机/);
    assert.doesNotMatch(page.body, /fake:/);
    assert.doesNotMatch(page.body, /name="deviceUdid"/);
    assert.doesNotMatch(page.body, /name="capPost"/);
    assert.match(page.body, /已注册设备/);
});

test('the overview is empty and says how to bind a real device', async (context) => {
    const { app } = await harness(context);
    const page = await inject(app, { method: 'GET', url: '/plugins/local.x/workers' });
    assert.equal(page.statusCode, 200);
    assert.match(page.body, /还没有绑定 X 账号/);
    assert.match(page.body, /先注册设备，再在设备页绑定 X 账号/);
    assert.doesNotMatch(page.body, /假机|fake:/);
});

test('binding can precede persona setup; the panel reads only the matching account revision', async (context) => {
    const udid = `real-profile-${crypto.randomUUID()}`;
    const { app, connection, post, devices } = await harness(context, [deviceRow(udid)]);
    const url = `/plugins/local.x/devices/${udid}`;
    try {
        const bound = await post(`${url}/save`, strategyBody({ personaText: '' }));
        assert.equal(bound.statusCode, 200);
        assert.doesNotMatch(bound.body, /name="personaText"[^>]*required/);
        await verifyDevice(devices, udid);
        const blocked = await post(`${url}/enable`, {});
        assert.equal(blocked.statusCode, 409);
        assert.match(blocked.body, /先配置账号人设/);
        const saved = await post(`${url}/save`, strategyBody({ personaText: 'profile-from-db' }));
        assert.equal(saved.statusCode, 200);
        const raw = devices()[0]!.pluginData['local.x']!;
        raw.personaText = 'stale-device-copy';
        const panel = await inject(app, { method: 'GET', url: `${url}/panel` });
        assert.equal(panel.statusCode, 200);
        assert.match(panel.body, /profile-from-db/);
        assert.doesNotMatch(panel.body, /stale-device-copy/);
        raw.expectedHandle = 'another_account';
        const mismatch = await inject(app, { method: 'GET', url: `${url}/panel` });
        assert.doesNotMatch(mismatch.body, /profile-from-db|stale-device-copy/);
        assert.equal((await post(`${url}/enable`, {})).statusCode, 409);
        raw.expectedHandle = 'tester';
        raw.postPromptText = 'stale-instructions';
        raw.strategy = 'dense';
        const updated = await post(`${url}/save`, strategyBody({ personaText: 'new-profile' }));
        assert.equal(updated.statusCode, 200);
        const metadata = devices()[0]!.pluginData['local.x']!;
        for (const key of ['personaText', 'postPromptText', 'commentPromptText', 'strategy']) {
            assert.equal(Object.hasOwn(metadata, key), false);
        }
        assert.match(updated.body, /new-profile/);
    } finally {
        await cleanup(connection, udid);
    }
});

test('saving keeps persona, prompts and account strategy in database revisions only', async (context) => {
    const udid = `real-save-${crypto.randomUUID()}`;
    const { app, connection, post, devices } = await harness(context, [deviceRow(udid)]);
    try {
        const first = await post(`/plugins/local.x/devices/${udid}/save`, strategyBody());
        assert.equal(first.statusCode, 200);
        assert.match(first.body, /已保存配置 #1/);
        assert.match(first.body, /id="x-panel-live"/);
        assert.match(first.body, /账号/);
        assert.match(first.body, /人设与模块提示/);
        assert.match(first.body, /策略/);
        assert.match(first.body, /运营状态/);
        assert.match(first.body, /核对/);
        assert.match(first.body, /模型/);

        const saved = devices()[0]?.pluginData['local.x'] as Record<string, unknown>;
        assert.equal(saved.expectedHandle, 'tester');
        assert.equal(saved.provider, 'magpie');
        for (const key of ['personaText', 'postPromptText', 'commentPromptText', 'strategy']) {
            assert.equal(Object.hasOwn(saved, key), false, `${key} must not be stored on the device`);
        }
        const [snapshot] = await connection.db.select().from(xConfigVersions)
            .where(eq(xConfigVersions.accountId, await accountId(connection, udid)));
        assert.equal(snapshot?.personaText, strategyBody().personaText);
        assert.equal(snapshot?.postPromptText, strategyBody().postPromptText);
        assert.equal(snapshot?.commentPromptText, strategyBody().commentPromptText);
        const strategy = snapshot!.strategyConfig!;
        assert.equal(strategy.preset, 'daytime');
        assert.equal((strategy.post as { cap: number }).cap, 3);
        assert.equal((strategy.reply as { cap: number }).cap, 10);
        assert.equal((strategy.browse as { flickMinMs: number }).flickMinMs, 900);
        assert.equal((strategy.browse as { restMinMs: number }).restMinMs, 4_000);

        const versions = await connection.pool.query<{ revision: number }>(
            `select v.revision from scheduler.x_config_versions v
             join scheduler.x_accounts a on a.id = v.account_id
             where a.device_udid = $1 order by v.revision`, [udid],
        );
        assert.deepEqual(versions.rows.map((row) => row.revision), [1]);
        const worker = await connection.pool.query<{ status: string; config_revision: number }>(
            `select w.status, w.config_revision from scheduler.x_workers w
             join scheduler.x_accounts a on a.id = w.account_id where a.device_udid = $1`, [udid],
        );
        assert.deepEqual(worker.rows[0], { status: 'paused', config_revision: 1 });

        await verifyDevice(devices, udid);
        const existing = devices()[0]!.pluginData['local.x']!;
        existing.coordinates = { composer: { x: 135, y: 240 }, send: { x: 340, y: 60 } };
        existing.autopilot = { scheduleIds: [crypto.randomUUID()], lastSessionAt: new Date().toISOString() };
        const metadata = structuredClone(existing);

        const second = await post(`/plugins/local.x/devices/${udid}/save`, strategyBody({ preset: 'light', postCap: '1' }));
        assert.equal(second.statusCode, 200);
        assert.match(second.body, /已保存配置 #2/);
        const versionsAfter = await connection.pool.query<{ count: string }>(
            `select count(*)::text as count from scheduler.x_config_versions v
             join scheduler.x_accounts a on a.id = v.account_id where a.device_udid = $1`, [udid],
        );
        assert.equal(versionsAfter.rows[0]?.count, '2');
        const savedAgain = devices()[0]?.pluginData['local.x'] as Record<string, unknown>;
        assert.equal(Object.hasOwn(savedAgain, 'strategy'), false);
        const state = await inject(app, { method: 'GET', url: `/plugins/local.x/devices/${udid}/state` });
        assert.equal(state.json().strategy.preset, 'light');
        assert.equal(state.json().strategy.post.cap, 1);
        const serialized = JSON.parse(JSON.stringify(savedAgain)) as Record<string, unknown>;
        for (const key of ['verification', 'coordinates', 'autopilot']) {
            assert.deepEqual(serialized[key], metadata[key], `${key} must survive saving and JSON serialization`);
        }
        assert.match(second.body, /X 版本 <b>11\.2<\/b>/);
        assert.match(second.body, /账号 已校验/);
    } finally {
        await cleanup(connection, udid);
    }
});

test('strategy validation rejects broken ranges with a Chinese 400', async (context) => {
    const udid = `real-invalid-${crypto.randomUUID()}`;
    const { app, connection, post, devices } = await harness(context, [deviceRow(udid)]);
    try {
        const backwards = await post(`/plugins/local.x/devices/${udid}/save`, strategyBody({ windowStart: '20', windowEnd: '8' }));
        assert.equal(backwards.statusCode, 400);
        assert.match(backwards.body, /策略参数不合法/);
        assert.match(backwards.body, /结束时间要晚于开始时间/);

        const outOfRange = await post(`/plugins/local.x/devices/${udid}/save`, strategyBody({ postCap: '99' }));
        assert.equal(outOfRange.statusCode, 400);
        assert.match(outOfRange.body, /发帖上限/);

        const brokenRange = await post(`/plugins/local.x/devices/${udid}/save`, strategyBody({ durationMin: '60', durationMax: '20' }));
        assert.equal(brokenRange.statusCode, 400);
        assert.match(brokenRange.body, /会话最长时长不能小于最短时长/);

        const badPreset = await post(`/plugins/local.x/devices/${udid}/save`, strategyBody({ preset: 'chaos' }));
        assert.equal(badPreset.statusCode, 400);
        assert.match(badPreset.body, /不认识这个策略预设/);

        assert.equal(devices()[0]?.pluginData['local.x'], undefined);
    } finally {
        await cleanup(connection, udid);
    }
});

test('the panel exposes every strategy field name and escapes the handle', async (context) => {
    const udid = `real-panel-${crypto.randomUUID()}`;
    const { app, connection, post, devices } = await harness(context, [deviceRow(udid)]);
    try {
        const handle = '<script>alert("handle")</script>';
        const saved = await post(`/plugins/local.x/devices/${udid}/save`, strategyBody({ expectedHandle: handle }));
        assert.equal(saved.statusCode, 200);
        assert.equal(saved.body.includes(handle), false);
        assert.match(saved.body, /&lt;script&gt;alert\(&quot;handle&quot;\)&lt;\/script&gt;/);

        const panel = await inject(app, { method: 'GET', url: `/plugins/local.x/devices/${udid}/panel` });
        assert.equal(panel.statusCode, 200);
        for (const name of [
            'preset', 'windowStart', 'windowEnd', 'perDay', 'durationMin', 'durationMax',
            'flickMin', 'flickMax', 'boutMin', 'boutMax', 'restMin', 'restMax', 'dwellMin', 'dwellMax',
            'postCap', 'postProbability', 'postMaxChars', 'replyCap', 'replyUntil', 'replyMaxChars',
            'replyMinConfidence', 'likeCap', 'likeUntil',
        ]) {
            assert.match(panel.body, new RegExp(`name="${name}"`), `missing field ${name}`);
        }
        assert.match(panel.body, /name="restMin"[^>]*value="4"/);
        assert.match(panel.body, /name="restMax"[^>]*value="15"/);
        assert.match(panel.body, /休息 4–15 秒/);
        assert.match(panel.body, /data-x-chip="window"/);
        assert.match(panel.body, /data-x-presets/);
        assert.match(panel.body, /data-x-form="save"/);
        assert.match(panel.body, /校验登录账号/);
        assert.match(panel.body, /立即运行一场/);
        assert.match(panel.body, /只浏览 10 分钟/);
        assert.match(panel.body, /没有待核对的操作。/);
        assert.equal(panel.body.includes('fake:'), false);

        const fakePanel = await inject(app, { method: 'GET', url: '/plugins/local.x/devices/fake%3Aghost/panel' });
        assert.equal(fakePanel.statusCode, 404);
        assert.equal(devices().length, 1);
    } finally {
        await cleanup(connection, udid);
    }
});

test('verify, enable, run, and pause create device-scoped tasks', async (context) => {
    const udid = `real-ops-${crypto.randomUUID()}`;
    const previous = {
        baseUrl: process.env.MAGPIE_BASE_URL,
        model: process.env.MAGPIE_MODEL,
    };
    process.env.MAGPIE_BASE_URL = 'http://127.0.0.1:3425/v1';
    process.env.MAGPIE_MODEL = 'gpt-5-mini';
    const { app, connection, post, devices, scheduler } = await harness(context, [deviceRow(udid)]);
    try {
        const saved = await post(`/plugins/local.x/devices/${udid}/save`, strategyBody());
        assert.equal(saved.statusCode, 200);

        const verify = await post(`/plugins/local.x/devices/${udid}/verify`, {});
        assert.equal(verify.statusCode, 200);
        assert.match(verify.body, /校验任务已排队/);
        const verifyTask = scheduler.schedules.at(-1);
        assert.equal(verifyTask?.deviceUdid, udid);
        assert.equal(verifyTask?.taskType, 'x-verify');
        assert.deepEqual(verifyTask?.timing, { kind: 'now' });

        const blocked = await post(`/plugins/local.x/devices/${udid}/enable`, {});
        assert.equal(blocked.statusCode, 409);
        assert.match(blocked.body, /登录账号还没有校验/);
        const accountIdValue = await accountId(connection, udid);
        const paused = await connection.pool.query<{ status: string }>(
            `select status from scheduler.x_workers where account_id = $1`, [accountIdValue],
        );
        assert.equal(paused.rows[0]?.status, 'paused');

        const pausedRun = await post(`/plugins/local.x/devices/${udid}/run`, {});
        assert.equal(pausedRun.statusCode, 409);
        assert.match(pausedRun.body, /先点“启用自动运营”/);

        await verifyDevice(devices, udid);
        const enabled = await post(`/plugins/local.x/devices/${udid}/enable`, {});
        assert.equal(enabled.statusCode, 200);
        assert.match(enabled.body, /已启用自动运营/);
        const sessions = scheduler.schedules.filter((row) => row.taskType === 'x-session');
        assert.equal(sessions.length, 2);
        assert.deepEqual(sessions.map((row) => row.deviceUdid), [udid, udid]);
        for (const row of sessions) {
            assert.equal(row.pluginId, 'local.x');
            assert.equal(row.taskVersion, 1);
            const duration = (row.payload as { durationMinutes: number }).durationMinutes;
            assert.ok(duration >= 35 && duration <= 55, `duration ${duration} outside strategy range`);
            assert.equal(row.runWindowMinutes, duration + 10);
            assert.equal((row.payload as { mode: string }).mode, 'auto');
            assert.equal((row.payload as { configRevision: number }).configRevision, 1);
            assert.equal((row.timing as { kind: string }).kind, 'daily');
            assert.equal((row.timing as { timezone: string }).timezone, 'Asia/Shanghai');
        }
        assert.deepEqual(sessions.map((row) => (row.timing as { localTime: string }).localTime), ['09:00', '16:30']);
        const enabledRow = await connection.pool.query<{ status: string }>(
            `select status from scheduler.x_workers where account_id = $1`, [accountIdValue],
        );
        assert.equal(enabledRow.rows[0]?.status, 'enabled');
        const autopilot = devices()[0]?.pluginData['local.x']?.autopilot as { scheduleIds: string[] };
        assert.deepEqual(autopilot.scheduleIds, sessions.map((row) => row.id));

        const run = await post(`/plugins/local.x/devices/${udid}/run`, {});
        assert.equal(run.statusCode, 200);
        assert.match(run.body, /已排队一场自动运营/);
        const manual = scheduler.schedules.at(-1);
        assert.equal(manual?.taskType, 'x-session');
        assert.equal(manual?.deviceUdid, udid);
        const manualPayload = manual?.payload as { durationMinutes: number; mode: string; manual?: boolean };
        assert.ok(manualPayload.durationMinutes >= 35 && manualPayload.durationMinutes <= 55);
        assert.equal(manualPayload.mode, 'auto');
        assert.equal(manualPayload.manual, true);
        assert.deepEqual(manual?.timing, { kind: 'now' });

        scheduler.setExecutions([{ pluginId: 'local.x', taskType: 'x-session', status: 'running' }]);
        const busy = await post(`/plugins/local.x/devices/${udid}/run`, {});
        assert.equal(busy.statusCode, 409);
        assert.match(busy.body, /已有一场自动运营/);
        scheduler.setExecutions([]);

        const browse = await post(`/plugins/local.x/devices/${udid}/browse`, {});
        assert.equal(browse.statusCode, 200);
        const browseTask = scheduler.schedules.at(-1);
        assert.equal(browseTask?.taskType, 'x-browse');
        assert.equal(browseTask?.deviceUdid, udid);
        assert.deepEqual(browseTask?.payload, { durationMinutes: 10 });

        scheduler.setExecutions([
            { pluginId: 'local.x', taskType: 'x-session', status: 'running' },
            { pluginId: 'local.x', taskType: 'x-browse', status: 'queued' },
            { pluginId: 'other.plugin', taskType: 'other-task', status: 'running' },
        ]);
        const pause = await post(`/plugins/local.x/devices/${udid}/pause`, {});
        assert.equal(pause.statusCode, 200);
        assert.match(pause.body, /已暂停/);
        assert.match(pause.body, /取消了 1 个排队任务/);
        assert.match(pause.body, /正在停止 1 个进行中的任务/);
        assert.deepEqual(scheduler.cleared, [{ deviceUdid: udid, filter: { pluginId: 'local.x' } }]);
        assert.deepEqual(scheduler.cancelled.sort(), sessions.map((row) => row.id).sort());
        for (const row of sessions) assert.equal(row.status, 'cancelled');
        const afterPause = devices()[0]?.pluginData['local.x']?.autopilot as { scheduleIds: string[] };
        assert.deepEqual(afterPause.scheduleIds, []);
        const pausedRow = await connection.pool.query<{ status: string }>(
            `select status from scheduler.x_workers where account_id = $1`, [accountIdValue],
        );
        assert.equal(pausedRow.rows[0]?.status, 'paused');
    } finally {
        if (previous.baseUrl === undefined) delete process.env.MAGPIE_BASE_URL;
        else process.env.MAGPIE_BASE_URL = previous.baseUrl;
        if (previous.model === undefined) delete process.env.MAGPIE_MODEL;
        else process.env.MAGPIE_MODEL = previous.model;
        await cleanup(connection, udid);
    }
});

test('enable refuses missing composer verification or app version without scheduling', async (context) => {
    const udid = `real-noverify-${crypto.randomUUID()}`;
    const { connection, post, devices, scheduler } = await harness(context, [deviceRow(udid)]);
    try {
        const saved = await post(`/plugins/local.x/devices/${udid}/save`, strategyBody());
        assert.equal(saved.statusCode, 200);
        const now = new Date().toISOString();
        const current = devices()[0]!.pluginData['local.x'] as Record<string, unknown>;
        const cases = [
            { verification: { appVersion: '11.2', handle: { verifiedAt: now } }, message: '发帖器还没有校验' },
            {
                verification: { handle: { verifiedAt: now }, composer: { verifiedAt: now } },
                message: '还没有记录 X 应用版本，先点“校验登录账号”',
            },
        ];
        for (const entry of cases) {
            current.verification = entry.verification;
            const response = await post(`/plugins/local.x/devices/${udid}/enable`, {});
            assert.equal(response.statusCode, 409);
            assert.ok(response.body.includes(entry.message));
        }
        assert.equal(scheduler.schedules.length, 0);
        assert.deepEqual(scheduler.cancelled, []);
        const id = await accountId(connection, udid);
        const row = await connection.pool.query<{ status: string }>(
            `select status from scheduler.x_workers where account_id = $1`, [id],
        );
        assert.equal(row.rows[0]?.status, 'paused');
    } finally {
        await cleanup(connection, udid);
    }
});

test('device actions refuse disconnected devices and unsaved configs before scheduling', async (context) => {
    const offline = `real-offline-${crypto.randomUUID()}`;
    const fresh = `real-fresh-${crypto.randomUUID()}`;
    const offlineDevice = deviceRow(offline);
    offlineDevice.disabled = true;
    const { scheduler, post } = await harness(context, [offlineDevice, deviceRow(fresh)]);

    for (const action of ['enable', 'run', 'browse']) {
        const response = await post(`/plugins/local.x/devices/${offline}/${action}`, {});
        assert.equal(response.statusCode, 409, action);
        assert.match(response.body, /设备已断开/, action);
    }
    for (const action of ['enable', 'run']) {
        const response = await post(`/plugins/local.x/devices/${fresh}/${action}`, {});
        assert.equal(response.statusCode, 409, action);
        assert.match(response.body, /还没有保存 X 配置/, action);
    }
    const verify = await post(`/plugins/local.x/devices/${fresh}/verify`, {});
    assert.equal(verify.statusCode, 409);
    assert.match(verify.body, /先保存账号 handle/);
    assert.equal(scheduler.schedules.length, 0);
});

test('X device dialogs schedule only after device, config, verification, and confirmation gates', async (context) => {
    const udid = `real-fragments-${crypto.randomUUID()}`;
    const offline = `real-fragments-off-${crypto.randomUUID()}`;
    const offlineDevice = deviceRow(offline);
    offlineDevice.disabled = true;
    const { connection, post, devices, scheduler } = await harness(context, [deviceRow(udid), offlineDevice]);
    try {
        for (const route of ['browse-run', 'session-run', 'reply-run', 'post-run']) {
            const response = await post(`/api/devices/${offline}/x/fragments/${route}`, { scheduleKind: 'now' });
            assert.equal(response.statusCode, 409, route);
        }
        assert.equal(scheduler.schedules.length, 0);

        const browse = await post(`/api/devices/${udid}/x/fragments/browse-run`, {});
        assert.equal(browse.statusCode, 202);
        assert.equal(scheduler.schedules.length, 1);
        assert.equal(scheduler.schedules[0]?.taskType, 'x-browse');
        assert.equal(scheduler.schedules[0]?.payload.durationMinutes, 10);
        assert.deepEqual(scheduler.schedules[0]?.timing, { kind: 'now' });

        const browseDaily = await post(`/api/devices/${udid}/x/fragments/browse-run`, {
            durationMinutes: '25', scheduleKind: 'daily', localTime: '09:00',
            timezone: 'Asia/Shanghai', runWindowMinutes: '40',
        });
        assert.equal(browseDaily.statusCode, 202);
        assert.equal(scheduler.schedules.at(-1)?.payload.durationMinutes, 25);
        assert.deepEqual(scheduler.schedules.at(-1)?.timing, {
            kind: 'daily', localTime: '09:00', timezone: 'Asia/Shanghai',
        });
        assert.equal(scheduler.schedules.at(-1)?.runWindowMinutes, 40);

        const browseWeekly = await post(`/api/devices/${udid}/x/fragments/browse-run`, {
            durationMinutes: '20', scheduleKind: 'weekly', localTime: '18:30',
            weekdays: '1,3,3,0', timezone: 'Asia/Shanghai',
        });
        assert.equal(browseWeekly.statusCode, 202);
        assert.deepEqual(scheduler.schedules.at(-1)?.timing, {
            kind: 'weekly', localTime: '18:30', timezone: 'Asia/Shanghai', weekdays: [1, 3, 0],
        });

        const browseTooShort = await post(`/api/devices/${udid}/x/fragments/browse-run`, { durationMinutes: '5' });
        assert.equal(browseTooShort.statusCode, 400);
        assert.equal(scheduler.schedules.length, 3);

        for (const route of ['session-run', 'reply-run', 'post-run']) {
            const response = await post(`/api/devices/${udid}/x/fragments/${route}`, { scheduleKind: 'now' });
            assert.equal(response.statusCode, 409, route);
        }
        assert.equal(scheduler.schedules.length, 3);

        assert.equal((await post(`/plugins/local.x/devices/${udid}/save`, strategyBody())).statusCode, 200);
        await verifyDevice(devices, udid);
        const id = await accountId(connection, udid);
        await connection.pool.query(`update scheduler.x_workers set status = 'enabled' where account_id = $1`, [id]);

        const daily = await post(`/api/devices/${udid}/x/fragments/post-run`, {
            scheduleKind: 'daily', localTime: '09:00', timezone: 'Asia/Shanghai', text: '每日一帖',
        });
        assert.equal(daily.statusCode, 400);

        const tooLong = await post(`/api/devices/${udid}/x/fragments/post-run`, { text: 'x'.repeat(281) });
        assert.equal(tooLong.statusCode, 400);
        assert.equal(scheduler.schedules.length, 3);

        const scheduledText = '  定时一帖\n第二行  ';
        const scheduled = await post(`/api/devices/${udid}/x/fragments/post-run`, {
            scheduleKind: 'daily', localTime: '09:00', timezone: 'Asia/Shanghai',
            recurringPublishConfirmed: 'on', text: scheduledText, runWindowMinutes: '45',
        });
        assert.equal(scheduled.statusCode, 202);
        assert.deepEqual(scheduler.schedules.at(-1)?.timing, {
            kind: 'daily', localTime: '09:00', timezone: 'Asia/Shanghai',
        });
        assert.equal(scheduler.schedules.at(-1)?.runWindowMinutes, 45);
        assert.equal(scheduler.schedules.at(-1)?.payload.text, scheduledText);

        const exact = '  第一行\n第二行  ';
        const created = await post(`/api/devices/${udid}/x/fragments/post-run`, { text: exact });
        assert.equal(created.statusCode, 202);
        const postTask = scheduler.schedules.at(-1);
        assert.equal(postTask?.taskType, 'x-post');
        assert.equal(postTask?.payload.text, exact);
        assert.deepEqual(postTask?.timing, { kind: 'now' });

        const session = await post(`/api/devices/${udid}/x/fragments/session-run`, {});
        assert.equal(session.statusCode, 202);
        const sessionTask = scheduler.schedules.at(-1);
        assert.equal(sessionTask?.taskType, 'x-session');
        assert.equal(sessionTask?.payload.mode, 'auto');
        assert.equal(sessionTask?.payload.manual, true);

        const sessionCustom = await post(`/api/devices/${udid}/x/fragments/session-run`, { durationMinutes: '30' });
        assert.equal(sessionCustom.statusCode, 202);
        assert.equal(scheduler.schedules.at(-1)?.payload.durationMinutes, 30);

        const sessionTooShort = await post(`/api/devices/${udid}/x/fragments/session-run`, { durationMinutes: '5' });
        assert.equal(sessionTooShort.statusCode, 400);
        assert.equal(scheduler.schedules.length, 7);

        const savedX = structuredClone(devices()[0]!.pluginData['local.x']);
        const liveX = devices()[0]!.pluginData['local.x'] as { verification?: Record<string, unknown> };
        delete liveX.verification?.reply;
        const replyUnverified = await post(`/api/devices/${udid}/x/fragments/reply-run`, { text: '同意' });
        assert.equal(replyUnverified.statusCode, 409);
        devices()[0]!.pluginData['local.x'] = savedX;
        assert.equal(scheduler.schedules.length, 7);

        const replyTarget = '  原帖第一行\n原帖第二行  ';
        const replyText = '  同意\n说得好  ';
        const reply = await post(`/api/devices/${udid}/x/fragments/reply-run`, {
            targetText: replyTarget, text: replyText,
        });
        assert.equal(reply.statusCode, 202);
        const replyTask = scheduler.schedules.at(-1);
        assert.equal(replyTask?.taskType, 'x-reply');
        assert.equal(replyTask?.payload.targetText, replyTarget);
        assert.equal(replyTask?.payload.text, replyText);
        assert.deepEqual(replyTask?.timing, { kind: 'now' });

        const replyTooLong = await post(`/api/devices/${udid}/x/fragments/reply-run`, { text: 'x'.repeat(281) });
        assert.equal(replyTooLong.statusCode, 400);
        assert.equal(scheduler.schedules.length, 8);
    } finally {
        await cleanup(connection, udid);
        await cleanup(connection, offline);
    }
});

test('enable refuses an unready model and pauses on rebuild failure; run refuses a queued session', async (context) => {
    const udid = `real-gates-${crypto.randomUUID()}`;
    const previous = {
        baseUrl: process.env.MAGPIE_BASE_URL,
        model: process.env.MAGPIE_MODEL,
    };
    process.env.MAGPIE_BASE_URL = 'http://127.0.0.1:3425/v1';
    process.env.MAGPIE_MODEL = 'gpt-5-mini';
    const { connection, post, devices, scheduler } = await harness(context, [deviceRow(udid)]);
    try {
        assert.equal((await post(`/plugins/local.x/devices/${udid}/save`, strategyBody())).statusCode, 200);
        await verifyDevice(devices, udid);
        const id = await accountId(connection, udid);

        delete process.env.MAGPIE_BASE_URL;
        const unready = await post(`/plugins/local.x/devices/${udid}/enable`, {});
        assert.equal(unready.statusCode, 409);
        assert.match(unready.body, /模型入口还没就绪/);
        process.env.MAGPIE_BASE_URL = 'http://127.0.0.1:3425/v1';

        const savedBlob = structuredClone(devices()[0]!.pluginData['local.x']!);
        devices()[0]!.pluginData['local.x'] = 'garbage' as unknown as typeof savedBlob;
        const dirty = await post(`/plugins/local.x/devices/${udid}/enable`, {});
        assert.equal(dirty.statusCode, 409);
        assert.match(dirty.body, /X 配置不完整/);
        devices()[0]!.pluginData['local.x'] = savedBlob;

        await connection.pool.query(`update scheduler.x_workers set status = 'enabled' where account_id = $1`, [id]);
        scheduler.setExecutions([{ pluginId: 'local.x', taskType: 'x-session', status: 'queued' }]);
        const queued = await post(`/plugins/local.x/devices/${udid}/run`, {});
        assert.equal(queued.statusCode, 409);
        assert.match(queued.body, /已有一场自动运营/);
        scheduler.setExecutions([]);

        await connection.pool.query(`update scheduler.x_workers set status = 'paused' where account_id = $1`, [id]);
        scheduler.createTask = async () => { throw new Error('boom'); };
        const rebuild = await post(`/plugins/local.x/devices/${udid}/enable`, {});
        assert.equal(rebuild.statusCode, 500);
        assert.match(rebuild.body, /排期创建失败/);
        const row = await connection.pool.query<{ status: string; halt_reason: string | null }>(
            `select status, halt_reason from scheduler.x_workers where account_id = $1`, [id],
        );
        assert.equal(row.rows[0]?.status, 'paused');
        assert.equal(row.rows[0]?.halt_reason, 'schedule_rebuild_failed');
    } finally {
        if (previous.baseUrl === undefined) delete process.env.MAGPIE_BASE_URL;
        else process.env.MAGPIE_BASE_URL = previous.baseUrl;
        if (previous.model === undefined) delete process.env.MAGPIE_MODEL;
        else process.env.MAGPIE_MODEL = previous.model;
        await cleanup(connection, udid);
    }
});

test('typing in a strategy input refreshes its summary chip in seconds', () => {
    const panel = readFileSync(new URL('../static/x/device-panel.html', import.meta.url), 'utf8');
    const script = panel.match(/<script>([\s\S]*?)<\/script>/)?.[1];
    assert.ok(script);
    const listeners = new Map<string, (event: { target: unknown }) => void>();
    const browse = { textContent: '' };
    const fields = Object.fromEntries(Object.entries(strategyBody()).map(([name, value]) => [name, { value }]));
    const form = {
        elements: fields,
        matches: (selector: string) => selector === '#x-panel form[data-x-form="save"]',
        querySelector(selector: string) {
            if (selector === '[data-x-chip]') return browse;
            return selector === '[data-x-chip="browse"]' ? browse : null;
        },
    };
    const shell = {
        getAttribute: () => 'client-test-device',
        setAttribute() {},
        addEventListener() {},
        insertAdjacentHTML() {},
        querySelector: () => null,
    };
    runInNewContext(script, {
        window: {},
        document: {
            currentScript: null,
            getElementById: (id: string) => id === 'x-panel' ? shell : null,
            querySelectorAll: () => [form],
            addEventListener: (name: string, handler: (event: { target: unknown }) => void) => listeners.set(name, handler),
        },
        fetch: async () => ({ ok: true, text: async () => '<div id="x-panel-live"></div>' }),
    });
    const input = listeners.get('input');
    assert.ok(input, 'the panel must bind the input event');
    fields.restMin!.value = '6';
    input({ target: { ...fields.restMin, form } });
    assert.match(browse.textContent, /休息 6–15 秒/);
    assert.match(browse.textContent, /滑动 0\.9–2\.2 秒/);
    const summary = browse.textContent;
    input({ target: { form: { matches: () => false } } });
    assert.equal(browse.textContent, summary);
});

test('daily times stagger across farm seats', () => {
    const strategy = {
        preset: 'daytime' as const,
        window: { startHour: 9, endHour: 24, timezone: 'Asia/Shanghai' },
        session: { perDay: 2, durationMin: 35, durationMax: 55 },
        browse: {
            flickMinMs: 900, flickMaxMs: 2_200, boutMin: 8, boutMax: 20,
            restMinMs: 240_000, restMaxMs: 900_000, dwellMinMs: 1_500, dwellMaxMs: 8_000,
        },
        post: { cap: 3, probability: 0.25, maxChars: 280 },
        reply: { cap: 10, until: 0.45, maxChars: 280, minTargetConfidence: 0.7 },
        like: { cap: 25, until: 0.7 },
    };
    assert.deepEqual(dailySessionTimes(strategy), ['09:00', '16:30']);
    assert.deepEqual(dailySessionTimes(strategy, 15), ['09:15', '16:45']);
    assert.deepEqual(dailySessionTimes(strategy, 0), ['09:00', '16:30']);
    // A large fleet offset rotates within the window: 16:30 + 10h must not
    // become 02:30 the next morning.
    assert.deepEqual(dailySessionTimes(strategy, 600), ['19:00', '11:30']);
    assert.deepEqual(dailySessionTimes(strategy, 960), ['10:00', '17:30']);
});

test('reconciliation only closes an ambiguous tick and never enables the worker', async (context) => {
    const udid = `real-reconcile-${crypto.randomUUID()}`;
    const { app, connection, post } = await harness(context, [deviceRow(udid)]);
    try {
        await post(`/plugins/local.x/devices/${udid}/save`, strategyBody());
        const id = await accountId(connection, udid);
        const day = shanghaiDay(new Date());
        const insert = async (outcome: string, quotaState: string, finishedAt: Date | null) => {
            const [row] = await connection.db.insert(xTicks).values({
                accountId: id,
                deviceUdid: udid,
                configRevision: 1,
                bindingVersion: 1,
                scheduledFor: new Date(),
                stage: outcome === 'ambiguous' ? 'intent_recorded' : 'completed',
                action: 'post',
                outcome,
                quotaState,
                quotaDay: day,
                generatedText: '生成的帖子',
                readbackText: '生成的帖子',
                finishedAt,
            }).returning();
            assert.ok(row);
            return row;
        };

        const ambiguous = await insert('ambiguous', 'reserved', null);
        await connection.db.update(xWorkers).set({ status: 'halted', haltReason: 'unknown_send' })
            .where(eq(xWorkers.accountId, id));
        const badConclusion = await post(`/plugins/local.x/devices/${udid}/reconcile`, {
            tickId: ambiguous.id, conclusion: 'maybe', note: '看过了',
        });
        assert.equal(badConclusion.statusCode, 400);
        assert.match(badConclusion.body, /请选择核对结论/);
        const missingNote = await post(`/plugins/local.x/devices/${udid}/reconcile`, {
            tickId: ambiguous.id, conclusion: 'not_sent', note: '   ',
        });
        assert.equal(missingNote.statusCode, 400);
        assert.match(missingNote.body, /核对说明不能为空/);
        const unknown = await post(`/plugins/local.x/devices/${udid}/reconcile`, {
            tickId: crypto.randomUUID(), conclusion: 'not_sent', note: '看过了',
        });
        assert.equal(unknown.statusCode, 404);

        const notSent = await post(`/plugins/local.x/devices/${udid}/reconcile`, {
            tickId: ambiguous.id, conclusion: 'not_sent', note: '截图里没有这条帖子',
        });
        assert.equal(notSent.statusCode, 200);
        assert.match(notSent.body, /核对已保存/);
        const [released] = await connection.db.select().from(xTicks)
            .where(eq(xTicks.id, ambiguous.id));
        assert.equal(released?.quotaState, 'released');
        assert.equal(released?.resolution, 'not_sent');
        assert.equal(released?.outcome, 'ambiguous');
        assert.ok(released?.finishedAt instanceof Date);
        const [paused] = await connection.db.select().from(xWorkers).where(eq(xWorkers.accountId, id));
        assert.equal(paused?.status, 'paused');
        assert.equal(paused?.haltReason, null);
        const events = await connection.db.select().from(xEvents)
            .where(eq(xEvents.tickId, ambiguous.id));
        assert.equal(events.length, 1);
        assert.equal(events[0]?.eventType, 'reconcile');
        assert.equal(events[0]?.conclusion, 'not_sent');
        assert.equal(events[0]?.note, '截图里没有这条帖子');

        const again = await post(`/plugins/local.x/devices/${udid}/reconcile`, {
            tickId: ambiguous.id, conclusion: 'sent_elsewhere', note: '重复核对',
        });
        assert.equal(again.statusCode, 409);
        assert.match(again.body, /已经有结论/);

        const sent = await insert('sent', 'counted', new Date());
        const nonAmbiguous = await post(`/plugins/local.x/devices/${udid}/reconcile`, {
            tickId: sent.id, conclusion: 'not_sent', note: '不该能核对',
        });
        assert.equal(nonAmbiguous.statusCode, 409);

        const second = await insert('ambiguous', 'reserved', null);
        const elsewhere = await post(`/plugins/local.x/devices/${udid}/reconcile`, {
            tickId: second.id, conclusion: 'sent_elsewhere', note: '在主页看到了',
        });
        assert.equal(elsewhere.statusCode, 200);
        const [counted] = await connection.db.select().from(xTicks)
            .where(eq(xTicks.id, second.id));
        assert.equal(counted?.quotaState, 'counted');
        assert.equal(counted?.resolution, 'sent_elsewhere');
        assert.equal(counted?.outcome, 'ambiguous');
        assert.equal(counted?.quotaDay, day);

        const worker = await connection.pool.query<{ status: string }>(
            `select status from scheduler.x_workers where account_id = $1`, [id],
        );
        assert.equal(worker.rows[0]?.status, 'paused');

        // Reconciliation must close the open tick so the unique partial index
        // releases and the next action can reserve a fresh slot.
        const [session] = await connection.db.insert(xSessions).values({
            accountId: id, configRevision: 1,
        }).returning();
        assert.ok(session);
        const reservedAgain = await createDatabaseXSessionStore(connection.db).reserveAction({
            sessionId: session.id, accountId: id, deviceUdid: udid,
            action: 'like', cap: 1, now: new Date(),
        });
        assert.ok(reservedAgain, 'reconcile 后必须能重新预留配额');
    } finally {
        await cleanup(connection, udid);
    }
});

test('overview hides fake accounts and panel routes refuse fake udids', async (context) => {
    const udid = `real-visible-${crypto.randomUUID()}`;
    const fake = `fake:${crypto.randomUUID()}`;
    const { app, connection, post } = await harness(context, [
        deviceRow(udid, 'Farm 1'),
        { udid: fake, name: 'Ghost', pluginData: { 'local.x': { expectedHandle: 'ghost-device' } } },
    ]);
    try {
        await post(`/plugins/local.x/devices/${udid}/save`, strategyBody({ expectedHandle: '@visible' }));
        const fakeHandle = `ghost-${crypto.randomUUID()}`;
        const [fakeAccount] = await connection.db.insert(xAccounts).values({
            deviceUdid: fake, expectedHandle: fakeHandle,
        }).returning();
        assert.ok(fakeAccount);
        await connection.db.insert(xWorkers).values({ accountId: fakeAccount.id, configRevision: 1, status: 'enabled' });

        const page = await inject(app, { method: 'GET', url: '/plugins/local.x/workers' });
        assert.equal(page.statusCode, 200);
        assert.match(page.body, /@visible/);
        assert.equal(page.body.includes(fakeHandle), false);
        assert.equal(page.body.includes(fake), false);
        assert.doesNotMatch(page.body, /假机/);

        const panel = await inject(app, { method: 'GET', url: `/plugins/local.x/devices/${encodeURIComponent(fake)}/panel` });
        assert.equal(panel.statusCode, 404);
    } finally {
        await connection.pool.query(`delete from scheduler.x_workers where account_id in (select id from scheduler.x_accounts where device_udid = $1)`, [fake]);
        await connection.pool.query(`delete from scheduler.x_config_versions where account_id in (select id from scheduler.x_accounts where device_udid = $1)`, [fake]);
        await connection.pool.query(`delete from scheduler.x_accounts where device_udid = $1`, [fake]);
        await cleanup(connection, udid);
    }
});

test('model settings stay in env and never echo the key', async (context) => {
    const { app, connection, post } = await harness(context);
    const directory = mkdtempSync(join(tmpdir(), 'x-route-model-'));
    const file = join(directory, 'env');
    const secret = `sk-unit-${crypto.randomUUID()}`;
    const previous = {
        file: process.env.X_MODEL_ENV_FILE,
        baseUrl: process.env.DEEPSEEK_BASE_URL,
        key: process.env.DEEPSEEK_API_KEY,
        model: process.env.DEEPSEEK_MODEL,
        active: process.env.X_ACTIVE_PROVIDER,
    };
    process.env.X_MODEL_ENV_FILE = file;
    try {
        const saved = await post('/plugins/local.x/settings', {
            provider: 'deepseek',
            baseUrl: 'https://api.deepseek.com/v1',
            apiKey: secret,
            model: 'deepseek-chat',
        });
        assert.equal(saved.statusCode, 200);
        assert.match(saved.body, /模型已保存/);
        assert.equal(saved.body.includes(secret), false);
        assert.match(saved.body, /DeepSeek已齐/);
        const written = readFileSync(file, 'utf8');
        assert.match(written, new RegExp(`DEEPSEEK_API_KEY=${secret}`));
        assert.match(written, /X_ACTIVE_PROVIDER=deepseek/);
        assert.equal(process.env.X_ACTIVE_PROVIDER, 'deepseek');

        const state = await inject(app, { method: 'GET', url: '/plugins/local.x/devices/unknown/state' });
        assert.equal(state.statusCode, 404);
    } finally {
        if (previous.file === undefined) delete process.env.X_MODEL_ENV_FILE;
        else process.env.X_MODEL_ENV_FILE = previous.file;
        for (const [name, value] of [
            ['DEEPSEEK_BASE_URL', previous.baseUrl],
            ['DEEPSEEK_API_KEY', previous.key],
            ['DEEPSEEK_MODEL', previous.model],
            ['X_ACTIVE_PROVIDER', previous.active],
        ] as const) {
            if (value === undefined) delete process.env[name];
            else process.env[name] = value;
        }
        rmSync(directory, { recursive: true, force: true });
        await connection.pool.query('select 1');
    }
});

test('the X queue stores exact text, schedules drains only while enabled, and cancels by device', async (context) => {
    const udid = `real-queue-${crypto.randomUUID()}`;
    const handle = `@q${crypto.randomUUID().replace(/-/g, '').slice(0, 10)}`;
    const { app, connection, scheduler, devices, post } = await harness(context, [deviceRow(udid)]);
    const postJson = (url: string, body: Record<string, unknown>) => inject(app, {
        method: 'POST',
        url,
        headers: { 'content-type': 'application/json' },
        payload: JSON.stringify(body),
    });
    try {
        const saved = await post(`/plugins/local.x/devices/${udid}/save`, strategyBody({ expectedHandle: handle }));
        assert.equal(saved.statusCode, 200);
        await verifyDevice(devices, udid);

        const paused = await postJson(`/plugins/local.x/devices/${udid}/queue/auto`, { enabled: true, frequency: 'production' });
        assert.equal(paused.statusCode, 409);
        assert.match(paused.body, /运营还没启用/);

        const exact = '  第一条原文\n第二行  ';
        const added = await postJson(`/plugins/local.x/devices/${udid}/queue/items`, { text: exact });
        assert.equal(added.statusCode, 201);
        const created = JSON.parse(added.body) as { id: string; text: string };
        assert.equal(created.text, exact);

        const queue = await inject(app, { method: 'GET', url: `/plugins/local.x/devices/${udid}/queue` });
        assert.equal(queue.statusCode, 200);
        const state = JSON.parse(queue.body) as {
            saved: boolean; enabled: boolean; items: Array<{ text: string }>;
        };
        assert.equal(state.saved, true);
        assert.equal(state.enabled, false);
        assert.equal(state.items.length, 1);
        assert.equal(state.items[0]?.text, exact);

        await connection.pool.query(
            `update scheduler.x_workers set status = 'enabled' where account_id =
                (select id from scheduler.x_accounts where device_udid = $1)`,
            [udid],
        );
        const auto = await postJson(`/plugins/local.x/devices/${udid}/queue/auto`, { enabled: true, frequency: 'production' });
        assert.equal(auto.statusCode, 200);
        const autoBody = JSON.parse(auto.body) as { enabled: boolean; scheduleIds: string[] };
        assert.equal(autoBody.enabled, true);
        assert.equal(autoBody.scheduleIds.length, 4);
        assert.equal(scheduler.schedules.filter((row) => row.taskType === 'x-queue-drain').length, 4);
        const stored = devices()[0]?.pluginData['local.x']?.postQueue as { enabled?: boolean } | undefined;
        assert.equal(stored?.enabled, true);

        const checkNow = await postJson(`/plugins/local.x/devices/${udid}/queue/check-now`, {});
        assert.equal(checkNow.statusCode, 202);

        const removed = await inject(app, {
            method: 'DELETE',
            url: `/plugins/local.x/devices/${udid}/queue/items/${created.id}`,
        });
        assert.equal(removed.statusCode, 200);
        const after = await inject(app, { method: 'GET', url: `/plugins/local.x/devices/${udid}/queue` });
        assert.equal((JSON.parse(after.body) as { items: unknown[] }).items.length, 0);
    } finally {
        await cleanup(connection, udid);
    }
});

test('device state JSON carries counts and verification but no secrets', async (context) => {
    const udid = `real-state-${crypto.randomUUID()}`;
    const { app, connection, post, devices } = await harness(context, [deviceRow(udid)]);
    try {
        await post(`/plugins/local.x/devices/${udid}/save`, strategyBody());
        await verifyDevice(devices, udid);
        const response = await inject(app, { method: 'GET', url: `/plugins/local.x/devices/${udid}/state` });
        assert.equal(response.statusCode, 200);
        const body = JSON.parse(response.body) as Record<string, unknown>;
        assert.equal(body.udid, udid);
        assert.equal(body.saved, true);
        assert.equal(body.status, 'paused');
        assert.equal(body.configRevision, 1);
        assert.deepEqual(body.caps, { post: 3, comment: 10, like: 25 });
        assert.deepEqual(body.counts, { post: 0, comment: 0, like: 0 });
        assert.equal((body.verification as { appVersion?: string }).appVersion, '11.2');
        assert.equal(JSON.stringify(body).includes('apiKey'), false);
        assert.equal(JSON.stringify(body).includes('sk-'), false);
    } finally {
        await cleanup(connection, udid);
    }
});

test('reconcile UI shows the real action and source, publication readback only, and preselects nothing', async (context) => {
    const quoteUdid = `real-reconcile-quote-${crypto.randomUUID()}`;
    const likeUdid = `real-reconcile-like-${crypto.randomUUID()}`;
    const deleteUdid = `real-reconcile-delete-${crypto.randomUUID()}`;
    const { app, connection, post } = await harness(context, [
        deviceRow(quoteUdid, 'Quote'),
        deviceRow(likeUdid, 'Like'),
        deviceRow(deleteUdid, 'Delete'),
    ]);
    try {
        const insertTick = async (udid: string, action: string, evidence: JsonObject,
            generatedText: string, readbackText: string) => {
            const saved = await post(`/plugins/local.x/devices/${udid}/save`,
                strategyBody({ expectedHandle: `@${action}${udid.slice(-6)}` }));
            assert.equal(saved.statusCode, 200, saved.body);
            const id = await accountId(connection, udid);
            const executionId = crypto.randomUUID();
            await connection.pool.query(
                `insert into scheduler.executions
                    (id, device_udid, plugin_id, task_type, task_version, payload, scheduled_for, deadline_at)
                 values ($1, $2, 'local.x', 'x-page-action', 1, '{}'::jsonb, now(), now() + interval '1 hour')`,
                [executionId, udid],
            );
            const intentAt = new Date('2026-12-30T01:02:03.000Z');
            const [tick] = await connection.db.insert(xTicks).values({
                accountId: id,
                deviceUdid: udid,
                executionId,
                configRevision: 1,
                bindingVersion: 1,
                scheduledFor: intentAt,
                stage: 'intent_recorded',
                action,
                outcome: 'ambiguous',
                quotaState: 'reserved',
                quotaDay: shanghaiDay(new Date()),
                targetFingerprint: `fp-${udid}`,
                evidence,
                generatedText,
                readbackText,
                intentAt,
                startedAt: intentAt,
            }).returning();
            assert.ok(tick);
            return { id, executionId, tickId: tick.id };
        };

        const quote = await insertTick(quoteUdid, 'post', { action: 'quote', source: 'detail' }, '引用文案', '引用文案');
        const like = await insertTick(likeUdid, 'like', { action: 'like', source: 'detail' }, '不应展示', '不应展示');
        const deletion = await insertTick(deleteUdid, 'post', { action: 'delete', source: 'self' }, '不应展示', '不应展示');

        const quotePanel = await inject(app, { method: 'GET', url: `/plugins/local.x/devices/${quoteUdid}/panel` });
        assert.equal(quotePanel.statusCode, 200);
        assert.match(quotePanel.body, /<strong>引用转帖<\/strong>/);
        assert.match(quotePanel.body, /<code>quote<\/code>/);
        assert.match(quotePanel.body, /来源 详情页 <code>detail<\/code>/);
        assert.equal(quotePanel.body.includes('<strong>发帖</strong>'), false);
        assert.match(quotePanel.body, new RegExp(`执行号 <code>${quote.executionId.slice(0, 8)}…</code>`));
        assert.match(quotePanel.body, /意图时间/);
        assert.match(quotePanel.body, /<span>提交文案<\/span>引用文案/);
        assert.match(quotePanel.body, /<span>提交前回读<\/span>引用文案/);
        assert.match(quotePanel.body, /文案和提交前回读仅记录输入，不能证明发送成功。/);
        assert.match(quotePanel.body, /<option value="" selected disabled>请选择核对结论<\/option>/);
        assert.match(quotePanel.body, /<option value="not_sent">确认未发送<\/option>/);
        assert.equal(/<option value="not_sent"[^>]*selected/.test(quotePanel.body), false);
        assert.match(quotePanel.body, /<option value="sent_elsewhere">确认已发送<\/option>/);

        const likePanel = await inject(app, { method: 'GET', url: `/plugins/local.x/devices/${likeUdid}/panel` });
        assert.equal(likePanel.statusCode, 200);
        assert.match(likePanel.body, /<strong>点赞<\/strong>/);
        assert.match(likePanel.body, /<code>like<\/code>/);
        assert.match(likePanel.body, /来源 详情页 <code>detail<\/code>/);
        assert.equal(likePanel.body.includes('提交文案'), false);
        assert.equal(likePanel.body.includes('提交前回读'), false);
        assert.equal(likePanel.body.includes('文案和提交前回读仅记录输入'), false);
        assert.match(likePanel.body, /<option value="not_sent">确认操作未生效<\/option>/);
        assert.match(likePanel.body, /<option value="sent_elsewhere">确认操作已生效<\/option>/);

        const deletePanel = await inject(app, { method: 'GET', url: `/plugins/local.x/devices/${deleteUdid}/panel` });
        assert.equal(deletePanel.statusCode, 200);
        assert.match(deletePanel.body, /<strong>删除<\/strong>/);
        assert.match(deletePanel.body, /<code>delete<\/code>/);
        assert.match(deletePanel.body, /来源 本人帖子页 <code>self<\/code>/);
        assert.equal(deletePanel.body.includes('提交文案'), false);
        assert.equal(deletePanel.body.includes('提交前回读'), false);
        assert.equal(deletePanel.body.includes('<strong>发帖</strong>'), false);

        const quoteState = JSON.parse((await inject(app, {
            method: 'GET', url: `/plugins/local.x/devices/${quoteUdid}/state`,
        })).body) as { ambiguous: Array<Record<string, unknown>> };
        assert.deepEqual(quoteState.ambiguous, [{
            id: quote.tickId,
            action: 'post',
            generatedText: '引用文案',
            readbackText: '引用文案',
            createdAt: quoteState.ambiguous[0]?.createdAt,
            uiAction: 'quote',
            source: 'detail',
            executionIdPrefix: quote.executionId.slice(0, 8),
            intentAt: '2026-12-30T01:02:03.000Z',
        }]);
        const likeState = JSON.parse((await inject(app, {
            method: 'GET', url: `/plugins/local.x/devices/${likeUdid}/state`,
        })).body) as { ambiguous: Array<Record<string, unknown>> };
        assert.equal(likeState.ambiguous[0]?.uiAction, 'like');
        assert.equal(likeState.ambiguous[0]?.source, 'detail');
        assert.equal(likeState.ambiguous[0]?.generatedText, null);
        assert.equal(likeState.ambiguous[0]?.readbackText, null);
        const deleteState = JSON.parse((await inject(app, {
            method: 'GET', url: `/plugins/local.x/devices/${deleteUdid}/state`,
        })).body) as { ambiguous: Array<Record<string, unknown>> };
        assert.equal(deleteState.ambiguous[0]?.uiAction, 'delete');
        assert.equal(deleteState.ambiguous[0]?.source, 'self');
        assert.equal(deleteState.ambiguous[0]?.executionIdPrefix, deletion.executionId.slice(0, 8));
        assert.equal(deleteState.ambiguous[0]?.generatedText, null);
        assert.equal(deleteState.ambiguous[0]?.readbackText, null);
    } finally {
        await cleanup(connection, quoteUdid);
        await cleanup(connection, likeUdid);
        await cleanup(connection, deleteUdid);
    }
});
