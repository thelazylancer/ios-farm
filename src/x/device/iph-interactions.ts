import * as cards from '../pages/home-card.js';
import { createdAfterSubmit } from '../pages/publication.js';
import { openedOtherProfile, profileFollowConfirmed, selectProfilePost } from '../pages/profile.js';
export { createdAfterSubmit } from '../pages/publication.js';
import { samePostBody } from '../pages/post.js';
import * as other from '../pages/other-post.js';
import { sameHandle, samePost, uniquePost, type XAuthorText, type XHomeSnapshot, type XResult } from '../pages/types.js';
import { readbackMismatchReason } from './actions.js';
import { anchor, assertDetailLandingStable, assertOther, assertProfileStack, atComment, authenticatedSource, back, backHome, continued, matchesSourceCard, openComment, openDetail, openPublishedComment, openPublishedProfileCard, profile, returnFromProfile, seek, skipFoldedCard, verifyFlattenedComment, type Detail, type Visit } from './iph-navigation.js';
import { cardControl, check, ensure, hasRowAction, PageSession, rowLikeAction, rowLikeReadback, scrollAnchor, selectorFor, stableRow, uniqueRow, type View } from './iph-screen.js';
import { attachmentNodes } from './iph-media.js';
import { cardWindow, describeCard, inCard } from './iph-card.js';
import { byId, bookmarkControl, composerEvidence, composerIsOpen, followControl, followState, fullNode, homeFromTree, likeControl, menuSourceClear, one, otherPostFromTree, overlapsRow, postAuthorControl, profileFromTree, repostControl, rootControl, sameAx, statusRows, viewport, visibleStatusElements } from './iph-snapshot.js';
import { threadIdentityVisible } from './iph-vision.js';
import { likeInverses } from './iph-client.js';
import { menuOnly, repostForward, submitToggle } from './iph-menu.js';

export interface ActionResult { noop?: string; evidence: unknown }

async function verifyChange(s: PageSession, confirm: (v: View) => Promise<XResult>) {
    let reason = '';
    for (let i = 0; i < 3; i++) {
        if (i) await s.wait(600);
        const result = await confirm(await s.view());
        if (result.ok) return;
        reason = result.reason;
    }
    throw new Error(reason);
}

// A Message button replacing Follow can occur on X 12.46. It is only a
// signal to read the relationship on the same author's profile, never proof.
function messageReplacedFollow(view: View, trigger: NonNullable<ReturnType<typeof followControl>>): boolean {
    if (followControl(view.nodes) || !menuSourceClear(view.nodes)) return false;
    const author = postAuthorControl(view.nodes);
    const message = one(view.nodes.filter(n => n.role === 'button' && n.enabled && !n.identifier
        && /^(?:私信|Message)$/i.test(n.label) && fullNode(view, n)));
    return !!author && !!message && message.parent === author.parent && message.pid === author.pid
        && message.frame.x >= author.frame.x + author.frame.w && overlapsRow(message, trigger)
        && !statusRows(view.nodes).some(r => overlapsRow(r.element, message));
}

export function currentDetailToggle(s: PageSession, d: Detail, action: 'like' | 'follow', readback?: 'profile') {
    authenticatedSource(s, d.view);
    return toggle(s, d, action, undefined, { readback });
}

async function toggle(s: PageSession, d: Detail, action: 'follow' | 'unfollow' | 'like' | 'unlike', via?: 'menu',
    direct?: { readback?: 'profile' }): Promise<ActionResult> {
    assertOther(s, d);
    const handle = d.target.handle;
    const menu = via && action === 'unfollow' && handle ? { action: 'unfollow' as const, handle } : undefined;
    ensure(!via || menu, '取消关注菜单需要明确的目标账号');
    const liking = action === 'like' || action === 'unlike';
    const reversing = action === 'unfollow' || action === 'unlike';
    if (liking && !direct) d = await seek(s, d, x => !!likeControl(x.view.nodes));
    const prior = continued(d, await s.view());
    const control = (v: View) => liking ? likeControl(v.nodes) : followControl(v.nodes);
    const trigger = control(prior.view);
    const checkCurrent = (v: View) => {
        if (!direct) return;
        assertDetailLandingStable(s, prior.view, v);
        const button = control(v);
        ensure(trigger?.id && button && sameAx(trigger, button), '目标控件不可用或已变化');
    };
    checkCurrent(d.view);
    if (via) ensure(menuSourceClear(prior.view.nodes) && postAuthorControl(prior.view.nodes), '取消关注菜单来源不明确');
    else ensure(!trigger || !menuOnly(trigger), '当前是菜单入口，不能当直接操作提交');
    const before = prior.snapshot;
    const current = liking ? before.like : before.follow;
    const expected = reversing ? (liking ? 'liked' : 'following') : (liking ? 'unliked' : 'follow');
    if (current === (reversing ? (liking ? 'unliked' : 'follow') : (liking ? 'liked' : 'following'))) {
        return { noop: reversing ? (liking ? '已经取消点赞' : '已经取消关注') : (liking ? '已经点过赞' : '已经关注'), evidence: { id: d.target.id, action } };
    }
    ensure(current === expected, reversing ? '反向操作前状态不明确' : '控件状态不明确');
    await submitToggle(s, prior.view, trigger, v => {
        const { snapshot } = continued(prior, v);
        checkCurrent(v);
        ensure((liking ? snapshot.like : snapshot.follow) === expected, '记录意图后控件或状态已变化');
        return control(v);
    }, menu);
    const confirm = reversing
        ? (liking ? other.unlikeConfirmed : other.unfollowConfirmed)
        : (liking ? other.likeConfirmed : other.followConfirmed);
    let profileReadback = false;
    await verifyChange(s, async v => {
        if (via) ensure(menuSourceClear(v.nodes), '取消关注菜单仍遮挡来源页');
        const after = continued(prior, v);
        if (direct) assertDetailLandingStable(s, prior.view, v);
        if (action === 'follow' && handle && trigger && after.snapshot.follow === 'absent'
            && (direct ? direct.readback === 'profile' && !followControl(v.nodes) && menuSourceClear(v.nodes)
                : messageReplacedFollow(v, trigger))) {
            const visit = await profile(s, after, handle, undefined, !!direct);
            const readback = await s.view();
            assertProfileStack(visit.view, readback);
            const observed = profileFromTree(readback.nodes);
            check(openedOtherProfile(observed, handle));
            const returned = await returnFromProfile(s, visit);
            ensure(visit.snapshot.follow === 'following' && observed.follow === 'following' && returned.snapshot.follow !== 'follow',
                '同一作者主页未独立确认已关注，或与详情状态冲突');
            check(confirm(before, { ...returned.snapshot, follow: 'following' }, s.options.expectedHandle));
            profileReadback = true;
            return { ok: true };
        }
        return confirm(before, after.snapshot, s.options.expectedHandle);
    });
    return { evidence: { id: d.target.id, ...(direct && !liking ? { handle } : {}), ...(profileReadback ? { readback: 'author-profile' } : {}), change: liking
        ? (reversing ? 'liked→unliked' : 'unliked→liked')
        : (reversing ? 'following→follow' : 'follow→following') } };
}
export const follow = (s: PageSession, d: Detail) => toggle(s, d, 'follow');
export const unfollow = (s: PageSession, d: Detail, via?: 'menu') => toggle(s, d, 'unfollow', via);
export const like = (s: PageSession, d: Detail) => toggle(s, d, 'like');
export const unlike = (s: PageSession, d: Detail) => toggle(s, d, 'unlike');

