/** Offline operator CLI. Only the scheduler can run writes. No implicit action/device. */
import { X_PLUGIN_ID, X_TASKS } from '../contracts.js';
import { isPageWrite, parsePageCommand } from '../page-command.js';
import { runPageCommand } from './iph-dispatch.js';

async function main() {
    const [action, json, ...extra] = process.argv.slice(2);
    if (!action || extra.length || (!json && !['dump', 'browse'].includes(action))) throw new Error('用法: iph-run.ts <操作> \'{"source":"home",...}\'');
    const params = json ? JSON.parse(json) : { source: 'home' };
    if (!params || typeof params !== 'object' || Array.isArray(params) || Object.hasOwn(params, 'action')) throw new Error('参数必须是无 action 字段的对象');
    const queued = process.env.IPH_SCHEDULE === '1';
    const command = parsePageCommand({ ...(!queued ? { configRevision: 1 } : {}), ...params, action });
    const udid = process.env.IPH_UDID;
    if (!udid || !/^[a-zA-Z0-9-]+$/.test(udid)) throw new Error('需要 IPH_UDID');
    const controller = new AbortController();
    process.once('SIGINT', () => controller.abort());
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30 * 60_000)]);
    if (isPageWrite(command) && !queued) throw new Error('写入仅可用 IPH_SCHEDULE=1 并指定 configRevision 提交到手动设备任务');
    if (queued) {
        const port = Number(process.env.WEB_PORT ?? '3000');
        if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('WEB_PORT 无效');
        const origin = `http://127.0.0.1:${port}`;
        const response = await fetch(`${origin}/api/schedules`, {
            method: 'POST', headers: { 'Content-Type': 'application/json', Origin: origin }, redirect: 'error', signal,
            body: JSON.stringify({ deviceUdid: udid, timing: { kind: 'now' }, task: {
                pluginId: X_PLUGIN_ID, taskType: X_TASKS.pageAction, taskVersion: 1, payload: command,
            } }),
        }).catch(() => { throw new Error('无法确认是否已排队，请先检查执行记录，切勿重复提交'); });
        if (!response.ok) throw new Error(`手动任务接口 HTTP ${response.status}，请检查执行记录`);
        const result = await response.json() as { id?: string; schedule?: { id: string } };
        console.log(JSON.stringify({ step: action, outcome: 'queued', scheduleId: result.schedule?.id ?? result.id }));
        return;
    }
    const expectedHandle = process.env.IPH_EXPECTED_HANDLE ?? '';
    const current = command.start === 'current';
    const requiresActor = current ? action !== 'dump' && (command.source === 'self' || ['openPost', 'openReply', 'previewPost', 'preview', 'selfProfile'].includes(action))
        : !['dump', 'browse', 'open', 'dwell', 'back', 'journey'].includes(action);
    if (requiresActor && !expectedHandle) throw new Error('需要 IPH_EXPECTED_HANDLE');
    const appVersion = action === 'dump' ? '' : await (await import('./appium-driver.js')).installedXAppVersion(udid);
    if (appVersion === null) throw new Error('无法确认 X 实装版本');
    const result = await runPageCommand(udid, command, { signal, expectedHandle, appVersion });
    console.log(JSON.stringify(result));
    if (!result.ok) process.exitCode = result.outcome === 'ambiguous' ? 2 : 1;
}
main().catch((error: unknown) => {
    console.error(JSON.stringify({ ok: false, outcome: 'failed', reason: error instanceof SyntaxError ? 'JSON 参数无效' : error instanceof Error ? error.message : '操作失败' }));
    process.exitCode = 1;
});
