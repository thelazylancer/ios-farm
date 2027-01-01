import { sql } from 'drizzle-orm';
import { bigint, check, index, integer, jsonb, pgSchema, primaryKey, text, timestamp, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import type { JsonObject, ScheduleTiming } from '../types.js';
import type { XStrategyConfig } from '../x/contracts.js';

export const schedulerSchema = pgSchema('scheduler');
export const scheduleStatus = schedulerSchema.enum('schedule_status', ['active', 'paused', 'completed', 'cancelled']);
export const executionStatus = schedulerSchema.enum('execution_status', [
    'queued', 'running', 'succeeded', 'failed', 'cancelled', 'skipped', 'stopped',
]);

const taskColumns = {
    pluginId: text('plugin_id').notNull(),
    taskType: text('task_type').notNull(),
    taskVersion: integer('task_version').notNull(),
    payload: jsonb('payload').$type<JsonObject>().notNull(),
};

export const schedules = schedulerSchema.table('schedules', {
    id: uuid('id').primaryKey().defaultRandom(), deviceUdid: text('device_udid').notNull(), ...taskColumns,
    timing: jsonb('timing').$type<ScheduleTiming>().notNull(),
    status: scheduleStatus('status').notNull().default('active'),
    runWindowMinutes: integer('run_window_minutes').notNull().default(30),
    nextRunAt: timestamp('next_run_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [
    index('schedules_due_idx').on(table.status, table.nextRunAt),
    index('schedules_device_idx').on(table.deviceUdid, table.createdAt),
    index('schedules_plugin_idx').on(table.pluginId, table.taskType, table.taskVersion),
]);

export const executions = schedulerSchema.table('executions', {
    id: uuid('id').primaryKey().defaultRandom(),
    scheduleId: uuid('schedule_id').references(() => schedules.id, { onDelete: 'set null' }),
    deviceUdid: text('device_udid').notNull(), ...taskColumns,
    scheduledFor: timestamp('scheduled_for', { withTimezone: true, mode: 'date' }).notNull(),
    deadlineAt: timestamp('deadline_at', { withTimezone: true, mode: 'date' }).notNull(),
    status: executionStatus('status').notNull().default('queued'), queueJobId: text('queue_job_id'),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'date' }), exitCode: integer('exit_code'),
    error: text('error'), stopRequestedAt: timestamp('stop_requested_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [
    uniqueIndex('executions_schedule_occurrence_idx').on(table.scheduleId, table.scheduledFor),
    index('executions_device_status_idx').on(table.deviceUdid, table.status),
    index('executions_plugin_idx').on(table.pluginId, table.taskType, table.taskVersion),
]);

export const executionAttempts = schedulerSchema.table('execution_attempts', {
    executionId: uuid('execution_id').notNull().references(() => executions.id, { onDelete: 'cascade' }),
    attempt: integer('attempt').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'date' }), exitCode: integer('exit_code'), error: text('error'),
}, (table) => [primaryKey({ columns: [table.executionId, table.attempt] })]);

export const executionLogs = schedulerSchema.table('execution_logs', {
    id: integer('id').primaryKey().generatedAlwaysAsIdentity(),
    executionId: uuid('execution_id').notNull().references(() => executions.id, { onDelete: 'cascade' }),
    attempt: integer('attempt').notNull(), line: text('line').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [index('execution_logs_execution_idx').on(table.executionId, table.id)]);

export const assets = schedulerSchema.table('assets', {
    id: uuid('id').primaryKey().defaultRandom(),
    scheduleId: uuid('schedule_id').references(() => schedules.id, { onDelete: 'cascade' }),
    executionId: uuid('execution_id').references(() => executions.id, { onDelete: 'cascade' }),
    relativePath: text('relative_path').notNull().unique(), originalName: text('original_name').notNull(),
    mimeType: text('mime_type').notNull(), size: bigint('size', { mode: 'number' }).notNull(), sha256: text('sha256').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [index('assets_schedule_idx').on(table.scheduleId), index('assets_execution_idx').on(table.executionId)]);

export const pipelineItemStatus = schedulerSchema.enum('pipeline_item_status', [
    'ready', 'publishing', 'published', 'failed', 'cancelled',
]);

/** Ready-to-post inbox: video + caption, drained at fixed EST check times. */
export const pipelineItems = schedulerSchema.table('pipeline_items', {
    id: uuid('id').primaryKey().defaultRandom(),
    deviceUdid: text('device_udid').notNull(),
    status: pipelineItemStatus('status').notNull().default('ready'),
    caption: text('caption'),
    assetId: uuid('asset_id').references(() => assets.id, { onDelete: 'restrict' }),
    executionId: uuid('execution_id').references(() => executions.id, { onDelete: 'set null' }),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }),
}, (table) => [
    index('pipeline_items_device_status_idx').on(table.deviceUdid, table.status, table.createdAt),
    index('pipeline_items_asset_idx').on(table.assetId),
]);