export async function currentProfileFollow(s: PageSession, v: View, handle: string) {
    const { view: prior } = authenticatedSource(s, v);
    assertProfileStack(prior, v);
    const snapshot = profileFromTree(v.nodes);
    check(openedOtherProfile(profileFromTree(prior.nodes), handle));
    check(openedOtherProfile(snapshot, handle));
    return toggleProfile(s, { view: v, snapshot }, false);
}

export async function profileFollow(s: PageSession, visit: Visit, reverse = false, via?: 'menu'): Promise<ActionResult> {
    return toggleProfile(s, visit, reverse, via, visit.comment?.id ?? visit.source.target.id);
}

async function toggleProfile(s: PageSession, visit: Pick<Visit, 'view' | 'snapshot'>, reverse: boolean, via?: 'menu', id?: string): Promise<ActionResult> {
    ensure(!via || reverse, '主页关注不支持菜单入口');
    const actor = s.options.expectedHandle;
    const handle = visit.snapshot.handle;
    ensure(handle && actor && !sameHandle(handle, actor), '不能对本人执行关注操作');
    check(openedOtherProfile(visit.snapshot, handle));
    const expected = reverse ? 'following' : 'follow';
    const done = reverse ? 'follow' : 'following';
    const before = await s.view();
    const prior = profileFromTree(before.nodes);
    check(openedOtherProfile(prior, handle));
    assertProfileStack(visit.view, before);
    ensure(prior.follow === visit.snapshot.follow, '主页关注状态已变化');
    const button = followControl(before.nodes);
    if (via) ensure(menuSourceClear(before.nodes), '主页关注菜单来源不明确');
    else ensure(!button || !menuOnly(button), '当前是菜单入口，不能当直接操作提交');
    if (prior.follow === done) return { noop: reverse ? '已取消关注' : '已经关注', evidence: { id } };
    ensure(prior.follow === expected && button?.id, '主页关注前状态不明');
    const first = followControl(visit.view.nodes);
    if (!id) ensure(first && sameAx(first, button), '主页关注按钮已变化');
    await submitToggle(s, before, button, v => {
        const now = profileFromTree(v.nodes);
        check(openedOtherProfile(now, handle));
        assertProfileStack(visit.view, v);
        ensure(now.follow === expected, '记录意图后主页关注控件或账号已变化');
        return followControl(v.nodes);
    }, via === 'menu' ? { action: 'unfollow', handle } : undefined);
    await verifyChange(s, async v => {
        if (via) ensure(menuSourceClear(v.nodes), '取消关注菜单仍遮挡个人页');
        const result = profileFollowConfirmed(prior, profileFromTree(v.nodes), actor, reverse);
        if (result.ok) assertProfileStack(visit.view, v);
        return result;
    });
    return { evidence: { id, ...(!id ? { handle } : {}), entry: 'profile', change: `${expected}→${done}` } };
}

function bookmarkState(view: View): 'saved' | 'unsaved' | 'unknown' {
    const button = bookmarkControl(view.nodes);
    if (!button) return 'unknown';
    // The localized count is often in value (e.g. 总数为 N。), not in the label.
    const values = [button.label, button.value, button.hint ?? ''].map(x => x.trim().replace(/[。.]$/, ''));
    const saved = button.selected || values.some(t => /^(?:撤销书签|取消书签|删除书签|移除书签|从书签中移除(?:此帖子|这个帖子)?|已添加书签|已收藏|Remove bookmark|Remove from bookmarks|Bookmarked|Saved)$/i.test(t));
    const unsaved = values.some(t => /^(?:添加书签|添加帖子到书签|Add to bookmarks|Add post to bookmarks)$/i.test(t));
    if (saved && unsaved) return 'unknown';
    if (saved) return 'saved';
    return unsaved || /^(?:书签|Bookmark|Save)$/i.test(button.label) ? 'unsaved' : 'unknown';
}

async function toggleBookmark(s: PageSession, d: Detail, reverse: boolean): Promise<ActionResult> {
    assertOther(s, d);
    const prior = continued(d, await s.view());
    const before = bookmarkState(prior.view);
    const expected = reverse ? 'saved' : 'unsaved';
    const done = reverse ? 'unsaved' : 'saved';
    if (before === done) return { noop: reverse ? '已经取消收藏' : '已经收藏', evidence: { id: d.target.id } };
    ensure(before === expected, '收藏状态不明确');
    const button = bookmarkControl(prior.view.nodes);
    const selector = selectorFor(prior.view, button);
    await s.submit(selector, '', async () => {
        const current = continued(prior, await s.view());
        const next = bookmarkControl(current.view.nodes);
        ensure(bookmarkState(current.view) === expected && next?.id === button?.id && selectorFor(current.view, next) === selector,
            '记录意图后收藏控件或状态已变化');
    });
    await verifyChange(s, async v => {
        const current = continued(prior, v);
        return bookmarkState(current.view) === done ? { ok: true } : { ok: false, reason: reverse ? '取消收藏没有生效' : '收藏没有生效' };
    });
    return { evidence: { id: d.target.id, change: reverse ? 'saved→unsaved' : 'unsaved→saved' } };
}
export const bookmark = (s: PageSession, d: Detail) => toggleBookmark(s, d, false);
export const unbookmark = (s: PageSession, d: Detail) => toggleBookmark(s, d, true);

function repostState(view: View): 'reposted' | 'unreposted' | 'unknown' {
    const button = repostControl(view.nodes);
    if (!button) return 'unknown';
    // Counts live in value. A generic Repost label can remain on a selected
    // button, but an explicit forward hint and an inverse state conflict.
    const values = [button.label, button.value, button.hint ?? ''].map(v => v.trim().replace(/[。.]$/, ''));
    const inverse = button.selected || values.some(v => /^(?:撤销转帖|取消转帖|已转帖|Undo (?:repost|retweet)|Unrepost|Reposted|Retweeted)$/i.test(v));
    const forward = values.some(v => repostForward.test(v));
    if (inverse) return forward ? 'unknown' : 'reposted';
    return forward || /^(?:转帖|Retweet|Repost)$/i.test(button.label) ? 'unreposted' : 'unknown';
}

