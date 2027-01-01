import sharp from 'sharp';
import { X_DEFAULT_BUNDLE_ID } from '../contracts.js';
import { sleep } from './actions.js';
import { isLikeName, likeInverses, moreActions, rowActions, type IphClient, type IphElement as Node, type IphReply } from './iph-client.js';
import { denseAttachment, originalCaptionVisible, profileCaptionVisible, translatedCaptionVisible, visibleShowMore } from './iph-vision.js';
import { sameHandle, type XResult } from '../pages/types.js';
import { cardWindow, controlSelector, inCard, mergedRowIssue, resolveCaption, type CardSurface } from './iph-card.js';
import { blockingNotice, byId, composerIsOpen, containsControl, currentPage, favoriteState, homeFromTree, isLocked, isVideoPlayer, menuInput, one, overlapsRow, promotedPostDismiss, sameFrame, statusRows, unknownOverlay, visible, viewport, visibleStatusElements, type Surface } from './iph-snapshot.js';

export type Phone = Pick<IphClient, 'read' | 'tap' | 'custom' | 'likeRow' | 'scroll' | 'escape' | 'type' | 'screenshot'> & {
    moreRow?: IphClient['moreRow'];
    dragList?: IphClient['dragList'];
    dragProfilePosts?: IphClient['dragProfilePosts'];
    pasteMedia?: IphClient['pasteMedia'];
};
export interface View extends CardSurface { image: Buffer }
type MenuCheck = (menu: Surface) => boolean | { selector: string } | undefined;
export type ReviewedQuoteDraft = { editorSha256: string; expiresAt: number };
export interface Options {
    signal: AbortSignal;
    expectedHandle: string;
    appVersion: string;
    beforeSubmit?: (readback: string) => Promise<void>;
    /** Opaque worker-local identity, never reconstructed from a command or report. */
    detailVisit?: object;
    /** Only a candidate for reservation. Login proof lives separately in a worker WeakMap. */
    actorVisit?: { commentId?: string };
    reviewedQuoteDraft?: ReviewedQuoteDraft;
    /** Host-calibrated system deferral only; the interrupted operation verifies the restored X context. */
    deferAppleNotice?: ((session: PageSession, first: IphReply) => Promise<void>) & { verifiedX?: () => Promise<void> };
    /** Diagnostic only. A candidate ID is not a confirmed publication. */
    recordCandidate?: (id: string) => Promise<void>;
}
export function ensure(ok: unknown, reason: string): asserts ok {
    if (!ok) throw new Error(reason);
}
export function check(result: XResult) { if (!result.ok) throw new Error(result.reason); }
export const sent = (r: IphReply) => r.ok === true && r.outcome === 'done' && r.sent === true;
export const errorText = (e: unknown) => e instanceof Error ? e.message : String(e);