/** Operator-written X post queue: text only, drained one item at a time. */
export const xQueueItems = schedulerSchema.table('x_queue_items', {
    id: uuid('id').primaryKey().defaultRandom(),
    deviceUdid: text('device_udid').notNull(),
    status: pipelineItemStatus('status').notNull().default('ready'),
    text: text('text').notNull(),
    executionId: uuid('execution_id').references(() => executions.id, { onDelete: 'set null' }),
    error: text('error'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    publishedAt: timestamp('published_at', { withTimezone: true, mode: 'date' }),
}, (table) => [
    index('x_queue_items_device_status_idx').on(table.deviceUdid, table.status, table.createdAt),
]);

export const xAccounts = schedulerSchema.table('x_accounts', {
    id: uuid('id').primaryKey().defaultRandom(),
    deviceUdid: text('device_udid').notNull(),
    expectedHandle: text('expected_handle').notNull(),
    bindingVersion: integer('binding_version').notNull().default(1),
    verifiedAt: timestamp('verified_at', { withTimezone: true, mode: 'date' }),
    appVersion: text('app_version'),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [
    uniqueIndex('x_accounts_udid_idx').on(table.deviceUdid),
    uniqueIndex('x_accounts_handle_idx').on(sql`lower(${table.expectedHandle})`),
]);

export const xConfigVersions = schedulerSchema.table('x_config_versions', {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id').notNull().references(() => xAccounts.id, { onDelete: 'restrict' }),
    revision: integer('revision').notNull(),
    /**
     * Account binding this revision was saved under. A revision saved before a
     * handle change must never run after it: the pinned strategy belongs to
     * the old binding.
     */
    bindingVersion: integer('binding_version').notNull().default(1),
    strategy: text('strategy').notNull().default('daytime'),
    strategyConfig: jsonb('strategy_config').$type<XStrategyConfig>().notNull().default(sql`'{}'::jsonb`),
    personaText: text('persona_text').notNull(),
    personaSha256: text('persona_sha256').notNull(),
    postPromptText: text('post_prompt_text').notNull(),
    postPromptSha256: text('post_prompt_sha256').notNull(),
    commentPromptText: text('comment_prompt_text').notNull(),
    commentPromptSha256: text('comment_prompt_sha256').notNull(),
    baseUrlEnvName: text('base_url_env_name').notNull(),
    apiKeyEnvName: text('api_key_env_name').notNull(),
    modelEnvName: text('model_env_name').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [
    uniqueIndex('x_config_versions_revision_idx').on(table.accountId, table.revision),
    check('x_config_versions_strategy', sql`${table.strategy} in ('daytime', 'light', 'dense')`),
]);

export const xWorkers = schedulerSchema.table('x_workers', {
    accountId: uuid('account_id').primaryKey().references(() => xAccounts.id, { onDelete: 'restrict' }),
    configRevision: integer('config_revision').notNull(),
    runEpoch: integer('run_epoch').notNull().default(1),
    nextTickSeq: integer('next_tick_seq').notNull().default(1),
    status: text('status').notNull().default('paused'),
    phase: text('phase').notNull().default('browsing'),
    nextActionAt: timestamp('next_action_at', { withTimezone: true, mode: 'date' }),
    currentTickId: uuid('current_tick_id'),
    boutRemaining: integer('bout_remaining').notNull().default(0),
    offlineAttempts: integer('offline_attempts').notNull().default(0),
    haltReason: text('halt_reason'),
    version: integer('version').notNull().default(1),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [
    index('x_workers_due_idx').on(table.status, table.nextActionAt),
    check('x_workers_status', sql`${table.status} in ('paused', 'enabled', 'halted')`),
    check('x_workers_phase', sql`${table.phase} in ('browsing', 'rest', 'night', 'offline')`),
]);

/** One real operating session, opened by the executor and closed at the end. */
export const xSessions = schedulerSchema.table('x_sessions', {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id').notNull().references(() => xAccounts.id, { onDelete: 'restrict' }),
    executionId: uuid('execution_id'),
    configRevision: integer('config_revision').notNull(),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'date' }),
    outcome: text('outcome'),
    haltReason: text('halt_reason'),
});

export const xTicks = schedulerSchema.table('x_ticks', {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id').notNull().references(() => xAccounts.id, { onDelete: 'restrict' }),
    deviceUdid: text('device_udid').notNull(),
    runEpoch: integer('run_epoch'),
    tickSeq: integer('tick_seq'),
    configRevision: integer('config_revision').notNull(),
    bindingVersion: integer('binding_version').notNull(),
    scheduledFor: timestamp('scheduled_for', { withTimezone: true, mode: 'date' }).notNull(),
    executionId: uuid('execution_id').references(() => executions.id, { onDelete: 'set null' }),
    sessionId: uuid('session_id').references(() => xSessions.id),
    strategyId: text('strategy_id'),
    claimToken: text('claim_token'),
    stage: text('stage').notNull().default('queued'),
    action: text('action'),
    outcome: text('outcome'),
    reason: text('reason'),
    generatedText: text('generated_text'),
    readbackText: text('readback_text'),
    targetTextHash: text('target_text_hash'),
    targetFingerprint: text('target_fingerprint'),
    intentAt: timestamp('intent_at', { withTimezone: true, mode: 'date' }),
    quotaDay: text('quota_day'),
    quotaState: text('quota_state').notNull().default('none'),
    evidence: jsonb('evidence').$type<JsonObject>(),
    resolution: text('resolution'),
    version: integer('version').notNull().default(1),
    startedAt: timestamp('started_at', { withTimezone: true, mode: 'date' }),
    finishedAt: timestamp('finished_at', { withTimezone: true, mode: 'date' }),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [
    uniqueIndex('x_ticks_execution_idx').on(table.executionId).where(sql`${table.executionId} is not null`),
    uniqueIndex('x_ticks_open_idx').on(table.accountId).where(sql`${table.finishedAt} is null`),
    index('x_ticks_quota_idx').on(table.accountId, table.quotaDay, table.action, table.quotaState),
    uniqueIndex('x_ticks_page_target_idx').on(table.accountId, table.bindingVersion, table.targetFingerprint)
        .where(sql`${table.targetFingerprint} is not null and ${table.quotaState} in ('reserved', 'counted')`),
    check('x_ticks_page_action', sql`${table.targetFingerprint} is null or (${table.action} is not null and ${table.action} in ('like', 'follow', 'comment', 'post') and ${table.evidence} is not null)`),
    check('x_ticks_stage', sql`${table.stage} in ('queued', 'observing', 'generating', 'prepared', 'intent_recorded', 'completed')`),
    check('x_ticks_outcome', sql`${table.outcome} is null or ${table.outcome} in ('idle', 'offline', 'scrolled', 'sent', 'liked', 'ambiguous', 'halted', 'cancelled')`),
    check('x_ticks_quota_state', sql`${table.quotaState} in ('none', 'reserved', 'counted', 'released')`),
    check('x_ticks_resolution', sql`${table.resolution} is null or ${table.resolution} in ('not_sent', 'sent_elsewhere')`),
]);

export const xEvents = schedulerSchema.table('x_events', {
    id: uuid('id').primaryKey().defaultRandom(),
    accountId: uuid('account_id').notNull().references(() => xAccounts.id, { onDelete: 'restrict' }),
    tickId: uuid('tick_id').references(() => xTicks.id, { onDelete: 'restrict' }),
    eventType: text('event_type').notNull(),
    action: text('action'),
    reason: text('reason'),
    conclusion: text('conclusion'),
    note: text('note'),
    operatorId: text('operator_id').notNull().default('local-operator'),
    details: jsonb('details').$type<JsonObject>().notNull().default({}),
    createdAt: timestamp('created_at', { withTimezone: true, mode: 'date' }).notNull().defaultNow(),
}, (table) => [
    index('x_events_account_idx').on(table.accountId, table.createdAt),
    index('x_events_tick_idx').on(table.tickId),
]);

export type ScheduleRow = typeof schedules.$inferSelect;
export type ExecutionRow = typeof executions.$inferSelect;
export type PipelineItemRow = typeof pipelineItems.$inferSelect;
export type XQueueItemRow = typeof xQueueItems.$inferSelect;
