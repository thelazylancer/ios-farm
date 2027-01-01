/** Operator surfaces for the X plugin: the real-device overview and the device panel.
 *
 * Everything here is device-scoped. Fake accounts (`fake:*`) are historical
 * test data and are never queried or rendered. Routes only orchestrate:
 * config revisions come from `upsertDeviceAccount`, quota and session state
 * from the store, and every write action becomes a device task.
 */

import { readFile, writeFile } from 'node:fs/promises';

import { and, asc, desc, eq, inArray, isNotNull, isNull, sql } from 'drizzle-orm';
import type { FastifyReply } from 'fastify';

import type { RegisteredDevice } from '../devices/registry.js';
import { farmStaggerSlot } from '../devices/farm-order.js';
import { xEvents, xSessions, xTicks, xWorkers } from '../database/schema.js';
import type { PluginRouteContext } from '../plugin.js';
import type { JsonObject, ScheduleTiming } from '../types.js';
import {
    X_MAX_CHARS_LIMIT,
    X_STRATEGY_LABELS,
    X_STRATEGY_PRESETS,
    XDeviceConfigError,
    defaultXStrategy,
    isXStrategyId,
    normalizeXHandle,
    parseXDeviceConfig,
    readXStrategyForm,
    xStrategySummary,
} from './config.js';
import type {
    XDayCounts,
    XDeviceConfig,
    XStrategyConfig,
    XStrategyId,
    XVerificationState,
} from './contracts.js';
import {
    ModelConfigError,
    PROVIDERS,
    keylessEndpoint,
    listModels,
    modelStatusLine,
    providerAssignments,
    providerEnv,
    upsertEnvText,
} from './model.js';
import { isPagePublicationAction } from './page-proof.js';
import { sessionDurationMinutes } from './policy.js';
import { XCommandError } from './repository.js';
import { ScheduleConflictError, ScheduleTransitionError } from '../scheduler/repository.js';
import {
    cancelXQueueItem,
    enqueueXQueueItem,
    listXQueueItems,
    loadDeviceAccount,
    listXWorkers,
    recoverStaleSessions,
    setOperatorStatus,
    upsertDeviceAccount,
} from './store.js';
import { shanghaiDay } from './time.js';

const X_PLUGIN_ID = 'local.x';
const X_TASK_SESSION = 'x-session';
const X_TASK_BROWSE = 'x-browse';
const X_TASK_POST = 'x-post';
const X_TASK_REPLY = 'x-reply';
const X_TASK_VERIFY = 'x-verify';
const X_TASK_QUEUE = 'x-queue-drain';
const BROWSE_MINUTES = 10;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const PROVIDER_LABELS: Record<string, string> = {
    magpie: 'magpie',
    openai: 'OpenAI',
    azure: 'Azure',
    gemini: 'Gemini',
    anthropic: 'Anthropic',
    deepseek: 'DeepSeek',
    'opencode-go': 'OpenCode Go',
    commandcode: 'Command Code',
};

const STATUS_LABELS: Record<string, string> = {
    enabled: '运行中',
    paused: '已暂停',
    halted: '已停止',
    unsaved: '未保存',
    disabled: '已断开',
};

const OUTCOME_LABELS: Record<string, string> = {
    sent: '已发送',
    ambiguous: '结果不明，等待核对',
    liked: '已点赞',
    scrolled: '浏览了',
    idle: '空过',
    offline: '离线',
    halted: '已停下',
    cancelled: '已取消',
};

const ACTION_LABELS = {
    post: '发帖',
    comment: '回帖',
    like: '点赞',
    follow: '关注',
} as const;

const PAGE_ACTION_LABELS = {
    publish: '发帖',
    quote: '引用转帖',
    comment: '评论',
    reply: '回复评论',
    like: '点赞',
    unlike: '取消点赞',
    commentLike: '评论点赞',
    follow: '关注',
    unfollow: '取消关注',
    profileFollow: '从个人页关注',
    profileUnfollow: '从个人页取消关注',
    repost: '转帖',
    unrepost: '取消转帖',
    bookmark: '收藏',
    unbookmark: '取消收藏',
    delete: '删除',
} as const;

const PAGE_SOURCE_LABELS = { home: '主页', detail: '详情页', profile: '他人主页', self: '本人帖子页' } as const;

function knownReconcileKey<Key extends string>(labels: Record<Key, string>, value: string | null | undefined): Key | null {
    return value && Object.hasOwn(labels, value) ? value as Key : null;
}

const HALT_LABELS: Record<string, string> = {
    unknown_send: '上次发送结果不明，等人工核对',
    handle_mismatch: '登录账号与配置不一致',
    composer_unreadable: '发帖器无法逐字回读，已停止写操作',
    session_interrupted: '会话中断',
    schedule_rebuild_failed: '排期重建失败',
};

const timeFormatter = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Shanghai',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
});

function escapeHtml(value: unknown): string {
    return String(value ?? '').replace(/[&<>"']/g, (character) => ({
        '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
    })[character] ?? character);
}

