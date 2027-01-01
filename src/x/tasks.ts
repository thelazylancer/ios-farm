/**
 * `local.x` TaskDefinitions. Every write is a device task on the scheduler's
 * per-device queue. Legacy operations use Appium; manual page actions use iph
 * and the same database ledger without starting an automatic session.
 *
 * Retry limit is always 0. A post/reply that cannot prove its readback or
 * whose send result is unknown must never be automatically repeated.
 */

import { eq } from 'drizzle-orm';

import { createDatabaseConnection, type DatabaseConnection } from '../database/client.js';
import { xWorkers } from '../database/schema.js';
import { loadRegisteredDevices, mutateRegisteredDevices } from '../devices/registry.js';
import type { TaskDefinition, TaskExecutionContext, TaskValidationContext } from '../plugin.js';
import type { JsonObject, JsonValue, TaskExecutionResult } from '../types.js';
import { X_MAX_CHARS_LIMIT, parseXDeviceConfig } from './config.js';
import {
    X_PLUGIN_ID,
    X_TASKS,
    type XBrowsePayload,
    type XDeviceConfig,
    type XDriver,
    type XPostPayload,
    type XQueuePayload,
    type XReplyPayload,
    type XSessionPayload,
    type XSessionStore,
    type XVerificationResult,
    type XVerifyPayload,
} from './contracts.js';
import { driverAllowsWrites, type XActionRunResult } from './device/actions.js';
import { createAppiumXDriver, installedXAppVersion } from './device/appium-driver.js';
import { xLocators } from './device/locators.js';
import { runXPostAction } from './device/post.js';
import { runXReplyAction } from './device/reply.js';
import { runXSession, verifyXAccount } from './device/session.js';
import { verifyXDevice } from './device/verify.js';
import { readHostIphVerification, runManualPageAction, type ManualDetailVisits } from './manual-task.js';
import { isPageWrite, parsePageCommand, type PageCommand } from './page-command.js';
import {
    claimNextXQueueItem,
    completeXQueueItem,
    createDatabaseXSessionStore,
    failXQueueItem,
    hasOpenXAction,
    loadDeviceAccount,
    loadDeviceConfigVersion,
    releaseXQueueItem,
    setOperatorStatus,
} from './store.js';

type StoredAccount = NonNullable<Awaited<ReturnType<typeof loadDeviceAccount>>>;

interface XTaskState {
    connection: DatabaseConnection;
    store: XSessionStore;
    account: StoredAccount;
}

interface XTaskEnvironment extends XTaskState {
    config: XDeviceConfig;
    driver: XDriver;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** The legacy installation probe is read-only but does not take an AbortSignal. */
async function manualXAppVersion(udid: string, signal: AbortSignal): Promise<string | null> {
    const bounded = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
    bounded.throwIfAborted();
    return new Promise((resolve, reject) => {
        const stop = () => reject(bounded.reason);
        bounded.addEventListener('abort', stop, { once: true });
        void installedXAppVersion(udid).then(resolve, reject).finally(() => bounded.removeEventListener('abort', stop));
    });
}

function objectPayload(value: JsonValue): Record<string, JsonValue> {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('X 任务参数必须是对象');
    return value as Record<string, JsonValue>;
}

function rejectUnknownKeys(raw: Record<string, JsonValue>, allowed: readonly string[]): void {
    for (const key of Object.keys(raw)) {
        if (!allowed.includes(key)) throw new Error(`X 任务不接受参数 ${key}`);
    }
}

function positiveRevision(value: JsonValue | undefined): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
        throw new Error('configRevision 必须是正整数');
    }
    return value;
}

function durationMinutes(value: JsonValue | undefined): number {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 10 || value > 90) {
        throw new Error('durationMinutes 必须是 10–90 的整数');
    }
    return value;
}

function optionalText(value: JsonValue | undefined, name: string): string | undefined {
    if (value === undefined) return undefined;
    if (typeof value !== 'string') throw new Error(`${name} 必须是文本`);
    if (value.length > X_MAX_CHARS_LIMIT) throw new Error(`${name} 超过 ${X_MAX_CHARS_LIMIT} 字`);
    return value;
}

