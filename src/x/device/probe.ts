/**
 * Development-only, read-only X probe. Dumps a screenshot, the accessibility
 * tree and a screen guess so a human can confirm locators before they are
 * trusted. It never opens the composer, never taps a write control and never
 * sends anything.
 *
 *   node --import tsx src/x/device/probe.ts --udid <udid> [--out .wda/x-probe]
 */

import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

import type { XDriver, XScreenKind } from '../contracts.js';
import { createAppiumXDriver } from './appium-driver.js';

export interface XProbeResult {
    screen: XScreenKind;
    appVersion: string | null;
    handle: string | null;
    screenshotPath: string;
    pageSourcePath: string;
}

function timestamp(moment: Date): string {
    return moment.toISOString().replace(/[:.]/g, '-');
}

export async function probeXDevice(input: {
    driver: XDriver;
    directory?: string;
    udid: string;
    now?: Date;
}): Promise<XProbeResult> {
    const directory = path.resolve(input.directory ?? path.join('.wda', 'x-probe'));
    await mkdir(directory, { recursive: true });
    const prefix = `${timestamp(input.now ?? new Date())}-${input.udid}`;

    const source = (input.driver as XDriver & { pageSource?: () => Promise<string> }).pageSource;
    if (typeof source !== 'function') {
        throw new Error('X 驱动不支持读取 page source，无法探测');
    }
    const pageSource = await source.call(input.driver);
    const image = await input.driver.screenshot();

    const screenshotPath = path.join(directory, `${prefix}.png`);
    const pageSourcePath = path.join(directory, `${prefix}.xml`);
    await writeFile(screenshotPath, image);
    await writeFile(pageSourcePath, pageSource);

    return {
        screen: await input.driver.currentScreen(),
        appVersion: await input.driver.appVersion().catch(() => null),
        handle: await input.driver.readHandle().catch(() => null),
        screenshotPath,
        pageSourcePath,
    };
}

function argument(name: string): string | undefined {
    const index = process.argv.indexOf(`--${name}`);
    return index >= 0 ? process.argv[index + 1] : undefined;
}

async function main(): Promise<void> {
    const udid = argument('udid') ?? process.env.IOS_UDID;
    if (!udid) throw new Error('Usage: probe.ts --udid <udid> [--out <directory>]');
    const driver = await createAppiumXDriver({ udid, appVersionVerified: false, verification: {} });
    try {
        await driver.launch();
        const result = await probeXDevice({ driver, udid, directory: argument('out') });
        console.log(`X probe screen=${result.screen} appVersion=${result.appVersion ?? 'unknown'} handle=${result.handle ?? 'unknown'}`);
        console.log(`Screenshot: ${result.screenshotPath}`);
        console.log(`Page source: ${result.pageSourcePath}`);
    } finally {
        await driver.close();
    }
}

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
    await main();
}
