/** Pure X strategy decisions. No database, no driver, no clock of its own.
 *
 * The session loop supplies `now`, today's counted reservations, and a random
 * roll. Everything here is deterministic so the safety rules can be unit
 * tested without a phone.
 */

import type { XDayCounts, XStrategyConfig } from './contracts.js';
import { hourInTimeZone } from './time.js';

/** `comment` is the database action name for a reply. */
export type XDecision = 'browse' | 'post' | 'comment' | 'like';

/** Inside the strategy window, evaluated in the strategy's timezone. */
export function inXWindow(now: Date, strategy: XStrategyConfig): boolean {
    const hour = hourInTimeZone(now, strategy.window.timezone);
    return hour >= strategy.window.startHour && hour < strategy.window.endHour;
}

function clampRoll(roll: number): number {
    if (!Number.isFinite(roll)) return 1;
    if (roll <= 0) return 0;
    if (roll >= 1) return 0.999_999;
    return roll;
}

function clampCount(value: number): number {
    return Number.isFinite(value) && value > 0 ? value : 0;
}

/**
 * Pick one action for the next step.
 *
 * Post is checked first (lowest roll band), then reply, then like. A module
 * whose cap is reached is skipped and the roll falls through to the next band;
 * otherwise the session browses. Outside the window nothing write-like is
 * ever returned.
 */
export function decideXAction(input: {
    now: Date;
    counts: XDayCounts;
    strategy: XStrategyConfig;
    roll: number;
}): XDecision {
    if (!inXWindow(input.now, input.strategy)) return 'browse';
    const roll = clampRoll(input.roll);
    const counts = {
        post: clampCount(input.counts.post),
        comment: clampCount(input.counts.comment),
        like: clampCount(input.counts.like),
    };
    const { strategy } = input;

    if (roll < strategy.post.probability && counts.post < strategy.post.cap) return 'post';
    if (roll < strategy.reply.until && counts.comment < strategy.reply.cap) return 'comment';
    if (roll < strategy.like.until && counts.like < strategy.like.cap) return 'like';
    return 'browse';
}

/** Inclusive integer in [min, max]; roll is clamped to [0, 1). */
function pick(min: number, max: number, roll: number): number {
    if (!Number.isFinite(min) || !Number.isFinite(max)) return 0;
    if (max <= min) return Math.max(0, Math.round(min));
    const value = Math.round(min) + Math.floor(clampRoll(roll) * (Math.round(max) - Math.round(min) + 1));
    return Math.min(Math.round(max), Math.max(0, value));
}

/** Milliseconds between two flicks. */
export function flickWaitMs(strategy: XStrategyConfig, roll = Math.random()): number {
    return pick(strategy.browse.flickMinMs, strategy.browse.flickMaxMs, roll);
}

/** Milliseconds of rest between browsing bouts. */
export function restWaitMs(strategy: XStrategyConfig, roll = Math.random()): number {
    return pick(strategy.browse.restMinMs, strategy.browse.restMaxMs, roll);
}

/** Milliseconds to dwell on the current post. */
export function dwellWaitMs(strategy: XStrategyConfig, roll = Math.random()): number {
    return pick(strategy.browse.dwellMinMs, strategy.browse.dwellMaxMs, roll);
}

/** Flicks in one browsing bout before a rest. */
export function boutLength(strategy: XStrategyConfig, roll = Math.random()): number {
    return pick(strategy.browse.boutMin, strategy.browse.boutMax, roll);
}

/** Minutes for one session, within the strategy's hard duration range. */
export function sessionDurationMinutes(strategy: XStrategyConfig, roll = Math.random()): number {
    return pick(strategy.session.durationMin, strategy.session.durationMax, roll);
}
