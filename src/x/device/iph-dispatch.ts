import { homedir } from 'node:os';
import { join } from 'node:path';
import { allowsAppleDeferral, parsePageCommand, type PageCommand } from '../page-command.js';
import { localAppleNoticeRecovery } from './iph-recovery.js';
import { IphClient } from './iph-client.js';
import { runFlow, type StepReport } from './iph-flow.js';
import type { Options } from './iph-screen.js';

/** The task has already read the installed version. Its intent gate checks it again before submission. */
export async function runPageCommand(udid: string, command: PageCommand, options: Options): Promise<StepReport> {
    const c = parsePageCommand(command);
    const phone = new IphClient(process.env.IPH_BIN ?? join(homedir(), '.local', 'bin', 'iph'), udid, options.signal);
    // A previously calibrated app entry does not prove the current local binary.
    // Fail before reading or changing the phone, rather than leaving a draft.
    if (c.action === 'publish' && c.mediaPath && !await phone.supportsMediaPaste()) {
        return { step: c.action, ok: false, outcome: 'not_sent', reason: '当前 iph 二进制不支持可验证的 paste-media，未打开编辑器' };
    }
    // Both CLI navigation and scheduled actions use the same per-device calibration and incident guard.
    const deferAppleNotice = allowsAppleDeferral(c) ? await localAppleNoticeRecovery(udid) : undefined;
    return runFlow(phone, c, { ...options, deferAppleNotice });
}
