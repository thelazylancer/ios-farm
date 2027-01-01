/** Database-backed X device accounts, config snapshots, and the session ledger.
 *
 * The quota rules live here because they need a transaction:
 * - a reservation is taken before the composer is opened;
 * - `commitIntent` must land before the send tap;
 * - an unknown send keeps `quota_state='reserved'` and its open row, so the
 *   account cannot write again until an operator reconciles it;
 * - only a row that never reached intent may be released.
 */

import { and, desc, eq, inArray, isNull, lte, or, sql } from 'drizzle-orm';

import type { DatabaseConnection } from '../database/client.js';
import { executions, xAccounts, xConfigVersions, xQueueItems, xSessions, xTicks, xWorkers, type XQueueItemRow } from '../database/schema.js';
import { X_PLUGIN_ID, X_TASKS } from './contracts.js';
import type {
    XQuotaAction,
    XDeviceConfig,
    XLedgerDayCounts,
    XPageActionReservation,
    XReservedAction,
    XSessionStore,
    XStrategyConfig,
    XVerificationState,
} from './contracts.js';
import { defaultXStrategy, normalizeXHandle, resolveXStrategy, xStrategySummary } from './config.js';
import { assertEnvName, PROVIDERS } from './model.js';
import { isPagePostId, verifiedPublication } from './page-proof.js';
import { XCommandError, sha256 } from './repository.js';
import { shanghaiDay } from './time.js';

type Database = DatabaseConnection['db'];
type Transaction = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Lock in the same account → worker order as an operator changing the binding. */
async function lockPageActionAccount(tx: Transaction, input: {
    accountId: string;
    deviceUdid: string;
    bindingVersion: number;
}): Promise<string> {
    const [account] = await tx.select({
        bindingVersion: xAccounts.bindingVersion,
        expectedHandle: xAccounts.expectedHandle,
    }).from(xAccounts)
        .where(and(eq(xAccounts.id, input.accountId), eq(xAccounts.deviceUdid, input.deviceUdid)))
        .for('update');
    if (!account || account.bindingVersion !== input.bindingVersion) {
        throw new XCommandError('stale', 'X 设备或账号绑定已变化，未执行写操作');
    }
    return normalizeXHandle(account.expectedHandle).toLowerCase();
}

/** One-shot page actions may run while automatic X operations are paused, but never halted. */
function assertPageWorker(worker: { status: string; configRevision: number }, configRevision: number): void {
    if (worker.status !== 'enabled' && worker.status !== 'paused') {
        throw new XCommandError('stale', 'X 运营已停止，未执行写操作');
    }
    if (worker.configRevision !== configRevision) throw new XCommandError('stale', 'X 配置已变化，未执行写操作');
}

async function lockPageExecution(tx: Transaction, executionId: string, deviceUdid: string, now: Date): Promise<void> {
    const [execution] = await tx.select({
        status: executions.status,
        stopRequestedAt: executions.stopRequestedAt,
        deadlineAt: executions.deadlineAt,
    }).from(executions).where(and(
        eq(executions.id, executionId),
        eq(executions.deviceUdid, deviceUdid),
        eq(executions.pluginId, X_PLUGIN_ID),
        eq(executions.taskType, X_TASKS.pageAction),
        eq(executions.taskVersion, 1),
    )).for('update');
    if (execution?.stopRequestedAt) throw new XCommandError('stopped', '执行已请求停止');
    if (execution?.status !== 'running' || execution.deadlineAt <= now) {
        throw new XCommandError('stale', 'X 手动任务未运行或已过期，未执行写操作');
    }
}

/** Unfinished `prepared` rows older than this are from a dead session. */
const PREPARED_STALE_MS = 15 * 60_000;
/** Sessions cannot run longer than 90 minutes; three hours is safely stale. */
const SESSION_STALE_MS = 3 * 60 * 60_000;

function providerFromEnvNames(names: {
    baseUrlEnvName: string;
    apiKeyEnvName: string;
    modelEnvName: string;
}): string {
    for (const [id, env] of Object.entries(PROVIDERS)) {
        if (env.baseUrlEnvName === names.baseUrlEnvName
            && env.apiKeyEnvName === names.apiKeyEnvName
            && env.modelEnvName === names.modelEnvName) return id;
    }
    return 'magpie';
}

function assertEnvNames(names: readonly string[]): void {
    for (const name of names) {
        try {
            assertEnvName(name);
        } catch {
            throw new XCommandError('bad_env', '环境变量名不合法');
        }
    }
}

function verifiedAt(value: string | undefined): Date | null {
    if (!value) return null;
    const date = new Date(value);
    return Number.isNaN(date.getTime()) ? null : date;
}

function strategyFromRow(row: { strategy: string; strategyConfig: XStrategyConfig | null }): XStrategyConfig {
    const config = row.strategyConfig;
    if (config && typeof config === 'object') {
        return resolveXStrategy({ ...config, preset: row.strategy });
    }
    return resolveXStrategy(row.strategy);
}

