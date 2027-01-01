import { execFile } from 'node:child_process';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface IphFrame { x: number; y: number; w: number; h: number }
export interface IphScreen { width: number; height: number }
export interface IphElement {
    id: string; role: string; label: string; identifier: string; value: string; frame: IphFrame;
    enabled: boolean; onScreen: boolean; selected: boolean;
    focused?: boolean; pid?: number; parent?: string; depth?: number; traits?: string[]; hint?: string;
    customActions?: string[];
}
export interface IphReply {
    ok: boolean; outcome: string; elements: IphElement[]; errorCode: string; errorMessage: string;
    apps?: { pid: number; bundle_id?: string; name?: string }[];
    screen?: IphScreen; seq?: number; pass?: string; locked?: boolean; sent?: boolean;
    requestId?: string; warning?: string; inputMethod?: string; axAccepted?: boolean;
    pending?: { state: string; ms: number };
    supersededCompletion?: boolean;
    action?: string; pid?: number;
    mediaKind?: string; mediaSha256?: string; clipboardRestored?: boolean;
}
interface Raw {
    kind?: string; sha256?: string; clipboard_restored?: boolean;
    ax_state?: string; ax_pending_ms?: number;
    input_method?: string; ax_accepted?: boolean; action?: string; pid?: number;
    ok?: boolean; outcome?: string; request_id?: string; phone_locked?: boolean; sent?: boolean; superseded?: boolean;
    apps?: IphReply['apps']; screen?: IphScreen; seq?: number; pass?: string;
    warning?: { code?: string }; error?: { code?: string; message?: string };
    elements?: (Partial<IphElement> & { on_screen?: boolean; raw?: Record<string, unknown>; custom_actions?: unknown })[];
}
// These names open a page or an editor only. Never take a submit/toggle action
// from a caller or pass through any process-local identifier in attribute 13.
export const rowActions = {
    reply: ['回复', 'Reply'],
    profile: ['查看帖子作者的个人资料', "View post author's profile", 'View post author’s profile'],
};

// Custom actions are localized strings returned by the app. Forward actions are
// dispatchable only through the narrow methods below; inverse/menu names are
// observations used to prove the resulting state and are never accepted as an
// input name.
export const repostActions = ['转帖', 'Retweet', 'Repost'] as const;
export const bookmarkActions = ['书签', 'Bookmark', 'Save'] as const;
export const quoteActions = ['引用帖子', '引用', 'Quote post', 'Quote'] as const;
export const moreActions = ['更多操作', '更多', 'More actions', 'More'] as const;
export const likeInverses: Record<'喜欢' | 'Like', readonly string[]> = {
    喜欢: ['撤销喜欢', '取消喜欢'], Like: ['Unlike'],
};
export const isLikeName = (name: string) => name === '喜欢' || likeInverses.喜欢.includes(name)
    || /^(Like|Unlike)$/i.test(name);