async function toggleRepost(s: PageSession, d: Detail, reverse: boolean, via?: 'menu'): Promise<ActionResult> {
    assertOther(s, d);
    const prior = continued(d, await s.view());
    const button = repostControl(prior.view.nodes);
    if (via) ensure(menuSourceClear(prior.view.nodes), '转帖菜单来源不明确');
    else ensure(!button || !menuOnly(button), '当前是菜单入口，不能当直接操作提交');
    const before = repostState(prior.view);
    const expected = reverse ? 'reposted' : 'unreposted';
    const done = reverse ? 'unreposted' : 'reposted';
    if (before === done) return { noop: reverse ? '已经撤销转帖' : '已经转帖', evidence: { id: d.target.id } };
    ensure(before === expected, '转帖状态不明确');
    ensure(button?.id && byId(prior.view.nodes, 'TweetDetailsFooter'), '转帖控件归属不明确');
    await submitToggle(s, prior.view, button, v => {
        const current = continued(prior, v);
        ensure(byId(current.view.nodes, 'TweetDetailsFooter') && repostState(current.view) === expected,
            '记录意图后转帖控件或状态已变化');
        return repostControl(current.view.nodes);
    }, via === 'menu' ? { action: reverse ? 'unrepost' : 'repost' } : undefined);
    await verifyChange(s, async v => {
        if (via) ensure(menuSourceClear(v.nodes), '转帖菜单仍遮挡来源页');
        const current = continued(prior, v);
        return byId(current.view.nodes, 'TweetDetailsFooter') && repostState(current.view) === done
            ? { ok: true } : { ok: false, reason: reverse ? '撤销转帖没有生效' : '转帖没有生效' };
    });
    return { evidence: { id: d.target.id, change: reverse ? 'reposted→unreposted' : 'unreposted→reposted' } };
}
export const repost = (s: PageSession, d: Detail, via?: 'menu') => toggleRepost(s, d, false, via);
export const unrepost = (s: PageSession, d: Detail, via?: 'menu') => toggleRepost(s, d, true, via);

/** Require the focused reply editor and the exact order of recipients, not a mention in text. */
export function checkedComposer(v: View, actor: string, parent: string, ancestor?: string) {
    const e = composerEvidence(v.nodes);
    ensure(e.field?.focused && e.field.id && e.send?.id && sameHandle(e.actor, actor), '编辑器身份、焦点或提交入口不明确');
    ensure(!attachmentNodes(v).length && !v.nodes.some(n => /^(ComposeAttachmentRemoveButton|QuotedStatus)/.test(n.identifier)),
        '检测到附件或引用，未提交');
    // X lists the author only once when replying to their own follow-up.
    // Only deduplicate recipients, never the two status IDs.
    const recipients = ancestor && !sameHandle(parent, ancestor) ? [parent, ancestor] : [parent];
    ensure(e.handles.length === recipients.length && recipients.every((handle, i) => sameHandle(e.handles[i], handle)), '回复对象不匹配');
    return { ...e, send: e.send, field: e.field };
}

/** Only a status above the opened author's row in its own conversation is an ancestor.
 * Never assign parentage using list indentation or a reply counter. */
function ancestorState(v: View, expected: XAuthorText): 'confirmed' | 'absent' | 'conflict' {
    const author = postAuthorControl(v.nodes);
    if (!author) return 'absent';
    // Include ads and unparseable cells in the ordering: never skip one to
    // find a more convenient parent further up the conversation.
    const above = visibleStatusElements(v.nodes).filter(e => e.frame.y < author.frame.y);
    const nearest = above.at(-1);
    if (!nearest) return 'absent';
    const gap = author.frame.y - nearest.frame.y - nearest.frame.h;
    const row = statusRows(v.nodes).find(r => r.element === nearest);
    if (!expected.id || byId(v.nodes, expected.id) !== nearest || !row || gap < -1 || gap > author.frame.h
        || above.slice(0, -1).some(e => e.frame.y + e.frame.h > nearest.frame.y + 1)
        || !matchesSourceCard(row.post, expected)) return 'conflict';
    return 'confirmed';
}

// Only for the one upward scroll from a verified independent child. A
// parent-only tree cannot be passed to continued() or used as a new target.
function parentBoundary(thread: Pick<Detail, 'target' | 'anchor'>, v: View,
    expected: XAuthorText, published: boolean) {
    const { nodes, screen } = v, child = thread.target;
    if (!child.id || !/^[1-9]\d{14,19}$/.test(child.id) || !expected.id || child.id === expected.id
        || (child.parentId && child.parentId !== expected.id) || expected.promoted || expected.truncated
        || !expected.handle || composerIsOpen(nodes) || postAuthorControl(nodes) || byId(nodes, 'TweetDetailsFooter')) return false;
    try { if (anchor(v) !== thread.anchor) return false; } catch { return false; }
    const elements = visibleStatusElements(nodes);
    if (!published && elements.length !== 1) return false;
    const rows = statusRows(nodes, elements);
    // X can expose the whole upstream chain and omit the focused child.
    // Never search upward for a match. Only the very last row may be its parent.
    if (rows.length !== elements.length || rows.some(({ element, post }, i) => {
        const prev = elements[i - 1];
        return element !== elements[i] || post.promoted || !post.id || post.id === child.id
            || byId(nodes, post.id) !== element || element.role !== 'text' || !element.enabled
            || Math.abs(element.frame.x) > 1 || Math.abs(element.frame.w - screen.width) > 1
            || !!prev && Math.abs(prev.frame.y + prev.frame.h - element.frame.y) > 1;
    })) return false;
    const row = rows.at(-1);
    if (!row || row.element !== byId(nodes, expected.id) || !row.element.pid || nodes.some(n => n.pid !== row.element.pid)
        || !row.post.text || !matchesSourceCard(row.post, expected)) return false;
    const { top, bottom } = viewport(nodes);
    const { x, y, w, h } = row.element.frame;
    if (Math.abs(x) > 1 || Math.abs(w - screen.width) > 1 || y + h <= top || y + h >= bottom
        || nodes.some(n => n.role !== 'application' && n.frame.y >= y + h && n.frame.y < bottom)) return false;
    return { rows, start: y + h, bottom };
}