/**
 * Create or update the account bound to a physical device, and snapshot the
 * full device config as a new revision. The worker row is created paused; an
 * existing status (enabled/paused/halted) is never overwritten.
 */
export async function upsertDeviceAccount(db: Database, input: {
    deviceUdid: string;
    expectedHandle: string;
    config: XDeviceConfig;
    baseUrlEnvName: string;
    apiKeyEnvName: string;
    modelEnvName: string;
}): Promise<{ accountId: string; revision: number }> {
    const deviceUdid = input.deviceUdid.trim();
    if (!deviceUdid) throw new XCommandError('bad_device', '设备编号不能为空');
    const expectedHandle = normalizeXHandle(input.expectedHandle);
    if (!expectedHandle) throw new XCommandError('bad_handle', '账号名不能为空');
    assertEnvNames([input.baseUrlEnvName, input.apiKeyEnvName, input.modelEnvName]);

    const config = input.config;
    const verification = config.verification;
    const verified = verifiedAt(verification?.handle?.verifiedAt);
    const appVersion = verification?.appVersion?.trim() || null;
    const now = new Date();

    return db.transaction(async (tx) => {
        const [existing] = await tx.select({
            id: xAccounts.id,
            expectedHandle: xAccounts.expectedHandle,
        })
            .from(xAccounts)
            .where(eq(xAccounts.deviceUdid, deviceUdid))
            .for('update');

        let accountId: string;
        let handleChanged = false;
        if (existing) {
            accountId = existing.id;
            handleChanged = normalizeXHandle(existing.expectedHandle).toLowerCase()
                !== expectedHandle.toLowerCase();
            if (handleChanged) {
                // A different handle is a new binding: bump the version so
                // revisions saved under the old binding can never run under
                // the new one, and force handle verification to be redone.
                await tx.update(xAccounts).set({
                    expectedHandle,
                    updatedAt: now,
                    bindingVersion: sql`${xAccounts.bindingVersion} + 1`,
                    verifiedAt: null,
                    ...(appVersion ? { appVersion } : {}),
                }).where(eq(xAccounts.id, accountId));
            } else {
                const update: Partial<typeof xAccounts.$inferInsert> = { expectedHandle, updatedAt: now };
                if (verified) update.verifiedAt = verified;
                if (appVersion) update.appVersion = appVersion;
                await tx.update(xAccounts).set(update).where(eq(xAccounts.id, accountId));
            }
        } else {
            const [created] = await tx.insert(xAccounts).values({
                deviceUdid,
                expectedHandle,
                verifiedAt: verified,
                appVersion,
                updatedAt: now,
            }).returning({ id: xAccounts.id });
            if (!created) throw new XCommandError('state_write', '状态写入失败');
            accountId = created.id;
        }

        const [binding] = await tx.select({ bindingVersion: xAccounts.bindingVersion })
            .from(xAccounts).where(eq(xAccounts.id, accountId)).limit(1);
        if (!binding) throw new XCommandError('not_found', '账号不存在');

        const [latest] = await tx.select({
            revision: sql<number>`coalesce(max(${xConfigVersions.revision}), 0)::int`,
        }).from(xConfigVersions).where(eq(xConfigVersions.accountId, accountId));
        const revision = Number(latest?.revision ?? 0) + 1;

        await tx.insert(xConfigVersions).values({
            accountId,
            revision,
            bindingVersion: binding.bindingVersion,
            strategy: config.strategy.preset,
            strategyConfig: config.strategy,
            personaText: config.personaText,
            personaSha256: sha256(config.personaText),
            postPromptText: config.postPromptText,
            postPromptSha256: sha256(config.postPromptText),
            commentPromptText: config.commentPromptText,
            commentPromptSha256: sha256(config.commentPromptText),
            baseUrlEnvName: input.baseUrlEnvName,
            apiKeyEnvName: input.apiKeyEnvName,
            modelEnvName: input.modelEnvName,
        });

        await tx.insert(xWorkers).values({
            accountId,
            configRevision: revision,
            status: 'paused',
            updatedAt: now,
        }).onConflictDoUpdate({
            target: xWorkers.accountId,
            set: { configRevision: revision, updatedAt: now },
        });

        return { accountId, revision };
    });
}

