import { allowsAppleDeferral, isPageWrite, parsePageCommand, stayedOnCard, type PageCommand } from '../page-command.js';
import { selectCard } from '../pages/home-card.js';
import { backOnHome, samePostBody } from '../pages/post.js';
import { sameHandle } from '../pages/types.js';
import { observePage } from './iph-observe.js';
import { currentAction } from './iph-current.js';
import { deleteOwn } from './iph-delete.js';
import { submitReviewedQuote } from './iph-publish.js';
import { MissingCardFollow, cardAction, comment, commentLike, follow, like, previewPost, profileComment, profileFollow, publish, quote, reply, repost, bookmark, unfollow, unlike, unrepost, unbookmark, type ActionResult } from './iph-interactions.js';
import { assertOther, atComment, back, browse, comments, continued, dwellOnCard, matchesSourceCard, openComment, openDetail, openOwnDetail, profile, profileJourney, returnFromProfile, returnStack, revealHomeCard, selfProfile, verifiedHome, type Visit } from './iph-navigation.js';
import { check, ensure, errorText, PageSession, type Options, type Phone } from './iph-screen.js';
import { homeFromTree, otherPostFromTree, statusRows } from './iph-snapshot.js';

export { comment, commentLike, follow, like, publish, quote, reply, repost, bookmark, unfollow, unlike, unrepost, unbookmark } from './iph-interactions.js';
export { backHome, browse, comments, openDetail, profile } from './iph-navigation.js';
export { sent } from './iph-screen.js';
export interface StepReport {
    step: string; ok: boolean; reason: string;
    outcome: 'verified' | 'noop' | 'not_sent' | 'failed' | 'ambiguous';
    /** Current-page composition only. A skip never establishes a landing or a write. */
    continuation?: 'continue' | 'skip' | 'stop';
    data?: unknown;
}

function completedContinuation(s: PageSession, c: PageCommand, result: ActionResult): StepReport['continuation'] {
    const { input, sentCount, page, landing } = s.diagnostics;
    const at = landing ?? page;
    if (s.options.signal.aborted || !s.recoveryAllowsContinuation || s.inputUncertain || !at
        || ['blocked', 'unknown', 'menu', 'composer'].includes(at) || input === 'unknown' || input === 'not_sent') return 'stop';
    if (!result.noop) return 'continue';
    if (s.submitted) return 'stop';
    if (stayedOnCard(c, s.diagnostics, result.evidence)) return 'skip';
    if (input !== 'none' || sentCount !== 0) return 'stop';
    const evidence = result.evidence as { skipped?: string; postId?: string } | undefined;
    if (evidence?.skipped === 'noVisibleComments' && c.action === 'comments' && c.source === 'detail' && at === 'post') return 'skip';
    if (evidence?.skipped === 'folded') return evidence.postId && evidence.postId === (c.commentId ?? c.postId) ? 'skip' : 'stop';
    return ['like', 'follow', 'commentLike', 'expand'].includes(c.action) ? 'skip' : 'stop';
}

