/** Strategy presets and device-config parsing for the X plugin.
 *
 * The device page is the only editable source. Saving a device config writes a
 * new `x_config_versions` snapshot. Account text and strategy live in the DB;
 * `devices.json` only contributes device metadata, not the account profile.
 *
 * Validation is all-or-nothing: one bad field (or a broken min/max range)
 * returns the preset untouched, never a half-applied strategy.
 */

import type { JsonObject } from '../types.js';
import type {
    XCoordinateOverrides,
    XDeviceConfig,
    XStrategyConfig,
    XStrategyId,
    XVerificationState,
} from './contracts.js';
import { isValidTimeZone } from './time.js';

export { X_DEFAULT_BUNDLE_ID } from './contracts.js';

export const X_STRATEGY_LABELS: Record<XStrategyId, string> = {
    daytime: '日间',
    light: '轻量',
    dense: '密集',
};

/** Hard ceilings the design allows an operator to configure up to. */
export const X_CAP_LIMITS = { post: 10, comment: 50, like: 100 } as const;
export const X_MAX_CHARS_LIMIT = 25_000;

export const X_STRATEGY_PRESETS: Record<XStrategyId, XStrategyConfig> = {
    daytime: {
        preset: 'daytime',
        window: { startHour: 9, endHour: 24, timezone: 'Asia/Shanghai' },
        session: { perDay: 2, durationMin: 35, durationMax: 55 },
        browse: {
            flickMinMs: 900, flickMaxMs: 2_200,
            boutMin: 8, boutMax: 20,
            restMinMs: 4_000, restMaxMs: 15_000,
            dwellMinMs: 1_500, dwellMaxMs: 8_000,
        },
        post: { cap: 3, probability: 0.25, maxChars: 280 },
        reply: { cap: 10, until: 0.45, maxChars: 280, minTargetConfidence: 0.7 },
        like: { cap: 25, until: 0.7 },
    },
    light: {
        preset: 'light',
        window: { startHour: 10, endHour: 23, timezone: 'Asia/Shanghai' },
        session: { perDay: 1, durationMin: 20, durationMax: 35 },
        browse: {
            flickMinMs: 1_500, flickMaxMs: 3_200,
            boutMin: 6, boutMax: 14,
            restMinMs: 8_000, restMaxMs: 25_000,
            dwellMinMs: 2_000, dwellMaxMs: 9_000,
        },
        post: { cap: 1, probability: 0.15, maxChars: 280 },
        reply: { cap: 4, until: 0.35, maxChars: 280, minTargetConfidence: 0.75 },
        like: { cap: 10, until: 0.6 },
    },
    dense: {
        preset: 'dense',
        window: { startHour: 8, endHour: 24, timezone: 'Asia/Shanghai' },
        session: { perDay: 3, durationMin: 45, durationMax: 70 },
        browse: {
            flickMinMs: 700, flickMaxMs: 1_800,
            boutMin: 10, boutMax: 24,
            restMinMs: 3_000, restMaxMs: 12_000,
            dwellMinMs: 1_000, dwellMaxMs: 6_000,
        },
        post: { cap: 6, probability: 0.35, maxChars: 280 },
        reply: { cap: 20, until: 0.55, maxChars: 280, minTargetConfidence: 0.65 },
        like: { cap: 40, until: 0.8 },
    },
};

export class XDeviceConfigError extends Error {
    constructor(message: string) {
        super(message);
        this.name = 'XDeviceConfigError';
    }
}

export function isXStrategyId(value: unknown): value is XStrategyId {
    return typeof value === 'string' && Object.hasOwn(X_STRATEGY_PRESETS, value);
}

function cloneStrategy(strategy: XStrategyConfig): XStrategyConfig {
    return {
        preset: strategy.preset,
        window: { ...strategy.window },
        session: { ...strategy.session },
        browse: { ...strategy.browse },
        post: { ...strategy.post },
        reply: { ...strategy.reply },
        like: { ...strategy.like },
    };
}

/** A fresh copy of the named preset. Unknown names fall back to daytime. */
export function defaultXStrategy(preset?: string): XStrategyConfig {
    return cloneStrategy(X_STRATEGY_PRESETS[isXStrategyId(preset) ? preset : 'daytime']);
}