export async function verifiedParentAfterScroll(thread: Pick<Detail, 'target' | 'anchor'>, v: View,
    expected: XAuthorText, published = false): Promise<boolean> {
    const boundary = parentBoundary(thread, v, expected, published);
    return boundary && threadIdentityVisible(v, boundary.start, boundary.bottom, thread.target, published);
}

// Only after a protected reply to this exact target. Corroborate the opened
// child by returning once to the original discussion, never by list position.
async function confirmOnReturn(s: PageSession, source: Detail, child: Detail, first: View, stable: View) {
    const reason = '返回未确认原讨论和新评论，不重发';
    const a = byId(first.nodes, 'NavigationBackButton'), b = byId(stable.nodes, 'NavigationBackButton');
    const target = child.target, id = target.id;
    ensure(s.submitted && !s.inputUncertain && id && child.anchor !== source.anchor
        && a?.id && b && sameAx(a, b) && anchor(stable) === child.anchor && menuSourceClear(first.nodes) && menuSourceClear(stable.nodes)
        && sameHandle(target.handle, s.options.expectedHandle) && createdAfterSubmit(id, s.submitTime, s.now()), reason);
    const checkListing = (view: View) => {
        const snapshot = otherPostFromTree(view.nodes);
        ensure(snapshot.post && !snapshot.composerOpen && snapshot.commentsState !== 'loading' && snapshot.commentsState !== 'empty'
            && menuSourceClear(view.nodes), reason);
        continued(source, view);
        const row = uniquePost(snapshot.comments, id);
        ensure(row && samePost(row, target) && matchesSourceCard(row, target)
            && (!row.parentId || row.parentId === source.target.id)
            && !snapshot.comments.some(x => x.id !== id && x.author === target.author && samePostBody(x, target)), reason);
        uniqueRow(view, id);
    };
    checkListing(source.view);
    const returned = await back(s, stable);
    checkListing(returned);
    checkListing(await s.view());
    s.trace.push(`parent:return:${source.target.id}`);
}

// The editor needs a real child action control. A visual match is useful
// for parentage only; it never supplies a selector or an actionable Detail.
export async function proveParent(s: PageSession, thread: Detail, expected: XAuthorText, restore: boolean,
    readback?: { source: Detail; origin?: Detail }) {
    const reason = restore ? '无法证明指定评论的直接父级' : '无法证明新记录的直接父级';
    ensure(expected.id && thread.target.id && expected.id !== thread.target.id
        && (!thread.target.parentId || thread.target.parentId === expected.id), reason);
    const state = ancestorState(thread.view, expected);
    if (state === 'confirmed') {
        s.trace.push(`parent:ax:${expected.id}`);
        return thread;
    }
    ensure(state === 'absent' && scrollAnchor(thread.view), reason);
    const up = await s.scroll('up', thread.view);
    ensure(anchor(up) === thread.anchor, reason);
    const published = !restore && s.submitted && !s.inputUncertain;
    const source = published && readback?.source.target.id === expected.id ? readback.source : undefined;
    const origin = readback?.origin?.target;
    if (postAuthorControl(up.nodes)) {
        const stateAfterScroll = ancestorState(up, expected);
        if (source && !origin && stateAfterScroll === 'absent') {
            const original = postAuthorControl(thread.view.nodes);
            const checkChild = (v: View) => {
                const author = postAuthorControl(v.nodes);
                ensure(original?.id && author && author.id === original.id && author.pid === original.pid
                    && otherPostFromTree(v.nodes).post && ancestorState(v, expected) === 'absent', reason);
                continued(thread, v);
            };
            checkChild(up);
            const stable = await s.view();
            checkChild(stable);
            await confirmOnReturn(s, source, thread, up, stable);
            return thread;
        }
        ensure(stateAfterScroll === 'confirmed', reason);
        if (otherPostFromTree(up.nodes).post) {
            const together = continued(thread, up, 'up');
            s.trace.push(`parent:ax:${expected.id}`);
            return together;
        }
        // Some X threads keep the same author object after an upward scroll
        // but temporarily omit the child body. Preserve the exact initial
        // child proof and require its same AX author and stack in two reads.
        const original = otherPostFromTree(thread.view.nodes).post;
        const originalAuthor = postAuthorControl(thread.view.nodes);
        ensure(original?.text === thread.target.text && original.author === thread.target.author
            && sameHandle(original.handle, thread.target.handle) && originalAuthor?.id && originalAuthor.pid, reason);
        const verifyHeader = (v: View) => {
            const childAuthor = postAuthorControl(v.nodes);
            const child = otherPostFromTree(v.nodes).post;
            ensure(anchor(v) === thread.anchor && menuSourceClear(v.nodes) && childAuthor?.id === originalAuthor.id
                && childAuthor.pid === originalAuthor.pid && childAuthor.parent === originalAuthor.parent
                && childAuthor.label === originalAuthor.label && ancestorState(v, expected) === 'confirmed'
                && (!child || child.text === original.text && child.author === original.author && sameHandle(child.handle, original.handle)), reason);
        };
        verifyHeader(up);
        const stable = await s.view();
        verifyHeader(stable);
        stableRow(up, stable, expected.id);
        s.trace.push(`parent:ax:continued:${expected.id}`);
        if (!restore) return thread;
        ensure(scrollAnchor(stable)?.identifier === expected.id, reason);
        const down = await s.scroll('down', stable);
        ensure(otherPostFromTree(down.nodes).post && rootControl(down.nodes, 'StatusReplyButton'), '未恢复指定评论的回复入口');
        return continued(thread, down, 'down');
    }
    // A direct row reply has two independently known statuses. When AX omits
    // the child, require the exact pair twice, then recheck the opened ID on return.
    if (source && origin?.id && visibleStatusElements(up.nodes).length === 2) {
        const checkPair = (v: View) => {
            const boundary = parentBoundary(thread, v, expected, true);
            ensure(boundary && boundary.rows.length === 2 && boundary.rows[0]?.post.id === origin.id
                && matchesSourceCard(boundary.rows[0].post, origin), reason);
        };
        checkPair(up);
        const stable = await s.view();
        checkPair(stable);
        stableRow(up, stable, origin.id);
        stableRow(up, stable, expected.id);
        await confirmOnReturn(s, source, thread, up, stable);
        return thread;
    }
    ensure(await verifiedParentAfterScroll(thread, up, expected, published), reason);
    const stable = await s.view();
    ensure(await verifiedParentAfterScroll(thread, stable, expected, published), reason);
    stableRow(up, stable, expected.id);
    s.trace.push(`parent:ax+vision:${expected.id}`);
    if (!restore) return thread;
    ensure(scrollAnchor(stable)?.identifier === expected.id, reason);
    const down = await s.scroll('down', stable);
    ensure(otherPostFromTree(down.nodes).post && rootControl(down.nodes, 'StatusReplyButton'), '未恢复指定评论的回复入口');
    return continued(thread, down, 'down');
}