function text(body: unknown, key: string): string {
    if (!body || typeof body !== 'object') return '';
    const value = (body as Record<string, unknown>)[key];
    return typeof value === 'string' ? value : '';
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isFakeUdid(value: string): boolean {
    return value.toLowerCase().startsWith('fake:');
}

function asString(value: unknown): string {
    return typeof value === 'string' ? value : '';
}

function statusLabel(status: string): string {
    return STATUS_LABELS[status] ?? '状态未知';
}

function outcomeLabel(outcome: string | null | undefined): string {
    return outcome ? OUTCOME_LABELS[outcome] ?? escapeHtml(outcome) : '还没有记录';
}

function haltLabel(reason: string | null | undefined): string {
    if (!reason) return '无';
    return HALT_LABELS[reason] ?? escapeHtml(reason);
}

function writeStatus(status: string): 'ok' | 'warn' | 'bad' | 'idle' {
    if (status === 'enabled') return 'ok';
    if (status === 'halted' || status === 'disabled') return 'bad';
    return 'idle';
}

function formatMoment(value: Date | string | null | undefined): string {
    if (!value) return '未安排';
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '未安排';
    const parts: Record<string, string> = {};
    for (const part of timeFormatter.formatToParts(date)) parts[part.type] = part.value;
    return `${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

function formatDate(value: Date | string | null | undefined): string {
    if (!value) return '—';
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) return '—';
    const parts: Record<string, string> = {};
    for (const part of timeFormatter.formatToParts(date)) parts[part.type] = part.value;
    return `${parts.year}-${parts.month}-${parts.day} ${parts.hour}:${parts.minute}`;
}

function plainNumber(value: number): string {
    return String(Number(value.toFixed(4)));
}

function seconds(ms: number): number {
    return Number((ms / 1_000).toFixed(4));
}

interface ModelReadiness {
    provider: string;
    label: string;
    ready: boolean;
    missing: string[];
    model: string;
}

function modelReadiness(provider: string): ModelReadiness {
    const label = PROVIDER_LABELS[provider] ?? provider;
    let names;
    try {
        names = providerEnv(provider);
    } catch {
        return { provider, label, ready: false, missing: ['入口'], model: '' };
    }
    const baseUrl = process.env[names.baseUrlEnvName];
    const apiKey = process.env[names.apiKeyEnvName];
    const model = process.env[names.modelEnvName] ?? '';
    const missing: string[] = [];
    if (!baseUrl) missing.push('地址');
    if (!apiKey && !keylessEndpoint(baseUrl, names.apiKeyEnvName)) missing.push('密钥');
    if (!model) missing.push('模型名');
    return { provider, label, ready: missing.length === 0, missing, model };
}

interface DisplayXConfig {
    expectedHandle: string;
    provider: string;
    providerValid: boolean;
    personaText: string;
    postPromptText: string;
    commentPromptText: string;
    strategy: XStrategyConfig;
    verification?: XVerificationState;
    scheduleIds: string[];
}

function displayVerification(value: unknown): XVerificationState | undefined {
    if (!isRecord(value)) return undefined;
    const state: XVerificationState = {};
    let found = false;
    if (typeof value.appVersion === 'string' && value.appVersion.trim()) {
        state.appVersion = value.appVersion.trim();
        found = true;
    }
    for (const key of ['handle', 'composer', 'like', 'reply'] as const) {
        const section = value[key];
        if (!isRecord(section)) continue;
        const at = section.verifiedAt;
        if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) continue;
        state[key] = { verifiedAt: at };
        found = true;
    }
    return found ? state : undefined;
}

function matchesBinding(raw: JsonObject | undefined, handle: string): boolean {
    return normalizeXHandle(asString(raw?.expectedHandle)).toLowerCase() === normalizeXHandle(handle).toLowerCase();
}

/** Only the device can supply runtime verification; only the DB supplies account content. */
function boundConfig(device: RegisteredDevice, config: XDeviceConfig): XDeviceConfig {
    const raw = device.pluginData?.[X_PLUGIN_ID];
    if (!isRecord(raw) || !asString(raw.expectedHandle).trim()) throw new XDeviceConfigError('缺少 X 设备绑定');
    if (!matchesBinding(raw, config.expectedHandle)) throw new XRouteError(409, '设备绑定与数据库账号不一致，请重新核对');
    return parseXDeviceConfig({
        ...raw,
        ...config,
        strategy: config.strategy as unknown as JsonObject,
        verification: raw?.verification ?? null,
        coordinates: raw?.coordinates ?? null,
        autopilot: raw?.autopilot ?? null,
    });
}

function displayConfig(raw: JsonObject | undefined, account?: Partial<XDeviceConfig>): DisplayXConfig {
    const source = isRecord(raw) ? raw : {};
    const snapshot = account?.expectedHandle && matchesBinding(raw, account.expectedHandle) ? account : undefined;
    let provider = snapshot?.provider ?? (asString(source.provider).trim() || 'magpie');
    let providerValid = true;
    try {
        providerEnv(provider);
    } catch {
        providerValid = false;
        provider = 'magpie';
    }
    const strategy = snapshot?.strategy ?? defaultXStrategy();
    const autopilot = isRecord(source.autopilot) ? source.autopilot : {};
    const scheduleIds = Array.isArray(autopilot.scheduleIds)
        ? autopilot.scheduleIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
        : [];
    return {
        expectedHandle: asString(source.expectedHandle).replace(/^@+/, '').trim(),
        provider,
        providerValid,
        personaText: snapshot?.personaText ?? '',
        postPromptText: snapshot?.postPromptText ?? '',
        commentPromptText: snapshot?.commentPromptText ?? '',
        strategy,
        verification: displayVerification(source.verification),
        scheduleIds,
    };
}

function emptyCounts(): XDayCounts {
    return { post: 0, comment: 0, like: 0 };
}

function strategyCaps(strategy: XStrategyConfig): XDayCounts {
    return { post: strategy.post.cap, comment: strategy.reply.cap, like: strategy.like.cap };
}

function providerOptions(selected: string): string {
    return (Object.keys(PROVIDERS) as Array<keyof typeof PROVIDERS>)
        .map((id) => `<option value="${escapeHtml(id)}"${id === selected ? ' selected' : ''}>${escapeHtml(PROVIDER_LABELS[id] ?? id)}</option>`)
        .join('');
}

function presetOptions(selected: XStrategyId): string {
    return (Object.keys(X_STRATEGY_PRESETS) as XStrategyId[]).map((id) => {
        const preset = X_STRATEGY_PRESETS[id];
        return `<option value="${id}"${id === selected ? ' selected' : ''}>${escapeHtml(X_STRATEGY_LABELS[id])} · ${String(preset.window.startHour).padStart(2, '0')}:00–${String(preset.window.endHour).padStart(2, '0')}:00 · 每天 ${preset.session.perDay} 场</option>`;
    }).join('');
}

/** Form-unit preset values for the panel's client-side fill. */
function presetFormValues(preset: XStrategyConfig): Record<string, number> {
    return {
        windowStart: preset.window.startHour,
        windowEnd: preset.window.endHour,
        perDay: preset.session.perDay,
        durationMin: preset.session.durationMin,
        durationMax: preset.session.durationMax,
        flickMin: seconds(preset.browse.flickMinMs),
        flickMax: seconds(preset.browse.flickMaxMs),
        boutMin: preset.browse.boutMin,
        boutMax: preset.browse.boutMax,
        restMin: seconds(preset.browse.restMinMs),
        restMax: seconds(preset.browse.restMaxMs),
        dwellMin: seconds(preset.browse.dwellMinMs),
        dwellMax: seconds(preset.browse.dwellMaxMs),
        postCap: preset.post.cap,
        postProbability: preset.post.probability,
        postMaxChars: preset.post.maxChars,
        replyCap: preset.reply.cap,
        replyUntil: preset.reply.until,
        replyMaxChars: preset.reply.maxChars,
        replyMinConfidence: preset.reply.minTargetConfidence,
        likeCap: preset.like.cap,
        likeUntil: preset.like.until,
    };
}

function presetFormJson(): string {
    const presets: Record<string, Record<string, number>> = {};
    for (const id of Object.keys(X_STRATEGY_PRESETS) as XStrategyId[]) {
        presets[id] = presetFormValues(X_STRATEGY_PRESETS[id]);
    }
    return JSON.stringify(presets).replace(/</g, '\\u003c');
}

function strategyChips(strategy: XStrategyConfig): Record<string, string> {
    const pct = (value: number) => `${Math.round(value * 100)}%`;
    return {
        window: `窗口 ${String(strategy.window.startHour).padStart(2, '0')}:00–${String(strategy.window.endHour).padStart(2, '0')}:00 · 每天 ${strategy.session.perDay} 场 · ${strategy.session.durationMin}–${strategy.session.durationMax} 分钟`,
        browse: `滑动 ${plainNumber(seconds(strategy.browse.flickMinMs))}–${plainNumber(seconds(strategy.browse.flickMaxMs))} 秒 · 每轮 ${strategy.browse.boutMin}–${strategy.browse.boutMax} 下 · 休息 ${plainNumber(seconds(strategy.browse.restMinMs))}–${plainNumber(seconds(strategy.browse.restMaxMs))} 秒 · 停留 ${plainNumber(seconds(strategy.browse.dwellMinMs))}–${plainNumber(seconds(strategy.browse.dwellMaxMs))} 秒`,
        post: `每天 ${strategy.post.cap} 条 · 概率 ${pct(strategy.post.probability)} · 最多 ${strategy.post.maxChars} 字`,
        reply: `每天 ${strategy.reply.cap} 条 · 触发 ${pct(strategy.reply.until)} · 最多 ${strategy.reply.maxChars} 字 · 置信度 ${pct(strategy.reply.minTargetConfidence)}`,
        like: `每天 ${strategy.like.cap} 个 · 触发 ${pct(strategy.like.until)}`,
    };
}

interface StrategyField {
    name: string;
    label: string;
    value: number;
    min: number;
    max: number;
    step: string;
    hint?: string;
}

function strategyField(field: StrategyField): string {
    const id = `x-f-${field.name}`;
    return `<label class="x-field" for="${id}"><span>${escapeHtml(field.label)}</span>`
        + `<input id="${id}" name="${escapeHtml(field.name)}" type="number" inputmode="decimal"`
        + ` min="${field.min}" max="${field.max}" step="${field.step}" value="${plainNumber(field.value)}"`
        + `${field.hint ? ` aria-describedby="${id}-hint"` : ''}>`
        + `${field.hint ? `<small id="${id}-hint">${escapeHtml(field.hint)}</small>` : ''}</label>`;
}

function verificationBadge(label: string, at: string | undefined): string {
    const ok = typeof at === 'string' && !Number.isNaN(Date.parse(at));
    return `<span class="x-verify${ok ? ' is-ok' : ' is-missing'}"><span class="x-led" aria-hidden="true"></span>`
        + `${escapeHtml(label)}${ok ? ' 已校验' : ' 未校验'}`
        + `${ok ? `<time datetime="${escapeHtml(at)}">${escapeHtml(formatDate(at))}</time>` : ''}</span>`;
}

function noticeHtml(notice?: { kind: 'ok' | 'error'; text: string }): string {
    if (!notice) return '';
    return `<p class="x-notice x-notice-${notice.kind}" role="${notice.kind === 'error' ? 'alert' : 'status'}">${escapeHtml(notice.text)}</p>`;
}

export interface XPanelView {
    udid: string;
    deviceName: string;
    disabled: boolean;
    saved: boolean;
    status: string;
    revision: number | null;
    display: DisplayXConfig;
    counts: XDayCounts;
    nextSessionAt: Date | null;
    lastOutcome: string | null;
    lastReason: string | null;
    haltReason: string | null;
    ambiguous: Array<{
        id: string;
        action: string | null;
        generatedText: string | null;
        readbackText: string | null;
        createdAt: Date;
        uiAction?: keyof typeof PAGE_ACTION_LABELS | null;
        source?: keyof typeof PAGE_SOURCE_LABELS | null;
        executionIdPrefix?: string | null;
        intentAt?: Date | null;
    }>;
}

export interface XOverviewRow {
    device: RegisteredDevice;
    display: DisplayXConfig;
    status: string;
    revision: number | null;
    haltReason: string | null;
    counts: XDayCounts;
    nextSessionAt: Date | null;
    lastOutcome: string | null;
}

export function renderXWorkers(rows: XOverviewRow[], message = '', modelLine = modelStatusLine(process.env)): string {
    const modelItems = modelLine.split(' · ').filter(Boolean);
    const readyCount = modelItems.filter((item) => item.endsWith('已齐')).length;
    const cards = rows.map((row) => {
        const caps = strategyCaps(row.display.strategy);
        const status = row.device.disabled ? 'disabled' : row.status;
        const handle = row.display.expectedHandle || '未绑定';
        return `<article class="x-worker x-worker-${writeStatus(status)}" data-x-worker="${escapeHtml(row.device.udid)}">
            <div class="x-worker-top">
                <div class="x-worker-id">
                    <span class="x-led x-led-${writeStatus(status)}" aria-hidden="true"></span>
                    <div>
                        <h3>@${escapeHtml(handle)}</h3>
                        <p>${escapeHtml(row.device.name)} · <code>${escapeHtml(row.device.udid)}</code></p>
                    </div>
                </div>
                <span class="x-badge x-badge-${writeStatus(status)}">${escapeHtml(statusLabel(status))}</span>
            </div>
            <dl class="x-worker-metrics">
                <div><dt>今日发帖</dt><dd><b>${row.counts.post}</b><span>/ ${caps.post}</span></dd></div>
                <div><dt>今日回帖</dt><dd><b>${row.counts.comment}</b><span>/ ${caps.comment}</span></dd></div>
                <div><dt>今日点赞</dt><dd><b>${row.counts.like}</b><span>/ ${caps.like}</span></dd></div>
            </dl>
            <dl class="x-worker-meta">
                <div><dt>下次会话</dt><dd>${escapeHtml(formatMoment(row.nextSessionAt))}</dd></div>
                <div><dt>最近结果</dt><dd>${escapeHtml(outcomeLabel(row.lastOutcome))}</dd></div>
                <div><dt>暂停原因</dt><dd>${escapeHtml(haltLabel(row.haltReason))}</dd></div>
            </dl>
            <footer class="x-worker-foot">
                <span>${escapeHtml(xStrategySummary(row.display.strategy))}${row.revision ? ` · 配置 #${row.revision}` : ' · 尚未保存'}</span>
                <a class="button secondary" href="/devices/${encodeURIComponent(row.device.udid)}#x-panel">打开设备面板</a>
            </footer>
        </article>`;
    }).join('');

    const empty = `<div class="empty-state x-empty">
        <span class="empty-icon" aria-hidden="true"></span>
        <h2>还没有绑定 X 账号</h2>
        <p>先注册设备，再在设备页绑定 X 账号。总览只显示真实设备。</p>
        <a class="button secondary" href="/devices/register">注册设备</a>
    </div>`;

    return `<section id="x-workers" class="x-workers" lang="zh-CN" aria-live="polite">
        ${message ? `<p class="x-notice x-notice-ok" role="status">${escapeHtml(message)}</p>` : ''}
        <div class="x-overview-bar">
            <span class="x-overview-count"><b>${rows.length}</b> 台真机已绑定</span>
            <details class="x-model-status-wrap">
                <summary>全局模型 <strong>${readyCount}/${modelItems.length}</strong> 已齐</summary>
                <div class="x-model-status">${modelItems.map((item) => `<span class="x-model-chip${item.endsWith('已齐') ? ' ready' : ''}">${escapeHtml(item)}</span>`).join('')}</div>
            </details>
        </div>
        ${rows.length ? `<div class="x-worker-grid">${cards}</div>` : empty}
    </section>`;
}

function isReconcilePublication(action: string | null, uiAction?: string | null): boolean {
    return uiAction ? isPagePublicationAction(uiAction) : action === 'post' || action === 'comment';
}

function renderReconcileItem(tick: XPanelView['ambiguous'][number], path: string): string {
    const { uiAction } = tick;
    const legacyAction = knownReconcileKey(ACTION_LABELS, tick.action);
    const actionLabel = uiAction ? PAGE_ACTION_LABELS[uiAction] : legacyAction ? ACTION_LABELS[legacyAction] : 'X 操作';
    const publication = isReconcilePublication(tick.action, uiAction);
    const recordedAt = tick.intentAt ?? tick.createdAt;
    return `<article class="x-reconcile-item">
        <header>
            <strong>${actionLabel}</strong>
            ${uiAction ? `<code>${escapeHtml(uiAction)}</code>` : ''}
            ${tick.source ? `<span>来源 ${PAGE_SOURCE_LABELS[tick.source]} <code>${escapeHtml(tick.source)}</code></span>` : ''}
            ${tick.executionIdPrefix ? `<span>执行号 <code>${escapeHtml(tick.executionIdPrefix)}…</code></span>` : ''}
            <span>${tick.intentAt ? '意图时间' : '记录时间'} <time datetime="${escapeHtml(recordedAt.toISOString())}">${escapeHtml(formatDate(recordedAt))}</time></span>
            <span class="x-badge x-badge-warn">结果不明</span>
        </header>
        ${publication ? `<p class="x-reconcile-text"><span>提交文案</span>${escapeHtml(tick.generatedText || '没有文字记录')}</p>
        <p class="x-reconcile-text"><span>提交前回读</span>${escapeHtml(tick.readbackText || '没有文字回读')}</p>
        <p class="x-hint">文案和提交前回读仅记录输入，不能证明发送成功。</p>` : ''}
        <form method="post" action="${path}/reconcile" data-x-form="reconcile">
            <input type="hidden" name="tickId" value="${escapeHtml(tick.id)}">
            <label for="x-reconcile-${escapeHtml(tick.id)}">结论
                <select id="x-reconcile-${escapeHtml(tick.id)}" name="conclusion" required>
                    <option value="" selected disabled>请选择核对结论</option>
                    <option value="not_sent">${publication ? '确认未发送' : '确认操作未生效'}</option>
                    <option value="sent_elsewhere">${publication ? '确认已发送' : '确认操作已生效'}</option>
                </select>
            </label>
            <label for="x-reconcile-note-${escapeHtml(tick.id)}">核对说明 <textarea id="x-reconcile-note-${escapeHtml(tick.id)}" name="note" rows="2" required placeholder="写清楚在 X 中核实到的结果。"></textarea></label>
            <button class="button secondary" type="submit">保存核对，保持暂停</button>
        </form>
    </article>`;
}

export function renderXDevicePanel(view: XPanelView, notice?: { kind: 'ok' | 'error'; text: string }): string {
    const strategy = view.display.strategy;
    const caps = strategyCaps(strategy);
    const chips = strategyChips(strategy);
    const readiness = modelReadiness(view.display.provider);
    const status = view.disabled ? 'disabled' : view.status;
    const verification = view.display.verification;
    const handleVerified = Boolean(verification?.handle?.verifiedAt);
    const composerVerified = Boolean(verification?.composer?.verifiedAt);
    const path = `/plugins/local.x/devices/${encodeURIComponent(view.udid)}`;
    const preset = presetFormValues(strategy);
    const canSchedule = Boolean(view.revision) && !view.disabled && composerVerified;
    let modelEnv = providerEnv('magpie');
    try {
        modelEnv = providerEnv(view.display.provider);
    } catch {
        // A malformed stored provider falls back to the panel's default entry.
    }
    const modelBaseUrl = process.env[modelEnv.baseUrlEnvName] ?? '';
    const modelName = process.env[modelEnv.modelEnvName] ?? '';

    const check = (ok: boolean, label: string) => `<li class="x-check${ok ? ' is-ok' : ' is-missing'}"><span class="x-led" aria-hidden="true"></span>${escapeHtml(label)}</li>`;

    const reconcile = view.ambiguous.length
        ? view.ambiguous.map((tick) => renderReconcileItem(tick, path)).join('')
        : `<p class="x-empty-inline">没有待核对的操作。</p>`;

    const panel = `<div id="x-panel-live" class="x-panel-live" data-x-panel-body>
        ${noticeHtml(notice)}
        <div class="x-status-rail" role="group" aria-label="运营概况">
            <span class="x-state x-state-${writeStatus(status)}"><span class="x-led" aria-hidden="true"></span>${escapeHtml(statusLabel(status))}</span>
            <span class="x-rail-kv"><span>策略</span><strong>${escapeHtml(xStrategySummary(strategy))}</strong></span>
            <span class="x-rail-kv"><span>下次</span><strong>${escapeHtml(formatMoment(view.nextSessionAt))}</strong></span>
            <span class="x-rail-kv"><span>配置</span><strong>${view.revision ? `#${view.revision}` : '未保存'}</strong></span>
            <span class="x-rail-kv"><span>模型</span><strong class="${readiness.ready ? 'is-ok' : 'is-bad'}">${readiness.ready ? '已就绪' : `缺${readiness.missing.join('、')}`}</strong></span>
        </div>
        <div class="x-panel-grid">
            <form class="x-config" method="post" action="${path}/save" data-x-form="save" novalidate>
                <section class="x-card x-account-card" aria-labelledby="x-account-title">
                    <header class="x-card-head">
                        <div><h3 id="x-account-title">账号</h3><p>真机登录的 X 账号必须与这里逐字一致；不一致会停下，不自动切换。</p></div>
                        <span class="x-badge x-badge-${handleVerified ? 'ok' : 'warn'}">${handleVerified ? '账号已校验' : '账号未校验'}</span>
                    </header>
                    <div class="x-readonly-grid">
                        <div class="x-readonly"><span>设备</span><strong>${escapeHtml(view.deviceName)}</strong></div>
                        <div class="x-readonly"><span>设备编号</span><code>${escapeHtml(view.udid)}</code></div>
                    </div>
                    <div class="x-field-grid x-field-grid-2">
                        <label class="x-field" for="x-f-expectedHandle"><span>绑定账号</span><input id="x-f-expectedHandle" name="expectedHandle" value="${escapeHtml(view.display.expectedHandle)}" autocomplete="off" spellcheck="false" required placeholder="@handle"></label>
                        <label class="x-field" for="x-f-provider"><span>模型入口</span><select id="x-f-provider" name="provider">${providerOptions(view.display.provider)}</select></label>
                    </div>
                    <div class="x-verify-row" aria-label="真机校验状态">
                        ${verificationBadge('账号', verification?.handle?.verifiedAt)}
                        ${verificationBadge('发帖器', verification?.composer?.verifiedAt)}
                        ${verificationBadge('点赞', verification?.like?.verifiedAt)}
                        ${verificationBadge('回复', verification?.reply?.verifiedAt)}
                        <span class="x-verify-app">X 版本 <b>${escapeHtml(verification?.appVersion || '未知')}</b></span>
                    </div>
                    <div class="x-card-actions">
                        <button class="button secondary" type="submit" formaction="${path}/verify" formmethod="post" data-x-op>校验登录账号</button>
                        <button class="button secondary" type="submit">保存账号</button>
                        <span class="x-hint">校验只读，不会发帖或点赞。</span>
                    </div>
                </section>

                <section class="x-card" aria-labelledby="x-persona-title">
                    <header class="x-card-head">
                        <div><h3 id="x-persona-title">人设与模块提示</h3><p>可以先绑定账号，之后再配置人设。未配置时不生成文案。发帖和回帖可分别设置提示词。</p></div>
                    </header>
                    <label class="x-field" for="x-f-personaText"><span>人设 <small>这个账号是谁、关心什么、说话什么调子</small></span><textarea id="x-f-personaText" name="personaText" rows="3">${escapeHtml(view.display.personaText)}</textarea></label>
                    <div class="x-prompt-grid">
                        <label class="x-field" for="x-f-postPromptText"><span>发帖提示 <small>发帖模块写什么、什么时候不发</small></span><textarea id="x-f-postPromptText" name="postPromptText" rows="4">${escapeHtml(view.display.postPromptText)}</textarea></label>
                        <label class="x-field" for="x-f-commentPromptText"><span>回帖提示 <small>回帖模块挑什么帖、怎么接话</small></span><textarea id="x-f-commentPromptText" name="commentPromptText" rows="4">${escapeHtml(view.display.commentPromptText)}</textarea></label>
                    </div>
                </section>

                <section class="x-card x-strategy-card" aria-labelledby="x-strategy-title">
                    <header class="x-card-head">
                        <div><h3 id="x-strategy-title">策略</h3><p>预设只填表；保存后以字段为准。留空按预设。</p></div>
                        <label class="x-preset" for="x-f-preset">策略预设<select id="x-f-preset" name="preset">${presetOptions(strategy.preset)}</select></label>
                    </header>
                    <div class="x-chipbar" aria-live="polite">
                        <span class="x-chip" data-x-chip="window">${escapeHtml(chips.window)}</span>
                        <span class="x-chip" data-x-chip="browse">${escapeHtml(chips.browse)}</span>
                        <span class="x-chip" data-x-chip="post">${escapeHtml(chips.post)}</span>
                        <span class="x-chip" data-x-chip="reply">${escapeHtml(chips.reply)}</span>
                        <span class="x-chip" data-x-chip="like">${escapeHtml(chips.like)}</span>
                    </div>
                    <div class="x-fieldset-grid">
                        <fieldset class="x-fieldset">
                            <legend>窗口与会话</legend>
                            <div class="x-field-grid x-field-grid-2">
                                ${strategyField({ name: 'windowStart', label: '开始（时）', value: preset.windowStart, min: 0, max: 23, step: '1' })}
                                ${strategyField({ name: 'windowEnd', label: '结束（时）', value: preset.windowEnd, min: 1, max: 24, step: '1', hint: '24 表示到当天结束' })}
                                ${strategyField({ name: 'perDay', label: '每天场次', value: preset.perDay, min: 1, max: 4, step: '1' })}
                                ${strategyField({ name: 'durationMin', label: '单场最短（分钟）', value: preset.durationMin, min: 10, max: 90, step: '1' })}
                                ${strategyField({ name: 'durationMax', label: '单场最长（分钟）', value: preset.durationMax, min: 10, max: 90, step: '1' })}
                            </div>
                        </fieldset>
                        <fieldset class="x-fieldset">
                            <legend>浏览</legend>
                            <div class="x-field-grid x-field-grid-2">
                                ${strategyField({ name: 'flickMin', label: '最短滑动（秒）', value: preset.flickMin, min: 0.3, max: 120, step: '0.1' })}
                                ${strategyField({ name: 'flickMax', label: '最长滑动（秒）', value: preset.flickMax, min: 0.3, max: 120, step: '0.1' })}
                                ${strategyField({ name: 'boutMin', label: '每轮最少（下）', value: preset.boutMin, min: 1, max: 200, step: '1' })}
                                ${strategyField({ name: 'boutMax', label: '每轮最多（下）', value: preset.boutMax, min: 1, max: 200, step: '1' })}
                                ${strategyField({ name: 'restMin', label: '最短休息（秒）', value: preset.restMin, min: 0, max: 720, step: 'any' })}
                                ${strategyField({ name: 'restMax', label: '最长休息（秒）', value: preset.restMax, min: 0, max: 720, step: 'any' })}
                                ${strategyField({ name: 'dwellMin', label: '最短停留（秒）', value: preset.dwellMin, min: 0.5, max: 120, step: '0.1' })}
                                ${strategyField({ name: 'dwellMax', label: '最长停留（秒）', value: preset.dwellMax, min: 0.5, max: 120, step: '0.1' })}
                            </div>
                        </fieldset>
                        <fieldset class="x-fieldset">
                            <legend>发帖</legend>
                            <div class="x-field-grid x-field-grid-2">
                                ${strategyField({ name: 'postCap', label: '每天最多', value: preset.postCap, min: 0, max: 10, step: '1' })}
                                ${strategyField({ name: 'postProbability', label: '动作概率', value: preset.postProbability, min: 0, max: 1, step: '0.01' })}
                                ${strategyField({ name: 'postMaxChars', label: '最大字数', value: preset.postMaxChars, min: 1, max: 25_000, step: '1' })}
                            </div>
                        </fieldset>
                        <fieldset class="x-fieldset">
                            <legend>回帖</legend>
                            <div class="x-field-grid x-field-grid-2">
                                ${strategyField({ name: 'replyCap', label: '每天最多', value: preset.replyCap, min: 0, max: 50, step: '1' })}
                                ${strategyField({ name: 'replyUntil', label: '触发区间', value: preset.replyUntil, min: 0, max: 1, step: '0.01' })}
                                ${strategyField({ name: 'replyMaxChars', label: '最大字数', value: preset.replyMaxChars, min: 1, max: 25_000, step: '1' })}
                                ${strategyField({ name: 'replyMinConfidence', label: '最小目标置信度', value: preset.replyMinConfidence, min: 0, max: 1, step: '0.01' })}
                            </div>
                        </fieldset>
                        <fieldset class="x-fieldset">
                            <legend>点赞</legend>
                            <div class="x-field-grid x-field-grid-2">
                                ${strategyField({ name: 'likeCap', label: '每天最多', value: preset.likeCap, min: 0, max: 100, step: '1' })}
                                ${strategyField({ name: 'likeUntil', label: '触发区间', value: preset.likeUntil, min: 0, max: 1, step: '0.01' })}
                            </div>
                        </fieldset>
                    </div>
                    <script type="application/json" data-x-presets>${presetFormJson()}</script>
                    <div class="x-savebar">
                        <span class="x-form-error" data-x-form-error role="status" aria-live="assertive"></span>
                        <button class="button primary" type="submit">保存人设与策略</button>
                    </div>
                </section>
            </form>

            <aside class="x-side">
                <section class="x-card x-ops-card" aria-labelledby="x-ops-title">
                    <header class="x-card-head">
                        <div><h3 id="x-ops-title">运营状态</h3><p>启用后按策略生成每日会话；暂停会取消排期。</p></div>
                        <span class="x-badge x-badge-${writeStatus(status)}">${escapeHtml(statusLabel(status))}</span>
                    </header>
                    <dl class="x-stat-grid">
                        <div><dt>今日发帖</dt><dd><b>${view.counts.post}</b><span>/ ${caps.post}</span></dd></div>
                        <div><dt>今日回帖</dt><dd><b>${view.counts.comment}</b><span>/ ${caps.comment}</span></dd></div>
                        <div><dt>今日点赞</dt><dd><b>${view.counts.like}</b><span>/ ${caps.like}</span></dd></div>
                    </dl>
                    <dl class="x-kv-list">
                        <div><dt>下次会话</dt><dd>${escapeHtml(formatMoment(view.nextSessionAt))}</dd></div>
                        <div><dt>最近结果</dt><dd>${escapeHtml(outcomeLabel(view.lastOutcome))}${view.lastReason ? `<small>${escapeHtml(haltLabel(view.lastReason))}</small>` : ''}</dd></div>
                        <div><dt>暂停原因</dt><dd>${escapeHtml(haltLabel(view.haltReason))}</dd></div>
                    </dl>
                    <ul class="x-checklist" aria-label="启用条件">
                        ${check(view.saved, '配置已保存')}
                        ${check(readiness.ready, `模型已就绪${readiness.ready ? '' : `（缺${readiness.missing.join('、')}）`}`)}
                        ${check(handleVerified, '登录账号已校验')}
                        ${check(composerVerified, '发帖器已校验')}
                        ${check(Boolean(verification?.appVersion), 'X 应用版本已记录')}
                    </ul>
                    <div class="x-op-actions">
                        <form method="post" action="${path}/enable" data-x-form="op"><button class="button primary" type="submit"${status === 'enabled' || view.disabled ? ' disabled' : ''}>启用自动运营</button></form>
                        <form method="post" action="${path}/pause" data-x-form="op"><button class="button secondary" type="submit"${status !== 'enabled' ? ' disabled' : ''}>暂停</button></form>
                        <form method="post" action="${path}/run" data-x-form="op"><button class="button secondary" type="submit"${status === 'enabled' && view.saved ? '' : ' disabled'}>立即运行一场</button></form>
                        <form method="post" action="${path}/browse" data-x-form="op"><button class="button secondary" type="submit">只浏览 10 分钟</button></form>
                    </div>
                    <p class="x-hint">立即运行和浏览都会进设备队列；已有会话在跑时不会再排一场。</p>
                </section>

                <section class="x-card x-reconcile-card" aria-labelledby="x-reconcile-title">
                    <header class="x-card-head">
                        <div><h3 id="x-reconcile-title">核对</h3><p>结果不明的操作不会自动重试。请在 X 中核实，无法确认时先保留待核对。</p></div>
                        <span class="x-badge x-badge-${view.ambiguous.length ? 'warn' : 'idle'}">${view.ambiguous.length} 条待核对</span>
                    </header>
                    ${reconcile}
                </section>

                <section class="x-card x-schedule-card" aria-labelledby="x-schedule-title">
                    <header class="x-card-head">
                        <div><h3 id="x-schedule-title">单次 / 定期发帖</h3><p>直接排一次，或按天 / 周发同一条。文案留空则由模型生成。</p></div>
                        <span class="x-badge x-badge-${canSchedule ? 'ok' : 'idle'}">${canSchedule ? '可排期' : '先保存配置'}</span>
                    </header>
                    <form data-x-schedule novalidate>
                        <label class="x-field" for="x-f-schedule-text"><span>文案 <small>留空按人设和发帖提示生成</small></span><textarea id="x-f-schedule-text" name="text" rows="3" maxlength="${strategy.post.maxChars}" placeholder="要发到 X 上的原文"></textarea></label>
                        <div class="x-field-grid x-field-grid-2">
                            <label class="x-field" for="x-f-schedule-kind"><span>排期</span><select id="x-f-schedule-kind" name="timingKind"><option value="now">现在</option><option value="once">一次</option><option value="daily">每天</option><option value="weekly">每周</option></select></label>
                            <label class="x-field" for="x-f-schedule-time"><span>时间</span><input id="x-f-schedule-time" name="time" type="datetime-local"></label>
                            <label class="x-field" for="x-f-schedule-weekdays"><span>星期 <small>0–6，用逗号</small></span><input id="x-f-schedule-weekdays" name="weekdays" placeholder="1,3,5"></label>
                        </div>
                        <label class="checkbox-option"><input type="checkbox" name="recurringConfirm"> 我确认按所选频率定期发帖</label>
                        <p class="x-hint" data-x-schedule-status role="status" aria-live="polite"></p>
                        <div class="x-card-actions">
                            <button class="button secondary" type="submit"${canSchedule ? '' : ' disabled'}>排入设备队列</button>
                            <span class="x-hint">进设备任务队列；同一台手机一次只跑一个任务。</span>
                        </div>
                    </form>
                </section>

                <section class="x-card x-model-card" aria-labelledby="x-model-device-title">
                    <header class="x-card-head">
                        <div><h3 id="x-model-device-title">模型</h3><p>所有设备共用；密钥只写入环境变量，页面不回显。</p></div>
                        <span class="x-badge x-badge-${readiness.ready ? 'ok' : 'bad'}">${readiness.ready ? '已就绪' : '未就绪'}</span>
                    </header>
                    <form method="post" action="${path}/model" data-x-form="model">
                        <input type="hidden" name="provider" value="${escapeHtml(view.display.provider)}">
                        <div class="x-field-grid x-field-grid-2">
                            <label class="x-field" for="x-f-model-baseUrl"><span>地址</span><input id="x-f-model-baseUrl" name="baseUrl" type="url" value="${escapeHtml(modelBaseUrl)}" placeholder="http://127.0.0.1:3425/v1" required></label>
                            <label class="x-field" for="x-f-model-apiKey"><span>密钥</span><input id="x-f-model-apiKey" name="apiKey" type="password" autocomplete="new-password" placeholder="已有密钥可留空"></label>
                            <label class="x-field" for="x-f-model-model"><span>模型名</span><input id="x-f-model-model" name="model" value="${escapeHtml(modelName)}" list="x-model-options" autocomplete="off" required><datalist id="x-model-options"></datalist></label>
                        </div>
                        <p class="x-hint" data-x-model-hint role="status" aria-live="polite"></p>
                        <dl class="x-kv-list">
                            <div><dt>入口</dt><dd>${escapeHtml(readiness.label)}</dd></div>
                            <div><dt>缺少</dt><dd>${readiness.missing.length ? escapeHtml(readiness.missing.join('、')) : '无'}</dd></div>
                        </dl>
                        <div class="x-card-actions"><button class="button secondary" type="submit">保存模型</button></div>
                    </form>
                </section>
            </aside>
        </div>
    </div>`;
    return panel;
}

function registeredDevice(devices: RegisteredDevice[], udid: string): RegisteredDevice | null {
    if (!udid || isFakeUdid(udid)) return null;
    return devices.find((device) => device.udid === udid) ?? null;
}

function aggregateCounts(rows: Array<{ accountId: string; action: string | null; count: number }>): Map<string, XDayCounts> {
    const map = new Map<string, XDayCounts>();
    for (const row of rows) {
        const counts = map.get(row.accountId) ?? emptyCounts();
        if (row.action === 'post' || row.action === 'comment' || row.action === 'like') {
            counts[row.action] = Number(row.count);
        }
        map.set(row.accountId, counts);
    }
    return map;
}

async function loadOverviewRows(context: PluginRouteContext): Promise<XOverviewRow[]> {
    const db = context.scheduler.connection.db;
    const devices = await context.loadDevices();
    const rawRows = devices
        .filter((device) => !isFakeUdid(device.udid))
        .map((device) => ({ device, raw: device.pluginData?.[X_PLUGIN_ID] }))
        .filter((row) => isRecord(row.raw) && asString(row.raw.expectedHandle).trim().length > 0);
    if (rawRows.length === 0) return [];

    const workers = (await listXWorkers(db)).filter((worker) => !isFakeUdid(worker.deviceUdid));
    const workerByUdid = new Map(workers.map((worker) => [worker.deviceUdid, worker]));
    const accountIds = workers.map((worker) => worker.accountId);
    const day = shanghaiDay(new Date());

    const countRows = accountIds.length
        ? await db.select({
            accountId: xTicks.accountId,
            action: xTicks.action,
            count: sql<number>`count(*)::int`,
        }).from(xTicks).where(and(
            inArray(xTicks.accountId, accountIds),
            eq(xTicks.quotaDay, day),
            inArray(xTicks.quotaState, ['reserved', 'counted']),
        )).groupBy(xTicks.accountId, xTicks.action)
        : [];
    const counts = aggregateCounts(countRows);

    const lastRows = accountIds.length
        ? await db.selectDistinctOn([xTicks.accountId], {
            accountId: xTicks.accountId,
            outcome: xTicks.outcome,
            createdAt: xTicks.createdAt,
        }).from(xTicks).where(and(
            isNotNull(xTicks.outcome),
            inArray(xTicks.accountId, accountIds),
        )).orderBy(xTicks.accountId, desc(xTicks.createdAt))
        : [];
    const lastByAccount = new Map(lastRows.map((row) => [row.accountId, row]));

    const schedules = await context.scheduler.listSchedules(500);
    const nextByUdid = new Map<string, Date>();
    for (const schedule of schedules) {
        if (schedule.pluginId !== X_PLUGIN_ID) continue;
        if (schedule.taskType !== X_TASK_SESSION) continue;
        if (schedule.status !== 'active') continue;
        const at = schedule.nextRunAt instanceof Date ? schedule.nextRunAt : null;
        if (!at) continue;
        const current = nextByUdid.get(schedule.deviceUdid);
        if (!current || at.getTime() < current.getTime()) nextByUdid.set(schedule.deviceUdid, at);
    }

    return rawRows.map(({ device, raw }) => {
        const worker = workerByUdid.get(device.udid);
        const last = worker ? lastByAccount.get(worker.accountId) : undefined;
        return {
            device,
            display: displayConfig(raw as JsonObject, worker),
            status: worker?.status ?? 'unsaved',
            revision: worker?.configRevision ?? null,
            haltReason: worker?.haltReason ?? null,
            counts: (worker && counts.get(worker.accountId)) || emptyCounts(),
            nextSessionAt: nextByUdid.get(device.udid) ?? null,
            lastOutcome: last?.outcome ?? null,
        };
    });
}

async function loadPanelView(context: PluginRouteContext, udid: string): Promise<XPanelView | null> {
    const db = context.scheduler.connection.db;
    const devices = await context.loadDevices();
    const device = registeredDevice(devices, udid);
    if (!device) return null;
    const account = await loadDeviceAccount(db, udid);
    const display = displayConfig(device.pluginData?.[X_PLUGIN_ID], account?.config);
    const worker = (await listXWorkers(db)).find((row) => row.deviceUdid === udid && !isFakeUdid(row.deviceUdid));

    let counts = emptyCounts();
    let last: { outcome: string | null; reason: string | null } | undefined;
    let ambiguous: XPanelView['ambiguous'] = [];

    if (worker) {
        // Recover rows left by a dead session so a crash-ambiguous send is
        // visible here instead of silently blocking the account.
        await recoverStaleSessions(db, new Date(), worker.accountId);
        const day = shanghaiDay(new Date());
        const countRows = await db.select({
            action: xTicks.action,
            count: sql<number>`count(*)::int`,
        }).from(xTicks).where(and(
            eq(xTicks.accountId, worker.accountId),
            eq(xTicks.quotaDay, day),
            inArray(xTicks.quotaState, ['reserved', 'counted']),
        )).groupBy(xTicks.action);
        for (const row of countRows) {
            if (row.action === 'post' || row.action === 'comment' || row.action === 'like') {
                counts[row.action] = Number(row.count);
            }
        }

        const [lastRow] = await db.select({ outcome: xTicks.outcome, reason: xTicks.reason })
            .from(xTicks)
            .where(and(eq(xTicks.accountId, worker.accountId), isNotNull(xTicks.outcome)))
            .orderBy(desc(xTicks.createdAt))
            .limit(1);
        last = lastRow;

        const rows = await db.select({
            id: xTicks.id,
            action: xTicks.action,
            generatedText: xTicks.generatedText,
            readbackText: xTicks.readbackText,
            createdAt: xTicks.createdAt,
            uiAction: sql<string | null>`${xTicks.evidence}->>'action'`,
            source: sql<string | null>`${xTicks.evidence}->>'source'`,
            executionIdPrefix: sql<string | null>`left(coalesce(${xTicks.executionId}, ${xSessions.executionId})::text, 8)`,
            intentAt: xTicks.intentAt,
        }).from(xTicks).leftJoin(xSessions, and(
            eq(xTicks.sessionId, xSessions.id),
            eq(xTicks.accountId, xSessions.accountId),
        )).where(and(
            eq(xTicks.accountId, worker.accountId),
            eq(xTicks.outcome, 'ambiguous'),
            isNull(xTicks.resolution),
        )).orderBy(asc(xTicks.createdAt)).limit(20);
        ambiguous = rows.map(({ generatedText, readbackText, ...row }) => {
            const uiAction = knownReconcileKey(PAGE_ACTION_LABELS, row.uiAction);
            const publication = isReconcilePublication(row.action, uiAction);
            return {
                ...row,
                uiAction,
                source: knownReconcileKey(PAGE_SOURCE_LABELS, row.source),
                generatedText: publication || generatedText === '' ? generatedText : null,
                readbackText: publication || readbackText === '' ? readbackText : null,
            };
        });
    }

    const schedules = await context.scheduler.listSchedules(200, udid);
    let nextSessionAt: Date | null = null;
    for (const schedule of schedules) {
        if (schedule.pluginId !== X_PLUGIN_ID || schedule.taskType !== X_TASK_SESSION) continue;
        if (schedule.status !== 'active') continue;
        const at = schedule.nextRunAt instanceof Date ? schedule.nextRunAt : null;
        if (!at) continue;
        if (!nextSessionAt || at.getTime() < nextSessionAt.getTime()) nextSessionAt = at;
    }

    return {
        udid,
        deviceName: device.name,
        disabled: device.disabled === true,
        saved: Boolean(worker),
        status: worker?.status ?? 'unsaved',
        revision: worker?.configRevision ?? null,
        display,
        counts,
        nextSessionAt,
        lastOutcome: last?.outcome ?? null,
        lastReason: last?.reason ?? null,
        haltReason: worker?.haltReason ?? null,
        ambiguous,
    };
}

function minuteClock(totalMinutes: number): string {
    const wrapped = ((totalMinutes % 1_440) + 1_440) % 1_440;
    return `${String(Math.floor(wrapped / 60)).padStart(2, '0')}:${String(wrapped % 60).padStart(2, '0')}`;
}

/** `perDay` local times spread evenly through `[startHour, endHour)`, then staggered. */
export function dailySessionTimes(strategy: XStrategyConfig, staggerMinutes = 0): string[] {
    const start = strategy.window.startHour * 60;
    const end = strategy.window.endHour * 60;
    const span = Math.max(0, end - start);
    // Rotate the whole day inside the window instead of shifting it past the
    // end. A 20-seat fleet used to push late sessions into the next morning.
    const offset = span > 0 ? ((staggerMinutes % span) + span) % span : 0;
    const times: string[] = [];
    for (let index = 0; index < strategy.session.perDay; index += 1) {
        const relative = Math.round((span * index) / strategy.session.perDay);
        const minute = span > 0 ? start + ((relative + offset) % span) : start + relative;
        times.push(minuteClock(minute));
    }
    return times;
}

/* ------------------------------------------------------------------ */
/* Operator post queue (manual text, one item per drain)                */
/* ------------------------------------------------------------------ */

const X_QUEUE_FREQUENCIES = ['production', '60', '15', '5', '1'] as const;
const X_QUEUE_PRODUCTION_TIMES = ['09:00', '13:00', '17:00', '21:00'] as const;
type XQueueFrequency = (typeof X_QUEUE_FREQUENCIES)[number];

interface XPostQueueConfig {
    enabled?: boolean;
    scheduleIds?: string[];
    frequency?: XQueueFrequency;
}

function parseQueueFrequency(value: unknown): XQueueFrequency {
    if (typeof value === 'string' && (X_QUEUE_FREQUENCIES as readonly string[]).includes(value)) {
        return value as XQueueFrequency;
    }
    return 'production';
}

function queueFrequencyLabel(frequency: XQueueFrequency, timezone: string): string {
    if (frequency === 'production') return `每天 4 次 · 9 / 13 / 17 / 21 点（${timezone}）`;
    if (frequency === '60') return '每小时';
    if (frequency === '15') return '每 15 分钟';
    if (frequency === '5') return '每 5 分钟（测试）';
    return '每分钟（测试）';
}

function postQueueFromPluginData(data: JsonObject | undefined): XPostQueueConfig {
    const raw = data?.postQueue;
    if (!isRecord(raw)) return {};
    return {
        enabled: raw.enabled === true,
        scheduleIds: Array.isArray(raw.scheduleIds)
            ? raw.scheduleIds.filter((id): id is string => typeof id === 'string')
            : [],
        frequency: parseQueueFrequency(raw.frequency),
    };
}

function queueTimingsForDevice(frequency: XQueueFrequency, timezone: string): ScheduleTiming[] {
    if (frequency === 'production') {
        return X_QUEUE_PRODUCTION_TIMES.map((localTime) => ({
            kind: 'daily' as const,
            localTime,
            timezone,
        }));
    }
    return [{ kind: 'interval', everyMinutes: Number(frequency) }];
}

async function saveQueueConfig(
    context: PluginRouteContext,
    udid: string,
    queue: XPostQueueConfig,
): Promise<void> {
    await context.mutateDevices((devices) => {
        const row = devices.find((entry) => entry.udid === udid);
        if (!row) throw new XRouteError(404, '找不到这台设备');
        const current = isRecord(row.pluginData[X_PLUGIN_ID]) ? row.pluginData[X_PLUGIN_ID] as JsonObject : {};
        row.pluginData[X_PLUGIN_ID] = {
            ...current,
            postQueue: queue as unknown as JsonObject,
        };
    });
}

/**
 * Cancel schedules and return how many cancellations actually failed. A
 * disallowed transition means the schedule already finished, so that is not a
 * failure; any other error must reach the operator instead of being swallowed
 * (a stale schedule would keep firing the old config).
 */async function cancelScheduleIds(context: PluginRouteContext, ids: readonly string[]): Promise<number> {
    let failures = 0;
    for (const id of ids) {
        try {
            await context.scheduler.setScheduleStatus(id, 'cancelled');
        } catch (error) {
            if (!(error instanceof ScheduleTransitionError)) failures += 1;
        }
    }
    return failures;
}

/**
 * Serialize schedule/status mutations per device. Double-clicking enable or
 * clicking save while enable is rebuilding must not create two schedule sets.
 * The web process is single-listener by contract, so an in-process queue is
 * enough; it does not coordinate across processes.
 */
const xScheduleLocks = new Map<string, Promise<unknown>>();

function withScheduleLock<T>(deviceUdid: string, run: () => Promise<T>): Promise<T> {
    const previous = xScheduleLocks.get(deviceUdid) ?? Promise.resolve();
    const next = previous.catch(() => {}).then(run);
    xScheduleLocks.set(deviceUdid, next);
    void next.finally(() => {
        if (xScheduleLocks.get(deviceUdid) === next) xScheduleLocks.delete(deviceUdid);
    }).catch(() => {});
    return next;
}

async function createDailySchedules(
    context: PluginRouteContext,
    device: RegisteredDevice,
    strategy: XStrategyConfig,
    revision: number,
): Promise<string[]> {
    const fleet = (await context.loadDevices())
        .filter((entry) => !entry.disabled && !isFakeUdid(entry.udid))
        .map((entry) => entry.name);
    const stagger = farmStaggerSlot(device.name, fleet) * 15;
    const times = dailySessionTimes(strategy, stagger);
    const created: string[] = [];
    try {
        for (const localTime of times) {
            const duration = sessionDurationMinutes(strategy);
            const schedule = await context.scheduler.createTask({
                deviceUdid: device.udid,
                task: {
                    pluginId: X_PLUGIN_ID,
                    taskType: X_TASK_SESSION,
                    taskVersion: 1,
                    payload: {
                        configRevision: revision,
                        durationMinutes: duration,
                        mode: 'auto',
                    },
                },
                timing: { kind: 'daily', localTime, timezone: strategy.window.timezone },
                runWindowMinutes: duration + 10,
            }, device.pluginData);
            created.push(schedule.id);
        }
    } catch (error) {
        await cancelScheduleIds(context, created);
        throw error;
    }
    return created;
}

async function saveScheduleIds(context: PluginRouteContext, udid: string, ids: string[]): Promise<void> {
    await context.mutateDevices((devices) => {
        const row = devices.find((entry) => entry.udid === udid);
        if (!row) throw new XRouteError(404, '找不到这台设备');
        const current = isRecord(row.pluginData[X_PLUGIN_ID]) ? row.pluginData[X_PLUGIN_ID] as JsonObject : {};
        const autopilot = isRecord(current.autopilot) ? { ...current.autopilot } : {};
        row.pluginData[X_PLUGIN_ID] = {
            ...current,
            autopilot: { ...autopilot, scheduleIds: ids },
        } as JsonObject;
    });
}

class XRouteError extends Error {
    constructor(readonly statusCode: number, message: string) {
        super(message);
        this.name = 'XRouteError';
    }
}

function routeStatusCode(error: unknown): number {
    if (error instanceof XRouteError) return error.statusCode;
    if (error instanceof XDeviceConfigError) return 400;
    if (error instanceof ModelConfigError) return 400;
    if (error instanceof ScheduleConflictError) return 409;
    if (error instanceof XCommandError) {
        if (error.code === 'not_found') return 404;
        if (error.code === 'stale') return 409;
        if (error.code === 'state_write') return 500;
        return 400;
    }
    return 500;
}

function routeMessage(error: unknown): string {
    if (error instanceof XRouteError || error instanceof XDeviceConfigError || error instanceof XCommandError) {
        return error.message;
    }
    if (error instanceof ModelConfigError) return '模型设置不合法';
    if (error instanceof ScheduleConflictError) {
        return `和已有排期太近（间隔不足 ${error.gapMinutes} 分钟），换个时间或先取消排期`;
    }
    return '操作失败，请刷新后重试';
}

function fragmentDuration(value: string | undefined, fallback: number | null): number {
    if (value === undefined || value.trim() === '') {
        if (fallback === null) throw new XRouteError(400, '时长填 10–90 分钟');
        return fallback;
    }
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 10 || parsed > 90) {
        throw new XRouteError(400, '时长填 10–90 分钟');
    }
    return parsed;
}

function fragmentRunWindow(value: string | undefined, fallback: number): number {
    if (value === undefined || value.trim() === '') return fallback;
    const parsed = Number(value);
    if (!Number.isSafeInteger(parsed) || parsed < 1 || parsed > 1440) {
        throw new XRouteError(400, '可晚时间填 1–1440 分钟');
    }
    return parsed;
}

function fragmentTiming(body: Record<string, string | undefined>): ScheduleTiming {
    const kind = body.scheduleKind === 'once' || body.scheduleKind === 'daily' || body.scheduleKind === 'weekly'
        ? body.scheduleKind : 'now';
    if (kind === 'now') return { kind: 'now' };
    if (kind === 'once') {
        const runAt = new Date(body.runAt ?? '');
        if (Number.isNaN(runAt.getTime())) throw new XRouteError(400, '选一个执行时间');
        return { kind: 'once', runAt: runAt.toISOString() };
    }
    const localTime = body.localTime ?? '';
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(localTime)) throw new XRouteError(400, '选一个本地时间');
    const timezone = body.timezone || 'Asia/Shanghai';
    if (kind === 'daily') return { kind: 'daily', localTime, timezone };
    const weekdays = (body.weekdays ?? '').split(',').filter(Boolean).map(Number)
        .filter((value) => Number.isInteger(value) && value >= 0 && value <= 6);
    if (!weekdays.length) throw new XRouteError(400, '星期填 0–6，用逗号分隔');
    return { kind: 'weekly', localTime, timezone, weekdays: [...new Set(weekdays)] };
}

function panelFailure(reply: FastifyReply, message: string, statusCode: number): FastifyReply {
    return reply.code(statusCode).type('text/html; charset=utf-8')
        .send(`<div id="x-panel-live" class="x-panel-live" data-x-panel-body><p class="x-notice x-notice-error" role="alert">${escapeHtml(message)}</p><p class="x-hint">点右上角“刷新”重试。</p></div>`);
}

function workersFailure(reply: FastifyReply, message: string, statusCode: number): FastifyReply {
    return reply.code(statusCode).type('text/html; charset=utf-8')
        .send(`<section id="x-workers" class="x-workers" aria-live="polite"><p class="x-notice x-notice-error" role="alert">${escapeHtml(message)}</p><button class="button secondary" type="button" hx-get="/plugins/local.x/workers" hx-target="#x-workers" hx-swap="outerHTML">重试</button></section>`);
}

export function registerXRoutes(context: PluginRouteContext): void {
    const { app, routePrefix } = context;
    const db = context.scheduler.connection.db;
    const html = (reply: FastifyReply) => reply.type('text/html; charset=utf-8');

    const respondPanel = async (
        reply: FastifyReply,
        udid: string,
        notice?: { kind: 'ok' | 'error'; text: string },
        statusCode = 200,
    ): Promise<FastifyReply> => {
        const view = await loadPanelView(context, udid);
        if (!view) return panelFailure(reply, '找不到这台设备', 404);
        return html(reply.code(statusCode)).send(renderXDevicePanel(view, notice));
    };

    const failPanel = async (reply: FastifyReply, udid: string, error: unknown): Promise<FastifyReply> => {
        const statusCode = routeStatusCode(error);
        const message = routeMessage(error);
        const view = await loadPanelView(context, udid).catch(() => null);
        if (!view) return panelFailure(reply, message, statusCode);
        return html(reply.code(statusCode)).send(renderXDevicePanel(view, { kind: 'error', text: message }));
    };

    const overview = async (message = ''): Promise<string> => {
        const rows = await loadOverviewRows(context);
        return renderXWorkers(rows, message);
    };

    app.get(`${routePrefix}/workers`, async (_request, reply) => {
        try {
            return html(reply).send(await overview());
        } catch (error) {
            return workersFailure(reply, routeMessage(error), routeStatusCode(error));
        }
    });

    app.get<{ Querystring: { provider?: string; baseUrl?: string } }>(`${routePrefix}/models`, async (request, reply) => {
        let names;
        try {
            names = providerEnv(text(request.query, 'provider') || 'magpie');
        } catch {
            return reply.code(400).send({ error: '不认识这个模型入口' });
        }
        const baseUrl = text(request.query, 'baseUrl').trim();
        let url: URL;
        try {
            url = new URL(baseUrl);
        } catch {
            return reply.code(400).send({ error: '地址不合法' });
        }
        if (url.protocol !== 'http:' && url.protocol !== 'https:') {
            return reply.code(400).send({ error: '地址不合法' });
        }
        // The saved API key may only be sent to the saved endpoint. Probing a
        // caller-supplied URL with it would exfiltrate the key (and this GET is
        // outside the CSRF guard, so it must never carry the credential).
        const configuredRaw = process.env[names.baseUrlEnvName]?.trim() ?? '';
        let configured: URL | null = null;
        try {
            configured = configuredRaw ? new URL(configuredRaw) : null;
        } catch {
            configured = null;
        }
        const normalized = (value: URL) => value.href.replace(/\/+$/, '');
        if (!configured) {
            return reply.code(400).send({ error: '这个入口还没有保存地址，先保存设置再读取模型' });
        }
        if (normalized(url) !== normalized(configured)) {
            return reply.code(400).send({ error: '只允许读取已保存的模型地址；修改地址请先保存设置' });
        }
        const models = await listModels({
            baseUrl: configured.href,
            apiKey: process.env[names.apiKeyEnvName],
            fetchImpl: fetch,
        });
        if (!models) return reply.code(502).send({ error: '读不到模型列表，可以手填模型名' });
        return reply.send({ models, current: process.env[names.modelEnvName] ?? '' });
    });

    const saveModelEnv = async (body: unknown): Promise<void> => {
        const provider = text(body, 'provider') || 'magpie';
        const chosen = text(body, 'model');
        const model = chosen === '__custom__' ? text(body, 'modelCustom') : chosen;
        const updates = providerAssignments(provider, {
            baseUrl: text(body, 'baseUrl'),
            apiKey: text(body, 'apiKey'),
            model,
        });
        const names = providerEnv(provider);
        const keyName = names.apiKeyEnvName;
        const endpoint = updates[names.baseUrlEnvName] ?? process.env[names.baseUrlEnvName];
        if (!updates[keyName] && !process.env[keyName] && !keylessEndpoint(endpoint, keyName)) {
            throw new XRouteError(400, '模型设置不合法：这个入口需要密钥');
        }
        const file = process.env.X_MODEL_ENV_FILE ?? '.env';
        let current = '';
        try {
            current = await readFile(file, 'utf8');
        } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
        }
        await writeFile(file, upsertEnvText(current, updates), { mode: 0o600 });
        Object.assign(process.env, updates);
    };

    app.post(`${routePrefix}/settings`, async (request, reply) => {
        try {
            await saveModelEnv(request.body);
            return html(reply).send(await overview('模型已保存。页面不显示密钥。'));
        } catch (error) {
            return workersFailure(reply, routeMessage(error), routeStatusCode(error));
        }
    });

    app.post<{ Params: { udid: string } }>(`${routePrefix}/devices/:udid/model`, async (request, reply) => {
        const udid = request.params.udid;
        try {
            const devices = await context.loadDevices();
            const device = registeredDevice(devices, udid);
            if (!device) throw new XRouteError(404, '找不到这台设备');
            await saveModelEnv(request.body);
            return await respondPanel(reply, udid, { kind: 'ok', text: '模型已保存。页面不显示密钥。' });
        } catch (error) {
            return failPanel(reply, udid, error);
        }
    });

    app.get<{ Params: { udid: string } }>(`${routePrefix}/devices/:udid/panel`, async (request, reply) => {
        try {
            return await respondPanel(reply, request.params.udid);
        } catch (error) {
            return panelFailure(reply, routeMessage(error), routeStatusCode(error));
        }
    });

    app.get<{ Params: { udid: string } }>(`${routePrefix}/devices/:udid/queue`, async (request, reply) => {
        try {
            const devices = await context.loadDevices();
            const device = registeredDevice(devices, request.params.udid);
            if (!device) throw new XRouteError(404, '找不到这台设备');
            const account = await loadDeviceAccount(db, device.udid);
            const queue = postQueueFromPluginData(device.pluginData?.[X_PLUGIN_ID] as JsonObject | undefined);
            const frequency = queue.frequency ?? 'production';
            const timezone = account?.config.strategy.window.timezone ?? 'Asia/Shanghai';
            const items = await listXQueueItems(db, device.udid);
            return {
                saved: Boolean(account),
                enabled: queue.enabled === true,
                frequency,
                frequencyLabel: queueFrequencyLabel(frequency, timezone),
                timezone,
                scheduleIds: queue.scheduleIds ?? [],
                items: items.map((item) => ({
                    id: item.id,
                    text: item.text,
                    status: item.status,
                    error: item.error,
                    createdAt: item.createdAt.toISOString(),
                    publishedAt: item.publishedAt?.toISOString() ?? null,
                })),
            };
        } catch (error) {
            return reply.code(routeStatusCode(error)).send({ error: routeMessage(error) });
        }
    });

    app.post<{ Params: { udid: string }; Body: { text?: unknown } }>(
        `${routePrefix}/devices/:udid/queue/items`,
        async (request, reply) => {
            try {
                const devices = await context.loadDevices();
                const device = registeredDevice(devices, request.params.udid);
                if (!device) throw new XRouteError(404, '找不到这台设备');
                if (device.disabled) throw new XRouteError(409, '设备已断开，先恢复设备连接');
                const account = await loadDeviceAccount(db, device.udid);
                if (!account) throw new XRouteError(409, '先保存 X 配置再排队');
                const body = isRecord(request.body) ? request.body : {};
                const value = typeof body.text === 'string' ? body.text : '';
                if (!value.trim()) throw new XRouteError(400, '文案不能为空');
                if (value.length > X_MAX_CHARS_LIMIT) throw new XRouteError(400, `文案超过 ${X_MAX_CHARS_LIMIT} 字`);
                if (value.length > account.config.strategy.post.maxChars) {
                    throw new XRouteError(400, `文案超过当前策略的 ${account.config.strategy.post.maxChars} 字上限`);
                }
                const item = await enqueueXQueueItem(db, { deviceUdid: device.udid, text: value });
                return reply.code(201).send({
                    id: item.id,
                    text: item.text,
                    status: item.status,
                    createdAt: item.createdAt.toISOString(),
                });
            } catch (error) {
                return reply.code(routeStatusCode(error)).send({ error: routeMessage(error) });
            }
        },
    );

    app.delete<{ Params: { udid: string; id: string } }>(
        `${routePrefix}/devices/:udid/queue/items/:id`,
        async (request, reply) => {
            try {
                const devices = await context.loadDevices();
                const device = registeredDevice(devices, request.params.udid);
                if (!device) throw new XRouteError(404, '找不到这台设备');
                const item = await cancelXQueueItem(db, request.params.id, device.udid);
                if (!item) throw new XRouteError(404, '队列条目不存在或正在发送');
                return { ok: true };
            } catch (error) {
                return reply.code(routeStatusCode(error)).send({ error: routeMessage(error) });
            }
        },
    );

    app.post<{ Params: { udid: string }; Body: { enabled?: unknown; frequency?: unknown } }>(
        `${routePrefix}/devices/:udid/queue/auto`,
        async (request, reply) => {
            const udid = request.params.udid;
            try {
                const devices = await context.loadDevices();
                const device = registeredDevice(devices, udid);
                if (!device) throw new XRouteError(404, '找不到这台设备');
                if (device.disabled) throw new XRouteError(409, '设备已断开，先恢复设备连接');
                const account = await loadDeviceAccount(db, udid);
                if (!account) throw new XRouteError(409, '先保存 X 配置再开启自动检查');
                const config = boundConfig(device, account.config);
                if (!config.verification?.composer?.verifiedAt) {
                    throw new XRouteError(409, '发帖器还没有在真机校验，先运行 X 校验');
                }
                const enabled = request.body?.enabled === true;
                if (enabled) {
                    const worker = (await listXWorkers(db)).find((row) => row.deviceUdid === udid);
                    if (worker?.status !== 'enabled') {
                        throw new XRouteError(409, 'X 运营还没启用；队列只在运营启用时发帖');
                    }
                }
                const frequency = parseQueueFrequency(request.body?.frequency);
                const timezone = account.config.strategy.window.timezone;
                const ids = await withScheduleLock(udid, async () => {
                    const current = postQueueFromPluginData(device.pluginData?.[X_PLUGIN_ID] as JsonObject | undefined);
                    const cancelFailures = await cancelScheduleIds(context, current.scheduleIds ?? []);
                    if (cancelFailures > 0) {
                        throw new XRouteError(500, `${cancelFailures} 条旧队列排期取消失败，请重试`);
                    }
                    const created: string[] = [];
                    if (enabled) {
                        try {
                            for (const timing of queueTimingsForDevice(frequency, timezone)) {
                                const schedule = await context.scheduler.createTask({
                                    deviceUdid: udid,
                                    task: {
                                        pluginId: X_PLUGIN_ID,
                                        taskType: X_TASK_QUEUE,
                                        taskVersion: 1,
                                        payload: { configRevision: account.configRevision },
                                    },
                                    timing,
                                    runWindowMinutes: frequency === 'production' ? 15 : Math.max(5, Number(frequency) + 2),
                                }, device.pluginData);
                                created.push(schedule.id);
                            }
                        } catch (error) {
                            await cancelScheduleIds(context, created);
                            throw error;
                        }
                    }
                    await saveQueueConfig(context, udid, { enabled, frequency, scheduleIds: created });
                    return created;
                });
                return {
                    enabled,
                    frequency,
                    frequencyLabel: queueFrequencyLabel(frequency, timezone),
                    scheduleIds: ids,
                };
            } catch (error) {
                return reply.code(routeStatusCode(error)).send({ error: routeMessage(error) });
            }
        },
    );

    app.post<{ Params: { udid: string } }>(
        `${routePrefix}/devices/:udid/queue/check-now`,
        async (request, reply) => {
            try {
                const devices = await context.loadDevices();
                const device = registeredDevice(devices, request.params.udid);
                if (!device) throw new XRouteError(404, '找不到这台设备');
                if (device.disabled) throw new XRouteError(409, '设备已断开，先恢复设备连接');
                const account = await loadDeviceAccount(db, device.udid);
                if (!account) throw new XRouteError(409, '先保存 X 配置再检查队列');
                const config = boundConfig(device, account.config);
                if (!config.verification?.composer?.verifiedAt) {
                    throw new XRouteError(409, '发帖器还没有在真机校验，先运行 X 校验');
                }
                const worker = (await listXWorkers(db)).find((row) => row.deviceUdid === device.udid);
                if (worker?.status !== 'enabled') {
                    throw new XRouteError(409, 'X 运营还没启用；队列只在运营启用时发帖');
                }
                const schedule = await context.scheduler.createTask({
                    deviceUdid: device.udid,
                    task: {
                        pluginId: X_PLUGIN_ID,
                        taskType: X_TASK_QUEUE,
                        taskVersion: 1,
                        payload: { configRevision: account.configRevision },
                    },
                    timing: { kind: 'now' },
                    runWindowMinutes: 15,
                }, device.pluginData);
                return reply.code(202).send(schedule);
            } catch (error) {
                return reply.code(routeStatusCode(error)).send({ error: routeMessage(error) });
            }
        },
    );

    app.post<{ Params: { udid: string } }>(`${routePrefix}/devices/:udid/save`, async (request, reply) => {
        const udid = request.params.udid;
        try {
            const devices = await context.loadDevices();
            const device = registeredDevice(devices, udid);
            if (!device) throw new XRouteError(404, '找不到这台设备');

            const expectedHandle = text(request.body, 'expectedHandle').trim();
            if (!expectedHandle) throw new XRouteError(400, '账号名不能为空');
            const { strategy, error: strategyError } = readXStrategyForm((key) => text(request.body, key));
            if (strategyError) throw new XRouteError(400, strategyError);

            const provider = text(request.body, 'provider').trim() || 'magpie';
            let names;
            try {
                names = providerEnv(provider);
            } catch {
                throw new XRouteError(400, '不认识这个模型入口');
            }

            const existing = isRecord(device.pluginData?.[X_PLUGIN_ID])
                ? device.pluginData[X_PLUGIN_ID] as JsonObject
                : {};
            const merged: JsonObject = {
                ...existing,
                expectedHandle,
                provider,
                personaText: text(request.body, 'personaText'),
                postPromptText: text(request.body, 'postPromptText'),
                commentPromptText: text(request.body, 'commentPromptText'),
                strategy: strategy as unknown as JsonObject,
            };
            // A different handle is a different binding: the old handle
            // verification no longer proves anything. The store bumps
            // `bindingVersion`, so revisions saved for the old handle are void.
            const previousHandle = asString(existing.expectedHandle).replace(/^@+/, '').trim().toLowerCase();
            const nextHandle = expectedHandle.replace(/^@+/, '').trim().toLowerCase();
            const handleChanged = previousHandle.length > 0 && previousHandle !== nextHandle;
            if (handleChanged && isRecord(merged.verification)) {
                const verification = { ...merged.verification };
                delete verification.handle;
                merged.verification = verification;
            }
            let config: XDeviceConfig;
            try {
                config = parseXDeviceConfig(merged);
            } catch (error) {
                if (error instanceof XDeviceConfigError) throw new XRouteError(400, error.message);
                throw error;
            }

            const { accountId, revision } = await upsertDeviceAccount(db, {
                deviceUdid: udid,
                expectedHandle: config.expectedHandle,
                config,
                baseUrlEnvName: names.baseUrlEnvName,
                apiKeyEnvName: names.apiKeyEnvName,
                modelEnvName: names.modelEnvName,
            });

            // Serialize only device metadata. Saving also removes legacy copies of account content.
            const stored: JsonObject = { expectedHandle: config.expectedHandle, provider: config.provider };
            for (const key of ['verification', 'coordinates', 'autopilot'] as const) {
                if (config[key]) stored[key] = config[key] as unknown as JsonObject;
            }
            if (isRecord(existing.postQueue)) stored.postQueue = existing.postQueue as JsonObject;
            await context.mutateDevices((rows) => {
                const row = rows.find((entry) => entry.udid === udid);
                if (!row) throw new XRouteError(404, '找不到这台设备');
                row.pluginData[X_PLUGIN_ID] = stored;
            });

            const worker = (await listXWorkers(db)).find((row) => row.deviceUdid === udid);
            let message = `已保存配置 #${revision}。`;
            if (handleChanged) {
                message += '绑定账号已变更：旧配置的排队任务作废，请重新运行账号校验。';
            }
            if (worker?.status === 'enabled') {
                const updatedDevice = devices.find((entry) => entry.udid === udid) ?? device;
                const activeDevice: RegisteredDevice = {
                    ...updatedDevice,
                    pluginData: { ...updatedDevice.pluginData, [X_PLUGIN_ID]: stored },
                };
                try {
                    await withScheduleLock(udid, async () => {
                        const cancelFailures = await cancelScheduleIds(context, config.autopilot?.scheduleIds ?? []);
                        if (cancelFailures > 0) {
                            throw new XRouteError(500, `${cancelFailures} 条旧排期取消失败，未重建排期，请重试保存`);
                        }
                        const ids = await createDailySchedules(context, activeDevice, config.strategy, revision);
                        await saveScheduleIds(context, udid, ids);
                        message += ` 已按新策略重建 ${ids.length} 场每日会话。`;
                    });
                } catch (error) {
                    await setOperatorStatus(db, accountId, 'paused', 'schedule_rebuild_failed');
                    return await respondPanel(reply, udid, {
                        kind: 'error',
                        text: `配置已保存，但重建排期失败，已暂停：${routeMessage(error)}`,
                    });
                }
            }
            return await respondPanel(reply, udid, { kind: 'ok', text: message });
        } catch (error) {
            return failPanel(reply, udid, error);
        }
    });

    app.post<{ Params: { udid: string } }>(`${routePrefix}/devices/:udid/verify`, async (request, reply) => {
        const udid = request.params.udid;
        try {
            const devices = await context.loadDevices();
            const device = registeredDevice(devices, udid);
            if (!device) throw new XRouteError(404, '找不到这台设备');
            if (!displayConfig(device.pluginData?.[X_PLUGIN_ID]).expectedHandle) {
                throw new XRouteError(409, '先保存账号 handle，再校验登录账号');
            }
            await context.scheduler.createTask({
                deviceUdid: udid,
                task: { pluginId: X_PLUGIN_ID, taskType: X_TASK_VERIFY, taskVersion: 1, payload: {} },
                timing: { kind: 'now' },
                runWindowMinutes: 10,
            }, device.pluginData);
            return await respondPanel(reply, udid, {
                kind: 'ok',
                text: '校验任务已排队。它会读取登录账号、发帖器、点赞和回复入口，不会产生任何写操作。',
            });
        } catch (error) {
            return failPanel(reply, udid, error);
        }
    });

    app.post<{ Params: { udid: string } }>(`${routePrefix}/devices/:udid/enable`, async (request, reply) => {
        const udid = request.params.udid;
        try {
            const devices = await context.loadDevices();
            const device = registeredDevice(devices, udid);
            if (!device) throw new XRouteError(404, '找不到这台设备');
            if (device.disabled) throw new XRouteError(409, '设备已断开，先恢复设备连接');

            const account = await loadDeviceAccount(db, udid);
            if (!account) throw new XRouteError(409, '还没有保存 X 配置，先在面板里保存账号、人设和策略');
            let config: XDeviceConfig;
            try {
                config = boundConfig(device, account.config);
            } catch (error) {
                if (error instanceof XDeviceConfigError) throw new XRouteError(409, `X 配置不完整：${error.message}`);
                throw error;
            }
            if (!config.personaText.trim()) throw new XRouteError(409, '先配置账号人设，再启用自动运营');
            if (!config.verification?.handle?.verifiedAt) {
                throw new XRouteError(409, '登录账号还没有校验，先点“校验登录账号”');
            }
            if (!config.verification?.composer?.verifiedAt) {
                throw new XRouteError(409, '发帖器还没有校验通过，不能启用自动运营');
            }
            if (!config.verification.appVersion) {
                throw new XRouteError(409, '还没有记录 X 应用版本，先点“校验登录账号”');
            }
            const readiness = modelReadiness(config.provider);
            if (!readiness.ready) {
                throw new XRouteError(409, `模型入口还没就绪：缺${readiness.missing.join('、')}`);
            }

            const enabled = await withScheduleLock(udid, async () => {
                const cancelFailures = await cancelScheduleIds(context, config.autopilot?.scheduleIds ?? []);
                if (cancelFailures > 0) {
                    throw new XRouteError(500, `${cancelFailures} 条旧排期取消失败，未启用，请重试`);
                }
                let ids: string[];
                try {
                    ids = await createDailySchedules(context, device, config.strategy, account.configRevision);
                } catch (error) {
                    await setOperatorStatus(db, account.accountId, 'paused', 'schedule_rebuild_failed');
                    throw new XRouteError(500, `排期创建失败：${routeMessage(error)}`);
                }
                await saveScheduleIds(context, udid, ids);
                await setOperatorStatus(db, account.accountId, 'enabled');
                return ids;
            });
            return await respondPanel(reply, udid, {
                kind: 'ok',
                text: `已启用自动运营，按策略排了 ${enabled.length} 场每日会话。`,
            });
        } catch (error) {
            return failPanel(reply, udid, error);
        }
    });

    app.post<{ Params: { udid: string } }>(`${routePrefix}/devices/:udid/pause`, async (request, reply) => {
        const udid = request.params.udid;
        try {
            const devices = await context.loadDevices();
            const device = registeredDevice(devices, udid);
            if (!device) throw new XRouteError(404, '找不到这台设备');
            const account = await loadDeviceAccount(db, udid);
            if (!account) throw new XRouteError(404, '还没有保存 X 配置');
            const paused = await withScheduleLock(udid, async () => {
                // Re-read the device blob inside the lock: a save that just
                // rebuilt schedules wrote the current ids here.
                const fresh = (await context.loadDevices()).find((entry) => entry.udid === udid) ?? device;
                const ids = displayConfig(fresh.pluginData?.[X_PLUGIN_ID]).scheduleIds;
                await setOperatorStatus(db, account.accountId, 'paused');
                // Stop what is already running or queued. `requestStop` aborts
                // the task signal, so the session loop exits at its next stop.
                const cleared = await context.scheduler.clearDeviceQueue(udid, { pluginId: X_PLUGIN_ID });
                const cancelFailures = await cancelScheduleIds(context, ids);
                // Keep the stored ids when cancellation failed so a retry can
                // try again; clearing them would orphan live schedules.
                if (cancelFailures === 0) await saveScheduleIds(context, udid, []);
                return { ids, cleared, cancelFailures };
            });
            if (paused.cancelFailures > 0) {
                throw new XRouteError(
                    500,
                    `已暂停，但 ${paused.cancelFailures} 条排期取消失败，请重试暂停`,
                );
            }
            const details = [
                paused.ids.length ? `取消了 ${paused.ids.length} 条排期` : '',
                paused.cleared.cancelled ? `取消了 ${paused.cleared.cancelled} 个排队任务` : '',
                paused.cleared.stopping ? `正在停止 ${paused.cleared.stopping} 个进行中的任务` : '',
            ].filter(Boolean).join('，');
            return await respondPanel(reply, udid, {
                kind: 'ok',
                text: details ? `已暂停，${details}。` : '已暂停。',
            });
        } catch (error) {
            return failPanel(reply, udid, error);
        }
    });

    app.post<{ Params: { udid: string } }>(`${routePrefix}/devices/:udid/run`, async (request, reply) => {
        const udid = request.params.udid;
        try {
            const devices = await context.loadDevices();
            const device = registeredDevice(devices, udid);
            if (!device) throw new XRouteError(404, '找不到这台设备');
            if (device.disabled) throw new XRouteError(409, '设备已断开，先恢复设备连接');
            const account = await loadDeviceAccount(db, udid);
            if (!account) throw new XRouteError(409, '还没有保存 X 配置');
            const worker = (await listXWorkers(db)).find((row) => row.deviceUdid === udid);
            if (worker?.status !== 'enabled') {
                throw new XRouteError(409, '自动运营已暂停或停止，先点“启用自动运营”');
            }

            if (typeof context.scheduler.listExecutions === 'function') {
                const executions = await context.scheduler.listExecutions(30, udid);
                const busy = executions.some((execution) => execution.pluginId === X_PLUGIN_ID
                    && execution.taskType === X_TASK_SESSION
                    && (execution.status === 'running' || execution.status === 'queued'));
                if (busy) throw new XRouteError(409, '这台设备已有一场自动运营在跑或排队，等它结束再运行');
            }

            const duration = sessionDurationMinutes(account.config.strategy);
            await context.scheduler.createTask({
                deviceUdid: udid,
                task: {
                    pluginId: X_PLUGIN_ID,
                    taskType: X_TASK_SESSION,
                    taskVersion: 1,
                    payload: {
                        configRevision: account.configRevision,
                        durationMinutes: duration,
                        mode: 'auto',
                        manual: true,
                    },
                },
                timing: { kind: 'now' },
                runWindowMinutes: duration + 10,
            }, device.pluginData);
            return await respondPanel(reply, udid, {
                kind: 'ok',
                text: `已排队一场自动运营，最长 ${duration} 分钟。`,
            });
        } catch (error) {
            return failPanel(reply, udid, error);
        }
    });

    app.post<{ Params: { udid: string } }>(`${routePrefix}/devices/:udid/browse`, async (request, reply) => {
        const udid = request.params.udid;
        try {
            const devices = await context.loadDevices();
            const device = registeredDevice(devices, udid);
            if (!device) throw new XRouteError(404, '找不到这台设备');
            if (device.disabled) throw new XRouteError(409, '设备已断开，先恢复设备连接');
            await context.scheduler.createTask({
                deviceUdid: udid,
                task: {
                    pluginId: X_PLUGIN_ID,
                    taskType: X_TASK_BROWSE,
                    taskVersion: 1,
                    payload: { durationMinutes: BROWSE_MINUTES },
                },
                timing: { kind: 'now' },
                runWindowMinutes: BROWSE_MINUTES + 10,
            }, device.pluginData);
            return await respondPanel(reply, udid, {
                kind: 'ok',
                text: `已排队只浏览 ${BROWSE_MINUTES} 分钟。这一场不发帖、不回帖、不点赞。`,
            });
        } catch (error) {
            return failPanel(reply, udid, error);
        }
    });

    app.post<{ Params: { udid: string }; Body: Record<string, string | undefined> }>(
        '/api/devices/:udid/x/fragments/browse-run',
        async (request, reply) => {
            const udid = request.params.udid;
            try {
                const devices = await context.loadDevices();
                const device = registeredDevice(devices, udid);
                if (!device) throw new XRouteError(404, '找不到这台设备');
                if (device.disabled) throw new XRouteError(409, '设备已断开，先恢复设备连接');
                const body = request.body ?? {};
                const duration = fragmentDuration(body.durationMinutes, BROWSE_MINUTES);
                const timing = fragmentTiming(body);
                await context.scheduler.createTask({
                    deviceUdid: device.udid,
                    task: {
                        pluginId: X_PLUGIN_ID,
                        taskType: X_TASK_BROWSE,
                        taskVersion: 1,
                        payload: { durationMinutes: duration },
                    },
                    timing,
                    runWindowMinutes: fragmentRunWindow(body.runWindowMinutes, duration + 10),
                }, device.pluginData);
                return reply.code(202).type('text/html').send(await context.renderActivity(device.udid));
            } catch (error) {
                return reply.code(routeStatusCode(error)).type('text/html')
                    .send(await context.renderActivity(udid, routeMessage(error)));
            }
        },
    );

    app.post<{ Params: { udid: string }; Body: Record<string, string | undefined> }>(
        '/api/devices/:udid/x/fragments/session-run',
        async (request, reply) => {
            const udid = request.params.udid;
            try {
                const devices = await context.loadDevices();
                const device = registeredDevice(devices, udid);
                if (!device) throw new XRouteError(404, '找不到这台设备');
                if (device.disabled) throw new XRouteError(409, '设备已断开，先恢复设备连接');
                const account = await loadDeviceAccount(db, udid);
                if (!account) throw new XRouteError(409, '还没有保存 X 配置');
                const worker = (await listXWorkers(db)).find((row) => row.deviceUdid === udid);
                if (worker?.status !== 'enabled') {
                    throw new XRouteError(409, '自动运营已暂停或停止，先在“运营设置”里启用');
                }
                if (typeof context.scheduler.listExecutions === 'function') {
                    const executions = await context.scheduler.listExecutions(30, udid);
                    const busy = executions.some((execution) => execution.pluginId === X_PLUGIN_ID
                        && execution.taskType === X_TASK_SESSION
                        && (execution.status === 'running' || execution.status === 'queued'));
                    if (busy) throw new XRouteError(409, '这台设备已有一场自动运营在跑或排队，等它结束再运行');
                }
                const duration = fragmentDuration(
                    request.body?.durationMinutes,
                    sessionDurationMinutes(account.config.strategy),
                );
                await context.scheduler.createTask({
                    deviceUdid: device.udid,
                    task: {
                        pluginId: X_PLUGIN_ID,
                        taskType: X_TASK_SESSION,
                        taskVersion: 1,
                        payload: {
                            configRevision: account.configRevision,
                            durationMinutes: duration,
                            mode: 'auto',
                            manual: true,
                        },
                    },
                    timing: { kind: 'now' },
                    runWindowMinutes: duration + 10,
                }, device.pluginData);
                return reply.code(202).type('text/html').send(await context.renderActivity(device.udid));
            } catch (error) {
                return reply.code(routeStatusCode(error)).type('text/html')
                    .send(await context.renderActivity(udid, routeMessage(error)));
            }
        },
    );

    app.post<{ Params: { udid: string }; Body: Record<string, string | undefined> }>(
        '/api/devices/:udid/x/fragments/reply-run',
        async (request, reply) => {
            const udid = request.params.udid;
            try {
                const devices = await context.loadDevices();
                const device = registeredDevice(devices, udid);
                if (!device) throw new XRouteError(404, '找不到这台设备');
                if (device.disabled) throw new XRouteError(409, '设备已断开，先恢复设备连接');
                const account = await loadDeviceAccount(db, udid);
                if (!account) throw new XRouteError(409, '先保存 X 配置再回帖');
                const config = boundConfig(device, account.config);
                if (!config.verification?.composer?.verifiedAt) {
                    throw new XRouteError(409, '发帖器还没有在真机校验，先运行 X 校验');
                }
                if (!config.verification?.reply?.verifiedAt) {
                    throw new XRouteError(409, '回复入口还没有在真机校验，先运行 X 校验');
                }
                const worker = (await listXWorkers(db)).find((row) => row.deviceUdid === udid);
                if (worker?.status !== 'enabled') {
                    throw new XRouteError(409, '自动运营已暂停或停止，先在“运营设置”里启用');
                }
                if (typeof context.scheduler.listExecutions === 'function') {
                    const executions = await context.scheduler.listExecutions(30, udid);
                    const busy = executions.some((execution) => execution.pluginId === X_PLUGIN_ID
                        && execution.taskType === X_TASK_SESSION
                        && (execution.status === 'running' || execution.status === 'queued'));
                    if (busy) throw new XRouteError(409, '这台设备已有一场自动运营在跑或排队，等它结束再回帖');
                }
                const body = request.body ?? {};
                const targetText = typeof body.targetText === 'string' ? body.targetText : '';
                const replyText = typeof body.text === 'string' ? body.text : '';
                if (replyText.length > account.config.strategy.reply.maxChars) {
                    throw new XRouteError(400, `回帖超过当前策略的 ${account.config.strategy.reply.maxChars} 字上限`);
                }
                // A reply is a one-off manual action. Drop earlier unanswered
                // reply clicks so a double submit does not post twice.
                await context.scheduler.clearDeviceQueue(udid, {
                    pluginId: X_PLUGIN_ID,
                    taskType: X_TASK_REPLY,
                    onlyQueued: true,
                });
                await context.scheduler.createTask({
                    deviceUdid: device.udid,
                    task: {
                        pluginId: X_PLUGIN_ID,
                        taskType: X_TASK_REPLY,
                        taskVersion: 1,
                        payload: {
                            configRevision: account.configRevision,
                            ...(targetText.trim() ? { targetText } : {}),
                            ...(replyText.trim() ? { text: replyText } : {}),
                        },
                    },
                    timing: { kind: 'now' },
                    runWindowMinutes: 10,
                }, device.pluginData);
                return reply.code(202).type('text/html').send(await context.renderActivity(device.udid));
            } catch (error) {
                return reply.code(routeStatusCode(error)).type('text/html')
                    .send(await context.renderActivity(udid, routeMessage(error)));
            }
        },
    );

    app.post<{ Params: { udid: string }; Body: Record<string, string | undefined> }>(
        '/api/devices/:udid/x/fragments/post-run',
        async (request, reply) => {
            const udid = request.params.udid;
            try {
                const devices = await context.loadDevices();
                const device = registeredDevice(devices, udid);
                if (!device) throw new XRouteError(404, '找不到这台设备');
                if (device.disabled) throw new XRouteError(409, '设备已断开，先恢复设备连接');
                const account = await loadDeviceAccount(db, udid);
                if (!account) throw new XRouteError(409, '先保存 X 配置再发帖');
                const config = boundConfig(device, account.config);
                if (!config.verification?.composer?.verifiedAt) {
                    throw new XRouteError(409, '发帖器还没有在真机校验，先运行 X 校验');
                }
                const body = request.body ?? {};
                const timing = fragmentTiming(body);
                const recurring = timing.kind === 'daily' || timing.kind === 'weekly';
                if (recurring && body.recurringPublishConfirmed !== 'on') {
                    throw new XRouteError(400, '定期发帖要先勾选确认');
                }
                const postText = typeof body.text === 'string' ? body.text : '';
                if (postText.length > account.config.strategy.post.maxChars) {
                    throw new XRouteError(400, `文案超过当前策略的 ${account.config.strategy.post.maxChars} 字上限`);
                }
                await context.scheduler.createTask({
                    deviceUdid: device.udid,
                    task: {
                        pluginId: X_PLUGIN_ID,
                        taskType: X_TASK_POST,
                        taskVersion: 1,
                        payload: {
                            configRevision: account.configRevision,
                            ...(postText.trim() ? { text: postText } : {}),
                            ...(recurring ? { recurringPublishConfirmed: true } : {}),
                        },
                    },
                    timing,
                    ...(timing.kind === 'now'
                        ? {}
                        : { runWindowMinutes: fragmentRunWindow(body.runWindowMinutes, 30) }),
                }, device.pluginData);
                return reply.code(202).type('text/html').send(await context.renderActivity(device.udid));
            } catch (error) {
                return reply.code(routeStatusCode(error)).type('text/html')
                    .send(await context.renderActivity(udid, routeMessage(error)));
            }
        },
    );

    app.post<{ Params: { udid: string } }>(`${routePrefix}/devices/:udid/reconcile`, async (request, reply) => {
        const udid = request.params.udid;
        try {
            const devices = await context.loadDevices();
            const device = registeredDevice(devices, udid);
            if (!device) throw new XRouteError(404, '找不到这台设备');
            const account = await loadDeviceAccount(db, udid);
            if (!account) throw new XRouteError(404, '还没有保存 X 配置');

            const tickId = text(request.body, 'tickId').trim();
            if (!UUID.test(tickId)) throw new XRouteError(400, '发送记录编号不合法');
            const conclusion = text(request.body, 'conclusion');
            if (conclusion !== 'not_sent' && conclusion !== 'sent_elsewhere') {
                throw new XRouteError(400, '请选择核对结论');
            }
            const note = text(request.body, 'note').trim();
            if (!note) throw new XRouteError(400, '核对说明不能为空');

            const now = new Date();
            // The conclusion, its audit event, and the post-halt pause are one
            // outcome: a partial write would either lose the evidence or leave
            // the worker halted with no recorded reason.
            await db.transaction(async (tx) => {
                const [tick] = await tx.select().from(xTicks).where(and(
                    eq(xTicks.id, tickId),
                    eq(xTicks.accountId, account.accountId),
                )).limit(1);
                if (!tick) throw new XRouteError(404, '找不到这条发送记录');
                if (tick.outcome !== 'ambiguous' || tick.resolution) {
                    throw new XRouteError(409, '这条记录已经有结论，不能重复核对');
                }

                const [updated] = await tx.update(xTicks).set({
                    stage: 'completed',
                    outcome: 'ambiguous',
                    quotaState: conclusion === 'not_sent' ? 'released' : 'counted',
                    resolution: conclusion,
                    finishedAt: now,
                    updatedAt: now,
                }).where(and(
                    eq(xTicks.id, tickId),
                    eq(xTicks.accountId, account.accountId),
                    eq(xTicks.outcome, 'ambiguous'),
                    isNull(xTicks.resolution),
                )).returning({ id: xTicks.id });
                if (!updated) throw new XRouteError(409, '这条记录刚被核对过，请刷新后重试');

                await tx.insert(xEvents).values({
                    accountId: account.accountId,
                    tickId,
                    eventType: 'reconcile',
                    action: tick.action,
                    conclusion,
                    note,
                    details: {
                        quotaDay: tick.quotaDay ?? '',
                        quotaState: conclusion === 'not_sent' ? 'released' : 'counted',
                    },
                });

                const [worker] = await tx.select({ status: xWorkers.status }).from(xWorkers)
                    .where(eq(xWorkers.accountId, account.accountId)).limit(1);
                if (worker?.status === 'halted') {
                    await tx.update(xWorkers).set({
                        status: 'paused',
                        haltReason: null,
                        updatedAt: now,
                        version: sql`${xWorkers.version} + 1`,
                    }).where(eq(xWorkers.accountId, account.accountId));
                }
            });

            return await respondPanel(reply, udid, {
                kind: 'ok',
                text: '核对已保存，运营保持暂停；需要继续时再点“启用自动运营”。',
            });
        } catch (error) {
            return failPanel(reply, udid, error);
        }
    });

    app.get<{ Params: { udid: string } }>(`${routePrefix}/devices/:udid/state`, async (request, reply) => {
        try {
            const view = await loadPanelView(context, request.params.udid);
            if (!view) return reply.code(404).send({ error: '找不到这台设备' });
            const schedules = await context.scheduler.listSchedules(200, view.udid);
            return reply.send({
                udid: view.udid,
                deviceName: view.deviceName,
                saved: view.saved,
                status: view.status,
                configRevision: view.revision,
                expectedHandle: view.display.expectedHandle,
                provider: view.display.provider,
                strategy: view.display.strategy,
                verification: view.display.verification ?? {},
                counts: view.counts,
                caps: strategyCaps(view.display.strategy),
                nextSessionAt: view.nextSessionAt?.toISOString() ?? null,
                lastOutcome: view.lastOutcome,
                haltReason: view.haltReason,
                ambiguous: view.ambiguous.map((tick) => ({
                    id: tick.id,
                    action: tick.action,
                    generatedText: tick.generatedText,
                    readbackText: tick.readbackText,
                    createdAt: tick.createdAt.toISOString(),
                    uiAction: tick.uiAction ?? null,
                    source: tick.source ?? null,
                    executionIdPrefix: tick.executionIdPrefix ?? null,
                    intentAt: tick.intentAt?.toISOString() ?? null,
                })),
                schedules: schedules
                    .filter((schedule) => schedule.pluginId === X_PLUGIN_ID)
                    .map((schedule) => ({
                        id: schedule.id,
                        taskType: schedule.taskType,
                        status: schedule.status,
                        nextRunAt: schedule.nextRunAt?.toISOString() ?? null,
                        timing: schedule.timing,
                    })),
            });
        } catch (error) {
            return reply.code(routeStatusCode(error)).send({ error: routeMessage(error) });
        }
    });
}

export { isFakeUdid, modelReadiness };