function validateSessionPayload(value: JsonValue): XSessionPayload {
    const raw = objectPayload(value);
    rejectUnknownKeys(raw, ['configRevision', 'durationMinutes', 'mode', 'manual']);
    const mode = raw.mode;
    if (mode !== 'auto' && mode !== 'browse') throw new Error('mode 必须是 auto 或 browse');
    if (raw.manual !== undefined && typeof raw.manual !== 'boolean') throw new Error('manual 必须是布尔值');
    return {
        configRevision: positiveRevision(raw.configRevision),
        durationMinutes: durationMinutes(raw.durationMinutes),
        mode,
        ...(raw.manual === true ? { manual: true } : {}),
    };
}

function validateBrowsePayload(value: JsonValue): XBrowsePayload {
    const raw = objectPayload(value);
    rejectUnknownKeys(raw, ['durationMinutes']);
    return { durationMinutes: durationMinutes(raw.durationMinutes) };
}

function validatePostPayload(value: JsonValue, context: TaskValidationContext): XPostPayload {
    const raw = objectPayload(value);
    rejectUnknownKeys(raw, ['text', 'configRevision', 'recurringPublishConfirmed']);
    if (raw.recurringPublishConfirmed !== undefined && typeof raw.recurringPublishConfirmed !== 'boolean') {
        throw new Error('recurringPublishConfirmed 必须是布尔值');
    }
    const recurring = context.timingKind === 'daily' || context.timingKind === 'weekly';
    if (recurring && raw.recurringPublishConfirmed !== true) {
        throw new Error('定期发帖需要明确确认 recurringPublishConfirmed');
    }
    const text = optionalText(raw.text, 'text');
    return {
        configRevision: positiveRevision(raw.configRevision),
        ...(text !== undefined ? { text } : {}),
        ...(raw.recurringPublishConfirmed === true ? { recurringPublishConfirmed: true } : {}),
    };
}

function validateReplyPayload(value: JsonValue): XReplyPayload {
    const raw = objectPayload(value);
    rejectUnknownKeys(raw, ['targetText', 'text', 'configRevision']);
    const targetText = optionalText(raw.targetText, 'targetText');
    const text = optionalText(raw.text, 'text');
    return {
        configRevision: positiveRevision(raw.configRevision),
        ...(targetText !== undefined ? { targetText } : {}),
        ...(text !== undefined ? { text } : {}),
    };
}

function validateVerifyPayload(value: JsonValue): XVerifyPayload {
    const raw = objectPayload(value);
    rejectUnknownKeys(raw, []);
    return {};
}

function validateQueuePayload(value: JsonValue): XQueuePayload {
    const raw = objectPayload(value);
    rejectUnknownKeys(raw, ['configRevision']);
    return { configRevision: positiveRevision(raw.configRevision) };
}

function retryNone(): { retryLimit: number; retryDelaySeconds: number; retryBackoff: boolean } {
    return { retryLimit: 0, retryDelaySeconds: 0, retryBackoff: false };
}

/** Shared worker gate: legacy writes need enabled; one-shot page actions may run paused but never halted. */
export function xWorkerStatusError(status: string | undefined, requiresEnabled: boolean | 'manual'): string | undefined {
    if (requiresEnabled === false || requiresEnabled === 'manual' && (status === 'enabled' || status === 'paused')) return undefined;
    if (status === 'enabled') return undefined;
    return status === 'paused'
        ? 'X 运营已暂停，请在设备页重新启用'
        : 'X 运营已停止，请在设备页重新启用';
}

async function assertXWorkerReady(
    db: DatabaseConnection['db'],
    account: StoredAccount,
    requiresEnabled: boolean | 'manual',
    requiresCurrentRevision: boolean,
): Promise<void> {
    const [worker] = await db.select({ status: xWorkers.status, configRevision: xWorkers.configRevision }).from(xWorkers)
        .where(eq(xWorkers.accountId, account.accountId)).limit(1);
    const statusError = xWorkerStatusError(worker?.status, requiresEnabled);
    if (statusError) throw new Error(statusError);
    if (requiresCurrentRevision && worker?.configRevision !== account.configRevision) {
        throw new Error('X 配置已变化，任务作废');
    }
}

