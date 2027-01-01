import { createHash } from 'node:crypto';
import { readHome, scrolledHome } from '../pages/home.js';
import { cardStillVisible, selectCard } from '../pages/home-card.js';
import { isOtherPost, readComments, scrolledComments } from '../pages/other-post.js';
import { openedOtherProfile, returnedToProfile, returnedToSource, selectProfilePost } from '../pages/profile.js';
import { backOnHome, openedPost, samePostBody } from '../pages/post.js';
import { sameHandle, samePost, uniquePost, type XAuthorText, type XHomeSnapshot, type XOtherPostSnapshot, type XProfileSnapshot } from '../pages/types.js';
import { accountFromDrawer, byId, compactProfileHeader, containsControl, currentPage, detailPage, handleOf, homeFromTree, isVideoPlayer, one, opaqueStatusPeers, otherPostFromTree, postAuthorControl, postAuthorName, profileFromTree, sameAx, sameFrame, statusRows, textOf, viewport, visible, visibleStatusElements } from './iph-snapshot.js';
import { cardControl, check, ensure, hasRowAction, PageSession, rowLikeAction, scrollAnchor, selectorFor, stableRow, uniqueRow, type View } from './iph-screen.js';
import { cardWindow, describeCard, inCard, resolveCaption } from './iph-card.js';
import { visibleProfileBack } from './iph-vision.js';
import { verifyXAccount } from './session.js';

export type Detail = { view: View; snapshot: XOtherPostSnapshot; target: XAuthorText; anchor: string };
export type Visit = { view: View; snapshot: XProfileSnapshot; source: Detail; comment?: XAuthorText; thread?: Detail };

// Only browsing may start on a lone unreadable status. Require the selected
// tabs and one unique scroll anchor, never invent a post to satisfy readHome.
export function scrollOnlyAnchor(v: View, home: XHomeSnapshot) {
    if (!home.forYou || home.posts.length) return;
    const e = one(visibleStatusElements(v.nodes));
    if (e?.enabled && e.role === 'text' && e.label.trim() && byId(v.nodes, e.identifier) === e) return e;
}

// This proof stays in-process for one continuous, already authenticated task.
// Neither a supplied handle nor a trace entry can seed it. Any intervening input
// invalidates the landing unless the navigation below proves the next surface.
type ActorProof = { actor: string; view: View; count: number; at: number };
const actorProofs = new WeakMap<PageSession, ActorProof>();
function takeActor(s: PageSession) {
    const proof = actorProofs.get(s);
    actorProofs.delete(s);
    const age = proof && s.now() - proof.at;
    if (proof && age !== undefined && age >= 0 && age <= 60000 && proof.count === s.diagnostics.sentCount
        && s.diagnostics.input === 'sent' && sameHandle(proof.actor, s.options.expectedHandle)) return proof;
}
// Between adjacent worker tasks retain only a digest, never a View, selector or screenshot.
type ActorSurface = { stamp: string; pid: number; likeStamp?: string };
type ActorLanding = ActorSurface & {
    at: number;
    returnTo?: { homeStamp: string; id: string; likeStamp?: string };
    returnedCard?: { id: string; handle: string; likeStamp?: string };
};
const actorLandings = new WeakMap<object, ActorLanding>();
function actorSurface(s: PageSession, v: View, returningId?: string): ActorSurface | undefined {
    const page = currentPage(v.nodes);
    if (page.page === 'post') {
        const stamp = detailStamp(s, v), pid = postAuthorControl(v.nodes)?.pid;
        return stamp && pid ? { stamp, pid } : undefined;
    }
    if (page.page === 'profile' && page.postsSelected) {
        const back = byId(v.nodes, 'NavigationBackButton'), header = byId(v.nodes, 'ProfileHeaderSubtitle');
        const profile = profileFromTree(v.nodes);
        if (!back?.pid || !back.id || !header?.id || header.pid !== back.pid || !profile.handle || profile.editProfile) return;
        const stamp = createHash('sha256').update(JSON.stringify([s.options.expectedHandle, s.options.appVersion,
            v.screen, back.pid, back.id, header.id, header.frame, profile.handle])).digest('hex');
        return { stamp, pid: back.pid };
    }
    if (page.page !== 'home' || page.tab !== 'forYou') return;
    const nav = byId(v.nodes, 'NavigationBarDashButton');
    if (!nav?.id || !nav.pid) return;
    const elements = visibleStatusElements(v.nodes), parsed = statusRows(v.nodes, elements);
    const rows = parsed.filter(r => !r.post.promoted);
    if (!rows.length || rows.some(r => !r.element.id || r.element.pid !== nav.pid)) return;
    // X may rebuild the opened cell on Back. Only across that transition, with a stable
    // neighboring status, compare its numeric status ID, geometry and parsed post instead.
    const rebuilt = returningId && rows.some(r => r.post.id && r.post.id !== returningId)
        && rows.filter(r => r.post.id === returningId).length === 1;
    const digest = (parts: unknown[]) => createHash('sha256').update(JSON.stringify([s.options.expectedHandle,
        s.options.appVersion, v.screen, nav.pid, nav.id, parts])).digest('hex');
    const stamp = digest(rows.map(r => [rebuilt && r.post.id === returningId ? null : r.element.id, r.element.frame, r.post]));
    // Keep the exact-instance path intact. Only a like on the opened status may use this second proof.
    const sole = one(rows);
    const peers = sole && opaqueStatusPeers(v.nodes, elements, parsed, nav.pid);
    const likeStamp = peers && sole ? digest([sole.element.frame, sole.post, peers]) : undefined;
    return { stamp, pid: nav.pid, likeStamp };
}

export async function verifyCurrentActor(s: PageSession, v: View) {
    const key = s.options.actorVisit;
    ensure(key && s.options.expectedHandle, '核身需要同一手动设备任务会话');
    const after = await verifiedHome(s, v);
    const actor = takeActor(s), surface = actorSurface(s, after);
    ensure(actor && surface && s.recoveryAllowsContinuation, '核身后无法确认原首页');
    actorLandings.set(key, { ...surface, at: actor.at });
    return { evidence: { actorVerified: true } };
}

function consumeActorLanding(s: PageSession, v: View, navigated = false) {
    const key = s.options.actorVisit;
    if (!key) return;
    const proof = actorLandings.get(key);
    actorLandings.delete(key);
    if (!proof || s.diagnostics.sentCount !== (navigated ? 1 : 0) || !s.recoveryAllowsContinuation
        || s.diagnostics.input !== (navigated ? 'sent' : 'none')) return;
    const age = s.now() - proof.at;
    const surface = actorSurface(s, v);
    if (age < 0 || age > 60000 || !Number.isFinite(age) || proof.stamp !== surface?.stamp) return;
    if (proof.returnedCard?.likeStamp && (navigated || surface.likeStamp !== proof.returnedCard.likeStamp)) return;
    // A changed peer invalidates the rebuild exception, not the ordinary exact-instance path.
    if (proof.likeStamp !== surface.likeStamp) delete proof.likeStamp;
    return proof;
}

// A reservation hint only. No list index or cached selector is ever used for input.
function visibleLikeCandidate(v: View, actor: string) {
    const snapshot = otherPostFromTree(v.nodes);
    if (!snapshot.post || snapshot.commentsState === 'loading' || snapshot.commentsState === 'empty') return;
    let flattened: string | undefined;
    for (const p of snapshot.comments) {
        if (!p.id || p.promoted || p.truncated || sameHandle(p.handle, actor)) continue;
        try {
            const name = rowLikeAction(v, p.id);
            if (name !== '喜欢' && name !== 'Like') continue;
            if (p.handle) return p.id;
            flattened ??= p.id;
        } catch { /* Ambiguous or obscured row: not eligible. */ }
    }
    return flattened;
}

// Advance only through a verified single navigation; never renew the original clock.
export function advanceActor(s: PageSession, before: View, fresh: View, landed: View, homeCardId?: string) {
    const key = s.options.actorVisit, proof = consumeActorLanding(s, before, true);
    if (key) delete key.commentId;
    if (!key || !proof || proof.stamp !== actorSurface(s, fresh)?.stamp) return;
    const next = actorSurface(s, landed);
    if (next?.pid !== proof.pid) return;
    const home = homeCardId && actorSurface(s, fresh, homeCardId);
    const likeStamp = home && home.likeStamp === proof.likeStamp ? proof.likeStamp : undefined;
    const returnTo = homeCardId && home ? { homeStamp: home.stamp, id: homeCardId, likeStamp } : undefined;
    actorLandings.set(key, { ...next, at: proof.at, returnTo });
    const candidate = visibleLikeCandidate(landed, s.options.expectedHandle);
    if (candidate) key.commentId = candidate;
}