async function publication(s: PageSession, d: Detail, sentence: string, origin?: Detail, fromCard?: XHomeSnapshot,
    readback?: 'direct' | 'detail'): Promise<ActionResult> {
    const actor = s.options.expectedHandle, directCardReadback = readback === 'direct';
    // Direct card replies don't open the thread until after submission.
    // In that route the server-created ID must still be newer than the recorded press.
    const previous = new Set(directCardReadback ? [] : d.snapshot.comments.map(p => p.id));
    for (let i = 0; i < 5; i++) {
        if (i) await s.wait(650);
        const v = await s.view('compose');
        if (composerIsOpen(v.nodes)) {
            if (i === 4) throw new Error('发帖器还开着，不能当成已发出');
            continue;
        }
        let after: Detail;
        if (fromCard && homeFromTree(v.nodes).forYou) after = await openDetail(s, v, d.target.id!, d.target.handle);
        else after = continued(d, v);
        // Read only. Never resubmit when the record is late or missing.
        if (!after.snapshot.comments.length && i === 4) {
            after = await seek(s, after, a => a.snapshot.comments.length > 0, 4);
        }
        const candidates = after.snapshot.comments.filter(p => p.id && !previous.has(p.id) && !p.truncated
            && createdAfterSubmit(p.id, s.submitTime, s.now())
            && samePostBody(p, { text: sentence }));
        if (!candidates.length) { d = after; continue; }
        const found = one(candidates);
        ensure(found?.id, '发现多条相同正文，发布结果不明');
        s.trace.push(`comment:candidate:${found.id}`);
        await s.options.recordCandidate?.(found.id);
        const child = await openPublishedComment(s, after, found, sentence);
        ensure(child.target.text === sentence && sameHandle(child.target.handle, actor), '没有本账号逐字一致的新评论');
        await proveParent(s, child, d.target, false, readback ? { source: after, origin } : undefined);
        const landed = { ...child.target, parentId: d.target.id };
        const input = { actor, before: origin?.snapshot ?? d.snapshot };
        if (origin) {
            const parent = { ...d.target, parentId: origin.target.id };
            const root = { ...origin.snapshot, comments: origin.snapshot.comments.map(p => p.id === parent.id ? parent : p) };
            check(other.repliedToComment({ ...root, replies: [{ parent, post: landed, text: sentence }], composerOpen: false }, parent, sentence, { actor, before: root }));
        } else {
            const verified = { ...after.snapshot, comments: after.snapshot.comments.map(p => p.id === landed.id ? landed : p) };
            if (fromCard) check(cards.commentConfirmed(fromCard, d.target.id!, { ...input, after: verified, sentence }));
            else if (!directCardReadback) check(other.commentLanded(verified, sentence, input));
        }
        return { evidence: { id: landed.id, parentId: landed.parentId, authorVerified: true, bodyVerified: true } };
    }
    throw new Error('页面上没有这条评论');
}

async function cancelPreview(s: PageSession, editor: View) {
    const cancel = one(editor.nodes.filter(e => e.role === 'button' && /^(取消|Cancel)$/i.test(e.label)));
    return s.tap(selectorFor(editor, cancel));
}

async function compose(s: PageSession, d: Detail, editor: View, sentence?: string, origin?: Detail, fromCard?: XHomeSnapshot): Promise<ActionResult> {
    const actor = s.options.expectedHandle;
    const inspect = (v: View) => checkedComposer(v, actor, d.target.handle!, origin?.target.handle);
    const empty = inspect(editor);
    ensure(empty.value === '' && !empty.send.enabled, '已有草稿或附件，未修改');
    if (sentence === undefined) {
        const after = await cancelPreview(s, editor);
        if (fromCard) check(cards.cardStillVisible(homeFromTree(after.nodes), d.target));
        else continued(d, after);
        return { evidence: { preview: true, parentId: d.target.id, empty: true, cancelled: true } };
    }
    await submitCommentText(s, editor, inspect, sentence);
    return publication(s, d, sentence, origin, fromCard);
}

async function submitCommentText(s: PageSession, editor: View, inspect: (v: View) => ReturnType<typeof checkedComposer>, sentence: string) {
    s.requireSubmit();
    ensure(sentence.trim(), '缺少评论文字');
    const empty = inspect(editor);
    ensure(empty.value === '' && !empty.send.enabled, '已有草稿或附件，未修改');
    await s.gesture(() => s.phone.type(sentence));
    const view = await s.view('compose');
    const draft = inspect(view);
    const sameEditor = (e: ReturnType<typeof checkedComposer>) => [e.field, e.send].every((node, i) => {
        const previous = i ? empty.send : empty.field;
        return node.id === previous.id && node.pid === previous.pid && node.parent === previous.parent
            && node.identifier === previous.identifier && node.role === previous.role;
    });
    ensure(sameEditor(draft) && draft.send.enabled, '编辑器或提交入口已变化');
    ensure(draft.value === sentence, readbackMismatchReason(draft.value, sentence));
    const selector = selectorFor(view, draft.send);
    await s.submit(selector, draft.value, async () => {
        const final = await s.view('compose');
        const again = inspect(final);
        ensure(again.value === sentence && sameEditor(again) && again.send.enabled
            && selectorFor(final, again.send) === selector, '记录意图后编辑器或文字已变化');
    });
    s.trace.push('comment:publish-pressed');
}

/** From an already open Posts tab, use the reply action of the exact card, not a detail fallback. */
export async function profileComment(s: PageSession, v: View, id: string, handle: string, sentence: string,
    author?: string, body?: string): Promise<ActionResult> {
    s.requireSubmit();
    const actor = s.options.expectedHandle;
    ensure(sameHandle(actor, actor) && !sameHandle(actor, handle), '目标不能是登录账号');
    const select = (view: View) => {
        const snapshot = profileFromTree(view.nodes);
        check(openedOtherProfile(snapshot, handle));
        const target = selectProfilePost(snapshot, id);
        ensure(target && (!author || target.author === author) && (!body || matchesSourceCard({ ...target, text: body }, target)),
            '他人主页没有唯一匹配的指定卡片');
        return { snapshot, target };
    };
    select(v);
    const fresh = await s.view();
    assertProfileStack(v, fresh);
    select(fresh);
    const skipped = await skipFoldedCard(s, v, fresh, id);
    if (skipped) return skipped;
    const editor = await s.openRowAction(v, fresh, id, 'reply');
    s.trace.push('profile:card:reply');
    return submitCardComment(s, fresh, editor, id, handle, sentence, after => {
        assertProfileStack(fresh, after);
        return select(after).snapshot;
    });
}