/** An explicit local diagnostic can recover the ticket without logging it in the task report. */
export class PendingAxReadError extends Error {
    readonly #requestId: string;
    constructor(message: string, requestId: string) {
        super(message);
        this.#requestId = requestId;
    }
    get requestId() { return this.#requestId; }
}
const axTicket = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
export { sameFrame };

export function selectorFor(v: View, e?: Node): string {
    const selector = controlSelector(v, e);
    ensure(selector, '控件不可用、不唯一或被遮挡');
    return selector;
}

/** One command owns a single foreground process. No input recovery on an uncertain send. */
export class PageSession {
    private pid?: number;
    submitted = false;
    actorVerifiedAt?: number;
    submitTime?: number;
    now() { return Date.now(); }
    readonly trace: string[] = [];
    readonly diagnostics: {
        stage: 'validate' | 'read' | 'input' | 'readback' | 'intent' | 'recovery' | 'done';
        input: 'none' | 'not_sent' | 'sent' | 'unknown'; sentCount: number; recovered: boolean;
        recoveryInput?: 'sent' | 'not_sent' | 'unknown';
        page?: string; landing?: string;
    } = { stage: 'validate', input: 'none', sentCount: 0, recovered: false };
    private recovering = false;
    private async trackedInput(action: () => Promise<IphReply>) {
        const d = this.diagnostics;
        if (this.recovering) {
            d.recoveryInput = 'unknown';
            const reply = await action();
            if (sent(reply)) d.recoveryInput = 'sent';
            else if (reply.outcome === 'not_sent' && reply.sent !== true) d.recoveryInput = 'not_sent';
            return reply;
        }
        d.stage = 'input';
        d.input = 'unknown';
        delete d.landing;
        const reply = await action();
        if (sent(reply)) {
            d.input = 'sent';
            d.sentCount++;
            d.stage = 'readback';
        } else if (reply.outcome === 'not_sent' && reply.sent !== true) d.input = 'not_sent';
        return reply;
    }
    constructor(readonly phone: Phone, readonly options: Options, private readonly current = false,
        private readonly resumableAction = false) {}
    /** Never available to a standalone diagnostic, or outside the interrupted read. */
    get resumingAppleRead() { return this.resumableAction && this.recovering; }
    get recoveryAllowsContinuation() {
        return !this.diagnostics.recovered || this.resumableAction && this.diagnostics.recoveryInput === 'sent';
    }
    async wait(ms: number) {
        await sleep(ms, this.options.signal);
        this.options.signal.throwIfAborted();
    }
    private deferredAppleNotice = false;
    private blocked(reason: string): never {
        this.diagnostics.page ??= 'blocked';
        if (this.diagnostics.sentCount) this.diagnostics.landing = 'blocked';
        throw new Error(reason);
    }
    private async readReply(inspect: boolean) {
        this.options.signal.throwIfAborted();
        const reply = await this.phone.read(inspect);
        if (reply.locked || isLocked(reply.elements)) this.blocked('屏幕锁着');
        const pending = reply.pending ? `（${reply.pending.state}，${reply.pending.ms} ms）` : '';
        const detail = !this.current && reply.errorCode && reply.errorMessage ? `：${reply.errorMessage}` : '';
        const failure = `读屏失败：${reply.errorCode || reply.outcome}${detail}${pending}`;
        if (reply.ok && reply.outcome === 'pending' && !reply.errorCode && reply.requestId && axTicket.test(reply.requestId)) {
            throw new PendingAxReadError(failure, reply.requestId);
        }
        ensure(reply.ok && reply.outcome === 'done', failure);
        return reply;
    }
    async view(mode: 'normal' | 'inspect' | 'drawer' | 'compose' | 'opened' | 'menu' | 'own-post' | 'home-scroll' = 'normal', checkMenu?: MenuCheck): Promise<View> {
        const diag = this.diagnostics;
        diag.stage = diag.sentCount ? 'readback' : 'read';
        delete diag.landing;
        const raw = mode === 'inspect' || mode === 'drawer';
        const canResume = !this.inputUncertain && (this.resumableAction
            ? ['normal', 'opened', 'home-scroll', 'compose', 'drawer'].includes(mode)
            : !this.options.beforeSubmit && !this.submitted && ['normal', 'opened', 'home-scroll'].includes(mode));
        let reply = await this.readReply(raw);
        const interrupted = reply.apps?.[0]?.bundle_id === 'com.apple.springboard';
        if (interrupted) {
            diag.stage = 'recovery';
            const auth = reply.elements.some(e => /^(Apple\s*(账户|帐户|账号)验证|Apple (ID|Account) Verification)$/i.test(e.label));
            const defer = this.options.deferAppleNotice;
            if (!auth || !defer || !canResume) {
                this.blocked(auth ? '系统 Apple 账户验证挡住了 X，未操作弹窗' : '当前是系统界面，未操作');
            }
            ensure(!this.deferredAppleNotice, '本轮已延后一次 Apple 验证，不再操作弹窗');
            this.deferredAppleNotice = true;
            this.recovering = true;
            try { await defer(this, reply); } finally { this.recovering = false; }
            this.trace.push('system:apple-notice:deferred');
            // Resume the interrupted read, not the gesture or the route. Return
            // to the original caller so it can check its own navigation anchors.
            ensure(diag.recoveryInput === 'sent', '没有确认延后操作，不继续');
            reply = await this.readReply(raw);
            if (reply.apps?.[0]?.bundle_id === 'com.apple.springboard') {
                this.blocked('已按一次「以后」，系统界面仍在前台，没有可靠地回到 X，不重试');
            }
            ensure(reply.apps?.length === 1 && reply.apps[0]?.bundle_id === X_DEFAULT_BUNDLE_ID && !reply.warning && !reply.errorCode,
                '已按一次「以后」，但没有可靠地回到 X，不重试');
        }
        const app = reply.apps?.[0], screen = reply.screen;
        ensure(app?.bundle_id === X_DEFAULT_BUNDLE_ID && Number.isSafeInteger(app.pid) && app.pid > 0 && screen
            && screen.width > 0 && screen.height > 0 && reply.pass === 'full', '前台不是 X 或读屏不完整');
        this.pid ??= app.pid;
        ensure(this.pid === app.pid, 'X 进程已更换');
        ensure(!reply.elements.some(e => visible(e) && e.pid !== this.pid
            && (mode === 'menu' || !['key', 'keyboard'].includes(e.role))), '发现外部遮挡');
        const nodes = reply.elements.filter(e => e.pid === this.pid && visible(e));
        const notice = blockingNotice(nodes);
        if (notice && !(mode === 'own-post' && promotedPostDismiss(nodes))) this.blocked(`有一层挡住了页面：${notice}`);
        ensure(nodes.length > 1, '页面为空或正在加载');
        if (this.current) {
            ensure(reply.apps?.length === 1 && !reply.warning && !reply.errorCode, '读屏有警告或前台应用不唯一');
        }
        if (mode !== 'inspect' && mode !== 'compose') ensure(!composerIsOpen(nodes), '已有草稿或编辑器，未操作');
        if (mode === 'normal' || mode === 'menu') ensure(!isVideoPlayer(nodes) && !byId(nodes, 'CloseButton'), '媒体页或未知浮层');
        if (mode === 'menu') {
            ensure(!nodes.some(menuInput), '菜单中存在输入焦点或键盘');
            ensure(!nodes.some(unknownOverlay), '媒体页或未知浮层');
            ensure(checkMenu?.({ nodes, screen }), '菜单不符合预期结构');
        }
        const image = await this.phone.screenshot();
        const im = sharp(image);
        const meta = await im.metadata();
        ensure(Math.abs(meta.width / screen.width - meta.height / screen.height) < .03, '截图与屏幕尺寸不一致');
        // Preserve the entire frame: a centre crop would mix adjacent cards.
        const raster = await im.resize(256, 768, { fit: 'inside' }).removeAlpha().greyscale().raw()
            .toBuffer({ resolveWithObject: true });
        let min = 255, max = 0;
        for (const value of raster.data) {
            min = Math.min(min, value);
            max = Math.max(max, value);
        }
        ensure(max - min > 12, '黑屏或空屏，不能信任旧树');
        const visualMedia = new Set<string>();
        for (const row of visibleStatusElements(nodes)) {
            const { visible } = cardWindow({ nodes, screen }, row.frame);
            if (denseAttachment(raster, screen, visible)) visualMedia.add(row.identifier);
        }
        this.options.signal.throwIfAborted();
        if (this.current) {
            const page = currentPage(nodes);
            diag.page ??= page.page;
            if (diag.sentCount) diag.landing = page.page;
            else diag.stage = 'validate';
            if (page.page === 'blocked') throw new Error(page.reason);
            if (mode === 'drawer') ensure(page.page === 'drawer', '未进入唯一的账号侧栏，未补点');
            else if (mode !== 'inspect') {
                ensure(page.page !== 'menu' && page.page !== 'drawer', '菜单或侧栏遮挡，未操作底页');
                if (page.page === 'unknown' && !(mode === 'home-scroll' && homeFromTree(nodes, true).forYou)) throw new Error(page.reason);
            }
        }
        const verifiedX = this.options.deferAppleNotice?.verifiedX;
        if (canResume && (verifiedX || interrupted)) {
            const page = currentPage(nodes).page;
            const restored = ['home', 'profile', 'post', 'player'].includes(page)
                || mode === 'compose' && page === 'composer' || mode === 'drawer' && page === 'drawer';
            if (interrupted && this.resumableAction) ensure(restored, '延后验证后无法确认 X 页面，未重试');
            if (restored && reply.apps?.length === 1 && !reply.warning && !reply.errorCode) await verifiedX?.();
        }
        if (interrupted) diag.recovered = true;
        return { nodes, screen, image, visualMedia };
    }
    private uncertainInput = false;
    get inputUncertain() { return this.uncertainInput; }