// Only an explicit home open → detail back can supply a missing merged-row author.
// Both detail reads must match the landing, and the returned feed must match the original digest.
export function returnActorToCard(s: PageSession, before: View, fresh: View, home: View) {
    const key = s.options.actorVisit, proof = consumeActorLanding(s, before, true);
    if (key) delete key.commentId;
    if (!key || !proof?.returnTo || proof.stamp !== detailStamp(s, fresh)) return;
    const { id, homeStamp } = proof.returnTo, next = actorSurface(s, home);
    const returned = actorSurface(s, home, id);
    if (next?.pid !== proof.pid || !returned) return;
    const likeStamp = returned.stamp === homeStamp ? undefined : proof.returnTo.likeStamp;
    if (returned.stamp !== homeStamp && (!likeStamp || returned.likeStamp !== likeStamp)) return;
    const root = otherPostFromTree(fresh.nodes).post, card = selectCard(homeFromTree(home.nodes), id);
    if (!root?.handle || !card || card.author !== root.author || (root.id && root.id !== id)
        || (card.handle && !sameHandle(root.handle, card.handle)) || sameHandle(root.handle, s.options.expectedHandle)) return;
    actorLandings.set(key, { ...next, at: proof.at, returnedCard: { id, handle: root.handle, likeStamp } });
}

export function authenticatedSource(s: PageSession, v: View): { view: View; returnedCard?: ActorLanding['returnedCard'] } {
    s.requireSubmit();
    const proof = takeActor(s);
    if (proof) return { view: proof.view };
    const landing = consumeActorLanding(s, v);
    ensure(landing, '当前页面无法独立核实登录账号，未打开侧栏或提交');
    s.actorVerifiedAt = landing.at;
    return { view: v, returnedCard: landing.returnedCard };
}

export async function verifiedHome(s: PageSession, v: View, browsing = false) {
    actorProofs.delete(s);
    const home = homeFromTree(v.nodes);
    const anchor = browsing && scrollOnlyAnchor(v, home);
    if (!anchor) check(readHome(home));
    if (!s.options.expectedHandle) return v;
    const drawer = await s.tap(selectorFor(v, byId(v.nodes, 'NavigationBarDashButton')), 'drawer');
    const actor = accountFromDrawer(drawer.nodes);
    ensure(actor, homeFromTree(drawer.nodes).forYou && !byId(drawer.nodes, 'ProfileHeaderFollowers')
        ? '仍在 For You，未读到账号侧栏，未补点' : '侧栏账号证据缺失或不唯一，已停止');
    const verified = await verifyXAccount({ readHandle: async () => actor }, s.options.expectedHandle);
    ensure(verified.ok, '侧栏登录账号与当前设备绑定不符');
    // X 12.46 exposes no close button on this drawer. Escape dismisses it
    // without touching the dimmed feed or reselecting the Home tab.
    ensure(!drawer.nodes.some(n => n.focused || n.role === 'keyboard') && byId(drawer.nodes, 'Timelines_tab')
        && !byId(drawer.nodes, 'NavigationBackButton'), '侧栏有其他输入焦点或不属于首页');
    await s.gesture(() => s.phone.escape());
    // Dismissing the drawer restarts inline video and live score updates. On
    // device the normal 850 ms settle repeatedly left the new AX request stuck.
    await s.wait(1650);
    const after = await s.view();
    const again = homeFromTree(after.nodes);
    if (anchor) {
        const current = scrollOnlyAnchor(after, again);
        ensure(current && current.identifier === anchor.identifier && current.label === anchor.label, '校验后滚动锚点已变化');
    } else {
        check(readHome(again));
        ensure(again.posts.some(p => p.id && uniquePost(home.posts, p.id)), '校验后首页内容已刷新');
    }
    s.trace.push('account:verified', 'home:For You');
    actorProofs.set(s, { actor, view: after, count: s.diagnostics.sentCount, at: s.now() });
    return after;
}

export async function browse(s: PageSession, v: View, limit = 1, dwellMs = 0) {
    const pages: XAuthorText[][] = [];
    const ads = new Set<string>();
    const observe = (view: View) => {
        const rows = statusRows(view.nodes);
        for (const { post } of rows) if (post.promoted && post.id) ads.add(post.id);
        return rows;
    };
    let home = homeFromTree(v.nodes);
    const initialAnchor = scrollOnlyAnchor(v, home);
    if (!initialAnchor) check(readHome(home));
    let previous = home;
    let previousIds = new Set<string>();
    const advanced = (view: View, after: XHomeSnapshot, retained?: XHomeSnapshot) => {
        const rows = observe(view);
        if (previous.posts.length) {
            if (!scrolledHome(previous, after).ok) return false;
        } else if (!initialAnchor || !after.forYou || visibleStatusElements(view.nodes).some(e => e.identifier === initialAnchor.identifier)) {
            return false;
        }
        // Use the same visibility bar after the tab strip returns. Just seeing
        // the edge of a new row in the restored viewport is not a page advance.
        return rows.some(({ post, element }) => {
            const id = post.id;
            if (!id || ads.has(id) || byId(view.nodes, id) !== element || previousIds.has(id)
                || retained && !uniquePost(retained.posts, id)) return false;
            const w = cardWindow(view, element.frame);
            return w.visible.h * 2 >= Math.min(element.frame.h, w.bottom - w.top);
        });
    };
    pages.push(home.posts);
    for (let i = 0; i < limit; i++) {
        previous = home;
        previousIds = new Set(visibleStatusElements(v.nodes).map(e => e.identifier));
        const rowsAtRest = observe(v);
        const lead = rowsAtRest.find(r => cardWindow(v, r.element.frame).readable);
        if (dwellMs && lead?.post.id && !ads.has(lead.post.id) && !rowsAtRest[0]?.post.promoted) {
            await s.wait(dwellMs);
            const next = await s.view();
            const resting = homeFromTree(next.nodes, true);
            check(cardStillVisible(resting, lead.post));
            for (const e of visibleStatusElements(next.nodes)) previousIds.add(e.identifier);
            const current = byId(next.nodes, lead.post.id);
            ensure(current && cardWindow(next, current.frame).readable, '停留时帖子已离开可读区域');
            observe(next);
            v = next;
        }
        const { top, bottom } = viewport(v.nodes);
        const chromeHeight = top + Math.max(0, v.screen.height - bottom);
        const leading = visibleStatusElements(v.nodes)[0]?.frame;
        let leadBottom = leading ? leading.y + leading.h : undefined;
        let moved = false;
        for (let j = 0; j < 8; j++) {
            let next = await s.scroll('down', v);
            // X can return a complete tree containing only the selected tabs
            // while it replaces the cells. Observe once; never repeat the input.
            if (!visibleStatusElements(next.nodes).length && homeFromTree(next.nodes).forYou) {
                await s.wait(650);
                next = await s.view();
                ensure(homeFromTree(next.nodes).forYou, '等待时间线内容时丢失了 For You 标签');
            }
            const after = homeFromTree(next.nodes, true);
            const from = visibleStatusElements(v.nodes), to = visibleStatusElements(next.nodes);
            const deltas = from.flatMap(row => {
                const match = byId(to, row.identifier);
                return match && byId(from, row.identifier) === row ? [row.frame.y - match.frame.y] : [];
            });
            if (!after.posts.length) {
                // A full-screen merged cell without a reliable name separator
                // can bridge a single step only with actual overlapping motion.
                ensure(after.forYou && to.some(n => {
                    const old = byId(from, n.identifier);
                    return old && byId(to, n.identifier) === n && n.role === 'text' && n.label && old.label === n.label
                        && old.frame.y - n.frame.y > 4 && old.frame.y - n.frame.y < n.frame.h;
                }), '读不到可见帖子且无连续滚动证据');
            } else check(readHome(after));
            ensure(deltas.some(n => n > 4) || !from.some(p => to.some(n => n.identifier === p.identifier)), '没有观察到向下位移');
            leadBottom = leadBottom !== undefined && deltas.length ? leadBottom - Math.min(...deltas) : undefined;
            v = next;
            if (!after.posts.length) continue;
            home = after;
            const advancedNow = advanced(v, after);
            // Account for the chrome that will return after the reverse AX page.
            if (i === limit - 1 && !homeFromTree(v.nodes).forYou && leadBottom !== undefined
                && leadBottom + chromeHeight > top) continue;
            if (advancedNow) { moved = true; break; }
        }
        ensure(moved, '没有滑到下一条');
        pages.push(home.posts);
    }
    if (!homeFromTree(v.nodes).forYou) {
        // A reverse AX page can undo the advance. Only count the final view.
        const shown = await s.scroll('up', v);
        const final = homeFromTree(shown.nodes);
        check(readHome(final));
        ensure(advanced(shown, final, home), '恢复标签后新帖不再可见');
        pages[pages.length - 1] = final.posts;
        v = shown;
    }
    // A clipped badge can disappear on a later read. Never promote a known
    // ad back into a reading target within the same browse command.
    const ordinary = (p: XAuthorText) => !p.promoted && !!p.id && !ads.has(p.id);
    const layouts = observe(v).filter(row => ordinary(row.post)).map(row => describeCard(v, row));
    const readingPages = pages.map(page => page.filter(ordinary));
    ensure(readingPages.every((page, index) => !index || page.some(p => !readingPages[index - 1].some(prev => prev.id === p.id))),
        '移除识别出的广告后没有新帖');
    return { pages: readingPages, layouts, adsSkipped: ads.size };
}

