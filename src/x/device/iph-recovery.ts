import { lstat, open, unlink } from 'node:fs/promises';
import { constants } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { X_DEFAULT_BUNDLE_ID } from '../contracts.js';
import { decodeIph, type IphElement, type IphReply } from './iph-client.js';
import { ensure, PendingAxReadError, type Options, type PageSession, type View } from './iph-screen.js';
import { fullNode, isLocked, one, sameAx, sameFrame } from './iph-snapshot.js';

const springBoard = 'com.apple.springboard';
const ticket = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const accountTitle = /^(?:Apple\s*(?:账户|帐户|账号)验证|Apple (?:ID|Account) Verification)$/i;

function trusted(r: IphReply) {
    return r.ok && r.outcome === 'done' && r.pass === 'full' && !r.errorCode && !r.warning && !r.locked
        && !isLocked(r.elements) && r.apps?.length === 1 && Number.isSafeInteger(r.apps[0]?.pid) && r.apps[0]!.pid > 0;
}

function notice(r: IphReply) {
    const { elements: nodes, screen } = r;
    if (!trusted(r) || r.apps?.[0]?.bundle_id !== springBoard || !screen || nodes.length !== 5
        || new Set(nodes.map(n => n.id)).size !== nodes.length) return;
    const app = one(nodes.filter(n => n.role === 'application'));
    if (!app || !nodes.every(n => n.id && n.pid === r.apps?.[0]?.pid && fullNode({ screen, nodes }, n) && n.enabled
        && !n.focused && !n.selected && !n.value && !n.identifier && !n.customActions?.length
        && (n === app || n.parent === app.id))) return;
    const title = one(nodes.filter(n => n.role === 'text' && accountTitle.test(n.label)));
    const body = one(nodes.filter(n => n.role === 'text' && n !== title && n.label));
    const later = one(nodes.filter(n => n.role === 'button' && n.label === '以后'));
    const settings = one(nodes.filter(n => n.role === 'button' && n.label === '设置'));
    if (!title || !body || !later || !settings || title.frame.y + title.frame.h > body.frame.y
        || body.frame.y + body.frame.h > Math.min(later.frame.y, settings.frame.y)
        || later.frame.x + later.frame.w > settings.frame.x || Math.abs(later.frame.y - settings.frame.y) >= 1) return;
    return later;
}

function knownShape(a: IphReply, known: IphReply) {
    const nodes = a.elements;
    return a.screen?.width === known.screen?.width && a.screen?.height === known.screen?.height
        && nodes.every(n => known.elements.filter(p => p.role === n.role && p.label === n.label
            && p.value === n.value && p.identifier === n.identifier && sameFrame(n, p)).length === 1);
}

function canDefer(session: PageSession, known: IphReply) {
    ensure(!session.inputUncertain && (session.resumingAppleRead || !session.options.beforeSubmit && !session.submitted),
        '仅可恢复受支持动作中断的读屏或独立只读会话');
    ensure(notice(known), '没有已知 Apple 验证弹窗的本机证据');
}

async function readTrusted(session: PageSession) {
    session.options.signal.throwIfAborted();
    const r = await session.phone.read();
    if (r.ok && r.outcome === 'pending' && !r.errorCode && !r.locked && r.requestId && ticket.test(r.requestId)) {
        throw new PendingAxReadError('系统弹窗读屏仍在等待，未操作', r.requestId);
    }
    ensure(trusted(r), '无法信任系统读屏，未操作弹窗');
    return r;
}