/** Only the editor opened by this card action may lead to a single protected submission. */
async function submitCardComment(s: PageSession, fresh: View, editor: View, id: string, handle: string, sentence: string,
    profileSource?: (v: View) => ReturnType<typeof profileFromTree>): Promise<ActionResult> {
    const inspect = (view: View) => checkedComposer(view, s.options.expectedHandle, handle);
    await submitCommentText(s, editor, inspect, sentence);
    const after = await closedReply(s);
    const snapshot = profileSource?.(after);
    if (!snapshot) {
        const target = uniqueRow(fresh, id).post;
        check(cards.cardStillVisible(homeFromTree(after.nodes), target));
        const current = uniqueRow(after, id).post;
        ensure(target.author === current.author && target.text === current.text && (!current.handle || sameHandle(current.handle, handle)),
            '发送后未回到原卡，未重发');
    }
    const detail = snapshot ? await openPublishedProfileCard(s, after, snapshot, uniqueRow(fresh, id).post, handle)
        : await openDetail(s, after, id, handle, undefined, { allowTranslatedText: true });
    return publication(s, detail, sentence, undefined, undefined, 'direct');
}

async function closedReply(s: PageSession) {
    for (let i = 0; i < 3; i++) {
        if (i) await s.wait(650);
        const after = await s.view('compose');
        if (composerIsOpen(after.nodes)) continue;
        s.trace.push('comment:editor-closed');
        return after;
    }
    throw new Error('已按发布一次，回复编辑器仍未关闭，未重发');
}

/** The selected row, not its enclosing thread, is the direct parent of the new reply. */
export async function submitDetailComment(s: PageSession, source: Detail, editor: View, sentence: string,
    recipient?: { id: string; handle: string }): Promise<ActionResult> {
    if (!recipient) {
        await submitCommentText(s, editor, v => checkedComposer(v, s.options.expectedHandle, source.target.handle!), sentence);
        return publication(s, source, sentence, undefined, undefined, 'detail');
    }
    const { id, handle } = recipient;
    const parent = uniquePost(source.snapshot.comments, id);
    ensure(parent && !parent.promoted && !parent.truncated, '指定回复目标不可用');
    await submitCommentText(s, editor, view => checkedComposer(view, s.options.expectedHandle, handle, source.target.handle), sentence);
    const after = continued(source, await closedReply(s));
    const row = uniquePost(after.snapshot.comments, id);
    ensure(row && samePost(row, parent) && row.author === parent.author && row.text === parent.text,
        '发送后未回到原评论，未重发');
    const thread = await openComment(s, after, id, handle);
    return publication(s, thread, sentence, source, undefined, 'direct');
}

export async function homeCardComment(s: PageSession, v: View, id: string, handle: string, sentence: string) {
    s.requireSubmit();
    const actor = s.options.expectedHandle;
    const target = cards.selectCard(homeFromTree(v.nodes), id);
    ensure(target && (!target.handle || sameHandle(target.handle, handle))
        && sameHandle(actor, actor) && !sameHandle(actor, handle), '首页卡片或目标账号不符');
    const fresh = await s.view();
    check(cards.cardStillVisible(homeFromTree(fresh.nodes), target));
    stableRow(v, fresh, id);
    const skipped = await skipFoldedCard(s, v, fresh, id);
    if (skipped) return skipped;
    const editor = await s.openRowAction(v, fresh, id, 'reply');
    s.trace.push('home:direct:comment');
    return submitCardComment(s, fresh, editor, id, handle, sentence);
}

export async function comment(s: PageSession, d: Detail, sentence?: string, origin?: Detail): Promise<ActionResult> {
    assertOther(s, d);
    const found = await seek(s, d, x => !!rootControl(x.view.nodes, 'StatusReplyButton'));
    const current = continued(found, await s.view());
    const trigger = rootControl(current.view.nodes, 'StatusReplyButton');
    const editor = await s.tap(selectorFor(current.view, trigger), 'compose');
    return compose(s, current, editor, sentence, origin);
}

export { publish, quote, previewPost } from './iph-publish.js';

export async function currentCommentLike(s: PageSession, d: Detail, id?: string, expected?: string): Promise<ActionResult> {
    authenticatedSource(s, d.view);
    id ??= s.options.actorVisit?.commentId;
    ensure(id && id !== d.target.id && d.snapshot.commentsState !== 'loading' && d.snapshot.commentsState !== 'empty',
        '当前详情没有可确认的未点赞评论');
    const row = uniquePost(d.snapshot.comments, id);
    ensure(row && !row.promoted && !row.truncated && !sameHandle(row.handle, s.options.expectedHandle)
        && (!expected || !row.handle || sameHandle(row.handle, expected)), '指定评论作者或身份不符');
    if (!row.handle) {
        const name = rowLikeAction(d.view, id);
        ensure(name, '评论点赞动作不明确');
        if (name !== '喜欢' && name !== 'Like') return { noop: '评论已点赞', evidence: { id: d.target.id, commentId: id } };
        const verified = await verifyFlattenedComment(s, d, row, expected);
        if (verified.skipped) return verified.skipped;
        return pressCommentLike(s, verified.source, id, verified.handle, row, true);
    }
    return pressCommentLike(s, d, id, row.handle, row, true);
}

export async function commentLike(s: PageSession, d: Detail, id: string, handle: string): Promise<ActionResult> {
    assertOther(s, d);
    ensure(handle && !sameHandle(handle, s.options.expectedHandle), '不能点赞本账号的评论');
    let source = await atComment(s, d, id);
    const parent = uniquePost(source.snapshot.comments, id);
    ensure(parent && !parent.promoted && !parent.truncated && (!parent.handle || sameHandle(parent.handle, handle)), '指定评论作者或身份不符');
    if (!parent.handle) {
        // A flattened row is not proof of the supplied handle. Verify the child
        // in its own stack and return to that exact row before considering Like.
        const child = await openComment(s, source, id, handle);
        assertOther(s, child);
        const verified = await proveParent(s, child, source.target, true);
        source = continued(source, await back(s, verified.view));
    }
    return pressCommentLike(s, source, id, handle, parent, false);
}