/** Resolve the bound account and pinned configuration before opening any device transport. */
async function withXTaskState(
    context: TaskExecutionContext,
    revision: number | undefined,
    body: (environment: XTaskState) => Promise<TaskExecutionResult>,
    requiresEnabled: boolean | 'manual',
    requiresCurrentRevision = false,
): Promise<TaskExecutionResult> {
    let connection: DatabaseConnection | undefined;
    try {
        context.signal.throwIfAborted();
        connection = createDatabaseConnection();
        const store = createDatabaseXSessionStore(connection.db);
        const account = revision === undefined
            ? await loadDeviceAccount(connection.db, context.device.udid)
            : await loadDeviceConfigVersion(connection.db, context.device.udid, revision);
        if (!account) throw new Error(revision === undefined ? '设备还没有绑定 X 账号' : '配置版本不存在，任务作废');

        await assertXWorkerReady(connection.db, account, requiresEnabled, requiresCurrentRevision);
        return await body({ connection, store, account });
    } catch (error) {
        const reason = errorMessage(error);
        await context.log(reason).catch(() => {});
        return { exitCode: 1, stopped: context.signal.aborted, error: reason };
    } finally {
        if (connection) await connection.close().catch(() => {});
    }
}

/** Only legacy Appium tasks merge the runtime locators and open an Appium session. */
async function withXDevice(
    context: TaskExecutionContext,
    revision: number | undefined,
    body: (environment: XTaskEnvironment) => Promise<TaskExecutionResult>,
    mode: 'operate' | 'verify' = 'operate',
    requiresEnabled = false,
): Promise<TaskExecutionResult> {
    return withXTaskState(context, revision, async (state) => {
        const { account } = state;

        // Only optional runtime fields come from devices.json. The pinned DB
        // snapshot supplies the required fields even when the device blob is sparse.
        const deviceData: JsonObject = context.devicePluginData
            && typeof context.devicePluginData === 'object'
            && !Array.isArray(context.devicePluginData)
            ? context.devicePluginData : {};
        const runtimeConfig = parseXDeviceConfig({
            expectedHandle: account.expectedHandle,
            personaText: account.config.personaText,
            strategy: account.config.strategy.preset,
            verification: deviceData.verification ?? null,
            coordinates: deviceData.coordinates ?? null,
            autopilot: deviceData.autopilot ?? null,
        });
        const config: XDeviceConfig = {
            ...account.config,
            expectedHandle: account.expectedHandle,
            verification: runtimeConfig.verification ?? {},
            ...(runtimeConfig.coordinates ? { coordinates: runtimeConfig.coordinates } : {}),
            ...(runtimeConfig.autopilot ? { autopilot: runtimeConfig.autopilot } : {}),
        };

        const installedVersion = await installedXAppVersion(context.device.udid);
        const driver = await createAppiumXDriver({
            udid: context.device.udid,
            appVersionVerified: installedVersion !== null && installedVersion === config.verification?.appVersion,
            verification: config.verification ?? {},
            locators: xLocators(config.coordinates),
            mode,
        });
        try {
            return await body({ ...state, config, driver });
        } finally {
            await driver.close().catch(() => {});
        }
    }, requiresEnabled);
}

async function haltWorker(
    context: TaskExecutionContext,
    connection: DatabaseConnection,
    accountId: string,
    reason: string | undefined,
): Promise<void> {
    try {
        await setOperatorStatus(connection.db, accountId, 'halted', reason);
    } catch (error) {
        await context.log(`写入设备暂停状态失败：${errorMessage(error)}`);
    }
}

function sessionResultToTaskResult(result: {
    outcome: 'completed' | 'stopped' | 'halted' | 'failed';
    reason?: string;
}): TaskExecutionResult {
    const succeeded = result.outcome === 'completed' || result.outcome === 'stopped';
    return {
        exitCode: succeeded ? 0 : 1,
        stopped: result.outcome === 'stopped',
        ...(succeeded ? {} : { error: result.reason ?? 'X 会话失败' }),
    };
}