export async function expandHomeCard(s: PageSession, v: View, target: XAuthorText) {
    const id = target.id!;
    const initial = await s.view();
    const row = stableRow(v, initial, id);
    check(cardStillVisible(homeFromTree(initial.nodes), target));
    ensure(cardWindow(initial, row.element.frame).readable, '标题或正文不在可读区域');
    if (target.truncated) {
        function expandButton(view: View) {
            const { element } = uniqueRow(view, id);
            return one(view.nodes.filter(e => e.role === 'button' && /^(显示更多|展开全文|Show more)$/i.test(e.label)
                && inCard(view, element, e)));
        }
        const first = expandButton(v), expand = expandButton(initial);
        ensure(first?.id && expand && sameAx(first, expand) && selectorFor(v, first) === selectorFor(initial, expand),
            '正文被截断，找不到稳定且归属明确的展开入口');
        const expanded = await s.tap(selectorFor(initial, expand));
        const card = selectCard(homeFromTree(expanded.nodes), id);
        const prefix = target.text.replace(/(?:…|\.\.\.)?\s*(?:显示更多|展开全文|Show more)?$/i, '').trimEnd();
        ensure(card && !card.truncated && card.author === target.author && (!target.handle || sameHandle(card.handle, target.handle))
            && prefix && card.text.startsWith(prefix) && card.text.length > prefix.length, '未读到同一条帖子的完整正文');
        s.trace.push(`expand:home:${id}`);
        return { post: card, expanded: true };
    }
    const layout = describeCard(initial, row);
    if (layout.kind === 'text' && layout.entry === 'row' && !layout.translated && row.element.pid
        && await s.hasVisibleShowMore(initial, row.element)) {
        const expanded = await s.openCaption(v, initial, id);
        ensure(await expandedHomeCard(s, initial, expanded, id, true), '无法确认原卡展开，未补点');
        s.trace.push(`expand:home:${id}`);
        return { post: target, expanded: true };
    }
    return { post: target, expanded: false };
}

export async function dwellOnCard(s: PageSession, v: View, target: XAuthorText, dwellMs: number) {
    const { post: full, expanded } = await expandHomeCard(s, v, target);
    return waitOnCard(s, full, dwellMs, expanded && !target.truncated);
}

async function waitOnCard(s: PageSession, full: XAuthorText, dwellMs: number, checkExpanded = false) {
    const id = full.id!;
    await s.wait(dwellMs);
    const end = await s.view();
    const final = homeFromTree(end.nodes);
    check(cardStillVisible(final, full));
    const card = selectCard(final, id);
    const element = byId(end.nodes, id);
    ensure(element && cardWindow(end, element.frame).readable, '停留结束时帖子已离开可读区域');
    ensure(card && !card.truncated && card.text === full.text && card.author === full.author, '停留结束时正文已变化');
    if (checkExpanded) ensure(!await s.hasVisibleShowMore(end, element), '留读结束时原卡又收起');
    return { post: card, dwellMs };
}

export function anchor(view: View) {
    const back = byId(view.nodes, 'NavigationBackButton');
    const field = one(view.nodes.filter(e => /^(发布你的回复|Post your reply)$/i.test(textOf(e))));
    // An own post can expose the detail footer and action bar without the
    // persistent reply placeholder (X 12.46 labels that shelf "添加另一个帖子").
    // The footer is a detail-only, view-lifetime anchor; it is not an input
    // selector and is used only to prove that the stack stayed unchanged.
    const stable = field ?? byId(view.nodes, 'TweetDetailsFooter') ?? byId(view.nodes, 'StatusReplyButton');
    ensure(back?.id && stable?.id && detailPage(view.nodes), '无法验证详情视图栈');
    return `${back.id}:${stable.id}`;
}

// A tall promoted row can be the only common visible content during one
// scroll. It must move as a unit in the expected direction on the same stack.
// It remains excluded from comments, targets and parent proofs.
function movedPromotedRow(before: View, after: View, direction: 'up' | 'down') {
    const rows = statusRows(after.nodes);
    return statusRows(before.nodes).some(({ post, element }) => {
        if (!post.promoted || !post.id || !post.text || byId(before.nodes, post.id) !== element) return false;
        const next = one(rows.filter(row => row.post.id === post.id));
        if (!next?.post.promoted || byId(after.nodes, post.id) !== next.element
            || post.author !== next.post.author || post.text !== next.post.text) return false;
        const a = element.frame, b = next.element.frame;
        const delta = direction === 'down' ? a.y - b.y : b.y - a.y;
        // Native page scrolls move the viewport, not one row. A row can cross
        // from the bottom to the top by more than its own height (606 vs 501 pt).
        const from = viewport(before.nodes), to = viewport(after.nodes);
        const page = Math.min(before.screen.height, after.screen.height, from.bottom - from.top, to.bottom - to.top);
        return Math.abs(a.x - b.x) < 1 && Math.abs(a.w - b.w) < 1 && Math.abs(a.h - b.h) < 1
            && delta > 3 && delta < page && (delta < a.h || element.label === next.element.label);
    });
}

/** An AX object id is only a view-lifetime anchor, never a status id. */
export function continued(before: Detail, view: View, scroll?: 'up' | 'down'): Detail {
    ensure(anchor(view) === before.anchor, '详情视图栈已更换');
    const snapshot = otherPostFromTree(view.nodes, 'continued');
    if (snapshot.post) {
        ensure(sameHandle(before.target.handle, snapshot.post.handle) && snapshot.post.text === before.target.text
            && snapshot.post.author === before.target.author && (!snapshot.post.id || snapshot.post.id === before.target.id), '前后不是同一条帖子');
    } else {
        const overlap = before.view.nodes.some(n => n.id && ['TweetDetailsFooter', 'AttachmentContainerView'].includes(n.identifier)
            && byId(view.nodes, n.identifier)?.id === n.id) || before.snapshot.comments.some(p => p.id && uniquePost(snapshot.comments, p.id));
        ensure(overlap || (scroll && movedPromotedRow(before.view, view, scroll)), '主帖离屏且无连续内容锚点');
    }
    snapshot.post = before.target;
    if (!snapshot.post || !postAuthorControl(view.nodes)) snapshot.follow = before.snapshot.follow;
    return { ...before, view, snapshot };
}