const isKnownCustomAction = (name: string) =>
    isLikeName(name)
    || /^(回复|关注|查看帖子作者的个人资料|Reply|Follow|View post author['’]s profile)$/i.test(name)
    || [...repostActions, ...bookmarkActions, ...quoteActions, ...moreActions].includes(name as never)
    || /^(撤销转帖|取消转帖|Undo repost|Unrepost|已转帖|Reposted|删除书签|移除书签|Remove bookmark|Bookmarked)$/i.test(name)
    || /^(分享…|Share…|复制文本|Copy text|删除帖子|删除|Delete post|Delete)$/i.test(name);
function customActionNames(value: unknown, raw = false): string[] | undefined {
    if (!Array.isArray(value)) return undefined;
    const names = value.map(a => str(raw ? a?.AXPCustomActionName : a)).filter(isKnownCustomAction);
    // Keep duplicates for ambiguity checks. Only the dump's presentation may deduplicate.
    return names;
}
const str = (v: unknown) => typeof v === 'string' ? v : '';
const num = (v: unknown) => typeof v === 'number' && Number.isFinite(v) ? v : 0;

function escaped(value: string): string {
    return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Count every resident iph daemon for this UDID, regardless of its state directory. */
export function countIphDaemons(udid: string, processList: string): number {
    const command = new RegExp(`(?:^|/)iph\\s+daemon\\s+--udid\\s+${escaped(udid)}(?:\\s|$)`);
    return processList.split(/\r?\n/).filter(line => command.test(line)).length;
}

async function activeIphDaemons(udid: string): Promise<number> {
    return new Promise(resolve => {
        execFile('/bin/ps', ['-axo', 'command='], { timeout: 1500, maxBuffer: 256 * 1024 }, (error, stdout) => {
            resolve(error ? 0 : countIphDaemons(udid, stdout.toString()));
        });
    });
}

export function decodeIph(stdout: string, exit: number | null): IphReply {
    try {
        const r = JSON.parse(stdout) as Raw;
        if (r.superseded === true) return {
            ok: false, outcome: 'unknown', elements: [], errorCode: 'ax_superseded', errorMessage: '读屏结果已被更新的页面替代',
            locked: r.phone_locked, requestId: str(r.request_id),
            supersededCompletion: exit === 0 && r.ok === true && !r.error && !r.phone_locked && r.outcome === 'done',
        };
        const validExit = exit === 0 || (exit === 3 && r.outcome === 'pending');
        return {
            ok: validExit && r.ok === true && !r.error, outcome: str(r.outcome) || 'unknown',
            screen: r.screen, apps: r.apps, seq: r.seq, pass: r.pass, sent: r.sent,
            mediaKind: r.kind, mediaSha256: r.sha256, clipboardRestored: r.clipboard_restored,
            inputMethod: str(r.input_method), axAccepted: r.ax_accepted === true, action: str(r.action), pid: r.pid,
            locked: r.phone_locked, requestId: str(r.request_id), warning: str(r.warning?.code),
            pending: r.outcome === 'pending' && typeof r.ax_state === 'string' && ['waiting', 'unparsed', 'additional_only'].includes(r.ax_state)
                && typeof r.ax_pending_ms === 'number' && Number.isSafeInteger(r.ax_pending_ms) && r.ax_pending_ms >= 0
                ? { state: r.ax_state, ms: r.ax_pending_ms } : undefined,
            errorCode: str(r.error?.code), errorMessage: str(r.error?.message),
            elements: (r.elements ?? []).map(e => ({
                id: str(e.id), role: str(e.role), label: str(e.label), identifier: str(e.identifier), value: str(e.value),
                frame: { x: num(e.frame?.x), y: num(e.frame?.y), w: num(e.frame?.w), h: num(e.frame?.h) },
                enabled: e.enabled === true, onScreen: e.on_screen === true, selected: e.selected === true,
                focused: e.focused === true, pid: e.pid, parent: str(e.parent), depth: e.depth,
                traits: e.traits, hint: str(e.hint), customActions: customActionNames(e.custom_actions) ?? customActionNames(e.raw?.['13'], true),
            })),
        };
    } catch {
        return { ok: false, outcome: 'unknown', elements: [], errorCode: 'no_result', errorMessage: 'iph 无有效返回，未重试' };
    }
}

export async function freshRead(run: (args: string[]) => Promise<IphReply>, afterInput = false): Promise<IphReply> {
    // Even `tap --no-wait` starts an internal, incomplete observation. Discard
    // it before the first independent post-input read, never during ticket polling.
    const first = await readTicket(run, afterInput);
    // The original ticket has completed, but a newer screen overtook it. The
    // stale tree was discarded in decodeIph. Read anew at most once, no input.
    return first.supersededCompletion ? readTicket(run, false) : first;
}

async function readTicket(run: (args: string[]) => Promise<IphReply>, afterInput: boolean): Promise<IphReply> {
    let r = await run(afterInput ? ['read', '--full', '--reask'] : ['read', '--full', '--max-age', '0']);
    const id = r.requestId;
    for (let i = 0; i < 2 && r.ok && r.outcome === 'pending' && !r.locked; i++) {
        if (!id) break;
        r = await run(['read', '--full', '--request-id', id]);
        // A completed read normally omits the ticket. If one is present it
        // must still match, including on the last poll or a done response.
        if (r.requestId && r.requestId !== id || r.outcome === 'pending' && !r.requestId) {
            return { ok: false, outcome: 'unknown', elements: [], locked: r.locked,
                errorCode: 'ax_ticket_changed', errorMessage: '读屏请求已变化，未重试' };
        }
    }
    return r;
}

export class IphClient {
    constructor(private readonly bin: string, private readonly udid: string, private readonly signal?: AbortSignal) {
        if (!bin || !/^[A-Za-z0-9-]+$/.test(udid)) throw new Error('缺少有效的 iph 路径或 UDID');
    }
    private afterInput = false;
    read(inspectActions = false) {
        const afterInput = this.afterInput;
        this.afterInput = false;
        return freshRead(args => this.run(inspectActions ? [...args, '--raw'] : args), afterInput);
    }
    private async input(args: string[]) {
        const result = await this.run(args);
        this.afterInput = result.ok && result.outcome === 'done' && result.sent === true;
        if (result.ok && result.outcome === 'done' && result.sent !== true) {
            return { ...result, ok: false, outcome: 'unknown', errorCode: 'input_unconfirmed', errorMessage: '缺少输入回执' };
        }
        return result;
    }
    // Without --ax even id= resolves to a physical touch. An unconfirmed
    // accessibility action must never be followed by a second input via HID.
    private async axInput(args: string[]): Promise<IphReply> {
        const r = await this.input(args);
        if (!r.ok || r.outcome !== 'done') return r;
        if (r.sent === true && r.inputMethod === 'ax' && r.axAccepted) return r;
        return { ...r, ok: false, outcome: 'unknown', errorCode: 'ax_unconfirmed', errorMessage: '缺少原生 AX 动作回执' };
    }
    tap(selector: string) {
        if (!/^(?:id=[\w.-]+|label=.+)$/.test(selector)) throw new Error('只接受控件选择器，禁止坐标点击');
        return this.axInput(['tap', selector, '--ax', '--no-wait']);
    }
    async custom(id: string, pid: number, name: string): Promise<IphReply> {
        if (!Object.values(rowActions).some(names => names.includes(name))) throw new Error('无效的自定义动作或目标');
        return this.performNamed(id, pid, name);
    }
    // Public toggle, separate from navigation. Never expose the inverse action.
    async likeRow(id: string, pid: number, name: '喜欢' | 'Like'): Promise<IphReply> {
        if (name !== '喜欢' && name !== 'Like') throw new Error('无效的自定义动作或目标');
        return this.performNamed(id, pid, name);
    }
    async moreRow(id: string, pid: number, name: typeof moreActions[number]): Promise<IphReply> {
        if (!moreActions.includes(name)) throw new Error('无效的更多操作自定义动作或目标');
        return this.performNamed(id, pid, name);
    }
    private async performNamed(id: string, pid: number, name: string): Promise<IphReply> {
        if (!/^[1-9]\d{14,19}$/.test(id) || !Number.isSafeInteger(pid) || pid <= 0) throw new Error('无效的自定义动作或目标');
        const result = await this.axInput(['ax-actions', `id=${id}`, '--pid', String(pid), '--perform', name]);
        if (!result.ok || result.outcome !== 'done' || (result.action === name && result.pid === pid)) return result;
        return { ...result, ok: false, outcome: 'unknown', errorCode: 'ax_unconfirmed', errorMessage: '自定义动作或进程回执不符' };
    }
    scroll(direction: 'up' | 'down', selector: string) {
        if (!/^id=[\w.-]+$/.test(selector)) throw new Error('必须指定滚动区域的控件 ID');
        return this.axInput(['scroll', direction, '--ax-at', selector]);
    }
    dragProfilePosts(x: number, fromY: number, toY: number) {
        return this.verticalDrag(x, fromY, toY, 500);
    }
    dragList(x: number, fromY: number, toY: number, speed: 'slow' | 'fast') {
        if (speed !== 'slow' && speed !== 'fast') throw new Error('无效的滑动速度');
        return this.verticalDrag(x, fromY, toY, speed === 'slow' ? 650 : 190);
    }
    private verticalDrag(x: number, fromY: number, toY: number, duration: number) {
        const distance = Math.abs(fromY - toY);
        if (![x, fromY, toY].every(n => Number.isSafeInteger(n) && n > 0 && n < 2000)
            || distance < 50 || distance > 420) throw new Error('列表滚动距离无效');
        return this.input(['swipe', `${x},${fromY},${x},${toY}`, '--drag', '--duration', String(duration)]);
    }
    escape() { return this.input(['key', 'esc']); }
    type(text: string) { return this.input(['type', '--', text]); }
    supportsMediaPaste(): Promise<boolean> {
        return new Promise(resolve => {
            // Help is handled by the CLI parser before it tries to contact a device.
            execFile(this.bin, ['paste-media', '--help'], {
                timeout: 3000, signal: this.signal, maxBuffer: 64 * 1024,
            }, (error, stdout) => resolve(!error && /^Usage:[ \t]+\S+[ \t]+paste-media(?:\s|$)/m.test(stdout)
                && ['--kind', '--sha256', '--pid'].every(flag => stdout.includes(flag))));
        });
    }
    async pasteMedia(path: string, kind: 'image' | 'video', sha256: string, pid: number) {
        if (!/^\/[^\r\n\0]+$/.test(path) || !/^[0-9a-f]{64}$/.test(sha256) || !Number.isSafeInteger(pid) || pid <= 0
            || (kind !== 'image' && kind !== 'video')) throw new Error('无效的媒体输入请求');
        const r = await this.input(['paste-media', '--kind', kind, '--pid', String(pid), '--sha256', sha256, '--', path]);
        if (!r.ok || r.outcome !== 'done') return r;
        if (r.pid === pid && r.mediaKind === kind && r.mediaSha256 === sha256 && r.clipboardRestored === true) return r;
        return { ...r, ok: false, outcome: 'unknown', errorCode: 'media_unconfirmed', errorMessage: '附件输入回执不完整' };
    }
    async screenshot(): Promise<Buffer> {
        const dir = await mkdtemp(join(tmpdir(), 'x-screen-'));
        try {
            const path = join(dir, 'screen.png');
            const r = await this.run(['screenshot', '-o', path]);
            if (!r.ok || r.outcome !== 'done') throw new Error('无法核对屏幕');
            return await readFile(path);
        } finally {
            await rm(dir, { recursive: true, force: true });
        }
    }
    private async run(args: string[]): Promise<IphReply> {
        this.signal?.throwIfAborted();
        const daemonCount = await activeIphDaemons(this.udid);
        if (daemonCount > 1) {
            return {
                ok: false, outcome: 'unknown', elements: [], errorCode: 'iph_daemon_conflict',
                errorMessage: `同一设备存在 ${daemonCount} 个 iph daemon，会话冲突，未操作`,
            };
        }
        return new Promise(resolve => {
            execFile(this.bin, ['--udid', this.udid, ...args], {
                timeout: 45000, signal: this.signal, maxBuffer: 8 * 1024 * 1024,
            }, (error, stdout) => {
                // Never propagate execFile's command string: it may include draft text.
                const exit = error ? typeof error.code === 'number' ? error.code : null : 0;
                resolve(decodeIph(exit === null ? '' : stdout.toString(), exit));
            });
        });
    }
}