/** Account, worker state, and the config revision the worker is pinned to. */
export async function loadDeviceAccount(db: Database, deviceUdid: string): Promise<{
    accountId: string;
    expectedHandle: string;
    bindingVersion: number;
    configRevision: number;
    config: XDeviceConfig;
} | null> {
    const [account] = await db.select({
        accountId: xAccounts.id,
        deviceUdid: xAccounts.deviceUdid,
        expectedHandle: xAccounts.expectedHandle,
        bindingVersion: xAccounts.bindingVersion,
        verifiedAt: xAccounts.verifiedAt,
        appVersion: xAccounts.appVersion,
        revision: xWorkers.configRevision,
    }).from(xAccounts)
        .leftJoin(xWorkers, eq(xWorkers.accountId, xAccounts.id))
        .where(eq(xAccounts.deviceUdid, deviceUdid))
        .limit(1);
    if (!account) return null;

    const [config] = account.revision === null
        ? await db.select().from(xConfigVersions)
            .where(eq(xConfigVersions.accountId, account.accountId))
            .orderBy(desc(xConfigVersions.revision))
            .limit(1)
        : await db.select().from(xConfigVersions)
            .where(and(
                eq(xConfigVersions.accountId, account.accountId),
                eq(xConfigVersions.revision, account.revision),
            ))
            .limit(1);
    if (!config || config.bindingVersion !== account.bindingVersion) return null;

    const verification: XVerificationState = {};
    if (account.appVersion) verification.appVersion = account.appVersion;
    if (account.verifiedAt) verification.handle = { verifiedAt: account.verifiedAt.toISOString() };

    const deviceConfig: XDeviceConfig = {
        expectedHandle: account.expectedHandle,
        provider: providerFromEnvNames(config),
        personaText: config.personaText,
        postPromptText: config.postPromptText,
        commentPromptText: config.commentPromptText,
        strategy: strategyFromRow(config),
        ...(Object.keys(verification).length > 0 ? { verification } : {}),
    };

    return {
        accountId: account.accountId,
        expectedHandle: account.expectedHandle,
        configRevision: config.revision,
        bindingVersion: account.bindingVersion,
        config: deviceConfig,
    };
}

/**
 * Load the exact config revision a queued task was created with. A daily task
 * must keep using its snapshot even if the operator has since saved a newer
 * strategy; runtime-only fields (verification, coordinates, autopilot) are
 * merged from devices.json by the caller.
 */
export async function loadDeviceConfigVersion(
    db: Database,
    deviceUdid: string,
    revision: number,
): Promise<{ accountId: string; expectedHandle: string; bindingVersion: number; configRevision: number; config: XDeviceConfig } | null> {
    if (!Number.isSafeInteger(revision) || revision < 1) return null;
    const [account] = await db.select({
        accountId: xAccounts.id,
        expectedHandle: xAccounts.expectedHandle,
        bindingVersion: xAccounts.bindingVersion,
        verifiedAt: xAccounts.verifiedAt,
        appVersion: xAccounts.appVersion,
    }).from(xAccounts)
        .where(eq(xAccounts.deviceUdid, deviceUdid))
        .limit(1);
    if (!account) return null;

    const [config] = await db.select().from(xConfigVersions)
        .where(and(
            eq(xConfigVersions.accountId, account.accountId),
            eq(xConfigVersions.revision, revision),
        ))
        .limit(1);
    if (!config) return null;

    // The account was re-bound after this revision was saved. The pinned
    // strategy belongs to the old handle, so the queued task is void.
    if (config.bindingVersion !== account.bindingVersion) return null;

    const verification: XVerificationState = {};
    if (account.appVersion) verification.appVersion = account.appVersion;
    if (account.verifiedAt) verification.handle = { verifiedAt: account.verifiedAt.toISOString() };

    return {
        accountId: account.accountId,
        expectedHandle: account.expectedHandle,
        configRevision: config.revision,
        bindingVersion: account.bindingVersion,
        config: {
            expectedHandle: account.expectedHandle,
            provider: providerFromEnvNames(config),
            personaText: config.personaText,
            postPromptText: config.postPromptText,
            commentPromptText: config.commentPromptText,
            strategy: strategyFromRow(config),
            ...(Object.keys(verification).length > 0 ? { verification } : {}),
        },
    };
}

/** Operator toggle. Every change bumps the optimistic version. */
export async function setOperatorStatus(
    db: Database,
    accountId: string,
    status: 'enabled' | 'paused' | 'halted',
    reason?: string,
): Promise<void> {
    const now = new Date();
    const [updated] = await db.update(xWorkers).set({
        status,
        haltReason: reason ?? null,
        updatedAt: now,
        version: sql`${xWorkers.version} + 1`,
    }).where(eq(xWorkers.accountId, accountId)).returning({ accountId: xWorkers.accountId });
    if (!updated) throw new XCommandError('not_found', '账号不存在');
}

/** One row per bound device, with the strategy summary used by the overview. */
export async function listXWorkers(db: Database): Promise<Array<{
    accountId: string;
    deviceUdid: string;
    expectedHandle: string;
    status: string;
    haltReason: string | null;
    configRevision: number;
    strategy: XStrategyConfig;
    strategySummary: string;
}>> {
    const rows = await db.select({
        accountId: xAccounts.id,
        deviceUdid: xAccounts.deviceUdid,
        expectedHandle: xAccounts.expectedHandle,
        status: xWorkers.status,
        haltReason: xWorkers.haltReason,
        configRevision: xWorkers.configRevision,
        strategy: xConfigVersions.strategy,
        strategyConfig: xConfigVersions.strategyConfig,
    }).from(xAccounts)
        .innerJoin(xWorkers, eq(xWorkers.accountId, xAccounts.id))
        .leftJoin(xConfigVersions, and(
            eq(xConfigVersions.accountId, xAccounts.id),
            eq(xConfigVersions.revision, xWorkers.configRevision),
        ))
        .where(sql`${xAccounts.deviceUdid} not like 'fake:%'`)
        .orderBy(xAccounts.createdAt);

    return rows.map((row) => {
        const strategy = row.strategy
            ? strategyFromRow({ strategy: row.strategy, strategyConfig: row.strategyConfig })
            : defaultXStrategy();
        return {
            accountId: row.accountId,
            deviceUdid: row.deviceUdid,
            expectedHandle: row.expectedHandle,
            status: row.status,
            haltReason: row.haltReason,
            configRevision: row.configRevision,
            strategy,
            strategySummary: xStrategySummary(strategy),
        };
    });
}