function resolveDetail(view: View, source: XHomeSnapshot | XProfileSnapshot | XOtherPostSnapshot, target: XAuthorText,
    expectedHandle?: string): Detail {
    const snapshot = otherPostFromTree(view.nodes);
    const root = snapshot.post;
    ensure(root?.handle && target.id && root.author === target.author, '未读到指定主帖作者');
    ensure(!expectedHandle || sameHandle(expectedHandle, root.handle), '目标作者与指定 handle 不符');
    // Compare in the source representation, but return the actual detail text.
    const delimited = root.text === `${target.text}。` || root.text === `${target.text}.`;
    const projected = delimited ? { ...root, text: target.text } : root;
    const evidence = { source, continuous: true, expectedHandle };
    check(openedPost({ page: snapshot.page, post: projected }, target, evidence));
    const post = { ...root, id: target.id };
    snapshot.post = post;
    return { view, snapshot, target: post, anchor: anchor(view) };
}

// Returning from the account drawer can move a pinned header underneath
// the tab strip. Only a still-present row can be revealed. A missing card
// after Back must remain a failure, not trigger a search for a substitute.
export async function revealHomeCard(s: PageSession, v: View, id: string): Promise<View> {
    const row = uniqueRow(v, id);
    const eligible = (view: View, r: typeof row) => {
        const l = describeCard(view, r);
        return l.clippedTop && !l.clippedBottom && l.kind === 'text' && !l.translated
            && !r.post.truncated && r.post.text.trim() && r.element.role === 'text'
            && selectCard(homeFromTree(view.nodes), id) && scrollAnchor(view) === r.element;
    };
    if (!eligible(v, row)) return v;
    const fresh = await s.view();
    const current = stableRow(v, fresh, id);
    ensure(eligible(fresh, current), '原卡或滚动入口已变化');
    const next = await s.scroll('up', fresh);
    const exposed = uniqueRow(next, id);
    const layout = describeCard(next, exposed);
    const a = current.element.frame, b = exposed.element.frame;
    ensure(current.element.pid && current.element.pid === exposed.element.pid && b.y > a.y + 3
        && Math.abs(a.h - b.h) < 1 && Math.abs(a.w - b.w) < 1 && Math.abs(a.x - b.x) < 1
        && layout.kind === 'text' && layout.entry !== 'none' && !layout.clippedTop && !layout.clippedBottom
        && exposed.post.author === row.post.author && exposed.post.text === row.post.text, '上滚后未完整露出同一原卡');
    check(cardStillVisible(homeFromTree(next.nodes), row.post));
    s.trace.push(`reveal:home:${id}`);
    return next;
}

export function assertProfileStack(before: View, after: View) {
    const original = byId(before.nodes, 'NavigationBackButton');
    const current = byId(after.nodes, 'NavigationBackButton');
    ensure(original?.id && current?.id === original.id && current.pid === original.pid, '个人页返回栈已变化');
}

export function verifiedSelf(v: View, actor: string) {
    const snapshot = profileFromTree(v.nodes);
    ensure(snapshot.page === 'profile' && snapshot.editProfile && sameHandle(snapshot.handle, actor)
        && one(v.nodes.filter(n => n.role === 'button' && n.selected && /^(帖子|Posts)$/i.test(n.label))), '无法确认本账号的帖子页');
    return snapshot;
}

/** Explicit readback route, not the profile of whichever author is in the feed. */
export async function selfProfile(s: PageSession, v: View, source?: 'home' | 'drawer') {
    const actor = s.options.expectedHandle;
    ensure(sameHandle(actor, actor), '缺少本机绑定账号');
    const start = currentPage(v.nodes);
    ensure(source === 'drawer' ? start.page === 'drawer' : start.page === 'home' && start.tab === 'forYou', '本人资料入口与当前页面不符');
    const drawer = source === 'drawer' ? v : await s.tap(selectorFor(v, byId(v.nodes, 'NavigationBarDashButton')), 'drawer');
    function entry({ nodes }: View) {
        ensure(currentPage(nodes).page === 'drawer' && sameHandle(accountFromDrawer(nodes), actor)
            && !nodes.some(n => n.focused || n.role === 'keyboard') && byId(nodes, 'Timelines_tab')
            && !byId(nodes, 'NavigationBackButton'), '无法核对侧栏登录账号');
        const button = one(nodes.filter(n => n.role === 'button' && /^(个人资料|Profile)$/i.test(n.label)));
        ensure(button?.id, '侧栏个人资料入口不唯一');
        return button;
    }
    const first = entry(drawer);
    const selector = selectorFor(drawer, first);
    // Only the explicit current-page command can start mid-route. Keep the
    // legacy publication readback on its existing sequence of observations.
    if (source) {
        const fresh = await s.view('drawer');
        const button = entry(fresh);
        ensure(sameAx(first, button) && selector === selectorFor(fresh, button), '侧栏个人资料入口已变化');
    }
    const page = await s.tap(selector);
    verifiedSelf(page, actor);
    s.trace.push('profile:self');
    return page;
}

export async function openOwnDetail(s: PageSession, v: View, id: string) {
    const actor = s.options.expectedHandle;
    const prior = verifiedSelf(v, actor);
    const fresh = await s.view();
    const profile = verifiedSelf(fresh, actor);
    assertProfileStack(v, fresh);
    stableRow(v, fresh, id);
    const target = selectProfilePost(profile, id);
    ensure(target && selectProfilePost(prior, id), '本人资料中没有唯一的指定原帖');
    s.trace.push(`profile:self:status:${id}`);
    const view = await s.openCaption(v, fresh, id, true);
    const result = resolveDetail(view, profile, target, actor);
    s.trace.push(`detail:self:${id}`);
    return result;
}

type OpenDetailOptions = { allowTranslatedText?: boolean; expandHomeText?: boolean };

async function expandedHomeCard(s: PageSession, before: View, after: View, id: string, markerSeen = false) {
    if (!selectCard(homeFromTree(after.nodes), id)) return false;
    const a = uniqueRow(before, id), b = uniqueRow(after, id);
    const sameCard = a.element.pid && a.element.pid === b.element.pid && a.post.author === b.post.author
        && a.post.text === b.post.text && a.post.handle === b.post.handle;
    if (!sameCard) return false;
    const from = a.element.frame, to = b.element.frame;
    const grewInPlace = Math.abs(from.x - to.x) <= 1 && Math.abs(from.y - to.y) <= 3
        && Math.abs(from.w - to.w) <= 1 && to.h > from.h + 5;
    if (!grewInPlace || ![describeCard(before, a), describeCard(after, b)].every(card => card.entry === 'row'
        && card.kind === 'text' && !card.translated && !card.clippedTop && !card.clippedBottom)) return false;
    return (markerSeen || await s.hasVisibleShowMore(before, a.element)) && !await s.hasVisibleShowMore(after, b.element);
}

// A focused detail often has no native status ID. Only the worker that witnessed
// the row transition can bind it to the next task. No screenshot or selector is kept.
const detailLandings = new WeakMap<object, { id: string; thread: boolean; stamp: string; at: number }>();

function detailStamp(s: PageSession, view: View) {
    const author = postAuthorControl(view.nodes), back = byId(view.nodes, 'NavigationBackButton');
    const post = otherPostFromTree(view.nodes).post;
    if (!author?.pid || !author.id || back?.pid !== author.pid || !post?.handle || post.truncated || post.promoted) return;
    let stack: string;
    try { stack = anchor(view); } catch { return; }
    return createHash('sha256').update(JSON.stringify([s.options.appVersion, s.options.expectedHandle,
        view.screen, stack, author.pid, author.id, author.parent, author.frame, post])).digest('hex');
}

export function assertDetailLandingStable(s: PageSession, before: View, fresh: View) {
    const stamp = detailStamp(s, before);
    ensure(stamp && stamp === detailStamp(s, fresh), '当前详情来源已变化，已停止操作');
}

export function takeDetailLanding(s: PageSession, d: Detail, id: string, thread: boolean) {
    s.requireSubmit();
    const key = s.options.detailVisit, proof = key && detailLandings.get(key);
    if (key) detailLandings.delete(key);
    const age = proof && s.now() - proof.at;
    ensure(proof && age !== undefined && age >= 0 && age <= 60000 && !s.diagnostics.sentCount
        && proof.id === id && proof.thread === thread && proof.stamp === detailStamp(s, d.view)
        && (!d.target.id || d.target.id === proof.id), '当前详情缺少同一设备会话的有效来源，已停止操作');
    const target = { ...d.target, id: proof.id };
    const detail = { ...d, target, snapshot: { ...d.snapshot, post: target } };
    assertOther(s, detail);
    return detail;
}

