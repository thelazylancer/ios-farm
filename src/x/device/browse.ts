/**
 * Browsing: flicks, dwell, and rests. Read-only — it never opens a composer,
 * never taps a like or reply control.
 *
 * One `step()` is one flick plus its dwell. After a strategy-length bout of
 * flicks the module rests before starting the next bout.
 */

import type { XSessionRuntime } from '../contracts.js';
import { boutLength, dwellWaitMs, flickWaitMs, restWaitMs } from '../policy.js';
import { sleep, stopped } from './actions.js';

export interface XBrowseModule {
    step(): Promise<void>;
}

export function createXBrowseModule(input: {
    runtime: XSessionRuntime;
    roll?: () => number;
}): XBrowseModule {
    const { runtime } = input;
    const roll = input.roll ?? (() => Math.random());
    let flicksLeft = boutLength(runtime.strategy, roll());

    return {
        async step(): Promise<void> {
            if (stopped(runtime.signal)) return;
            await runtime.driver.scrollNext();
            if (stopped(runtime.signal)) return;
            // Gesture settle time, then reading dwell: the two strategy knobs
            // are separate, so a normal browse must respect both.
            await sleep(flickWaitMs(runtime.strategy, roll()), runtime.signal);
            if (stopped(runtime.signal)) return;
            await sleep(dwellWaitMs(runtime.strategy, roll()), runtime.signal);
            flicksLeft -= 1;
            if (flicksLeft > 0) return;
            await sleep(restWaitMs(runtime.strategy, roll()), runtime.signal);
            flicksLeft = boutLength(runtime.strategy, roll());
        },
    };
}

/** One flick without dwell, used before a write action so the screen is fresh. */
export async function flickOnce(runtime: XSessionRuntime, roll: () => number = Math.random): Promise<void> {
    if (stopped(runtime.signal)) return;
    await runtime.driver.scrollNext();
    await sleep(flickWaitMs(runtime.strategy, roll()), runtime.signal);
}