function actionOutcomeToSession(
    action: XActionRunResult,
    aborted: boolean,
): 'completed' | 'stopped' | 'halted' | 'failed' {
    if (action.outcome === 'sent') return 'completed';
    if (action.halt || action.outcome === 'ambiguous') return 'halted';
    if (aborted) return 'stopped';
    return 'failed';
}

async function runSingleAction(
    context: TaskExecutionContext,
    environment: XTaskEnvironment,
    action: (runtime: Parameters<typeof runXPostAction>[0]) => Promise<XActionRunResult>,
    onActionStart?: () => void,
): Promise<TaskExecutionResult> {
    const { connection, store, account, config, driver } = environment;
    const now = () => new Date();
    const session = await store.startSession({
        accountId: account.accountId,
        executionId: context.executionId,
        configRevision: account.configRevision,
        now: now(),
    });
    const runtime = {
        driver,
        config,
        strategy: config.strategy,
        accountId: account.accountId,
        deviceUdid: context.device.udid,
        executionId: context.executionId,
        configRevision: account.configRevision,
        sessionId: session.sessionId,
        store,
        signal: context.signal,
        mode: 'auto' as const,
        log: context.log,
        now,
    };

    let result: XActionRunResult;
    try {
        // Same cold-start rule as sessions: a long-running X has wedged the
        // accessibility snapshot engine on this device. The action starts
        // against a fresh feed instead of minutes-slow element queries.
        await driver.relaunch();
        if (!driverAllowsWrites(driver)) {
            // Gate before any reservation/commit: an app upgrade disables
            // writes until x-verify records the new version.
            result = { outcome: 'skipped', reason: 'X 应用版本未校验或已变化，写操作已停用，请重新校验' };
        } else {
            const identity = await verifyXAccount(driver, config.expectedHandle);
            if (identity.ok) {
                onActionStart?.();
                result = await action(runtime);
            } else {
                result = { outcome: 'skipped', reason: identity.reason ?? '账号校验失败', halt: true };
            }
        }
    } catch (error) {
        const outcome = context.signal.aborted ? 'stopped' : 'failed';
        await store.finishSession({
            sessionId: session.sessionId,
            outcome,
            haltReason: errorMessage(error),
            now: now(),
        }).catch(async (storeError) => {
            await context.log(`写入 X 会话结果失败：${errorMessage(storeError)}`);
        });
        return { exitCode: 1, stopped: context.signal.aborted, error: errorMessage(error) };
    }

    const outcome = actionOutcomeToSession(result, context.signal.aborted);
    await store.finishSession({
        sessionId: session.sessionId,
        outcome,
        ...(result.reason ? { haltReason: result.reason } : {}),
        now: now(),
    }).catch(async (storeError) => {
        await context.log(`写入 X 会话结果失败：${errorMessage(storeError)}`);
    });
    await context.log(`X 单次动作：${result.outcome}${result.reason ? `（${result.reason}）` : ''}`);
    if (outcome === 'halted') {
        await haltWorker(context, connection, account.accountId, result.reason);
    }
    return sessionResultToTaskResult({ outcome, ...(result.reason ? { reason: result.reason } : {}) });
}

function missingComposerVerification(config: XDeviceConfig): string | undefined {
    return config.verification?.composer?.verifiedAt
        ? undefined
        : '发帖入口还没有在真机校验，请先在设备页运行 X 校验';
}

function missingReplyVerification(config: XDeviceConfig): string | undefined {
    if (!config.verification?.composer?.verifiedAt) return missingComposerVerification(config);
    return config.verification.reply?.verifiedAt
        ? undefined
        : '回复入口还没有在真机校验，请先在设备页运行 X 校验';
}

/** Queue items that provably never touched the composer go back to ready. */
function queueShouldRelease(action: XActionRunResult): boolean {
    const reason = action.reason ?? '';
    if (action.outcome === 'skipped') return reason.includes('配额') || reason === '已停止';
    if (action.outcome === 'not_sent') return reason === '已停止';
    return false;
}