/** Close ledger rows left behind by a dead session. Never touches an intent. */
export async function recoverStaleSessions(
    db: Database,
    now = new Date(),
    accountId?: string,
): Promise<{ released: number; closed: number }> {
    const preparedBefore = new Date(now.getTime() - PREPARED_STALE_MS);
    const sessionBefore = new Date(now.getTime() - SESSION_STALE_MS);

    const released = await db.update(xTicks).set({
        stage: 'completed',
        outcome: 'cancelled',
        quotaState: 'released',
        reason: 'session_interrupted',
        finishedAt: now,
        updatedAt: now,
    }).where(and(
        accountId ? eq(xTicks.accountId, accountId) : sql`true`,
        isNull(xTicks.finishedAt),
        eq(xTicks.stage, 'prepared'),
        or(isNull(xTicks.startedAt), lte(xTicks.startedAt, preparedBefore)),
    )).returning({ id: xTicks.id });

    const closed = await db.update(xSessions).set({
        finishedAt: now,
        outcome: 'failed',
        haltReason: 'session_interrupted',
    }).where(and(
        accountId ? eq(xSessions.accountId, accountId) : sql`true`,
        isNull(xSessions.finishedAt),
        lte(xSessions.startedAt, sessionBefore),
    )).returning({ id: xSessions.id });

    // A crash between `commitIntent` and the send confirmation leaves an
    // intent row with no outcome. It must become visible to the operator as
    // `ambiguous` (still reserved/open), never released or retried.
    await db.update(xTicks).set({
        outcome: 'ambiguous',
        reason: 'session_interrupted',
        updatedAt: now,
    }).where(and(
        accountId ? eq(xTicks.accountId, accountId) : sql`true`,
        isNull(xTicks.finishedAt),
        eq(xTicks.stage, 'intent_recorded'),
        isNull(xTicks.outcome),
        lte(xTicks.intentAt, preparedBefore),
    ));

    return { released: released.length, closed: closed.length };
}

const pageUndoActions = new Map([
    ['unlike', 'like'], ['unrepost', 'repost'], ['unbookmark', 'bookmark'],
    ['unfollow', 'follow'], ['profileUnfollow', 'profileFollow'],
]);

/** Authorize the exact forward write under the same account lock used to reserve its undo. */
async function assertPageActionReversal(tx: Transaction, input: {
    accountId: string;
    deviceUdid: string;
    ownerHandle: string;
    action: XQuotaAction;
    page: XPageActionReservation;
}): Promise<void> {
    const { evidence: target, bindingVersion } = input.page;
    const isDelete = target.action === 'delete';
    const undoOf = typeof target.action === 'string' ? pageUndoActions.get(target.action) : undefined;
    const executionId = target.reversesExecutionId;
    if (!isDelete && !undoOf && executionId === undefined) return;
    const missingWrite = () => new XCommandError('stale', '反向操作没有对应的本轮已确认写入');
    if ((!isDelete && !undoOf) || typeof executionId !== 'string') throw missingWrite();

    const commentDelete = isDelete && target.commentId !== undefined;
    const allowedActions = isDelete ? (commentDelete ? ['comment', 'reply'] : ['publish', 'quote']) : [undoOf];
    const [row] = await tx.select({ evidence: xTicks.evidence, text: xTicks.generatedText, readback: xTicks.readbackText }).from(xTicks).where(and(
        eq(xTicks.executionId, executionId),
        eq(xTicks.accountId, input.accountId),
        eq(xTicks.deviceUdid, input.deviceUdid),
        eq(xTicks.bindingVersion, bindingVersion),
        eq(xTicks.action, input.action),
        eq(xTicks.stage, 'completed'),
        eq(xTicks.quotaState, 'counted'),
        eq(xTicks.outcome, 'sent'),
        isNull(xTicks.resolution),
        sql`${xTicks.targetFingerprint} is not null`,
    )).limit(1);
    const original = row?.evidence;
    if (!original || typeof original.action !== 'string' || !allowedActions.includes(original.action)) throw missingWrite();

    const mismatch = () => new XCommandError('stale', '反向操作目标与原写入不一致');
    if (isDelete) {
        const sentResult = verifiedPublication(original, original.sentResult);
        if (!sentResult) throw missingWrite();
        // A deletion opens the newly created object (or its immediate parent) from its own entry.
        if (commentDelete) {
            const parentHandle = original.action === 'reply' ? original.commentHandle : original.handle;
            if (sentResult.id !== target.commentId || sentResult.parentId !== target.postId
                || typeof parentHandle !== 'string' || parentHandle !== target.handle
                || target.commentHandle !== input.ownerHandle) throw mismatch();
            if (target.via === 'thread' && (target.source !== 'detail' || !row?.text?.trim()
                || row.readback !== row.text || target.commentBodySha256 !== sha256(row.text))) throw mismatch();
        } else if (sentResult.id !== target.postId || target.handle !== input.ownerHandle) {
            throw mismatch();
        }
        return;
    }

    const targetKeys = ['source', 'postId', 'handle', 'commentId', 'commentHandle', 'originId', 'originCommentId', 'originHandle'];
    if (!isPagePostId(target.postId) || typeof target.handle !== 'string'
        || targetKeys.some((key) => original[key] !== target[key])) throw mismatch();
}