function isRecord(value: unknown): value is Record<string, unknown> {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function numberIn(value: unknown, min: number, max: number, integer = false): number | null {
    if (typeof value !== 'number' || !Number.isFinite(value)) return null;
    if (value < min || value > max) return null;
    if (integer && !Number.isInteger(value)) return null;
    return value;
}

function pickNumber(value: unknown, min: number, max: number, fallback: number, integer = false): number | null {
    if (value === undefined) return fallback;
    return numberIn(value, min, max, integer);
}

/** New-shape field first; the flat 0005 field when the new one is absent. */
function pickEither(primary: unknown, legacy: unknown, min: number, max: number, fallback: number, integer = false): number | null {
    if (primary !== undefined) return numberIn(primary, min, max, integer);
    if (legacy !== undefined) return numberIn(legacy, min, max, integer);
    return fallback;
}

/**
 * Merge an untrusted preset/override object into a complete strategy.
 *
 * Accepts the new grouped shape, a bare preset id, and the flat 0005
 * `strategy_config` (postProbability/commentUntil/likeUntil/caps/browse).
 * Any invalid field or range returns the selected preset untouched.
 */
export function resolveXStrategy(value: unknown): XStrategyConfig {
    if (typeof value === 'string') return defaultXStrategy(value);
    if (!isRecord(value)) return defaultXStrategy();

    const presetId: XStrategyId = isXStrategyId(value.preset) ? value.preset : 'daytime';
    if (value.preset !== undefined && !isXStrategyId(value.preset)) return defaultXStrategy('daytime');
    const preset = X_STRATEGY_PRESETS[presetId];

    const window = isRecord(value.window) ? value.window : {};
    const session = isRecord(value.session) ? value.session : {};
    const browse = isRecord(value.browse) ? value.browse : {};
    const post = isRecord(value.post) ? value.post : {};
    const reply = isRecord(value.reply) ? value.reply : {};
    const like = isRecord(value.like) ? value.like : {};
    const legacyCaps = isRecord(value.caps) ? value.caps : {};

    const rawTimezone = window.timezone;
    const timezone = rawTimezone === undefined
        ? preset.window.timezone
        : typeof rawTimezone === 'string' && isValidTimeZone(rawTimezone.trim())
            ? rawTimezone.trim()
            : null;
    if (timezone === null) return defaultXStrategy(presetId);

    const startHour = pickEither(window.startHour, browse.startHour, 0, 23, preset.window.startHour, true);
    const endHour = pickEither(window.endHour, browse.endHour, 1, 24, preset.window.endHour, true);
    const perDay = pickNumber(session.perDay, 1, 4, preset.session.perDay, true);
    const durationMin = pickNumber(session.durationMin, 10, 90, preset.session.durationMin, true);
    const durationMax = pickNumber(session.durationMax, 10, 90, preset.session.durationMax, true);

    const flickMinMs = pickNumber(browse.flickMinMs, 300, 120_000, preset.browse.flickMinMs);
    const flickMaxMs = pickNumber(browse.flickMaxMs, 300, 120_000, preset.browse.flickMaxMs);
    const boutMin = pickNumber(browse.boutMin, 1, 200, preset.browse.boutMin, true);
    const boutMax = pickNumber(browse.boutMax, 1, 200, preset.browse.boutMax, true);
    const restMinMs = pickNumber(browse.restMinMs, 0, 6 * 60 * 60_000, preset.browse.restMinMs);
    const restMaxMs = pickNumber(browse.restMaxMs, 0, 6 * 60 * 60_000, preset.browse.restMaxMs);
    const dwellMinMs = pickNumber(browse.dwellMinMs, 0, 120_000, preset.browse.dwellMinMs);
    const dwellMaxMs = pickNumber(browse.dwellMaxMs, 0, 120_000, preset.browse.dwellMaxMs);

    const postCap = pickEither(post.cap, legacyCaps.post, 0, X_CAP_LIMITS.post, preset.post.cap, true);
    const postProbability = pickEither(post.probability, value.postProbability, 0, 1, preset.post.probability);
    const postMaxChars = pickNumber(post.maxChars, 1, X_MAX_CHARS_LIMIT, preset.post.maxChars, true);

    const replyCap = pickEither(reply.cap, legacyCaps.comment, 0, X_CAP_LIMITS.comment, preset.reply.cap, true);
    const replyUntil = pickEither(reply.until, value.commentUntil, 0, 1, preset.reply.until);
    const replyMaxChars = pickNumber(reply.maxChars, 1, X_MAX_CHARS_LIMIT, preset.reply.maxChars, true);
    const replyMinConfidence = pickNumber(reply.minTargetConfidence, 0, 1, preset.reply.minTargetConfidence);

    const likeCap = pickEither(like.cap, legacyCaps.like, 0, X_CAP_LIMITS.like, preset.like.cap, true);
    const likeUntil = pickEither(like.until, value.likeUntil, 0, 1, preset.like.until);

    const numbers = [
        startHour, endHour, perDay, durationMin, durationMax,
        flickMinMs, flickMaxMs, boutMin, boutMax, restMinMs, restMaxMs, dwellMinMs, dwellMaxMs,
        postCap, postProbability, postMaxChars,
        replyCap, replyUntil, replyMaxChars, replyMinConfidence,
        likeCap, likeUntil,
    ];
    if (numbers.some((item) => item === null)) return defaultXStrategy(presetId);

    const strategy: XStrategyConfig = {
        preset: presetId,
        window: { startHour: startHour as number, endHour: endHour as number, timezone },
        session: {
            perDay: perDay as number,
            durationMin: durationMin as number,
            durationMax: durationMax as number,
        },
        browse: {
            flickMinMs: flickMinMs as number, flickMaxMs: flickMaxMs as number,
            boutMin: boutMin as number, boutMax: boutMax as number,
            restMinMs: restMinMs as number, restMaxMs: restMaxMs as number,
            dwellMinMs: dwellMinMs as number, dwellMaxMs: dwellMaxMs as number,
        },
        post: {
            cap: postCap as number,
            probability: postProbability as number,
            maxChars: postMaxChars as number,
        },
        reply: {
            cap: replyCap as number,
            until: replyUntil as number,
            maxChars: replyMaxChars as number,
            minTargetConfidence: replyMinConfidence as number,
        },
        like: { cap: likeCap as number, until: likeUntil as number },
    };

    const ranges = [
        strategy.window.endHour > strategy.window.startHour,
        strategy.session.durationMax >= strategy.session.durationMin,
        strategy.browse.flickMaxMs >= strategy.browse.flickMinMs,
        strategy.browse.boutMax >= strategy.browse.boutMin,
        strategy.browse.restMaxMs >= strategy.browse.restMinMs,
        strategy.browse.dwellMaxMs >= strategy.browse.dwellMinMs,
    ];
    if (ranges.some((ok) => !ok)) return defaultXStrategy(presetId);
    return strategy;
}

/** Strip whitespace and a leading `@`. X handles are compared case-insensitively. */
export function normalizeXHandle(value: string): string {
    return value.trim().replace(/^@+/, '').trim();
}

const COORDINATE_KEYS = ['home', 'search', 'postButton', 'composer', 'send', 'back', 'like', 'reply', 'profile'] as const;
const VERIFICATION_KEYS = ['handle', 'composer', 'like', 'reply'] as const;

function parseCoordinates(value: unknown): XCoordinateOverrides | undefined {
    if (!isRecord(value)) return undefined;
    const result: XCoordinateOverrides = {};
    let found = false;
    for (const key of COORDINATE_KEYS) {
        const point = value[key];
        if (!isRecord(point)) continue;
        if (typeof point.x !== 'number' || !Number.isFinite(point.x)) continue;
        if (typeof point.y !== 'number' || !Number.isFinite(point.y)) continue;
        result[key] = { x: point.x, y: point.y };
        found = true;
    }
    return found ? result : undefined;
}

function parseVerification(value: unknown): XVerificationState | undefined {
    if (!isRecord(value)) return undefined;
    const state: XVerificationState = {};
    let found = false;
    if (typeof value.appVersion === 'string' && value.appVersion.trim()) {
        state.appVersion = value.appVersion.trim();
        found = true;
    }
    for (const key of VERIFICATION_KEYS) {
        const section = value[key];
        if (!isRecord(section)) continue;
        const at = section.verifiedAt;
        if (typeof at !== 'string' || Number.isNaN(Date.parse(at))) continue;
        state[key] = { verifiedAt: at };
        found = true;
    }
    return found ? state : undefined;
}

function parseAutopilot(value: unknown): XDeviceConfig['autopilot'] {
    if (!isRecord(value)) return undefined;
    const scheduleIds = Array.isArray(value.scheduleIds)
        ? value.scheduleIds.filter((id): id is string => typeof id === 'string' && id.length > 0)
        : [];
    const lastSessionAt = typeof value.lastSessionAt === 'string' && !Number.isNaN(Date.parse(value.lastSessionAt))
        ? value.lastSessionAt : undefined;
    if (scheduleIds.length === 0 && !lastSessionAt) return undefined;
    return { scheduleIds, ...(lastSessionAt ? { lastSessionAt } : {}) };
}

/**
 * Validate an account form or a database revision combined with device metadata.
 * A binding can precede persona setup; generation requires a configured persona.
 */
export function parseXDeviceConfig(value: JsonObject | undefined): XDeviceConfig {
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
        throw new XDeviceConfigError('缺少 X 设备配置');
    }
    const expectedHandle = typeof value.expectedHandle === 'string' ? normalizeXHandle(value.expectedHandle) : '';
    if (!expectedHandle) throw new XDeviceConfigError('缺少 X 账号 handle');

    const personaText = typeof value.personaText === 'string' ? value.personaText : '';
    if (value.personaText != null && typeof value.personaText !== 'string') throw new XDeviceConfigError('X 人设格式不正确');

    const rawStrategy = value.strategy;
    if (rawStrategy === undefined || rawStrategy === null) throw new XDeviceConfigError('缺少 X 策略');
    if (typeof rawStrategy !== 'string' && !isRecord(rawStrategy)) throw new XDeviceConfigError('X 策略格式不正确');

    const config: XDeviceConfig = {
        expectedHandle,
        provider: typeof value.provider === 'string' && value.provider.trim() ? value.provider.trim() : 'magpie',
        personaText,
        postPromptText: typeof value.postPromptText === 'string' ? value.postPromptText : '',
        commentPromptText: typeof value.commentPromptText === 'string' ? value.commentPromptText : '',
        strategy: resolveXStrategy(rawStrategy),
    };
    const autopilot = parseAutopilot(value.autopilot);
    if (autopilot) config.autopilot = autopilot;
    const verification = parseVerification(value.verification);
    if (verification) config.verification = verification;
    const coordinates = parseCoordinates(value.coordinates);
    if (coordinates) config.coordinates = coordinates;
    return config;
}

