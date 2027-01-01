/**
 * X touch map. Kept separate from `SocialAppCoordinates` on purpose: X's
 * chrome (5 tabs, the floating compose button, the composer sheet) has no
 * relationship to TikTok/Instagram, and forcing it into the shared type would
 * make both surfaces worse.
 *
 * Everything here is a *seed*, not a verified tap target. The real driver uses
 * accessibility identifiers first. A coordinate is only used as a fallback,
 * only when it comes from a per-device `pluginData['local.x'].coordinates`
 * override, and (for anything that can write) only when `x-verify` recorded a
 * verification timestamp for that surface. Unverified points stay unused.
 */

import type { Point } from '../../devices/coordinates.js';
import { coordinatesForProfile } from '../../devices/coordinates.js';
import type { XCoordinateOverrides } from '../contracts.js';

export interface XSwipe {
    x: number;
    startY: number;
    endY: number;
    durationMs: number;
}

export interface XCoordinates {
    home: Point;
    search: Point;
    postButton: Point;
    composer: Point;
    send: Point;
    back: Point;
    like: Point;
    reply: Point;
    profile: Point;
    swipe: XSwipe;
}

/** Single-tap points an operator can re-point for a device. Swipe stays profile-level. */
export const X_CALIBRATABLE_POINTS = [
    'home', 'search', 'postButton', 'composer', 'send', 'back', 'like', 'reply', 'profile',
] as const;

export type XCalibratablePoint = (typeof X_CALIBRATABLE_POINTS)[number];

export const X_POINT_LABELS: Record<XCalibratablePoint, string> = {
    home: 'X · 标签 · 首页',
    search: 'X · 标签 · 搜索',
    postButton: 'X · 发帖按钮',
    composer: 'X · 发帖输入框',
    send: 'X · 发送',
    back: 'X · 返回',
    like: 'X · 点赞',
    reply: 'X · 回复',
    profile: 'X · 个人页',
};

/** iPhone 8 (375×667) seed. Every point must be calibrated on a real device before a write. */
const IPHONE8_SEED: XCoordinates = {
    home: { x: 38, y: 640 },
    search: { x: 112, y: 640 },
    postButton: { x: 340, y: 580 },
    composer: { x: 187, y: 220 },
    send: { x: 340, y: 60 },
    back: { x: 24, y: 60 },
    like: { x: 60, y: 430 },
    reply: { x: 130, y: 430 },
    profile: { x: 30, y: 60 },
    swipe: { x: 187, startY: 560, endY: 180, durationMs: 420 },
};

const SEED_SCREEN = { width: 375, height: 667 };

function scalePoint(point: Point, screen: { width: number; height: number }): Point {
    return {
        x: Math.round((point.x / SEED_SCREEN.width) * screen.width),
        y: Math.round((point.y / SEED_SCREEN.height) * screen.height),
    };
}

/** Seed coordinates for a profile. Scaling is approximate; recalibrate on the device. */
export function xCoordinatesForProfile(profile: string | undefined): XCoordinates {
    const { screenSize } = coordinatesForProfile(profile ?? undefined);
    return {
        home: scalePoint(IPHONE8_SEED.home, screenSize),
        search: scalePoint(IPHONE8_SEED.search, screenSize),
        postButton: scalePoint(IPHONE8_SEED.postButton, screenSize),
        composer: scalePoint(IPHONE8_SEED.composer, screenSize),
        send: scalePoint(IPHONE8_SEED.send, screenSize),
        back: scalePoint(IPHONE8_SEED.back, screenSize),
        like: scalePoint(IPHONE8_SEED.like, screenSize),
        reply: scalePoint(IPHONE8_SEED.reply, screenSize),
        profile: scalePoint(IPHONE8_SEED.profile, screenSize),
        swipe: {
            x: Math.round((IPHONE8_SEED.swipe.x / SEED_SCREEN.width) * screenSize.width),
            startY: Math.round((IPHONE8_SEED.swipe.startY / SEED_SCREEN.height) * screenSize.height),
            endY: Math.round((IPHONE8_SEED.swipe.endY / SEED_SCREEN.height) * screenSize.height),
            durationMs: IPHONE8_SEED.swipe.durationMs,
        },
    };
}

function isPoint(value: unknown): value is Point {
    if (!value || typeof value !== 'object') return false;
    const { x, y } = value as { x?: unknown; y?: unknown };
    return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y);
}

/** Profile seed plus the device's calibrated single-tap overrides. */
export function resolveXCoordinates(
    profile: string | undefined,
    overrides: XCoordinateOverrides | undefined,
): XCoordinates {
    const base = xCoordinatesForProfile(profile);
    if (!overrides) return base;
    for (const name of X_CALIBRATABLE_POINTS) {
        const point = overrides[name];
        if (isPoint(point)) base[name] = { x: Math.round(point.x), y: Math.round(point.y) };
    }
    return base;
}

/**
 * Validate a `pluginData['local.x'].coordinates` object. Unknown keys are
 * rejected (rather than ignored) so a typo cannot silently leave a write
 * pointed at the seed coordinates.
 */
export function validateXCoordinateOverrides(
    value: unknown,
    profile: string | undefined,
): XCoordinateOverrides {
    if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('coordinates must be an object');
    const { width, height } = coordinatesForProfile(profile ?? undefined).screenSize;
    const result: XCoordinateOverrides = {};
    for (const [key, point] of Object.entries(value as Record<string, unknown>)) {
        if (!(X_CALIBRATABLE_POINTS as readonly string[]).includes(key)) {
            throw new Error(`Unknown X calibratable point "${key}"`);
        }
        if (!isPoint(point)) throw new Error(`${key} must be a {x, y} point`);
        if (point.x < 0 || point.y < 0 || point.x > width || point.y > height) {
            throw new Error(`${key} (${point.x}, ${point.y}) is outside the ${width}×${height} screen`);
        }
        result[key as XCalibratablePoint] = { x: Math.round(point.x), y: Math.round(point.y) };
    }
    return result;
}