/** Any open ledger row prevents another page task from touching this account. */
export async function hasOpenXAction(db: Pick<Database, 'select'>, accountId: string): Promise<boolean> {
    const [open] = await db.select({ id: xTicks.id }).from(xTicks)
        .where(and(eq(xTicks.accountId, accountId), isNull(xTicks.finishedAt)))
        .limit(1);
    return Boolean(open);
}

function emptyCounts(): XLedgerDayCounts {
    return { post: 0, comment: 0, like: 0 };
}

/** The executor-facing ledger. All quota arithmetic happens in transactions. */
export function createDatabaseXSessionStore(db: Database): XSessionStore {
    return {
        async startSession(input: { accountId: string; executionId: string; configRevision: number; now: Date }) {
            return db.transaction(async (tx) => {
                const [account] = await tx.select({ id: xAccounts.id }).from(xAccounts)
                    .where(eq(xAccounts.id, input.accountId))
                    .for('update');
                if (!account) throw new XCommandError('not_found', '账号不存在');

                const preparedBefore = new Date(input.now.getTime() - PREPARED_STALE_MS);
                const sessionBefore = new Date(input.now.getTime() - SESSION_STALE_MS);
                await tx.update(xTicks).set({
                    stage: 'completed',
                    outcome: 'cancelled',
                    quotaState: 'released',
                    reason: 'session_interrupted',
                    finishedAt: input.now,
                    updatedAt: input.now,
                }).where(and(
                    eq(xTicks.accountId, input.accountId),
                    isNull(xTicks.finishedAt),
                    eq(xTicks.stage, 'prepared'),
                    or(isNull(xTicks.startedAt), lte(xTicks.startedAt, preparedBefore)),
                ));
                await tx.update(xSessions).set({
                    finishedAt: input.now,
                    outcome: 'failed',
                    haltReason: 'session_interrupted',
                }).where(and(
                    eq(xSessions.accountId, input.accountId),
                    isNull(xSessions.finishedAt),
                    lte(xSessions.startedAt, sessionBefore),
                ));
                // A stale intent row has an unknown send result. Mark it
                // ambiguous (still open/reserved) so the panel can reconcile
                // it; never release or retry it here.
                await tx.update(xTicks).set({
                    outcome: 'ambiguous',
                    reason: 'session_interrupted',
                    updatedAt: input.now,
                }).where(and(
                    eq(xTicks.accountId, input.accountId),
                    isNull(xTicks.finishedAt),
                    eq(xTicks.stage, 'intent_recorded'),
                    isNull(xTicks.outcome),
                    lte(xTicks.intentAt, preparedBefore),
                ));

                const [session] = await tx.insert(xSessions).values({
                    accountId: input.accountId,
                    executionId: input.executionId,
                    configRevision: input.configRevision,
                    startedAt: input.now,
                }).returning({ id: xSessions.id });
                if (!session) throw new XCommandError('state_write', '状态写入失败');
                return { sessionId: session.id };
            });
        },

        async finishSession(input: { sessionId: string; outcome: string; haltReason?: string; now: Date }) {
            const [updated] = await db.update(xSessions).set({
                finishedAt: input.now,
                outcome: input.outcome,
                haltReason: input.haltReason ?? null,
            }).where(eq(xSessions.id, input.sessionId)).returning({ id: xSessions.id });
            if (!updated) throw new XCommandError('not_found', '会话不存在');
        },

        async dayCounts(input: { accountId: string; day: string }): Promise<XLedgerDayCounts> {
            const rows = await db.select({
                action: xTicks.action,
                count: sql<number>`count(*)::int`,
            }).from(xTicks).where(and(
                eq(xTicks.accountId, input.accountId),
                eq(xTicks.quotaDay, input.day),
                inArray(xTicks.quotaState, ['reserved', 'counted']),
            )).groupBy(xTicks.action);
            const counts = emptyCounts();
            for (const row of rows) {
                if (row.action === 'post' || row.action === 'comment' || row.action === 'like' || row.action === 'follow') {
                    counts[row.action] = Number(row.count);
                }
            }
            return counts;
        },

        async reserveAction(input: {
            sessionId: string;
            accountId: string;
            deviceUdid: string;
            action: XQuotaAction;
            cap: number;
            now: Date;
            pageAction?: XPageActionReservation;
        }): Promise<XReservedAction | null> {
            return db.transaction(async (tx) => {
                const page = input.pageAction;
                const ownerHandle = page ? await lockPageActionAccount(tx, { ...input, bindingVersion: page.bindingVersion }) : '';
                // The worker row is the per-account mutex: count, open-row check,
                // and insert must not interleave with another reservation.
                const [worker] = await tx.select({ status: xWorkers.status, configRevision: xWorkers.configRevision }).from(xWorkers)
                    .where(eq(xWorkers.accountId, input.accountId))
                    .for('update');
                if (!worker) throw new XCommandError('not_found', '账号不存在');

                const [session] = await tx.select({ configRevision: xSessions.configRevision, executionId: xSessions.executionId }).from(xSessions)
                    .where(and(
                        eq(xSessions.id, input.sessionId),
                        eq(xSessions.accountId, input.accountId),
                        isNull(xSessions.finishedAt),
                    ))
                    .limit(1);
                if (!session) throw new XCommandError('not_found', '会话不存在');
                if (page) {
                    if (page.executionId !== session.executionId) throw new XCommandError('stale', 'X 手动任务会话已变化');
                    if (Object.hasOwn(page.evidence, 'sentResult')) throw new XCommandError('stale', '发送证据只能在发送结算时记录');
                    assertPageWorker(worker, session.configRevision);
                    await lockPageExecution(tx, page.executionId, input.deviceUdid, input.now);
                    const [duplicateExecution] = await tx.select({ id: xTicks.id }).from(xTicks)
                        .where(eq(xTicks.executionId, page.executionId)).limit(1);
                    if (duplicateExecution) throw new XCommandError('duplicate', '此执行已派发过写操作，不会重复派发');
                    await assertPageActionReversal(tx, { ...input, ownerHandle, page });
                    const [duplicateTarget] = await tx.select({ id: xTicks.id }).from(xTicks).where(and(
                        eq(xTicks.accountId, input.accountId),
                        eq(xTicks.bindingVersion, page.bindingVersion),
                        eq(xTicks.targetFingerprint, page.targetFingerprint),
                        inArray(xTicks.quotaState, ['reserved', 'counted']),
                    )).limit(1);
                    if (duplicateTarget) throw new XCommandError('duplicate', '相同目标已有同一写操作记录，不会重复派发');
                }

                const [account] = await tx.select({ bindingVersion: xAccounts.bindingVersion }).from(xAccounts)
                    .where(eq(xAccounts.id, input.accountId))
                    .limit(1);
                if (!account) throw new XCommandError('not_found', '账号不存在');

                if (!Number.isFinite(input.cap) || input.cap <= 0) return null;

                const day = shanghaiDay(input.now);
                const [used] = await tx.select({ count: sql<number>`count(*)::int` }).from(xTicks)
                    .where(and(
                        eq(xTicks.accountId, input.accountId),
                        eq(xTicks.quotaDay, day),
                        eq(xTicks.action, input.action),
                        inArray(xTicks.quotaState, ['reserved', 'counted']),
                    ));
                if (Number(used?.count ?? 0) >= input.cap) return null;

                // `x_ticks_open_idx` allows one unfinished action per account. An
                // ambiguous send stays open, so this also blocks automatic retry.
                if (await hasOpenXAction(tx, input.accountId)) return null;

                const [config] = await tx.select({ strategy: xConfigVersions.strategy }).from(xConfigVersions)
                    .where(and(
                        eq(xConfigVersions.accountId, input.accountId),
                        eq(xConfigVersions.revision, session.configRevision),
                    ))
                    .limit(1);

                const [tick] = await tx.insert(xTicks).values({
                    accountId: input.accountId,
                    deviceUdid: input.deviceUdid,
                    configRevision: session.configRevision,
                    bindingVersion: account.bindingVersion,
                    scheduledFor: input.now,
                    sessionId: input.sessionId,
                    strategyId: config?.strategy ?? null,
                    stage: 'prepared',
                    action: input.action,
                    ...(page ? {
                        executionId: page.executionId,
                        targetFingerprint: page.targetFingerprint,
                        evidence: page.evidence,
                    } : {}),
                    quotaDay: day,
                    quotaState: 'reserved',
                    startedAt: input.now,
                    createdAt: input.now,
                    updatedAt: input.now,
                }).returning({ id: xTicks.id });
                if (!tick) throw new XCommandError('state_write', '状态写入失败');
                return { tickId: tick.id };
            });
        },

        async commitIntent(input: {
            tickId: string;
            text: string;
            readback: string;
            targetTextHash?: string;
            now: Date;
        }) {
            await db.transaction(async (tx) => {
                const [page] = await tx.select({
                    accountId: xTicks.accountId,
                    deviceUdid: xTicks.deviceUdid,
                    bindingVersion: xTicks.bindingVersion,
                    configRevision: xTicks.configRevision,
                    executionId: xTicks.executionId,
                    quotaDay: xTicks.quotaDay,
                }).from(xTicks).where(and(eq(xTicks.id, input.tickId), sql`${xTicks.targetFingerprint} is not null`)).limit(1);
                if (page) {
                    if (!page.executionId || shanghaiDay(input.now) !== page.quotaDay) {
                        throw new XCommandError('stale', 'X 手动任务或当日配额已过期');
                    }
                    await lockPageActionAccount(tx, page);
                    const [worker] = await tx.select({ status: xWorkers.status, configRevision: xWorkers.configRevision })
                        .from(xWorkers).where(eq(xWorkers.accountId, page.accountId)).for('update');
                    if (!worker) throw new XCommandError('not_found', '账号不存在');
                    assertPageWorker(worker, page.configRevision);
                    await lockPageExecution(tx, page.executionId, page.deviceUdid, input.now);
                }
                const [tick] = await tx.select({
                    stage: xTicks.stage,
                    quotaState: xTicks.quotaState,
                }).from(xTicks).where(eq(xTicks.id, input.tickId)).for('update');
                if (!tick) throw new XCommandError('not_found', '记录不存在');
                if (tick.stage !== 'prepared') {
                    throw new XCommandError('stale', '意图不能重复提交');
                }
                if (tick.quotaState !== 'reserved') {
                    throw new XCommandError('stale', '配额已释放');
                }
                await tx.update(xTicks).set({
                    stage: 'intent_recorded',
                    generatedText: input.text,
                    readbackText: input.readback,
                    targetTextHash: input.targetTextHash ?? null,
                    intentAt: input.now,
                    updatedAt: input.now,
                }).where(eq(xTicks.id, input.tickId));
            });
        },

        async completeSend(input) {
            await db.transaction(async (tx) => {
                const [tick] = await tx.select({
                    stage: xTicks.stage,
                    outcome: xTicks.outcome,
                    targetFingerprint: xTicks.targetFingerprint,
                    evidence: xTicks.evidence,
                }).from(xTicks).where(eq(xTicks.id, input.tickId)).for('update');
                if (!tick) throw new XCommandError('not_found', '记录不存在');
                if (tick.stage !== 'intent_recorded' || tick.outcome === 'ambiguous') {
                    throw new XCommandError('stale', '发送意图已结束');
                }

                if (input.outcome === 'sent') {
                    const sentResult = tick.targetFingerprint && tick.evidence
                        ? verifiedPublication(tick.evidence, input.pageResult) : undefined;
                    await tx.update(xTicks).set({
                        ...(sentResult ? { evidence: { ...tick.evidence, sentResult } } : {}),
                        stage: 'completed',
                        outcome: 'sent',
                        reason: null,
                        quotaState: 'counted',
                        resolution: null,
                        finishedAt: input.now,
                        updatedAt: input.now,
                    }).where(eq(xTicks.id, input.tickId));
                    return;
                }

                // Unknown sends are not counted as sent, but the row stays open and
                // reserved so nothing can send again before an operator reconciles.
                await tx.update(xTicks).set({
                    outcome: 'ambiguous',
                    reason: 'unknown_send',
                    quotaState: 'reserved',
                    resolution: null,
                    updatedAt: input.now,
                }).where(eq(xTicks.id, input.tickId));
            });
        },

        async completeUnsent(input: {
            tickId: string;
            reason: string;
            now: Date;
        }) {
            await db.transaction(async (tx) => {
                const [tick] = await tx.select({
                    stage: xTicks.stage,
                    outcome: xTicks.outcome,
                    quotaState: xTicks.quotaState,
                }).from(xTicks).where(eq(xTicks.id, input.tickId)).for('update');
                if (!tick) throw new XCommandError('not_found', '记录不存在');
                if (tick.stage === 'completed' || tick.outcome === 'ambiguous') {
                    throw new XCommandError('stale', '节拍已结束');
                }
                if (tick.stage !== 'intent_recorded' || tick.quotaState !== 'reserved') {
                    throw new XCommandError('stale', '只有已提交发送意图的预占记录才能标记为明确未发送');
                }
                await tx.update(xTicks).set({
                    stage: 'completed',
                    outcome: 'cancelled',
                    quotaState: 'released',
                    reason: input.reason,
                    finishedAt: input.now,
                    updatedAt: input.now,
                }).where(eq(xTicks.id, input.tickId));
            });
        },

        async completeObserved(input: {
            tickId: string;
            outcome: 'liked' | 'scrolled' | 'idle';
            reason?: string;
            now: Date;
        }) {
            await db.transaction(async (tx) => {
                const [tick] = await tx.select({
                    stage: xTicks.stage,
                    outcome: xTicks.outcome,
                    quotaState: xTicks.quotaState,
                }).from(xTicks).where(eq(xTicks.id, input.tickId)).for('update');
                if (!tick) throw new XCommandError('not_found', '记录不存在');
                if (tick.stage === 'completed' || tick.outcome === 'ambiguous') {
                    throw new XCommandError('stale', '节拍已结束');
                }
                const liked = input.outcome === 'liked';
                const quotaState = liked
                    ? 'counted'
                    : tick.quotaState === 'none' ? 'none' : 'released';
                await tx.update(xTicks).set({
                    stage: 'completed',
                    outcome: input.outcome,
                    quotaState,
                    reason: input.reason ?? null,
                    finishedAt: input.now,
                    updatedAt: input.now,
                }).where(eq(xTicks.id, input.tickId));
            });
        },

        async release(input: { tickId: string; reason: string; now: Date }) {
            await db.transaction(async (tx) => {
                const [tick] = await tx.select({
                    stage: xTicks.stage,
                    quotaState: xTicks.quotaState,
                }).from(xTicks).where(eq(xTicks.id, input.tickId)).for('update');
                if (!tick) throw new XCommandError('not_found', '记录不存在');
                if (tick.stage === 'intent_recorded') {
                    throw new XCommandError('stale', '已提交发送意图，不能释放配额');
                }
                if (tick.quotaState === 'counted') {
                    throw new XCommandError('stale', '配额已计入');
                }
                await tx.update(xTicks).set({
                    stage: 'completed',
                    outcome: 'cancelled',
                    quotaState: 'released',
                    reason: input.reason,
                    finishedAt: input.now,
                    updatedAt: input.now,
                }).where(eq(xTicks.id, input.tickId));
            });
        },
    };
}