    async gesture(action: () => Promise<IphReply>, input?: 'media-paste') {
        ensure(!this.uncertainInput, '附件粘贴结果不明，未重试');
        this.options.signal.throwIfAborted();
        const r = await this.trackedInput(action);
        if (!sent(r)) {
            const notSent = r.outcome === 'not_sent' && r.sent !== true;
            // Paste can mutate the draft before the publication gate. Keep that
            // uncertainty even when no publication was submitted.
            if (input === 'media-paste' && (r.outcome === 'unknown' || r.sent === true)) {
                this.uncertainInput = true;
            }
            const failure = notSent ? '手势未发送' : '手势未确认';
            throw new Error(`${failure}：${r.errorCode || r.outcome}，没有重试`);
        }
        await this.wait(850);
    }
    async tap(selector: string, mode: Parameters<PageSession['view']>[0] = 'normal', checkMenu?: MenuCheck) {
        ensure(mode !== 'menu' || typeof checkMenu === 'function', '缺少菜单结构校验');
        await this.gesture(() => this.phone.tap(selector));
        return this.view(mode, checkMenu);
    }
    originalVisible(v: View, element: Node, text: string) {
        const author = statusRows(v.nodes).find(row => row.element === element)?.post.author;
        return originalCaptionVisible(v, cardWindow(v, element.frame).visible, text, author);
    }
    hasVisibleShowMore(v: View, element: Node) {
        return visibleShowMore(v, cardWindow(v, element.frame).visible);
    }
    private dismissedPromotion = false;
    async readOwnPost(first: View) {
        const button = promotedPostDismiss(first.nodes);
        if (!button) return first;
        ensure(!this.dismissedPromotion, '推广提示再次出现，已停止');
        const fresh = await this.view('own-post');
        const next = promotedPostDismiss(fresh.nodes);
        ensure(next && next.pid === button.pid && sameFrame(next, button) && selectorFor(fresh, next) === 'label=关闭',
            '推广提示已变化，未关闭');
        this.dismissedPromotion = true;
        this.trace.push('post:dismiss-promotion');
        return this.tap('label=关闭');
    }
    translatedVisible(v: View, element: Node, author: string, handle: string) {
        return translatedCaptionVisible(v, cardWindow(v, element.frame).visible, author, handle);
    }
    async openCaption(before: View, fresh: View, id: string, ownPost = false, translationHandle?: string, profileHandle?: string) {
        const previous = uniqueRow(before, id);
        const old = resolveCaption(before, previous, !!translationHandle);
        ensure(old.selector, old.layout.unavailable ?? '没有正文入口');
        const row = stableRow(before, fresh, id);
        const next = resolveCaption(fresh, row, !!translationHandle);
        ensure(next.selector, next.layout.unavailable ?? '没有正文入口');
        ensure(old.selector === next.selector && old.layout.kind === next.layout.kind, '卡片布局或入口已变化');
        const original = !old.layout.translated && !next.layout.translated && await this.originalVisible(fresh, row.element, row.post.text);
        const profileOriginal = !original && profileHandle && !old.layout.translated && !next.layout.translated
            && next.layout.kind === 'text' && next.layout.entry === 'row'
            && await profileCaptionVisible(fresh, cardWindow(fresh, row.element.frame).visible,
                row.post.author, profileHandle, row.post.text);
        if (!original && !profileOriginal) {
            ensure(translationHandle && next.layout.kind === 'text' && !next.layout.clippedBottom
                && [previous.post, row.post].every(post => !post.handle || sameHandle(post.handle, translationHandle))
                && await this.translatedVisible(fresh, row.element, row.post.author, translationHandle),
            '无法在截图确认原文或同一作者的译文，未进入详情');
        }
        if (ownPost) return this.readOwnPost(await this.tap(next.selector, 'own-post'));
        return this.tap(next.selector, 'opened');
    }
    async openRowAction(before: View, fresh: View, id: string, kind: keyof typeof rowActions) {
        const old = uniqueRow(before, id).element;
        const { element } = stableRow(before, fresh, id);
        const name = rowAction(old, kind);
        ensure(name && name === rowAction(element, kind), '自定义动作已变化或不存在');
        const pid = element.pid;
        ensure(pid && pid === old.pid && (this.pid === undefined || pid === this.pid), '目标进程已更换');
        checkMergedRow(fresh, element);
        await this.gesture(() => this.phone.custom(id, pid, name));
        this.trace.push(`ax:${kind}:${id}`);
        return this.view(kind === 'reply' ? 'compose' : 'normal');
    }
    async scroll(direction: 'down' | 'up', v: View) {
        const anchor = scrollAnchor(v);
        ensure(anchor, '没有可用于原生翻页的唯一控件');
        await this.gesture(() => this.phone.scroll(direction, `id=${anchor.identifier}`));
        return this.view(this.current && homeFromTree(v.nodes).forYou ? 'home-scroll' : 'normal');
    }
    async submitRowLike(before: View, fresh: View, id: string, observe: (view: View) => void) {
        const { element } = stableRow(before, fresh, id);
        const name = rowLikeAction(fresh, id);
        const pid = element.pid;
        ensure((name === '喜欢' || name === 'Like') && rowLikeAction(before, id) === name, '卡片点赞动作不明确');
        ensure(pid && pid === uniqueRow(before, id).element.pid && (this.pid === undefined || pid === this.pid), '目标进程已更换');
        await this.submitOnce('', async () => {
            const current = await this.view();
            observe(current);
            ensure(stableRow(fresh, current, id).element.pid === pid && rowLikeAction(current, id) === name, '卡片点赞动作或进程已变化');
        }, () => this.phone.likeRow(id, pid, name));
        this.trace.push(`ax:like:${id}`);
    }
    async submit(selector: string, readback: string, recheck: () => Promise<void>, withMedia = false) {
        // A status ID selects the entire cell, never a submit control. Reject
        // unsupported targets before recording intent, not after it.
        const allowed = withMedia ? /^id=ComposeSendTweetButton$/ : readback ? /^id=(?:PersistentReplySubmitButton|ComposeSendTweetButton)$/
            : /^(?:id=(?:StatusFavoriteButton|FollowButton|StatusBookmarkButton|StatusRetweetButton)|label=(?:喜欢|赞|Like|Favorite|Favourite|撤销喜欢|取消喜欢|Unlike|书签|Bookmark|Save|移除书签|删除书签|取消书签|取消关注|Unfollow|"Remove bookmark"|"Unfollow"|转帖|Retweet|Repost|撤销转帖|取消转帖|"Undo repost"|"Undo retweet"|Unrepost|删除帖子|删除|"Delete post"|Delete))$/i;
        ensure(allowed.test(selector) && !/[\r\n]/.test(selector), '只能通过已核实的独立控件提交');
        return this.submitOnce(readback, recheck, () => this.phone.tap(selector));
    }
    /** The first menu Press may write if X misroutes it; arm intent before either Press. */
    async submitThreadDeletion(readback: string, recheckFirst: () => Promise<string>, recheckFinal: () => Promise<string>) {
        ensure(this.options.appVersion === '12.46' && readback.trim(), '删除线程的版本或正文未验证');
        let first: string;
        await this.submitOnce(readback, async () => {
            first = await recheckFirst();
            ensure(/^label=删除帖子 id=[a-f0-9]{8} role=button$/.test(first), '第一层删除控件不明确');
        }, async () => {
            this.trace.push('delete:thread:menu-item-attempt');
            const opened = await this.phone.tap(first);
            if (!sent(opened)) return opened;
            ensure(opened.inputMethod === 'ax' && opened.axAccepted, '未确认删除菜单的原生输入');
            await this.wait(850);
            const confirm = await recheckFinal();
            ensure(/^label=删除 id=[a-f0-9]{8} role=button$/.test(confirm), '最终删除控件不明确');
            this.options.signal.throwIfAborted();
            this.submitTime = this.now();
            this.trace.push('delete:thread:confirm-attempt');
            const result = await this.phone.tap(confirm);
            // An explicit refusal of the final Press cannot account for the
            // earlier potentially writing input. Keep the reservation.
            ensure(sent(result) && result.inputMethod === 'ax' && result.axAccepted, '最终删除未确认，未重发');
            return result;
        });
    }
    async openNamed(kind: 'more', id: string, pid: number, action: typeof moreActions[number], checkMenu: MenuCheck) {
        ensure(kind === 'more' && moreActions.includes(action), '只能打开已核实的更多菜单');
        ensure(typeof checkMenu === 'function', '缺少菜单结构校验');
        const moreRow = this.phone.moreRow?.bind(this.phone);
        ensure(moreRow, '当前 iph 未提供更多菜单执行能力');
        await this.gesture(() => moreRow(id, pid, action));
        this.trace.push(`ax:more:${id}`);
        return this.view('menu', checkMenu);
    }
    private intentUsed = false;
    requireSubmit(reason = '未获得一次性任务授权') {
        ensure(!this.uncertainInput, '附件粘贴结果不明，未重试');
        const { beforeSubmit, signal } = this.options;
        ensure(beforeSubmit && !this.intentUsed && !this.submitted, reason);
        signal.throwIfAborted();
        return beforeSubmit;
    }
    private async submitOnce(readback: string, recheck: () => Promise<void>, send: () => Promise<IphReply>) {
        const { signal } = this.options;
        const beforeSubmit = this.requireSubmit();
        this.intentUsed = true;
        this.diagnostics.stage = 'intent';
        await beforeSubmit(readback);
        // The database/version check may take seconds. Recheck the actual
        // control, its owner and the toggle state or draft before pressing.
        signal.throwIfAborted();
        await recheck();
        signal.throwIfAborted();
        if (this.actorVerifiedAt !== undefined) {
            const age = this.now() - this.actorVerifiedAt;
            ensure(age >= 0 && age <= 60000, '登录账号证明已过期，未提交');
        }
        this.submitTime = this.now();
        this.submitted = true;
        const result = await this.trackedInput(send);
        if (result.outcome === 'not_sent' && result.sent !== true) this.submitted = false;
        ensure(sent(result), `提交未确认：${result.errorCode || result.outcome}，未重发`);
        await this.wait(950);
    }
}

// A clipped row can still own the scroll. Never scroll on an action button,
// the tab bar or an arbitrary screen point.
export function scrollAnchor(v: View) {
    const { top, bottom } = viewport(v.nodes);
    const rows = statusRows(v.nodes);
    const candidates = [byId(v.nodes, 'TweetDetailsFooter'), byId(v.nodes, 'AttachmentContainerView'),
        ...rows.filter(r => !r.post.promoted).map(r => r.element), ...visibleStatusElements(v.nodes).filter(e => e.role === 'text')];
    return candidates.find(e => e?.enabled && e.frame.y < bottom && e.frame.y + e.frame.h > top
        && byId(v.nodes, e.identifier) === e);
}

export function uniqueRow(v: View, id: string) {
    const r = one(statusRows(v.nodes).filter(row => row.post.id === id));
    ensure(r && byId(v.nodes, id) === r.element && r.element.enabled && !r.post.promoted, '指定帖子不可见、不唯一或是广告');
    return r;
}
export function cardControl(v: View, id: string, kind: 'caption' | 'avatar' | 'like' | 'comment') {
    const row = uniqueRow(v, id);
    if (kind === 'caption') {
        const { selector, layout } = resolveCaption(v, row);
        ensure(selector, layout.unavailable ?? '没有正文入口');
        return { selector, like: undefined };
    }
    const identifier = { like: 'StatusFavoriteButton', comment: 'StatusReplyButton', avatar: 'StatusAvatarButton' }[kind];
    const controls = v.nodes.filter(n => n.identifier === identifier && containsControl(row.element, n));
    ensure(controls.length, `卡片未提供 ${identifier} 独立控件，未用坐标替代`);
    const e = one(controls);
    ensure(e && e.role === 'button' && inCard(v, row.element, e), '卡片控件不唯一或被遮挡');
    const state = kind === 'like' ? favoriteState(e) : undefined;
    ensure(state !== 'unknown', '点赞状态未知');
    return { selector: selectorFor(v, e), like: state, control: e };
}
function checkMergedRow(v: View, element: Node) {
    const issue = mergedRowIssue(v, element);
    if (issue) throw new Error(issue);
}
function uniqueLikeName(view: View, element: Node) {
    const names = (element.customActions ?? []).filter(isLikeName);
    if (!names.length) return undefined;
    ensure(names.length === 1, '卡片点赞动作不唯一');
    const name = names[0];
    const forward = name === '喜欢' || name === 'Like';
    ensure(forward || likeInverses.喜欢.includes(name) || likeInverses.Like.includes(name), '卡片点赞动作不明确');
    if (view.nodes.some(e => e.identifier === 'StatusFavoriteButton' && overlapsRow(element, e))) {
        const state = cardControl(view, element.identifier, 'like').like;
        ensure(state === (forward ? 'unliked' : 'liked'), '卡片点赞状态冲突');
    }
    return name;
}
export function rowLikeAction(view: View, id: string): string | undefined {
    const { element } = uniqueRow(view, id);
    const name = uniqueLikeName(view, element);
    if (name) checkMergedRow(view, element);
    return name;
}

// The title can scroll under the tab bar after Like. Read the inverse on
// the unique numeric AX object, never return a selector from this path.
export function rowLikeReadback(view: View, id: string, pid: number, forward: '喜欢' | 'Like') {
    const { element, post } = uniqueRow(view, id);
    ensure(homeFromTree(view.nodes).forYou && !post.truncated && element.role === 'text' && pid > 0 && element.pid === pid
        && !visibleStatusElements(view.nodes).some(e => e !== element && overlapsRow(element, e)), '无法核对同一卡片的点赞状态');
    const name = uniqueLikeName(view, element);
    return name && likeInverses[forward].includes(name) ? 'liked' : 'unknown';
}
function rowAction(element: Node, kind: keyof typeof rowActions) {
    const names = (element.customActions ?? []).filter(name => rowActions[kind].includes(name));
    ensure(names.length <= 1, '自定义动作不唯一');
    return names[0];
}
export function hasRowAction(v: View, id: string, kind: keyof typeof rowActions) {
    return !!rowAction(uniqueRow(v, id).element, kind);
}
export function stableRow(before: View, after: View, id: string) {
    const a = uniqueRow(before, id), b = uniqueRow(after, id);
    ensure(sameFrame(a.element, b.element) && a.post.author === b.post.author && a.post.text === b.post.text
        && a.element.pid === b.element.pid && a.post.handle === b.post.handle, '目标已移动或正文变化');
    return b;
}