export function createXTasks(): readonly TaskDefinition[] {
    const sessionTask: TaskDefinition<XSessionPayload> = {
        type: X_TASKS.session,
        version: 1,
        displayName: 'X 自动运营会话',
        validate: validateSessionPayload,
        summarize: (payload) => `X 会话 · ${payload.mode === 'browse' ? '只浏览' : '自动'} · ${payload.durationMinutes} 分钟`,
        estimateDurationMs: (payload) => payload.durationMinutes * 60_000 + 120_000,
        retryPolicy: retryNone,
        supportsStop: () => true,
        async execute(context, payload) {
            return withXDevice(context, payload.configRevision, async ({ connection, store, account, config, driver }) => {
                const result = await runXSession({
                    driver,
                    config,
                    strategy: config.strategy,
                    accountId: account.accountId,
                    deviceUdid: context.device.udid,
                    executionId: context.executionId,
                    configRevision: account.configRevision,
                    store,
                    signal: context.signal,
                    mode: payload.mode,
                    durationMinutes: payload.durationMinutes,
                    log: context.log,
                });
                if (result.outcome === 'halted') {
                    await haltWorker(context, connection, account.accountId, result.reason);
                }
                return sessionResultToTaskResult(result);
            }, 'operate', payload.mode !== 'browse');
        },
    };

    const browseTask: TaskDefinition<XBrowsePayload> = {
        type: X_TASKS.browse,
        version: 1,
        displayName: 'X 只浏览',
        validate: validateBrowsePayload,
        summarize: (payload) => `X 只浏览 · ${payload.durationMinutes} 分钟`,
        estimateDurationMs: (payload) => payload.durationMinutes * 60_000 + 120_000,
        retryPolicy: retryNone,
        supportsStop: () => true,
        async execute(context, payload) {
            return withXDevice(context, undefined, async ({ connection, store, account, config, driver }) => {
                const result = await runXSession({
                    driver,
                    config,
                    strategy: config.strategy,
                    accountId: account.accountId,
                    deviceUdid: context.device.udid,
                    executionId: context.executionId,
                    configRevision: account.configRevision,
                    store,
                    signal: context.signal,
                    mode: 'browse',
                    durationMinutes: payload.durationMinutes,
                    log: context.log,
                });
                if (result.outcome === 'halted') {
                    await haltWorker(context, connection, account.accountId, result.reason);
                }
                return sessionResultToTaskResult(result);
            });
        },
    };

    const postTask: TaskDefinition<XPostPayload> = {
        type: X_TASKS.post,
        version: 1,
        displayName: 'X 发帖',
        validate: validatePostPayload,
        summarize: (payload) => `X 发帖 · ${payload.text ? '指定文案' : '模型生成'}`,
        estimateDurationMs: () => 5 * 60_000,
        retryPolicy: retryNone,
        supportsStop: () => true,
        async execute(context, payload) {
            return withXDevice(context, payload.configRevision, async (environment) => {
                const missing = missingComposerVerification(environment.config);
                if (missing) {
                    await context.log(missing);
                    return { exitCode: 1, stopped: false, error: missing };
                }
                return runSingleAction(context, environment, (runtime) => runXPostAction(
                    runtime,
                    payload.text !== undefined ? { text: payload.text } : {},
                ));
            }, 'operate', true);
        },
    };

    const queueTask: TaskDefinition<XQueuePayload> = {
        type: X_TASKS.queue,
        version: 1,
        displayName: 'X 发帖队列',
        validate: validateQueuePayload,
        summarize: () => 'X 发帖队列 · 发下一条排队的文案',
        estimateDurationMs: () => 5 * 60_000,
        retryPolicy: retryNone,
        supportsStop: () => true,
        async execute(context, payload) {
            return withXDevice(context, payload.configRevision, async (environment) => {
                const missing = missingComposerVerification(environment.config);
                if (missing) {
                    await context.log(missing);
                    return { exitCode: 1, stopped: false, error: missing };
                }
                const claimed = await claimNextXQueueItem(
                    environment.connection.db,
                    context.device.udid,
                    context.executionId,
                );
                if (!claimed) {
                    await context.log('X 发帖队列为空，跳过；不会打开 X 乱发');
                    return { exitCode: 0, stopped: false };
                }
                let started = false;
                let action: XActionRunResult | undefined;
                const result = await runSingleAction(context, environment, async (runtime) => {
                    action = await runXPostAction(runtime, { text: claimed.text });
                    return action;
                }, () => { started = true; });
                const db = environment.connection.db;
                if (action?.outcome === 'sent') {
                    await completeXQueueItem(db, claimed.id);
                    await context.log(`队列条目已发送：${claimed.id}`);
                } else if (action && queueShouldRelease(action)) {
                    await releaseXQueueItem(db, claimed.id);
                    await context.log(`队列条目未发送（${action.reason ?? '已跳过'}），已放回队列：${claimed.id}`);
                } else {
                    // Either the action ran and failed, or it threw after
                    // starting. A started action may have reached the send tap,
                    // so it is never retried automatically.
                    const reason = action?.reason ?? result.error ?? (started ? '发送结果未知，不会自动重试' : '执行失败');
                    await failXQueueItem(db, claimed.id, reason);
                    await context.log(`队列条目失败：${claimed.id}（${reason}）`);
                }
                return result;
            }, 'operate', true);
        },
    };

    const replyTask: TaskDefinition<XReplyPayload> = {
        type: X_TASKS.reply,
        version: 1,
        displayName: 'X 回帖',
        validate: validateReplyPayload,
        summarize: (payload) => `X 回帖 · ${payload.targetText ? '指定目标' : '当前帖'}`,
        estimateDurationMs: () => 5 * 60_000,
        retryPolicy: retryNone,
        supportsStop: () => true,
        async execute(context, payload) {
            return withXDevice(context, payload.configRevision, async (environment) => {
                const missing = missingReplyVerification(environment.config);
                if (missing) {
                    await context.log(missing);
                    return { exitCode: 1, stopped: false, error: missing };
                }
                return runSingleAction(context, environment, (runtime) => runXReplyAction(runtime, {
                    ...(payload.targetText !== undefined ? { targetText: payload.targetText } : {}),
                    ...(payload.text !== undefined ? { text: payload.text } : {}),
                }));
            }, 'operate', true);
        },
    };

    const verifyTask: TaskDefinition<XVerifyPayload> = {
        type: X_TASKS.verify,
        version: 1,
        displayName: 'X 设备校验',
        validate: validateVerifyPayload,
        summarize: () => 'X 设备校验（只读）',
        estimateDurationMs: () => 2 * 60_000,
        retryPolicy: retryNone,
        supportsStop: () => false,
        async execute(context) {
            return withXDevice(context, undefined, async ({ account, driver }) => {
                await driver.launch();
                const result = await verifyXDevice({
                    driver,
                    expectedHandle: account.expectedHandle,
                    log: context.log,
                });
                await persistVerification(context.device.udid, result);
                for (const note of result.notes) await context.log(note);
                await context.log('校验证据已写回 devices.json；账号表的 app_version 留待下次保存配置时同步');
                return { exitCode: 0, stopped: false };
            }, 'verify');
        },
    };

    const detailVisits: ManualDetailVisits = new Map();
    const pageActionTask: TaskDefinition<PageCommand> = {
        type: X_TASKS.pageAction,
        version: 1,
        displayName: 'X 手动页面操作',
        deviceDependency: 'connected',
        validate(value, context) {
            if (context.timingKind !== 'now') throw new Error('X 手动页面任务仅支持立即运行');
            return parsePageCommand(value);
        },
        summarize: (payload) => `X 手动页面操作 · ${payload.source} · ${payload.action}`,
        estimateDurationMs: (payload) => 5 * 60_000 + (payload.dwellMs ?? 0) * (payload.action === 'browse' ? (payload.limit ?? 10) : 1),
        retryPolicy: retryNone,
        supportsStop: () => true,
        async execute(context, payload) {
            const command = parsePageCommand(payload);
            const writing = isPageWrite(command);
            let started = false;
            const result = await withXTaskState(context, command.configRevision, async ({ connection, store, account }) => {
                const assertNoOpenAction = async () => {
                    if (await hasOpenXAction(connection.db, account.accountId)) {
                        throw new Error('有未决 X 写入，请先核对账本');
                    }
                };
                await assertNoOpenAction();
                const { runPageCommand } = await import('./device/iph-dispatch.js');
                started = true;
                return runManualPageAction({
                    detailVisits,
                    account: { ...account, strategy: account.config.strategy },
                    store,
                    signal: context.signal,
                    deviceUdid: context.device.udid,
                    executionId: context.executionId,
                    now: () => new Date(),
                    log: context.log,
                    halt: (reason) => haltWorker(context, connection, account.accountId, reason),
                    readVersion: (udid) => manualXAppVersion(udid, context.signal),
                    readVerification: readHostIphVerification,
                    assertReadDispatchAllowed: async () => {
                        await assertNoOpenAction();
                        await assertXWorkerReady(connection.db, account, 'manual', true);
                    },
                    assertDeviceActive: async () => {
                        const device = (await loadRegisteredDevices()).find((entry) => entry.udid === context.device.udid);
                        if (!device || device.disabled) throw new Error('设备未注册或已停止使用');
                    },
                    dispatch: runPageCommand,
                }, command);
            }, 'manual', true);
            if (!started || result.error || result.stopped) detailVisits.delete(context.device.udid);
            if (started || !result.error) return result;
            const outcome = writing ? 'not_sent' : 'failed';
            await context.log(JSON.stringify({ ok: false, step: command.action, outcome, reason: result.error })).catch(() => {});
            return { ...result, error: `${outcome}: ${result.error}` };
        },
    };

    // A different X task may leave the same page visible after navigating elsewhere.
    // Invalidate its device's previous visit even if that task fails before opening X.
    const otherTasks: TaskDefinition[] = [sessionTask, browseTask, postTask, queueTask, replyTask, verifyTask];
    return [...otherTasks.map((task): TaskDefinition => ({
        ...task,
        execute(context, payload) {
            detailVisits.delete(context.device.udid);
            return task.execute(context, payload);
        },
    })), pageActionTask];
}