/* ------------------------------------------------------------------ */
/* Operator post queue                                                  */
/* ------------------------------------------------------------------ */

/** A process crash can leave an item in flight; it is never retried by itself. */
const X_QUEUE_STALE_MS = 3 * 60 * 60_000;

export async function enqueueXQueueItem(db: Database, input: {
    deviceUdid: string;
    text: string;
}): Promise<XQueueItemRow> {
    const [row] = await db.insert(xQueueItems).values({
        deviceUdid: input.deviceUdid,
        text: input.text,
        status: 'ready',
    }).returning();
    if (!row) throw new XCommandError('state_write', '排队失败');
    return row;
}

export async function listXQueueItems(db: Database, deviceUdid: string, limit = 50): Promise<XQueueItemRow[]> {
    return db.select().from(xQueueItems)
        .where(eq(xQueueItems.deviceUdid, deviceUdid))
        .orderBy(desc(xQueueItems.createdAt))
        .limit(limit);
}

/** Remove a queued or failed item. In-flight items are never deleted. */
export async function cancelXQueueItem(db: Database, id: string, deviceUdid: string): Promise<XQueueItemRow | null> {
    const [row] = await db.select().from(xQueueItems).where(and(
        eq(xQueueItems.id, id),
        eq(xQueueItems.deviceUdid, deviceUdid),
        inArray(xQueueItems.status, ['ready', 'failed']),
    )).limit(1);
    if (!row) return null;
    await db.delete(xQueueItems).where(eq(xQueueItems.id, id));
    return { ...row, status: 'cancelled', updatedAt: new Date() };
}