async function pressCommentLike(s: PageSession, source: Detail, id: string, handle: string, parent: XAuthorText, direct: boolean) {
    const observe = (view: View) => {
        if (direct) {
            assertDetailLandingStable(s, source.view, view);
            const current = otherPostFromTree(view.nodes);
            ensure(current.commentsState !== 'loading' && current.commentsState !== 'empty' && uniquePost(current.comments, id),
                '评论归属已变化');
        }
        const p = uniquePost(continued(source, view).snapshot.comments, id);
        ensure(p && samePost(p, parent) && p.author === parent.author && p.text === parent.text && !p.truncated && !p.promoted
            && (p.handle ? sameHandle(p.handle, handle) : !parent.handle), '评论身份或作者已变化');
    };
    const current = await s.view();
    observe(current);
    stableRow(source.view, current, id);
    const name = rowLikeAction(current, id);
    if (direct) {
        const skipped = await skipFoldedCard(s, source.view, current, id);
        if (skipped) return skipped;
        ensure(name === rowLikeAction(source.view, id), '评论点赞状态已变化');
    }
    if (name && name !== '喜欢' && name !== 'Like') return { noop: '评论已点赞', evidence: { id: source.target.id, commentId: id } };
    ensure(name === '喜欢' || name === 'Like', '评论点赞动作不明确');
    const row = uniqueRow(current, id).element;
    ensure(row.pid && row.pid > 0, '评论点赞进程不明确');
    await s.submitRowLike(source.view, current, id, observe);
    await verifyChange(s, async view => {
        observe(view);
        if (direct) ensure(uniqueRow(view, id).element.pid === row.pid, '评论所属进程已变化');
        const action = rowLikeAction(view, id);
        return action && likeInverses[name].includes(action) ? { ok: true } : { ok: false, reason: '评论点赞后的反向动作未出现' };
    });
    return { evidence: { id: source.target.id, commentId: id, commentHandle: handle, change: 'unliked→liked' } };
}

export async function reply(s: PageSession, d: Detail, id: string, handle: string, sentence?: string) {
    const source = await atComment(s, d, id);
    const parent = await openComment(s, source, id, handle);
    // The exact source row and the continuous transition identify the selected
    // comment. The editor must still address that author before typing.
    return comment(s, parent, sentence, source);
}

async function proveCardAuthorWithoutOpeningDetail(s: PageSession, v: View, id: string, handle: string, target: XAuthorText) {
    const fresh = await s.view();
    stableRow(v, fresh, id);
    ensure(hasRowAction(fresh, id, 'profile'), '卡片没有作者资料入口，未绕行');
    const profileView = await s.openRowAction(v, fresh, id, 'profile');
    check(openedOtherProfile(profileFromTree(profileView.nodes), handle));
    const restored = await back(s, profileView);
    const card = cards.selectCard(homeFromTree(restored.nodes), id);
    ensure(card && card.author === target.author && card.text === target.text, '返回后不是同一张 For You 卡片');
    s.trace.push('home:author-profile');
    return restored;
}

export async function cardAction(s: PageSession, v: View, id: string, handle: string,
    action: 'follow' | 'like' | 'comment' | 'preview', text?: string): Promise<ActionResult> {
    const actor = s.options.expectedHandle;
    const target = cards.selectCard(homeFromTree(v.nodes), id);
    ensure(target, '未找到指定的首页卡片');
    // A read-only preview can prove the recipient in the editor itself. A real
    // submission still requires the detail baseline for publication proof.
    if (action === 'preview' && hasRowAction(v, id, 'reply')) {
        ensure(sameHandle(actor, actor) && !sameHandle(actor, handle) && (!target.handle || sameHandle(target.handle, handle)), '卡片作者或登录账号不符');
        const fresh = await s.view();
        const before = homeFromTree(fresh.nodes);
        check(cards.cardStillVisible(before, target));
        const current = cards.selectCard(before, id);
        ensure(current && (!current.handle || sameHandle(current.handle, handle)), '卡片作者已变更');
        const editor = await s.openRowAction(v, fresh, id, 'reply');
        const empty = checkedComposer(editor, actor, handle);
        ensure(empty.value === '' && !empty.send.enabled, '已有草稿或附件，未修改');
        const after = await cancelPreview(s, editor);
        const home = homeFromTree(after.nodes);
        check(cards.cardStillVisible(home, target));
        const restored = cards.selectCard(home, id);
        ensure(restored?.author === target.author && restored.text === target.text
            && (!restored.handle || sameHandle(restored.handle, handle)), '取消后不是同一张卡片');
        s.trace.push('home:direct:preview');
        return { evidence: { preview: true, parentId: id, empty: true, cancelled: true } };
    }
    // Video/image cards intentionally never open the media player through a
    // whole-row press. If the card exposes a named Like action, prove the
    // author through its named profile action, return to the same card, then
    // submit the named toggle and read its inverse back on that exact ID.
    let cardLayout;
    try { cardLayout = describeCard(v, uniqueRow(v, id)); } catch { cardLayout = undefined; }
    if (action === 'like' && cardLayout && (cardLayout.kind === 'video' || cardLayout.kind === 'media')
        && cardLayout.entry === 'none' && hasRowAction(v, id, 'profile')) {
        const restored = await proveCardAuthorWithoutOpeningDetail(s, v, id, handle, target);
        const fresh = await s.view();
        const current = uniqueRow(fresh, id);
        ensure(current.post.author === target.author && current.post.text === target.text, '作者核对后首页卡片已变化');
        const name = rowLikeAction(fresh, id);
        if (name && name !== '喜欢' && name !== 'Like') return { noop: '已经点过赞', evidence: { id, direct: true } };
        ensure(name === '喜欢' || name === 'Like', '媒体卡片点赞动作不明确');
        const pid = current.element.pid;
        ensure(pid && pid > 0, '媒体卡片点赞进程不明确');
        const provenTarget = { ...target, handle };
        const observe = (view: View) => {
            const snapshot = homeFromTree(view.nodes);
            check(cards.cardStillVisible(snapshot, provenTarget));
            const row = uniqueRow(view, id);
            ensure(row.post.author === target.author && row.post.text === target.text, '媒体卡片作者或正文已变化');
            snapshot.posts = snapshot.posts.map(post => post.id === id ? { ...post, handle } : post);
            return { id, snapshot };
        };
        const before = observe(fresh);
        const stable = await s.view();
        stableRow(fresh, stable, id);
        await s.submitRowLike(fresh, stable, id, view => { observe(view); });
        await verifyChange(s, async view => cards.likeConfirmed(
            { ...before, like: 'unliked' },
            { ...observe(view), like: rowLikeReadback(view, id, pid, name) },
            provenTarget, actor,
        ));
        return { evidence: { id, direct: true, entry: 'author-profile', change: 'unliked→liked', restored: !!restored } };
    }
    // A read-only detour proves the author of the merged AX cell, not a fallback write.
    const detail = await openDetail(s, v, id, handle);
    assertOther(s, detail);
    const restored = await backHome(s, detail);
    return actOnHomeCard(s, restored, target, handle, action, detail, text);
}