/**
 * Read the device panel's strategy fields.
 *
 * Empty fields mean "use the preset". Seconds/minutes are converted to the
 * stored millisecond/minute units. On any invalid value the complete preset is
 * returned together with the first Chinese error.
 */
export function readXStrategyForm(read: (key: string) => string): { strategy: XStrategyConfig; error?: string } {
    const presetRaw = read('preset').trim();
    if (presetRaw && !isXStrategyId(presetRaw)) {
        return { strategy: defaultXStrategy(), error: '不认识这个策略预设' };
    }
    const presetId: XStrategyId = isXStrategyId(presetRaw) ? presetRaw : 'daytime';
    const preset = defaultXStrategy(presetId);
    const errors: string[] = [];

    const field = (key: string, label: string, min: number, max: number, integer = false): number | undefined => {
        const raw = read(key).trim();
        if (!raw) return undefined;
        const value = Number(raw);
        if (!Number.isFinite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
            errors.push(`${label}要在 ${min}–${max} 之间`);
            return undefined;
        }
        return value;
    };

    const windowStart = field('windowStart', '窗口开始小时', 0, 23, true);
    const windowEnd = field('windowEnd', '窗口结束小时', 1, 24, true);
    const perDay = field('perDay', '每日场次', 1, 4, true);
    const durationMin = field('durationMin', '会话最短时长', 10, 90, true);
    const durationMax = field('durationMax', '会话最长时长', 10, 90, true);

    const flickMin = field('flickMin', '最短滑动（秒）', 0.3, 120);
    const flickMax = field('flickMax', '最长滑动（秒）', 0.3, 120);
    const boutMin = field('boutMin', '每轮最少浏览', 1, 200, true);
    const boutMax = field('boutMax', '每轮最多浏览', 1, 200, true);
    const restMin = field('restMin', '最短休息（秒）', 0, 720);
    const restMax = field('restMax', '最长休息（秒）', 0, 720);
    const dwellMin = field('dwellMin', '最短停留（秒）', 0.5, 120);
    const dwellMax = field('dwellMax', '最长停留（秒）', 0.5, 120);

    const postCap = field('postCap', '发帖上限', 0, X_CAP_LIMITS.post, true);
    const postProbability = field('postProbability', '发帖概率', 0, 1);
    const postMaxChars = field('postMaxChars', '发帖最大字数', 1, X_MAX_CHARS_LIMIT, true);

    const replyCap = field('replyCap', '回帖上限', 0, X_CAP_LIMITS.comment, true);
    const replyUntil = field('replyUntil', '回帖触发区间', 0, 1);
    const replyMaxChars = field('replyMaxChars', '回帖最大字数', 1, X_MAX_CHARS_LIMIT, true);
    const replyMinConfidence = field('replyMinConfidence', '最小目标置信度', 0, 1);

    const likeCap = field('likeCap', '点赞上限', 0, X_CAP_LIMITS.like, true);
    const likeUntil = field('likeUntil', '点赞触发区间', 0, 1);

    const strategy: XStrategyConfig = {
        preset: presetId,
        window: {
            startHour: windowStart ?? preset.window.startHour,
            endHour: windowEnd ?? preset.window.endHour,
            timezone: preset.window.timezone,
        },
        session: {
            perDay: perDay ?? preset.session.perDay,
            durationMin: durationMin ?? preset.session.durationMin,
            durationMax: durationMax ?? preset.session.durationMax,
        },
        browse: {
            flickMinMs: flickMin === undefined ? preset.browse.flickMinMs : Math.round(flickMin * 1_000),
            flickMaxMs: flickMax === undefined ? preset.browse.flickMaxMs : Math.round(flickMax * 1_000),
            boutMin: boutMin ?? preset.browse.boutMin,
            boutMax: boutMax ?? preset.browse.boutMax,
            restMinMs: restMin === undefined ? preset.browse.restMinMs : Math.round(restMin * 1_000),
            restMaxMs: restMax === undefined ? preset.browse.restMaxMs : Math.round(restMax * 1_000),
            dwellMinMs: dwellMin === undefined ? preset.browse.dwellMinMs : Math.round(dwellMin * 1_000),
            dwellMaxMs: dwellMax === undefined ? preset.browse.dwellMaxMs : Math.round(dwellMax * 1_000),
        },
        post: {
            cap: postCap ?? preset.post.cap,
            probability: postProbability ?? preset.post.probability,
            maxChars: postMaxChars ?? preset.post.maxChars,
        },
        reply: {
            cap: replyCap ?? preset.reply.cap,
            until: replyUntil ?? preset.reply.until,
            maxChars: replyMaxChars ?? preset.reply.maxChars,
            minTargetConfidence: replyMinConfidence ?? preset.reply.minTargetConfidence,
        },
        like: {
            cap: likeCap ?? preset.like.cap,
            until: likeUntil ?? preset.like.until,
        },
    };

    if (strategy.window.endHour <= strategy.window.startHour) errors.push('结束时间要晚于开始时间');
    if (strategy.session.durationMax < strategy.session.durationMin) errors.push('会话最长时长不能小于最短时长');
    if (strategy.browse.flickMaxMs < strategy.browse.flickMinMs) errors.push('滑动最长不能小于最短');
    if (strategy.browse.boutMax < strategy.browse.boutMin) errors.push('每轮最多不能小于最少');
    if (strategy.browse.restMaxMs < strategy.browse.restMinMs) errors.push('休息最长不能小于最短');
    if (strategy.browse.dwellMaxMs < strategy.browse.dwellMinMs) errors.push('停留最长不能小于最短');

    if (errors.length > 0) return { strategy: preset, error: `策略参数不合法：${errors[0]}` };
    return { strategy };
}

/** e.g. `日间 · 2场 · 09:00–24:00`. */
export function xStrategySummary(strategy: XStrategyConfig): string {
    const label = X_STRATEGY_LABELS[strategy.preset] ?? strategy.preset;
    const hour = (value: number) => `${String(value).padStart(2, '0')}:00`;
    return `${label} · ${strategy.session.perDay}场 · ${hour(strategy.window.startHour)}–${hour(strategy.window.endHour)}`;
}