async function perform(s: PageSession, c: PageCommand): Promise<ActionResult> {
    const { action, source, commentId, handle, commentHandle } = c;
    const viaMenu = c.via === 'menu' ? c.via : undefined;
    if (action === 'dump') return { evidence: observePage(await s.view('inspect')) };
    if (isPageWrite(c)) ensure(s.options.beforeSubmit && s.options.expectedHandle, '写操作必须由手动设备任务执行');
    ensure(s.options.appVersion === '12.46', '未校准的 X 版本');
    if (c.start === 'current') return currentAction(s, c);
    if (action === 'quote' && c.via === 'reviewedDraft') return submitReviewedQuote(s, c.text!);
    let v = await s.view();
    if (action === 'comment' && source === 'profile' && c.via === 'card') {
        return profileComment(s, v, c.postId!, handle!, c.text!, c.author, c.body);
    }
    if (action === 'publish' || action === 'previewPost') {
        ensure(source === 'home' && s.options.expectedHandle, '发帖需要指定本机绑定账号');
        await verifiedHome(s, v);
        if (action === 'previewPost') return previewPost(s);
        return publish(s, c.text ?? '', c.mediaPath, c.mediaType, c.mediaSha256);
    }
    const id = c.postId!;
    if (action === 'back') {
        const root = otherPostFromTree(v.nodes).post;
        ensure(root && matchesSourceCard({ author: c.author!, text: c.body!, handle }, root), '当前详情与指定来源不符');
        const home = homeFromTree((await back(s, v)).nodes);
        check(backOnHome(home));
        const card = selectCard(home, id);
        ensure(card && matchesSourceCard(card, root), '后退没有回到指定原帖');
        return { evidence: card };
    }
    v = await verifiedHome(s, v, action === 'browse');
    if (action === 'browse') return { evidence: await browse(s, v, c.limit, c.dwellMs) };
    if (source === 'self') {
        ensure(action === 'delete' && !commentId && sameHandle(handle, s.options.expectedHandle), '本人帖子页删除目标与绑定账号不符');
        const self = await selfProfile(s, v);
        const post = await openOwnDetail(s, self, id);
        ensure((!c.author || post.target.author === c.author) && (!c.body || post.target.text === c.body), '本人的指定帖子已变化');
        return deleteOwn(s, post, undefined, undefined, self);
    }
    const initial = selectCard(homeFromTree(v.nodes), c.originId ?? id);
    ensure(initial, '首页没有唯一的指定卡片');
    if (source !== 'profile') ensure((!c.author || c.author === initial.author) && (!c.body || samePostBody(initial, { text: c.body }))
        && (!handle || !initial.handle || sameHandle(initial.handle, handle)), '指定卡片的作者或正文已变化');
    if (source === 'home' && (action === 'open' || action === 'journey') && c.author && c.body) {
        v = await revealHomeCard(s, v, id);
    }
    if (source === 'home' && action === 'dwell') {
        return { evidence: await dwellOnCard(s, v, initial, c.dwellMs!) };
    }
    if (source === 'home' && (action === 'like' || action === 'follow' || action === 'comment' || action === 'preview')) {
        return cardAction(s, v, id, handle!, action, c.text);
    }
    let visit: Visit | undefined;
    if (source === 'profile') {
        const origin = await openDetail(s, v, c.originId!, c.originHandle ?? handle);
        visit = await profile(s, origin, handle!, c.originCommentId);
        if (action === 'journey' && c.originCommentId) return { evidence: await profileJourney(s, visit, id, c) };
        v = visit.view;
    }
    const d = await openDetail(s, v, id, handle, visit?.snapshot, {
        allowTranslatedText: action === 'open' || action === 'quote',
        expandHomeText: source === 'home' && (action === 'open' || action === 'journey'),
    });
    ensure((!c.author || d.target.author === c.author) && (!c.body || matchesSourceCard({ author: d.target.author, text: c.body, handle }, d.target)), '详情作者或正文已变化');
    if (action === 'open') return { evidence: d.target };
    if (action === 'journey') {
        await returnStack(s, d, visit);
        return { evidence: d.target };
    }
    if (action === 'dwell') {
        ensure(!d.target.truncated, '未能读取完整正文');
        await s.wait(c.dwellMs!);
        const end = continued(d, await s.view());
        await returnStack(s, end, visit);
        return { evidence: { post: end.target, dwellMs: c.dwellMs } };
    }
    if (action === 'delete') return deleteOwn(s, d, commentId, commentHandle, undefined,
        c.via === 'thread' ? { commentBody: c.commentBody! } : undefined);
    assertOther(s, d);
    if (action === 'like') return like(s, d);
    if (action === 'unlike') return unlike(s, d);
    if (action === 'profileFollow' || action === 'profileUnfollow') {
        const target = await profile(s, d, commentHandle ?? handle!, commentId);
        return profileFollow(s, target, action === 'profileUnfollow', viaMenu);
    }
    if (action === 'follow') return follow(s, d);
    if (action === 'unfollow') return unfollow(s, d, viaMenu);
    if (action === 'repost') return repost(s, d, viaMenu);
    if (action === 'unrepost') return unrepost(s, d, viaMenu);
    if (action === 'bookmark') return bookmark(s, d);
    if (action === 'unbookmark') return unbookmark(s, d);
    if (action === 'quote') return quote(s, d, c.text!, visit, viaMenu);
    if (action === 'commentLike') return commentLike(s, d, commentId!, commentHandle!);
    if (action === 'comment' || action === 'preview' && !commentId) return comment(s, d, c.text);
    if (action === 'comments') {
        const { current, records, state } = await comments(s, d, c.limit);
        await returnStack(s, current, visit);
        return { evidence: { postId: id, comments: records, state } };
    }
    if (commentId) ensure(commentHandle, '指定评论需提供 commentHandle');
    if (action === 'reply' || action === 'preview') return reply(s, d, commentId!, commentHandle!, c.text);
    if (action === 'thread') {
        const source = await atComment(s, d, commentId!);
        const thread = await openComment(s, source, commentId!, commentHandle!);
        const returned = continued(source, await back(s, thread.view));
        ensure(statusRows(returned.view.nodes).some(r => r.post.id === commentId), '未返回指定评论');
        await returnStack(s, returned, visit);
        return { evidence: thread.target };
    }
    ensure(action === 'profile', '未知操作');
    const author = await profile(s, d, commentHandle ?? handle!, commentId);
    const returned = await returnFromProfile(s, author);
    await returnStack(s, returned);
    return { evidence: author.snapshot };
}

export async function runFlow(phone: Phone, command: PageCommand, options: Options): Promise<StepReport> {
    const current = command.start === 'current';
    const resumable = allowsAppleDeferral(command);
    const s = new PageSession(phone, resumable ? options : { ...options, deferAppleNotice: undefined }, current, resumable);
    const context = current ? { start: 'current', diagnostics: s.diagnostics } : {};
    const step = command.action;
    try {
        const c = parsePageCommand(command);
        const result = await perform(s, c);
        s.diagnostics.stage = 'done';
        return { step, ok: true, reason: result.noop ?? '', outcome: result.noop ? 'noop' : 'verified',
            ...(current ? { continuation: completedContinuation(s, c, result) } : {}),
            data: { source: c.source, ...context, trace: s.trace, evidence: result.evidence } };
    } catch (error) {
        const outcome = !isPageWrite(command) ? 'failed' : s.submitted || s.inputUncertain ? 'ambiguous' : 'not_sent';
        const skip = error instanceof MissingCardFollow && outcome === 'not_sent' && step === 'follow' && command.source === 'home'
            && s.diagnostics.input === 'none' && s.diagnostics.sentCount === 0 && s.recoveryAllowsContinuation && !options.signal.aborted;
        return { step, ok: false, reason: errorText(error), outcome,
            ...(current ? { continuation: skip ? 'skip' : 'stop' } : {}),
            data: { source: command.source, ...context, trace: s.trace, ...(skip ? { unavailable: 'directFollow' } : {}),
                ...(s.inputUncertain ? { mediaPasteUnconfirmed: true } : {}) } };
    }
}