export async function skipFoldedCard(s: PageSession, before: View, fresh: View, id: string) {
    const hasMarker = (view: View) => {
        const row = uniqueRow(view, id);
        return row.post.truncated || view.nodes.some(n => n.role === 'button'
            && /^(显示更多|展开全文|Show more)$/i.test(n.label) && inCard(view, row.element, n));
    };
    if (hasMarker(before) || hasMarker(fresh) || await s.hasVisibleShowMore(fresh, uniqueRow(fresh, id).element)) {
        return { noop: '已跳过折叠帖', evidence: { postId: id, skipped: 'folded' } };
    }
}

type CurrentCardRequest = { action: 'open'; handle?: string; profile?: XProfileSnapshot }
    | { action: 'thread'; handle?: string; detail: Detail; checkLike?: boolean } | { action: 'dwell'; dwellMs: number };

// Keep the underlying View local, never in a page report.
export async function readCurrentCard(s: PageSession, v: View, card: XAuthorText, request: CurrentCardRequest) {
    const result = await visitCurrentCard(s, v, card, request);
    return 'landed' in result ? { evidence: result.evidence } : result;
}

// An AX row without a handle cannot rule out a self-like. Inspect that exact
// status once, then require the original stack and row again. No ancestor search.
export async function verifyFlattenedComment(s: PageSession, source: Detail, row: XAuthorText, expected?: string) {
    const id = row.id!;
    const result = await visitCurrentCard(s, source.view, row, { action: 'thread', detail: source, checkLike: true });
    if ('noop' in result && result.noop) return { skipped: { noop: result.noop, evidence: result.evidence } };
    ensure('landed' in result && result.landed, '没有打开指定评论');
    const child = result.landed, handle = otherPostFromTree(child.nodes).post?.handle;
    ensure(handle && !sameHandle(handle, s.options.expectedHandle) && (!expected || sameHandle(handle, expected)),
        '评论详情不是指定的他人账号，未点赞');
    const fresh = await s.view();
    assertDetailLandingStable(s, child, fresh);
    const returned = await back(s, fresh);
    assertDetailLandingStable(s, source.view, returned);
    stableRow(source.view, returned, id);
    ensure(rowLikeAction(source.view, id) === rowLikeAction(returned, id), '返回时点赞状态已变化');
    s.trace.push(`comment:author-checked:${id}`);
    return { handle, source: continued(source, returned) };
}

// Read back the exact profile row that opened the submitted editor. Never
// retry the press or use this read-only landing to authorize another action.
export async function openPublishedProfileCard(s: PageSession, v: View, profile: XProfileSnapshot, original: XAuthorText, handle: string) {
    const card = original.id && selectProfilePost(profile, original.id);
    ensure(s.submitted && !s.inputUncertain && card && samePost(card, original) && card.author === original.author
        && card.text === original.text && sameHandle(profile.handle, handle), '发布后未回到同一作者的原卡');
    const result = await visitCurrentCard(s, v, card, { action: 'open', profile, handle });
    ensure('landed' in result && result.landed, '未进入原帖详情');
    const root = otherPostFromTree(result.landed.nodes).post;
    // A merged quote exposes the embedded status first, then the outer body.
    // Match the whole trailing body, never an arbitrary substring of the quote.
    if (root?.text && /^已验证 引用了\s+\S/u.test(card.text) && card.text.endsWith(` ${root.text}`)) {
        const outer = { ...card, text: root.text };
        const posts = profile.posts?.map(p => p.id === card.id ? outer : p);
        return resolveDetail(result.landed, { ...profile, posts }, outer, handle);
    }
    return resolveDetail(result.landed, profile, card, handle);
}

// Only a newly created row can be a candidate. The list may append a ticking age;
// it is never accepted as the final text or as proof of authorship.
export async function openPublishedComment(s: PageSession, d: Detail, candidate: XAuthorText, text: string) {
    ensure(s.submitted && candidate.id, '没有已提交的评论');
    const result = await visitCurrentCard(s, d.view, candidate, { action: 'thread', handle: s.options.expectedHandle, detail: d }, text);
    ensure('landed' in result && result.landed, '未进入新评论详情');
    return resolveDetail(result.landed, d.snapshot, candidate, s.options.expectedHandle);
}

// A home Press can resize the row instead of navigating. Require the same two
// native rows, with the next one displaced by exactly the increase in height.
function grewInPlace(before: View, after: View, id: string) {
    const home = homeFromTree(after.nodes);
    if (!home.forYou || !selectCard(home, id)) return false;
    const rows = visibleStatusElements(before.nodes), index = rows.findIndex(n => n.identifier === id);
    const old = rows[index], below = rows[index + 1];
    if (!old?.id || !below?.id || old.pid !== below.pid || byId(before.nodes, below.identifier) !== below) return false;
    const row = byId(after.nodes, id), peer = byId(after.nodes, below.identifier);
    const visible = visibleStatusElements(after.nodes);
    if (!row || !peer || !cardWindow(after, row.frame).readable || visible[index] !== row || visible[index + 1] !== peer) return false;
    const delta = row.frame.h - old.frame.h;
    return delta > 4 && Math.abs(below.frame.y - old.frame.y - old.frame.h) <= .5
        && sameAx(row, { ...old, frame: { ...old.frame, h: row.frame.h } })
        && sameAx(peer, { ...below, frame: { ...below.frame, y: below.frame.y + delta } });
}

// A header can prove a read-only navigation, not the body, a native detail
// status ID, or a source for a later write. Do not relax rootFromTree().
async function profileHeaderLanding(s: PageSession, source: View, landed: View, card: XAuthorText, expected: string) {
    const id = card.id!, prior = byId(source.nodes, 'NavigationBackButton');
    const back = byId(landed.nodes, 'NavigationBackButton'), author = postAuthorControl(landed.nodes);
    const handle = author && handleOf(author), name = author && postAuthorName(author);
    ensure(prior?.id && back?.id && back.id !== prior.id && author?.id && author.enabled && author.pid
        && author.pid === prior.pid && author.pid === back.pid && author.pid === uniqueRow(source, id).element.pid
        && handle && sameHandle(handle, expected) && (author.label.match(/@/g) ?? []).length === 1
        && name === card.author && (!card.handle || sameHandle(handle, card.handle)), '未确认独立详情页的作者');
    const stack = anchor(landed), confirmed = await s.view();
    const again = postAuthorControl(confirmed.nodes), nav = byId(confirmed.nodes, 'NavigationBackButton');
    ensure(again && sameAx(author, again) && nav && sameAx(back, nav) && anchor(confirmed) === stack
        && [landed, confirmed].every(v => !v.nodes.some(n => visible(n) && n.identifier === id)), '详情作者或落点已变化，未补点');
    return { evidence: { page: 'post', sourcePostId: id, author: name, handle, bodyAvailable: false } };
}