export class MissingCardFollow extends Error {}

export async function currentCardToggle(s: PageSession, v: View, id: string, handle: string, action: 'like' | 'follow') {
    const { view: prior, returnedCard } = authenticatedSource(s, v);
    ensure(!returnedCard?.likeStamp || action === 'like' && returnedCard.id === id, '返回证明仅适用于原卡点赞');
    const target = cards.selectCard(homeFromTree(v.nodes), id);
    const author = target?.handle ?? (returnedCard?.id === id ? returnedCard.handle : undefined);
    ensure(target && author && sameHandle(author, handle) && !sameHandle(author, s.options.expectedHandle),
        '原卡没有独立作者证据或目标为本人');
    check(cards.cardStillVisible(homeFromTree(prior.nodes), target));
    const row = stableRow(prior, v, id);
    if (action === 'follow') {
        const reason = '卡片没有独立关注入口，未绕行';
        const buttons = v.nodes.filter(n => n.identifier === 'FollowButton');
        if (!buttons.length) {
            // A missing entry is not a changed, occluded or ambiguous control.
            const fresh = await s.view();
            check(cards.cardStillVisible(homeFromTree(fresh.nodes), target));
            const next = stableRow(v, fresh, id);
            ensure(row.element.id && sameAx(row.element, next.element) && !fresh.nodes.some(n => n.identifier === 'FollowButton')
                && menuSourceClear(fresh.nodes) && menuSourceClear(v.nodes), '关注入口或原卡片已变化');
            throw new MissingCardFollow(reason);
        }
        const button = one(buttons.filter(n => inCard(v, row.element, n)));
        ensure(button && !menuOnly(button) && followState(button, handle) !== 'absent', reason);
    }
    return actOnHomeCard(s, v, target, author, action);
}

/** A missing handle needs the earlier verified author of this exact card, never a payload hint. */
async function actOnHomeCard(s: PageSession, restored: View, target: XAuthorText, handle: string,
    action: 'follow' | 'like' | 'comment' | 'preview', detail?: Detail, text?: string): Promise<ActionResult> {
    const actor = s.options.expectedHandle, id = target.id!;
    // A page-sized scroll cannot safely align a clipped toolbar. Require an
    // individually exposed control on this very card, never a guessed icon.
    const fresh = await s.view();
    stableRow(restored, fresh, id);
    if (!detail) {
        const skipped = await skipFoldedCard(s, restored, fresh, id);
        if (skipped) return skipped;
    }
    function observation(view: View) {
        const snapshot = homeFromTree(view.nodes);
        check(cards.cardStillVisible(snapshot, target!));
        const row = uniqueRow(view, id);
        if (!detail && action === 'like' && !s.submitted) {
            ensure(row.element.id && row.element.id === uniqueRow(restored, id).element.id, '原卡片控件已重建，未点赞');
        }
        const verifiedAuthor = detail?.target.handle ?? handle;
        ensure(row.post.author === (detail?.target.author ?? target.author)
            && (row.post.handle ? sameHandle(row.post.handle, verifiedAuthor) : !!detail || !target.handle), '卡片作者已变更');
        if (!row.post.handle) snapshot.posts = snapshot.posts.map(p => p.id === id ? { ...p, handle: verifiedAuthor } : p);
        const followButton = one(view.nodes.filter(e => e.identifier === 'FollowButton' && inCard(view, row.element, e)));
        return { id, snapshot, followButton, follow: followState(followButton, verifiedAuthor) };
    }
    const before = observation(fresh);
    s.trace.push(`home:direct:${action}`);
    if (action === 'comment' || action === 'preview') {
        ensure(detail, '缺少原帖详情基线');
        const editor = hasRowAction(restored, id, 'reply')
            ? await s.openRowAction(restored, fresh, id, 'reply')
            : await s.tap(cardControl(fresh, id, 'comment').selector, 'compose');
        return compose(s, detail, editor, text, undefined, before.snapshot);
    }
    if (action === 'follow') {
        ensure(!before.followButton || !menuOnly(before.followButton), '当前是菜单入口，不能当直接操作提交');
        if (before.follow === 'following') return { noop: '已经关注', evidence: { id } };
        ensure(before.follow === 'follow', '卡片没有独立关注入口，未绕行');
        if (!detail) {
            const first = observation(restored).followButton;
            ensure(first?.id && before.followButton && sameAx(first, before.followButton), '卡片关注按钮已变化');
        }
        await submitToggle(s, fresh, before.followButton, v => {
            stableRow(fresh, v, id);
            const current = observation(v);
            ensure(current.follow === 'follow', '卡片关注状态已变化');
            return current.followButton;
        });
        await verifyChange(s, async view => cards.followConfirmed(before, observation(view), target, actor));
    } else if (rowLikeAction(restored, id) || rowLikeAction(fresh, id)) {
        const name = rowLikeAction(fresh, id);
        const pid = uniqueRow(fresh, id).element.pid;
        ensure(name && pid, '卡片点赞动作或进程已变化');
        if (name !== '喜欢' && name !== 'Like') return { noop: '已经点过赞', evidence: { id } };
        if (detail) ensure(detail.snapshot.like === 'unliked', '详情无法确认卡片尚未点赞');
        await s.submitRowLike(restored, fresh, id, observation);
        await verifyChange(s, async view => cards.likeConfirmed({ ...before, like: 'unliked' }, {
            ...observation(view), like: rowLikeReadback(view, id, pid, name),
        }, target, actor));
    } else {
        const button = cardControl(fresh, id, 'like');
        if (button.like === 'liked') return { noop: '已经点过赞', evidence: { id } };
        ensure(button.like === 'unliked', '卡片点赞状态不明');
        const stableButton = (view: View) => {
            const next = cardControl(view, id, 'like');
            ensure(next.like === 'unliked' && next.selector === button.selector
                && (detail || button.control?.id && next.control && sameAx(button.control, next.control)), '卡片点赞按钮或状态已变化');
        };
        if (!detail) stableButton(restored);
        await s.submit(button.selector, '', async () => {
            const v = await s.view();
            stableRow(fresh, v, id);
            observation(v);
            stableButton(v);
        });
        await verifyChange(s, async view => cards.likeConfirmed({ ...before, like: button.like }, {
            ...observation(view), like: (cardControl(view, id, 'like')).like,
        }, target, actor));
    }
    return { evidence: { id, direct: true, ...(!detail && action === 'follow' ? { handle } : {}),
        change: action === 'like' ? 'unliked→liked' : 'follow→following' } };
}