/** Uses the interrupted read and a new full read. Never reads the restored view itself. */
export async function deferKnownAppleNotice(session: PageSession, known: IphReply, first: IphReply, claim?: () => Promise<void>) {
    canDefer(session, known);
    const old = notice(first);
    ensure(old && knownShape(first, known), '不是已知 Apple 验证弹窗，未操作');
    const last = await readTrusted(session);
    const later = notice(last);
    ensure(later && sameAx(old, later) && knownShape(last, known)
        && /^[a-f0-9]{8}$/.test(later.id) && last.elements.filter(n => n.id === later.id || n.identifier === later.id).length === 1
        && first.elements.every(n => last.elements.some((m: IphElement) => sameAx(n, m))), '系统弹窗已变化，未操作');
    await claim?.();
    await session.gesture(async () => {
        const r = await session.phone.tap(`label=以后 id=${later.id} role=button`);
        if (r.outcome === 'not_sent' && r.sent !== true) return r;
        ensure(r.inputMethod === 'ax' && r.axAccepted, '未确认原生「以后」输入，不重试');
        return r;
    });
}

/** Explicit diagnostic: the caller claims the incident and revalidates its original X context. */
export async function recoverKnownAppleNotice(session: PageSession, known: IphReply,
    claim: () => Promise<void>, verifyRestored: (view: View) => Promise<void>): Promise<'already-in-x' | 'deferred'> {
    canDefer(session, known);
    const first = await readTrusted(session);
    if (first.apps?.[0]?.bundle_id === X_DEFAULT_BUNDLE_ID) {
        await verifyRestored(await session.view());
        return 'already-in-x';
    }
    await deferKnownAppleNotice(session, known, first, claim);
    await verifyRestored(await session.view());
    return 'deferred';
}

// AX object IDs can change between CLI sessions even while the same alert
// is visible. Claim the interruption before input, not after its receipt.
// Only a trusted foreground X read can end it; elapsed time cannot.
async function noticeGuard(path: string) {
    async function existing() {
        const st = await lstat(path, { bigint: true }).catch((e: NodeJS.ErrnoException) => {
            if (e.code !== 'ENOENT') throw e;
            return undefined;
        });
        if (!st) return;
        ensure(st.isFile() && st.size === 0n && st.nlink === 1n && Number(st.uid) === process.getuid?.()
            && (st.mode & 0o077n) === 0n, '无效的本机弹窗标记');
        return `${st.dev}:${st.ino}:${st.birthtimeNs}`;
    }
    let pending = await existing();
    async function claim() {
        const file = await open(path, 'wx', 0o600).catch((e: NodeJS.ErrnoException) => {
            throw new Error(e.code === 'EEXIST' ? '上次延后验证后未确认已回到 X，不再按「以后」' : '无法记录系统弹窗，未操作');
        });
        try {
            const st = await file.stat({ bigint: true });
            pending = `${st.dev}:${st.ino}:${st.birthtimeNs}`;
        } finally { await file.close(); }
    }
    async function verifiedX() {
        if (!pending) return;
        try {
            // Never retire a marker created after this command started.
            if (await existing() === pending) await unlink(path);
            pending = undefined;
        } catch { throw new Error('无法核对本机弹窗标记，已停止'); }
    }
    return { claim, verifiedX };
}

/** Optional host-only calibration. The tree can contain an account label; never log it. */
export async function localAppleNoticeRecovery(udid: string): Promise<Options['deferAppleNotice']> {
    ensure(/^[A-Za-z0-9-]+$/.test(udid), '需要 IPH_UDID');
    const path = join(homedir(), '.config', 'ios-farm', 'devices', udid, 'apple-notice.json');
    try {
        const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
        try {
            const st = await file.stat();
            ensure(st.isFile() && st.uid === process.getuid?.() && (st.mode & 0o077) === 0 && st.size <= 64 * 1024, '无效的本机证据');
            const known = decodeIph(await file.readFile('utf8'), 0);
            ensure(notice(known), '无效的本机证据');
            const { claim, verifiedX } = await noticeGuard(`${path}.pending`);
            return Object.assign((session: PageSession, first: IphReply) => deferKnownAppleNotice(session, known, first, claim), { verifiedX });
        } finally { await file.close(); }
    } catch (e) {
        if ((e as NodeJS.ErrnoException)?.code === 'ENOENT') return undefined;
        throw new Error('无法读取本机专用的 Apple 弹窗证据，未操作设备');
    }
}