async function visitCurrentCard(s: PageSession, v: View, card: XAuthorText, request: CurrentCardRequest, publishedText?: string) {
    const id = card.id!;
    const fresh = await s.view();
    const profile = request.action === 'open' && request.profile;
    const detail = request.action === 'thread' && request.detail;
    if (detail) {
        const source = otherPostFromTree(fresh.nodes);
        ensure(anchor(fresh) === detail.anchor && source.post && sameHandle(source.post.handle, detail.target.handle)
            && source.post.author === detail.target.author && uniquePost(source.comments, id), '评论已离开原帖或归属不明');
    } else if (profile) {
        assertProfileStack(v, fresh);
        const next = profile.editProfile ? verifiedSelf(fresh, s.options.expectedHandle) : profileFromTree(fresh.nodes);
        if (!profile.editProfile) check(openedOtherProfile(next, profile.handle!));
        ensure(selectProfilePost(next, id), '指定帖子已离开资料页');
    } else ensure(selectCard(homeFromTree(fresh.nodes), id), '指定卡片已离开推荐页');
    const before = uniqueRow(v, id), row = uniqueRow(fresh, id);
    ensure(before.element.pid === row.element.pid && sameFrame(before.element, row.element)
        && before.post.author === row.post.author && before.post.handle === row.post.handle, '指定卡片已移动或作者变化');
    if (profile && s.submitted) stableRow(v, fresh, id);
    if (request.action === 'thread' && request.checkLike) {
        assertDetailLandingStable(s, v, fresh);
        stableRow(v, fresh, id);
        ensure(rowLikeAction(v, id) === rowLikeAction(fresh, id), '评论点赞状态已变化');
    }
    if (publishedText !== undefined) {
        ensure(detail && [before, row].every(r => samePostBody(r.post, { text: publishedText })), '新评论候选正文已变化');
        continued(detail, fresh);
    }
    const area = cardWindow(fresh, row.element.frame);
    ensure(area.readable, '标题或正文不在可读区域');
    const skipped = await skipFoldedCard(s, v, fresh, id);
    if (skipped) return skipped;
    if (request.action === 'dwell') {
        check(cardStillVisible(homeFromTree(fresh.nodes), card));
        return { evidence: await waitOnCard(s, card, request.dwellMs) };
    }
    // A read-only landing is not a Detail or an actor proof for a later write.
    actorProofs.delete(s);
    const a = resolveCaption(v, before, 'currentRead'), b = resolveCaption(fresh, row, 'currentRead');
    ensure(a.selector && b.selector && a.selector === b.selector && a.layout.kind === b.layout.kind,
        b.layout.unavailable ?? '卡片布局或入口已变化');
    const landed = profile && profile.editProfile ? await s.readOwnPost(await s.tap(b.selector, 'own-post'))
        : await s.tap(b.selector, 'opened');
    if (isVideoPlayer(landed.nodes)) {
        const restored = await exitPlayer(s, landed);
        if (detail) continued(detail, restored);
        else if (profile) assertProfileStack(fresh, restored);
        else ensure(selectCard(homeFromTree(restored.nodes), id), '退出播放器后未回到原卡');
        throw new Error('误入播放器，已退出，未补点');
    }
    if (request.action === 'open' && !profile && !s.submitted && b.layout.entry === 'row'
        && sameAx(before.element, row.element) && grewInPlace(fresh, landed, id)) {
        const confirmed = await s.view();
        ensure(grewInPlace(fresh, confirmed, id) && sameAx(uniqueRow(landed, id).element, uniqueRow(confirmed, id).element),
            '未确认原卡仍在首页，未补点');
        return { noop: '原卡在首页变高，未进入详情', evidence: { page: 'home', tab: 'forYou', skipped: 'stayedOnCard', postId: id } };
    }
    if (detail) ensure(anchor(landed) !== detail.anchor, '未进入独立评论线程');
    const root = otherPostFromTree(landed.nodes).post;
    if (!root && profile && !profile.editProfile && !s.submitted && request.action === 'open' && request.handle
        && sameAx(before.element, row.element) && currentPage(landed.nodes).page === 'post') {
        return profileHeaderLanding(s, fresh, landed, card, request.handle);
    }
    // X can join the badge to the home display name. Never normalize names globally:
    // only a handle-free read can use this format, so no actor or detail proof is issued.
    const inlineBadge = root && request.action === 'open' && !profile && !request.handle && !card.handle
        && card.author === `${root.author} 已验证` && row.element.label.startsWith(`${card.author}。 `)
        && before.element.id && sameAx(before.element, row.element) && row.element.pid === postAuthorControl(landed.nodes)?.pid;
    ensure(root && (root.author === card.author || inlineBadge) && root.handle && /^@?[A-Za-z0-9_]{1,15}$/.test(root.handle)
        && (!card.handle || sameHandle(root.handle, card.handle)) && (!request.handle || sameHandle(root.handle, request.handle))
        && (!root.id || root.id === id), '未进入指定作者的帖子详情，未补点');
    const visit = s.options.detailVisit;
    if (visit && request.handle && !(profile && profile.editProfile) && s.recoveryAllowsContinuation
        && s.diagnostics.sentCount === 1 && s.diagnostics.input === 'sent'
        && before.post.text === row.post.text && row.element.pid === postAuthorControl(landed.nodes)?.pid) {
        const stamp = detailStamp(s, landed);
        if (stamp) detailLandings.set(visit, { id, thread: !!detail, stamp, at: s.now() });
    }
    const fromHome = request.action === 'open' && !profile && before.post.text === row.post.text;
    if (request.handle) advanceActor(s, v, fresh, landed, fromHome ? id : undefined);
    s.trace.push(`${detail ? 'thread' : 'detail'}:${id}`);
    return { evidence: { ...root, id }, landed };
}

export async function openDetail(s: PageSession, v: View, id: string, handle?: string, profile?: XProfileSnapshot,
    options: OpenDetailOptions = {}) {
    const proof = takeActor(s);
    const { allowTranslatedText, expandHomeText } = options;
    const fresh = await s.view();
    stableRow(v, fresh, id);
    const source = profile ? profileFromTree(fresh.nodes) : homeFromTree(fresh.nodes);
    if (profile) {
        assertProfileStack(v, fresh);
        check(openedOtherProfile(source as XProfileSnapshot, profile.handle!));
    }
    const target = 'forYou' in source ? selectCard(source, id) : selectProfilePost(source, id);
    ensure(target, '来源页没有指定的可操作帖子');
    let view = await s.openCaption(v, fresh, id, false, allowTranslatedText ? handle ?? target.handle : undefined);
    // The first native Press may expand a visually truncated merged row in
    // place. Only this demonstrated transition permits one further open.
    if (!profile && expandHomeText && await expandedHomeCard(s, fresh, view, id)) {
        const expanded = await s.view();
        ensure(selectCard(homeFromTree(expanded.nodes), id), '展开后已不在推荐首页原卡');
        stableRow(view, expanded, id);
        s.trace.push(`expand:home:${id}`);
        view = await s.openCaption(view, expanded, id);
    }
    if (isVideoPlayer(view.nodes)) {
        const restored = await exitPlayer(s, view);
        if (profile) check(returnedToProfile(profile, profileFromTree(restored.nodes), 'back'));
        else check(cardStillVisible(homeFromTree(restored.nodes), target));
        throw new Error('点到了视频播放器，不是帖子详情；已关闭并复核来源');
    }
    ensure(detailPage(view.nodes), '原生操作后未进入帖子详情；未补点');
    const detail = resolveDetail(view, source, target, handle);
    if (proof?.view === v && !profile) actorProofs.set(s, { ...proof, view: detail.view, count: s.diagnostics.sentCount });
    s.trace.push(`detail:${id}`);
    return detail;
}

export async function exitPlayer(s: PageSession, v: View) {
    const close = byId(v.nodes, 'CloseButton');
    ensure(currentPage(v.nodes).page === 'player' && close?.id && selectorFor(v, close) === 'id=CloseButton', '未确认全屏视频播放器');
    const fresh = await s.view('opened');
    const button = byId(fresh.nodes, 'CloseButton');
    ensure(currentPage(fresh.nodes).page === 'player' && button && sameAx(close, button), '视频播放器已变化');
    const landed = await s.tap(selectorFor(fresh, button));
    const page = currentPage(landed.nodes);
    ensure(['home', 'post', 'profile'].includes(page.page), '未确认播放器退出后的页面，不补点');
    s.trace.push(`player:exit:${page.page}`);
    return landed;
}