export async function claimNextXQueueItem(
    db: Database,
    deviceUdid: string,
    executionId: string,
): Promise<XQueueItemRow | null> {
    return db.transaction(async (tx) => {
        const staleBefore = new Date(Date.now() - X_QUEUE_STALE_MS);
        await tx.update(xQueueItems).set({
            status: 'failed',
            error: '执行中断，发送结果未知；不会自动重试',
            updatedAt: new Date(),
        }).where(and(
            eq(xQueueItems.deviceUdid, deviceUdid),
            eq(xQueueItems.status, 'publishing'),
            lte(xQueueItems.updatedAt, staleBefore),
        ));
        const [claimed] = await tx.update(xQueueItems).set({
            status: 'publishing',
            executionId,
            error: null,
            updatedAt: new Date(),
        }).where(sql`${xQueueItems.id} = (
            select id from scheduler.x_queue_items
            where device_udid = ${deviceUdid} and status = 'ready'
            order by created_at asc, id asc
            for update skip locked
            limit 1
        )`).returning({ id: xQueueItems.id });
        if (!claimed) return null;
        const [row] = await tx.select().from(xQueueItems).where(eq(xQueueItems.id, claimed.id)).limit(1);
        return row ?? null;
    });
}

export async function completeXQueueItem(db: Database, id: string): Promise<void> {
    await db.update(xQueueItems).set({
        status: 'published', publishedAt: new Date(), updatedAt: new Date(), error: null,
    }).where(eq(xQueueItems.id, id));
}

export async function failXQueueItem(db: Database, id: string, error: string): Promise<void> {
    await db.update(xQueueItems).set({
        status: 'failed', error, updatedAt: new Date(),
    }).where(eq(xQueueItems.id, id));
}

/** Return an item to the queue after a run that provably never sent it. */
export async function releaseXQueueItem(db: Database, id: string): Promise<void> {
    await db.update(xQueueItems).set({
        status: 'ready', executionId: null, error: null, updatedAt: new Date(),
    }).where(and(eq(xQueueItems.id, id), eq(xQueueItems.status, 'publishing')));
}