/** Merge only `pluginData['local.x'].verification`; every other key is preserved. */
export async function persistVerification(deviceUdid: string, result: XVerificationResult): Promise<void> {
    await mutateRegisteredDevices((devices) => {
        const device = devices.find((entry) => entry.udid === deviceUdid);
        if (!device) throw new Error('设备不在 devices.json 中，无法写回校验结果');
        const existing = device.pluginData[X_PLUGIN_ID] ?? {};
        const verification: JsonObject = {};
        const previous = existing.verification;
        if (previous && typeof previous === 'object' && !Array.isArray(previous)) {
            Object.assign(verification, previous as JsonObject);
        }
        const previousLike = verification.like;
        const previousReply = verification.reply;
        const previousAppVersion = verification.appVersion;
        if (result.appVersion) verification.appVersion = result.appVersion;
        else delete verification.appVersion;
        if (result.handleMatches) verification.handle = { verifiedAt: result.checkedAt };
        else delete verification.handle;
        if (result.composerReadable) verification.composer = { verifiedAt: result.checkedAt };
        else delete verification.composer;
        // Sessions refuse like/reply without a verified composer, so persisting
        // those ticks while the composer is unreadable would advertise an
        // action that can never run. An inconclusive probe (the detail surface
        // could not be proven) on the same app version keeps the last pass:
        // a missed tap must not silently disable a working reply button.
        const sameAppVersion = !!result.appVersion && result.appVersion === previousAppVersion;
        const capability = (probed: boolean, available: boolean, previous: typeof verification.like) => {
            if (!result.composerReadable) return undefined;
            if (probed) return available ? { verifiedAt: result.checkedAt } : undefined;
            return sameAppVersion ? previous : undefined;
        };
        const nextLike = capability(result.likeProbed, result.likeAvailable, previousLike);
        if (nextLike) verification.like = nextLike;
        else delete verification.like;
        const nextReply = capability(result.replyProbed, result.replyAvailable, previousReply);
        if (nextReply) verification.reply = nextReply;
        else delete verification.reply;
        device.pluginData[X_PLUGIN_ID] = { ...existing, verification };
    });
}