function hiddenBack(v: View) {
    // On the calibrated X layout the collapsed bar still reports its button
    // as on-screen, but at y=13 under the system clock instead of y=67.
    const button = byId(v.nodes, 'NavigationBackButton');
    return !!button && button.frame.y < v.screen.height * .06;
}
export async function back(s: PageSession, v: View, confirmedProfile = false) {
    ensure(!hiddenBack(v), '返回键被状态栏遮挡');
    const nav = byId(v.nodes, 'NavigationBackButton');
    const banner = one(v.nodes.filter(n => n.role === 'button' && /^(横幅照片|Banner photo|Header photo)$/i.test(n.label)
        && n.frame.x === 0 && (n.frame.y === 0 || confirmedProfile && n.frame.y < 0)
        && n.frame.w === v.screen.width && n.frame.h < v.screen.height * .25));
    if (nav && banner && containsControl(banner, nav) && (confirmedProfile || profileFromTree(v.nodes).page === 'profile')
        && await visibleProfileBack(v, nav.frame)) {
        return s.tap(selectorFor({ ...v, nodes: v.nodes.filter(n => n !== banner) }, nav));
    }
    return s.tap(selectorFor(v, nav));
}
async function leaveDetail(s: PageSession, d: Detail) {
    let current = continued(d, await s.view());
    if (hiddenBack(current.view)) {
        current = continued(current, await s.scroll('up', current.view), 'up');
        ensure(!hiddenBack(current.view) && byId(current.view.nodes, 'NavigationBackButton'), '返回键未露出');
        s.trace.push(`back:revealed:${d.target.id}`);
    }
    const view = await back(s, current.view);
    // In a long thread Back can scroll from the replies to the root instead
    // of popping the page. Never press again on an unchanged or unknown page.
    if (!current.snapshot.comments.length || postAuthorControl(current.view.nodes)
        || !otherPostFromTree(view.nodes).post) return view;
    const top = continued(current, view);
    s.trace.push(`back:top:${d.target.id}`);
    const stable = await s.view();
    if (!otherPostFromTree(stable.nodes).post) return stable;
    return back(s, continued(top, stable).view);
}
// A single terminal stop can be the AX separator. Do not trim or translate either body.
export function matchesSourceCard(card: Pick<XAuthorText, 'author' | 'text' | 'handle' | 'truncated' | 'promoted'>, root: XAuthorText) {
    return !card.promoted && !card.truncated && card.author === root.author && (!card.handle || sameHandle(card.handle, root.handle))
        && samePostBody(card, root);
}

export async function backHome(s: PageSession, d: Detail) {
    const view = await leaveDetail(s, d);
    const home = homeFromTree(view.nodes);
    check(backOnHome(home));
    const card = selectCard(home, d.target.id!);
    ensure(card && matchesSourceCard(card, d.target), '已回到首页但没有原帖');
    s.trace.push(`back:home:${d.target.id}`);
    return view;
}

export async function seek(s: PageSession, d: Detail, found: (v: Detail) => boolean, limit = 6) {
    for (let i = 0; !found(d); i++) {
        ensure(i < limit, '滚动上限内没有找到指定目标');
        const next = continued(d, await s.scroll('down', d.view), 'down');
        const moved = d.view.nodes.some(n => {
            if (!n.identifier || !/^(?:\d+|AttachmentContainerView|TweetDetailsFooter)$/.test(n.identifier)) return false;
            const other = byId(next.view.nodes, n.identifier);
            return other && n.frame.y - other.frame.y > 3;
        });
        ensure(moved, '评论没有往下走或已到末尾');
        d = next;
    }
    return d;
}
export async function comments(s: PageSession, d: Detail, limit = 1) {
    const first = await seek(s, d, x => !!x.snapshot.commentsState || x.snapshot.comments.length > 0);
    const initial = readComments(first.snapshot, s.options.expectedHandle);
    if (!initial.ok) throw new Error(initial.reason);
    const seen = new Map(initial.comments.map(p => [p.id, p]));
    s.trace.push(`comments:initial:${initial.comments.length}`);
    let current = first;
    for (let i = 0; i < limit && !current.snapshot.commentsState; i++) {
        const next = await seek(s, current, x => !!x.snapshot.commentsState || x.snapshot.comments.some(p => !seen.has(p.id)));
        const list = readComments(next.snapshot, s.options.expectedHandle);
        if (!list.ok) throw new Error(list.reason);
        const added = list.comments.filter(p => p.id && !seen.has(p.id));
        if (!list.state || added.length) check(scrolledComments(current.snapshot, next.snapshot, s.options.expectedHandle));
        if (added.length) s.trace.push(`comments:new:${added[0].id}`);
        for (const p of list.comments) seen.set(p.id, p);
        current = next;
    }
    return { current, records: [...seen.values()], state: current.snapshot.commentsState ?? 'more' };
}
export async function atComment(s: PageSession, d: Detail, id: string) {
    return seek(s, d, x => {
        const p = uniquePost(x.snapshot.comments, id), node = byId(x.view.nodes, id);
        return !!p && !!node && cardWindow(x.view, node.frame).readable;
    });
}
async function enterComment(s: PageSession, d: Detail, id: string, handle: string) {
    const current = continued(d, await s.view());
    stableRow(d.view, current.view, id);
    const parent = uniquePost(current.snapshot.comments, id);
    ensure(parent && (!parent.handle || sameHandle(parent.handle, handle)), '没有找到指定评论或作者不符');
    const v = await s.openCaption(d.view, current.view, id);
    if (isVideoPlayer(v.nodes)) {
        const restored = continued(current, await exitPlayer(s, v));
        ensure(uniquePost(restored.snapshot.comments, id), '关闭播放器后未找到原评论');
        throw new Error('评论打开了播放器，不是独立线程；已关闭并复核来源');
    }
    ensure(anchor(v) !== current.anchor, '未进入独立评论线程');
    return { v, current, parent };
}

// A new session can prove which visible row it opened, not the unseen parent's ID.
// Do not return a writable Detail or weaken the parent checks in openComment.
export async function openVisibleThread(s: PageSession, d: Detail, id: string, handle?: string) {
    const comment = uniquePost(d.snapshot.comments, id);
    ensure(comment && (!handle || !comment.handle || sameHandle(handle, comment.handle)), '指定评论未露出或作者不符');
    return readCurrentCard(s, d.view, comment, { action: 'thread', handle, detail: d });
}

export async function openComment(s: PageSession, d: Detail, id: string, handle: string) {
    const { v, current, parent } = await enterComment(s, d, id, handle);
    const thread = resolveDetail(v, current.snapshot, parent, handle);
    s.trace.push(`thread:${id}`);
    return thread;
}
export async function profile(s: PageSession, d: Detail, handle: string, commentId?: string, direct = false): Promise<Visit> {
    if (commentId && !direct) d = await atComment(s, d, commentId);
    const proof = takeActor(s);
    if (direct && commentId) ensure(uniquePost(d.snapshot.comments, commentId), '指定评论未露出或归属不明');
    const current = continued(d, await s.view());
    const comment = commentId ? uniquePost(current.snapshot.comments, commentId) : null;
    ensure(!sameHandle(handle, s.options.expectedHandle), '这是自己的主页');
    let view: View, thread: Detail | undefined;
    if (commentId) {
        ensure(comment && (!comment.handle || sameHandle(comment.handle, handle)), '没有找到指定评论或作者不符');
        const { element } = stableRow(d.view, current.view, commentId);
        if (current.view.nodes.some(n => n.identifier === 'StatusAvatarButton' && containsControl(element, n))) {
            view = await s.tap(cardControl(current.view, commentId, 'avatar').selector);
        } else if (hasRowAction(d.view, commentId, 'profile')) {
            view = await s.openRowAction(d.view, current.view, commentId, 'profile');
        } else {
            // No avatar or named action. Enter this exact thread first, then
            // use its real author button. This route has one extra Back.
            ensure(!direct, '评论没有可归属的作者直达入口，未绕行线程');
            thread = await openComment(s, current, commentId, handle);
            view = await s.tap(selectorFor(thread.view, postAuthorControl(thread.view.nodes)));
        }
    } else {
        ensure(sameHandle(current.target.handle, handle), '不是指定主帖作者');
        const author = postAuthorControl(current.view.nodes);
        if (direct) {
            const first = postAuthorControl(d.view.nodes);
            ensure(first?.id && author && sameAx(first, author), '主帖作者入口已变化');
        }
        view = await s.tap(selectorFor(current.view, author));
    }
    const snapshot = profileFromTree(view.nodes);
    check(openedOtherProfile(snapshot, handle));
    s.trace.push(`profile:${commentId ?? d.target.id}`);
    if (direct) advanceActor(s, d.view, current.view, view);
    if (proof?.view === d.view && !thread) actorProofs.set(s, { ...proof, view, count: s.diagnostics.sentCount });
    return { view, snapshot, source: current, comment: comment ?? undefined, thread };
}
// Only an in-flight read-only journey can carry the verified profile handle
// past the collapsed header; a standalone tree still cannot identify it.
type ProfileContext = Pick<Visit, 'view' | 'snapshot'>;
function profilePostsTab(v: View) {
    return one(v.nodes.filter(n => n.role === 'button' && visible(n) && n.selected && /^(帖子|Posts)$/i.test(n.label)));
}

function profilePostsOnVisit(visit: ProfileContext, v: View) {
    assertProfileStack(visit.view, v);
    const nav = byId(v.nodes, 'NavigationBackButton');
    const tab = profilePostsTab(v);
    const snapshot = profileFromTree(v.nodes);
    const compact = compactProfileHeader(v.nodes);
    ensure(nav?.pid && tab?.pid === nav.pid && (!snapshot.editProfile || visit.snapshot.editProfile) && !detailPage(v.nodes) && !isVideoPlayer(v.nodes)
        && v.screen.width === visit.view.screen.width && v.screen.height === visit.view.screen.height, '不在同一资料页的帖子标签');
    if (byId(v.nodes, 'ProfileHeaderSubtitle')) {
        ensure(snapshot.editProfile === visit.snapshot.editProfile && sameHandle(snapshot.handle, visit.snapshot.handle), '资料页账号发生变化');
    } else {
        ensure(compact?.pid === nav.pid && visible(compact), '未读到同一资料页的收起标题');
    }
    return { tab, snapshot: { ...visit.snapshot, follow: snapshot.follow, posts: statusRows(v.nodes).map(r => r.post) } };
}

function profileJourneyTarget(v: View, list: ReturnType<typeof profilePostsOnVisit>, id: string) {
    const row = statusRows(v.nodes).find(r => r.post.id === id);
    const target = selectProfilePost(list.snapshot, id);
    if (row && target && row.element.frame.y >= list.tab.frame.y + list.tab.frame.h - 1
        && describeCard(v, row).entry !== 'none') return { row, target };
}

export async function dragProfileList(s: PageSession, current: View, direction: 'up' | 'down') {
    const tab = profilePostsTab(current);
    ensure(tab?.pid && tab.pid === byId(current.nodes, 'NavigationBackButton')?.pid, '没有同进程的资料页帖子标签');
    const drag = s.phone.dragProfilePosts?.bind(s.phone);
    const bounds = viewport(current.nodes);
    const ceiling = Math.floor(Math.min(bounds.bottom - 25, current.screen.height * .87));
    const x = Math.round(current.screen.width / 2);
    // A merged quote can fill the gap below the tab strip without being
    // a usable row for previousProfile's direction check.
    const rows = direction === 'down' ? visibleStatusElements(current.nodes)
        : statusRows(current.nodes).filter(({ element, post }) => !post.promoted
            && byId(current.nodes, element.identifier) === element).map(r => r.element);
    const bands = rows.flatMap(({ frame, pid }) => {
        const top = Math.ceil(Math.max(bounds.top + 18, frame.y + 12));
        const bottom = Math.floor(Math.min(ceiling, frame.y + frame.h - 12));
        return pid === tab.pid && frame.x < x && x < frame.x + frame.w && top < bottom ? [{ top, bottom }] : [];
    });
    const lower = Math.max(0, ...bands.map(b => b.bottom));
    // Equal drags moved the list by 82–91% of travel on device. With the
    // bio in view, reserve 10% for the return step instead of letting the
    // forward step grow as the tab strip moves toward the top.
    const bio = byId(current.nodes, 'ProfileHeaderBio');
    const fraction = direction === 'down' ? (bio ? .18 : .36) : (bio ? .20 : .50);
    const limit = lower - Math.min(420, Math.floor(current.screen.height * fraction));
    const upper = direction === 'down' ? Math.max(Math.ceil(bounds.top + 18), limit)
        : Math.min(...bands.filter(b => b.bottom >= limit).map(b => Math.max(b.top, limit)));
    ensure(drag && lower - upper >= 50, '没有可核对的资料列表滚动区域');
    await s.gesture(() => direction === 'down' ? drag(x, lower, upper) : drag(x, upper, lower));
    return s.view();
}

export async function scrollProfileOnce(s: PageSession, visit: ProfileContext, current: View, id?: string) {
    const { tab } = profilePostsOnVisit(visit, current);
    const landed = await dragProfileList(s, current, 'down');
    const after = profilePostsOnVisit(visit, landed);
    const moved = visibleStatusElements(current.nodes).some(e => {
        const next = byId(landed.nodes, e.identifier);
        return next && next.pid === e.pid && e.frame.y - next.frame.y > 3;
    });
    ensure(moved || tab.frame.y - after.tab.frame.y > 3 || id && profileJourneyTarget(landed, after, id), '个人页列表没有向下移动');
    s.trace.push('scroll:profile-posts');
    return { view: landed, snapshot: after.snapshot };
}

export async function openProfilePost(s: PageSession, visit: ProfileContext, id: string,
    expected?: { author?: string; body?: string }, limit = 0) {
    ensure(Number.isInteger(limit) && limit >= 0 && limit <= 5, '个人页滚动次数超出范围');
    let current = limit ? await s.view() : visit.view;
    let selected = profileJourneyTarget(current, profilePostsOnVisit(visit, current), id);
    for (let turns = 0; !selected && turns < limit; turns++) {
        current = (await scrollProfileOnce(s, visit, current, id)).view;
        selected = profileJourneyTarget(current, profilePostsOnVisit(visit, current), id);
    }
    ensure(selected, limit ? '个人页滚动上限内未找到指定帖子的可用正文入口' : '当前资料页没有指定帖子的可用正文入口');
    const { row, target } = selected;
    const fresh = await s.view();
    const next = profilePostsOnVisit(visit, fresh);
    const stable = stableRow(current, fresh, id);
    ensure(stable.element.pid === row.element.pid && stable.element.frame.y >= next.tab.frame.y + next.tab.frame.h - 1
        && selectProfilePost(next.snapshot, id), '指定帖子已移出资料列表可操作范围');
    ensure((!expected?.author || target.author === expected.author) && (!expected?.body || samePostBody(target, { text: expected.body })),
        '指定资料页帖子的作者或正文已变化');
    const v = await s.openCaption(current, fresh, id, false, undefined, visit.snapshot.handle!);
    if (isVideoPlayer(v.nodes)) {
        profilePostsOnVisit(visit, await exitPlayer(s, v));
        throw new Error('误入播放器，已返回同一资料页');
    }
    const detail = resolveDetail(v, next.snapshot, target, visit.snapshot.handle!);
    s.trace.push(`detail:${id}`);
    return detail;
}

export async function profileJourney(s: PageSession, visit: Visit, id: string, expected?: { author?: string; body?: string }) {
    const detail = await openProfilePost(s, visit, id, expected, 5);
    await returnStack(s, detail, visit, true);
    return detail.target;
}

export async function returnFromProfile(s: PageSession, visit: Visit, postsJourney = false) {
    const current = await s.view();
    if (postsJourney) profilePostsOnVisit(visit, current);
    else {
        check(openedOtherProfile(profileFromTree(current.nodes), visit.snapshot.handle!));
        assertProfileStack(visit.view, current);
    }
    let v = await back(s, current, postsJourney);
    if (homeFromTree(v.nodes).forYou) throw new Error('回到了主页，没有回到来源帖');
    if (visit.thread) {
        const thread = continued(visit.thread, v);
        ensure(visit.comment && thread.target.id === visit.comment.id && postAuthorControl(v.nodes), '未回到指定评论线程');
        s.trace.push(`back:thread:${thread.target.id}`);
        v = await back(s, v);
    }
    const after = continued(visit.source, v);
    const comment = visit.comment ? uniquePost(after.snapshot.comments, visit.comment.id!) : null;
    check(returnedToSource({ post: visit.source.target, comment: visit.comment ?? null }, {
        page: after.snapshot.page, via: 'back', post: after.snapshot.post, comment,
    }));
    s.trace.push(`back:detail:${after.target.id}${comment ? ':' + comment.id : ''}`);
    return after;
}
export async function returnStack(s: PageSession, d: Detail, visit?: Visit, postsJourney = false) {
    if (visit) {
        const v = await leaveDetail(s, d);
        if (postsJourney) profilePostsOnVisit(visit, v);
        else {
            check(returnedToProfile(visit.snapshot, profileFromTree(v.nodes), 'back'));
            assertProfileStack(visit.view, v);
        }
        s.trace.push('back:profile');
        d = await returnFromProfile(s, visit, postsJourney);
    }
    return backHome(s, d);
}
export function assertOther(s: PageSession, d: Detail) {
    check(isOtherPost(d.snapshot, s.options.expectedHandle));
}
