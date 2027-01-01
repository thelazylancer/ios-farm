import { isDeepStrictEqual } from 'node:util';
import type { PageCommand } from '../page-command.js';
import { readHome, scrolledHome } from '../pages/home.js';
import { selectCard } from '../pages/home-card.js';
import { samePostBody } from '../pages/post.js';
import { openedOtherProfile, selectProfilePost } from '../pages/profile.js';
import { sameHandle, uniquePost, type XAuthorText, type XHomeSnapshot } from '../pages/types.js';
import { checkedComposer, currentCardToggle, currentCommentLike, currentDetailToggle, currentProfileFollow, homeCardComment, profileComment, submitDetailComment, type ActionResult } from './iph-interactions.js';
import { dragVisibleList, listMoved } from './iph-list.js';
import { beginPost, previewPost } from './iph-publish.js';
import { observePage } from './iph-observe.js';
import { anchor, assertProfileStack, back, continued, dragProfileList, exitPlayer, expandHomeCard, readCurrentCard,
    advanceActor, assertDetailLandingStable, openProfilePost, openVisibleThread, profile, returnActorToCard, scrollOnlyAnchor, scrollProfileOnce, selfProfile, skipFoldedCard, takeDetailLanding, verifyCurrentActor, verifiedSelf, type Detail } from './iph-navigation.js';
import { cardWindow } from './iph-card.js';
import { byId, compactProfileHeader, currentPage, homeFromTree, one, otherPostFromTree, postAuthorControl, profileFromTree, rootControl, sameAx, statusRows, visibleStatusElements, withoutTrailingCounts } from './iph-snapshot.js';
import { cardControl, check, ensure, hasRowAction, scrollAnchor, selectorFor, stableRow, uniqueRow, type PageSession, type View } from './iph-screen.js';

function checkTarget(card: XAuthorText | null, c: PageCommand): asserts card is XAuthorText {
    ensure(card && (!c.author || c.author === card.author) && (!c.body || samePostBody(card, { text: c.body }))
        && (!c.handle || !card.handle || sameHandle(card.handle, c.handle)), '当前屏没有唯一匹配的目标卡片');
}

function currentProfile(s: PageSession, v: View, c: PageCommand) {
    const page = currentPage(v.nodes);
    ensure(page.page === 'profile', '当前不在资料页');
    if (c.action !== 'back') ensure(page.postsSelected, '未选中帖子标签');
    if (c.source === 'self') {
        ensure(sameHandle(c.handle, s.options.expectedHandle), '本人主页与指定账号不一致');
        return verifiedSelf(v, s.options.expectedHandle);
    }
    const snapshot = profileFromTree(v.nodes);
    check(openedOtherProfile(snapshot, c.handle!));
    return snapshot;
}

function collapsedHeader(v: View) {
    const page = currentPage(v.nodes);
    const header = compactProfileHeader(v.nodes);
    ensure(page.page === 'profile' && page.owner === 'unknown' && page.postsSelected && header, '当前不是收起标题的资料页帖子列表');
    return header;
}

async function backOnce(s: PageSession, v: View, c: PageCommand) {
    const profile = c.source !== 'detail';
    const compact = c.action === 'exitProfile' ? collapsedHeader(v) : undefined;
    const first = byId(v.nodes, 'NavigationBackButton');
    const fresh = await s.view();
    const nav = byId(fresh.nodes, 'NavigationBackButton');
    ensure(first?.id && nav && sameAx(first, nav), '返回键已变化');
    if (compact) ensure(sameAx(compact, collapsedHeader(fresh)), '资料页标题已变化');
    else if (profile) currentProfile(s, fresh, c);
    else ensure(anchor(v) === anchor(fresh), '详情视图栈已更换');
    const landed = await back(s, fresh, profile);
    const page = currentPage(landed.nodes);
    ensure(['home', 'profile', 'post'].includes(page.page), '无法确认后退落点，未补点');
    if (page.page === (profile ? 'profile' : 'post')) {
        ensure(byId(landed.nodes, 'NavigationBackButton')?.id !== first.id, '未确认已离开原页面，未补点');
    }
    if (!profile && page.page === 'home') returnActorToCard(s, v, fresh, landed);
    return { evidence: page };
}

// X refreshes counts and relative time in the AX label. Only a parsed,
// non-ad home card can prove identity without that volatile suffix.
function sameHomeCard(before: XHomeSnapshot, after: XHomeSnapshot, id: string) {
    const card = selectCard(before, id);
    return !!card && isDeepStrictEqual(card, selectCard(after, id));
}

function sameScrollAnchor(before: View, fresh: View, list?: XHomeSnapshot | 'profile') {
    const a = scrollAnchor(before), b = scrollAnchor(fresh);
    ensure(a && b, '翻页锚点已变化');
    if (sameAx(a, b)) return b;
    ensure(list && a.label !== b.label && sameAx({ ...a, label: b.label }, b), '翻页锚点已变化');
    if (list === 'profile') {
        ensure(withoutTrailingCounts(a.label) === withoutTrailingCounts(b.label)
            && isDeepStrictEqual(uniqueRow(before, a.identifier).post, uniqueRow(fresh, b.identifier).post), '翻页锚点已变化');
    } else {
        ensure(sameHomeCard(homeFromTree(before.nodes), list, b.identifier), '翻页锚点已变化');
    }
    return b;
}

// Reading towards the profile header does not require or establish the
// owner's identity. Only report a handle if the new tree actually contains it.
async function previousProfile(s: PageSession, v: View) {
    function compact(view: View) {
        const header = collapsedHeader(view);
        const row = scrollAnchor(view);
        ensure(row && row.pid === header.pid && uniqueRow(view, row.identifier).element === row, '未找到资料页帖子滚动锚点');
        return header;
    }
    const first = compact(v);
    const fresh = await s.view();
    assertProfileStack(v, fresh);
    ensure(sameAx(first, compact(fresh)), '资料页标题已变化');
    sameScrollAnchor(v, fresh, 'profile');
    const after = await dragProfileList(s, fresh, 'up');
    assertProfileStack(fresh, after);
    const page = currentPage(after.nodes);
    ensure(page.page === 'profile' && page.postsSelected, '已离开资料页帖子列表');
    const moved = statusRows(fresh.nodes).some(({ element, post }) => {
        const next = byId(after.nodes, element.identifier);
        return !post.promoted && next && byId(fresh.nodes, element.identifier) === element && next.pid === element.pid
            && next.frame.y - element.frame.y > 3;
    });
    ensure(profileFromTree(after.nodes).handle || moved, '未确认向上翻页，未补滑');
    return { evidence: observePage(after) };
}

// A separate navigation step, never a retry inside open, next or a write.
async function recoverHome(s: PageSession, v: View) {
    const start = currentPage(v.nodes);
    ensure(start.page === 'home' && start.tab !== 'following', '当前不是推荐页或收起标签的时间线');
    if (start.tab === 'forYou') return { evidence: observePage(v) };
    const fresh = await s.view();
    const page = currentPage(fresh.nodes);
    ensure(page.page === 'home' && page.tab !== 'following', '恢复前时间线已变化');
    if (page.tab === 'forYou') {
        ensure(listMoved(v, fresh, 'up') || statusRows(v.nodes).some(({ post }) => post.id && !post.promoted
            && isDeepStrictEqual(post, selectCard(homeFromTree(fresh.nodes), post.id))), '未确认原时间线');
        return { evidence: observePage(fresh) };
    }
    const fab = byId(v.nodes, 'FabComposeButton'), nextFab = byId(fresh.nodes, 'FabComposeButton');
    ensure(fab && nextFab && sameAx(fab, nextFab), '时间线控件已变化');
    const landed = await dragVisibleList(s, v, fresh, 'up', 'slow');
    const after = currentPage(landed.nodes);
    ensure(after.page === 'home' && after.tab === 'forYou' && listMoved(fresh, landed, 'up'),
        '未确认原时间线恢复推荐标签，未补滑');
    s.trace.push('recover:home:tabs');
    return { evidence: { ...observePage(landed), speed: 'slow' } };
}

async function scrollHome(s: PageSession, v: View, direction: 'down' | 'up', speed?: PageCommand['speed']) {
    const fresh = await s.view();
    const home = homeFromTree(fresh.nodes);
    const page = currentPage(v.nodes), current = currentPage(fresh.nodes);
    ensure(page.page === 'home' && page.tab !== 'following' && current.page === 'home' && current.tab === page.tab,
        '翻页前时间线已变化或不支持');
    if (speed || page.tab === 'collapsed') {
        // A drag double-checks its own start row, not the AX page-scroll target.
        if (!speed) sameScrollAnchor(v, fresh, home);
        const landed = speed ? await dragVisibleList(s, v, fresh, direction, speed) : await s.scroll(direction, fresh);
        const after = observePage(landed);
        ensure(after.page === 'home' && (page.tab === 'collapsed' || after.tab !== 'following')
            && listMoved(fresh, landed, direction), '未确认时间线按指定方向移动，未补滑');
        const added = after.tab === 'forYou' && after.posts?.some(p => p.id && !p.promoted
            && uniquePost(after.posts!, p.id) && !fresh.nodes.some(n => n.identifier === p.id));
        return { evidence: { ...after, speed, ...(!added ? { scrollOnly: true } : {}) } };
    }
    const anchor = sameScrollAnchor(v, fresh, home);
    const from = scrollOnlyAnchor(fresh, home);
    if (!from) check(readHome(home));
    const landed = await s.scroll(direction, fresh);
    const after = homeFromTree(landed.nodes, true);
    function moved(id: string, boundary?: 'cross' | 'crossOrTail') {
        const old = byId(fresh.nodes, id), next = byId(landed.nodes, id);
        if (!old?.pid || !next || old.pid !== next.pid || old.role !== next.role
            || (old.label !== next.label && !sameHomeCard(home, after, id))
            || Math.abs(old.frame.x - next.frame.x) >= 1 || Math.abs(old.frame.h - next.frame.h) >= 1
            || Math.abs(old.frame.w - next.frame.w) >= 1) return false;
        if (direction === 'up') return next.frame.y - old.frame.y > 4;
        if (old.frame.y - next.frame.y <= 4) return false;
        if (!boundary) return old.frame.y - next.frame.y < next.frame.h;
        const a = cardWindow(fresh, old.frame), b = cardWindow(landed, next.frame);
        if (!b.clippedTop || b.clippedBottom) return false;
        if (a.clippedTop) return boundary === 'crossOrTail' && !a.clippedBottom && a.visible.h - b.visible.h > 4;
        return a.clippedBottom;
    }
    if (direction === 'up') {
        ensure(after.forYou && visibleStatusElements(landed.nodes).some(n => n.identifier === anchor.identifier)
            && moved(anchor.identifier), '未确认原卡向下移动，未补滑');
        const added = after.posts.some(p => p.id && !p.promoted && uniquePost(after.posts, p.id)
            && !fresh.nodes.some(n => n.identifier === p.id));
        return { evidence: added ? after : { ...after, scrollOnly: true } };
    }
    const to = scrollOnlyAnchor(landed, after);
    // A lone merged row proves only motion, never a readable new post.
    if (to) {
        ensure(moved(to.identifier), '未确认同一不可解析行向上移动，未补滑');
        return { evidence: { ...after, scrollOnly: true } };
    }
    if (from) {
        check(readHome(after));
        const gone = !landed.nodes.some(n => n.onScreen && n.identifier === from.identifier);
        ensure((gone || moved(from.identifier)) && after.posts.some(p => p.id && p.id !== from.identifier
            && !p.promoted && uniquePost(after.posts, p.id)), '未确认已越过不可解析行');
    } else {
        // Ads and unparsed rows can prove movement, not a new readable post.
        // Compare the actual boundary cells, including rows absent from posts.
        const previous = visibleStatusElements(fresh.nodes);
        const last = previous.at(-1);
        const [first, ...rest] = visibleStatusElements(landed.nodes);
        // A fully visible last post may leave just its top-clipped tail above a new ad.
        // This proves movement only, never the arrival of a readable post.
        const ad = one(rest), oldWindow = last && cardWindow(fresh, last.frame);
        if (after.forYou && previous.length > 1 && last && first?.identifier === last.identifier && ad
            && oldWindow && !oldWindow.clippedTop && !oldWindow.clippedBottom && cardWindow(landed, first.frame).clippedTop
            && sameHomeCard(home, after, last.identifier)
            && byId(landed.nodes, ad.identifier) === ad && !fresh.nodes.some(n => n.identifier === ad.identifier)
            && uniquePost(after.posts, ad.identifier)?.promoted && ad.frame.y >= first.frame.y + first.frame.h - .5
            && listMoved(fresh, landed, direction)) {
            return { evidence: { ...after, scrollOnly: true } };
        }
        // The old bottom row may now be the only row, or the old screen may
        // already have contained just its top-clipped tail. Only new IDs can follow it.
        if (after.forYou && last && first?.identifier === last.identifier
            && (rest.length || selectCard(home, last.identifier) && selectCard(after, last.identifier))
            && rest.every(n => byId(landed.nodes, n.identifier) === n
                && !fresh.nodes.some(old => old.identifier === n.identifier))
            && moved(last.identifier, previous.length === 1 && rest.length ? 'crossOrTail' : 'cross')) {
            const newPost = rest.some(n => {
                const post = uniquePost(after.posts, n.identifier);
                return post && !post.promoted;
            });
            if (!newPost) return { evidence: { ...after, scrollOnly: true } };
            if (home.posts[0]?.id === last.identifier
                && previous.slice(0, -1).every(n => !landed.nodes.some(e => e.identifier === n.identifier))) {
                return { evidence: after };
            }
        }
        check(scrolledHome(home, after));
    }
    return { evidence: after };
}

async function scrollComments(s: PageSession, v: View, direction: 'down' | 'up', speed?: PageCommand['speed']) {
    const stack = anchor(v);
    const first = otherPostFromTree(v.nodes);
    const fresh = await s.view();
    const before = otherPostFromTree(fresh.nodes);
    ensure(anchor(fresh) === stack && isDeepStrictEqual(first.post, before.post), '详情视图栈或主帖已变化');
    if (!speed) sameScrollAnchor(v, fresh);
    for (const { commentsState } of [first, before]) {
        ensure(!commentsState || direction === 'up' && commentsState === 'end', '当前评论列表正在加载、为空或已到末页');
    }
    const landed = speed ? await dragVisibleList(s, v, fresh, direction, speed) : await s.scroll(direction, fresh);
    ensure(anchor(landed) === stack, '详情视图栈已更换');
    const after = otherPostFromTree(landed.nodes);
    ensure(!before.post || !after.post || isDeepStrictEqual(before.post, after.post), '前后不是同一条帖子');
    ensure(listMoved(fresh, landed, direction), '未确认评论列表按指定方向移动，未补滑');
    return { evidence: { ...after, ...(speed ? { speed } : {}) } };
}

async function nextComments(s: PageSession, d: Detail) {
    const before = continued(d, await s.view());
    sameScrollAnchor(d.view, before.view);
    ensure(!before.snapshot.commentsState, '当前评论列表正在加载、为空或已到末页');
    const after = continued(before, await s.scroll('down', before.view), 'down');
    const moved = after.snapshot.comments.some(p => {
        if (!p.id || !uniquePost(after.snapshot.comments, p.id)) return false;
        const old = byId(before.view.nodes, p.id), next = byId(after.view.nodes, p.id);
        return next && (old ? old.frame.y - next.frame.y > 3 : !before.snapshot.comments.some(q => q.id === p.id));
    });
    ensure(moved, '没有确认评论列表向下移动，未补滑');
    return { evidence: otherPostFromTree(after.view.nodes, 'continued') };
}

async function directRow(s: PageSession, v: View, fresh: View, id: string, action: 'profile' | 'reply') {
    stableRow(v, fresh, id);
    if (hasRowAction(v, id, action)) return s.openRowAction(v, fresh, id, action);
    const kind = action === 'profile' ? 'avatar' : 'comment';
    const { selector } = cardControl(fresh, id, kind);
    ensure(cardControl(v, id, kind).selector === selector, '卡片控件已变化');
    return s.tap(selector, action === 'profile' ? 'normal' : 'compose');
}

async function replyEditor(s: PageSession, v: View, c: PageCommand, detail?: Detail): Promise<ActionResult> {
    const actor = s.options.expectedHandle, parent = c.commentHandle ?? c.handle!;
    ensure(sameHandle(actor, actor) && !sameHandle(actor, parent), '缺少本机账号或回复对象是本人');
    const id = detail ? c.commentId : c.postId;
    const protectedDetail = !!detail && !!c.postId;
    function verifySource(view: View) {
        if (detail) {
            const d = continued(detail, view);
            ensure(otherPostFromTree(view.nodes).post, '主帖已离屏');
            if (protectedDetail) {
                ensure(d.snapshot.commentsState !== 'loading', '评论正在加载，未打开编辑器');
            }
            if (id) {
                const row = uniquePost(d.snapshot.comments, id);
                ensure(row && !row.promoted && (!row.handle || sameHandle(row.handle, parent)), '没有可确认归属的指定评论');
                if (protectedDetail) ensure(hasRowAction(view, id, 'reply'), '指定评论没有独立命名回复入口');
            }
        } else if (c.source === 'profile') {
            assertProfileStack(v, view);
            checkTarget(selectProfilePost(currentProfile(s, view, c), id!), c);
        } else checkTarget(selectCard(homeFromTree(view.nodes), id!), c);
        if (id) stableRow(v, view, id);
    }
    verifySource(v);
    const fresh = await s.view();
    verifySource(fresh);
    if (id) {
        const skipped = await skipFoldedCard(s, v, fresh, id);
        if (skipped) return skipped;
    }
    if (protectedDetail) assertDetailLandingStable(s, v, fresh);
    let editor: View;
    if (id) editor = await directRow(s, v, fresh, id, 'reply');
    else {
        const a = rootControl(v.nodes, 'StatusReplyButton'), b = rootControl(fresh.nodes, 'StatusReplyButton');
        ensure(a?.id && b && sameAx(a, b), '主帖回复按钮不明确或已变化');
        editor = await s.tap(selectorFor(fresh, b), 'compose');
    }
    if (detail && (c.action === 'comment' || c.action === 'reply')) {
        return submitDetailComment(s, detail, editor, c.text!, id ? { id, handle: parent } : undefined);
    }
    const inspect = (view: View) => {
        const e = checkedComposer(view, actor, parent, c.commentId ? c.handle : undefined);
        ensure(e.value === '' && !e.send.enabled, '已有草稿或附件，未修改');
        return e;
    };
    const empty = inspect(editor);
    if (c.action === 'openReply') return { evidence: observePage(editor) };
    const again = await s.view('compose');
    const checked = inspect(again);
    ensure(sameAx(checked.field, empty.field) && sameAx(checked.send, empty.send), '回复编辑器已变化');
    const cancel = one(again.nodes.filter(n => n.role === 'button' && /^(取消|Cancel)$/i.test(n.label)));
    const after = await s.tap(selectorFor(again, cancel));
    verifySource(after);
    return { evidence: { preview: true, parentId: id ?? c.postId, empty: true, cancelled: true,
        ...(protectedDetail ? { sourceVerified: true } : {}) } };
}

/** An atomic command starts at the foreground surface and never reroutes through Home. */
export async function currentAction(s: PageSession, c: PageCommand): Promise<ActionResult> {
    if (c.action === 'selfProfile' && (c.source === 'home' || c.source === 'drawer')) {
        const start = await s.view(c.source === 'drawer' ? 'drawer' : 'normal');
        return { evidence: observePage(await selfProfile(s, start, c.source)) };
    }
    if (c.action === 'exitPlayer') return { evidence: currentPage((await exitPlayer(s, await s.view('opened'))).nodes) };
    const v = await s.view();
    const page = currentPage(v.nodes);
    if (c.source === 'home') {
        if (c.action === 'recover') return recoverHome(s, v);
        if (c.action === 'next' || c.action === 'previous') {
            ensure(page.page === 'home' && page.tab !== 'following', '当前不在可滚动的首页时间线');
            return scrollHome(s, v, c.action === 'next' ? 'down' : 'up', c.speed);
        }
        ensure(page.page === 'home' && page.tab === 'forYou', '当前不在推荐时间线');
        if (c.action === 'verifyActor') return verifyCurrentActor(s, v);
        if (c.action === 'openPost' || c.action === 'previewPost') {
            ensure(sameHandle(s.options.expectedHandle, s.options.expectedHandle), '缺少本机绑定账号');
            if (c.action === 'previewPost') return previewPost(s, v);
            return { evidence: observePage((await beginPost(s, v)).editor) };
        }
        const card = selectCard(homeFromTree(v.nodes), c.postId!);
        checkTarget(card, c);
        if (c.action === 'profile') {
            const fresh = await s.view();
            checkTarget(selectCard(homeFromTree(fresh.nodes), c.postId!), c);
            const view = await directRow(s, v, fresh, c.postId!, 'profile');
            const snapshot = profileFromTree(view.nodes);
            check(openedOtherProfile(snapshot, c.handle!));
            advanceActor(s, v, fresh, view);
            return { evidence: snapshot };
        }
        if (c.action === 'openReply' || c.action === 'preview') return replyEditor(s, v, c);
        if (c.action === 'comment') return homeCardComment(s, v, c.postId!, c.handle!, c.text!);
        if (c.action === 'like' || c.action === 'follow') {
            return currentCardToggle(s, v, c.postId!, c.handle!, c.action);
        }
        if (c.action === 'dwell') return readCurrentCard(s, v, card, { action: 'dwell', dwellMs: c.dwellMs! });
        if (c.action === 'expand') {
            const evidence = await expandHomeCard(s, v, card);
            return { evidence, noop: evidence.expanded ? undefined : '未发现可确认的折叠标记' };
        }
        if (c.action === 'open') return readCurrentCard(s, v, card, { action: 'open', handle: c.handle });
    }
    if (c.source === 'profile' && c.action === 'exitProfile') return backOnce(s, v, c);
    if (c.source === 'profile' && c.action === 'previous') return previousProfile(s, v);
    if (c.source === 'profile' || c.source === 'self') {
        const snapshot = currentProfile(s, v, c);
        const visit = { view: v, snapshot };
        if (c.action === 'back') return backOnce(s, v, c);
        if (c.action === 'next') {
            const fresh = await s.view();
            currentProfile(s, fresh, c);
            sameScrollAnchor(v, fresh, 'profile');
            return { evidence: (await scrollProfileOnce(s, visit, fresh)).snapshot };
        }
        if (c.action === 'findOpen') return { evidence: (await openProfilePost(s, visit, c.postId!, c, c.limit!)).target };
        if (c.action === 'follow') return currentProfileFollow(s, v, c.handle!);
        const card = selectProfilePost(snapshot, c.postId!);
        checkTarget(card, c);
        if (c.action === 'openReply' || c.action === 'preview') return replyEditor(s, v, c);
        if (c.action === 'comment') return profileComment(s, v, c.postId!, c.handle!, c.text!, c.author, c.body);
        if (c.action === 'open') return readCurrentCard(s, v, card, { action: 'open', handle: c.handle!, profile: snapshot });
    }
    ensure(c.source === 'detail' && page.page === 'post', '当前页面与指定来源不符');
    if (c.action === 'back') return backOnce(s, v, c);
    const snapshot = otherPostFromTree(v.nodes);
    if (c.action === 'comments' || c.action === 'recover') {
        let current = snapshot, reads = 0;
        if (c.action === 'recover') {
            const stack = anchor(v), author = postAuthorControl(v.nodes);
            ensure(snapshot.post && author?.id, '主帖未露出，无法等待原讨论');
            while (current.commentsState === 'loading' && reads < 2) {
                await s.wait(500);
                const fresh = await s.view();
                reads++;
                current = otherPostFromTree(fresh.nodes);
                ensure(anchor(fresh) === stack && postAuthorControl(fresh.nodes)?.id === author.id
                    && isDeepStrictEqual(current.post, snapshot.post), '等待期间详情栈或主帖已变化');
            }
            ensure(current.commentsState !== 'loading', '评论仍在加载，已停止等待');
            if (reads) s.trace.push(`recover:detail:reads:${reads}`);
        }
        if (c.action === 'comments' && current.post && !current.commentsState && !current.comments.length
            && !visibleStatusElements(v.nodes).length) {
            // A discussion without rows or a list marker may still be loading.
            // Re-read once; absence is not X's explicit empty-list state.
            const stack = anchor(v), author = postAuthorControl(v.nodes), footer = byId(v.nodes, 'TweetDetailsFooter');
            ensure(author?.id && footer?.id && author.pid === footer.pid, '缺少可确认的评论区边界');
            const fresh = await s.view(), next = postAuthorControl(fresh.nodes), boundary = byId(fresh.nodes, 'TweetDetailsFooter');
            current = otherPostFromTree(fresh.nodes);
            ensure(anchor(fresh) === stack && next && sameAx(author, next) && boundary?.id === footer.id
                && boundary.pid === footer.pid && isDeepStrictEqual(snapshot.post, current.post), '复读时原讨论已变化');
            if (!current.commentsState && !current.comments.length && !visibleStatusElements(fresh.nodes).length) {
                return { noop: '当前屏没有可读评论，未判定为空列表',
                    evidence: { page: 'post', state: 'unmarked', skipped: 'noVisibleComments' } };
            }
        }
        const state = current.commentsState ?? (current.comments.length ? 'visible' : current.unplaced?.length ? 'unplaced' : 'unknown');
        ensure(state !== 'unknown', '没有可确认的评论或列表状态');
        return { evidence: { ...current, state, ...(c.action === 'recover' ? { reads } : {}) } };
    }
    if (c.action === 'previous' || c.action === 'next' && (c.speed || !snapshot.post)) {
        return scrollComments(s, v, c.action === 'next' ? 'down' : 'up', c.speed);
    }
    ensure(snapshot.post, '主帖未露出，无法确认当前操作的来源');
    if (c.action === 'readPost') return { evidence: { ...page, post: snapshot.post, like: snapshot.like, follow: snapshot.follow } };
    const d = { view: v, snapshot, target: snapshot.post, anchor: anchor(v) };
    if (c.action === 'next') return nextComments(s, d);
    if (c.action === 'thread') return openVisibleThread(s, d, c.commentId!, c.commentHandle);
    ensure(sameHandle(d.target.handle, c.handle), '主帖作者不符');
    if (c.action === 'profile') return { evidence: (await profile(s, d, c.commentHandle ?? c.handle!, c.commentId, true)).snapshot };
    if (c.action === 'commentLike') {
        return currentCommentLike(s, takeDetailLanding(s, d, c.postId!, c.via === 'thread'), c.commentId, c.commentHandle);
    }
    if (c.action === 'like' || c.action === 'follow') {
        return currentDetailToggle(s, takeDetailLanding(s, d, c.postId!, false), c.action, c.readback);
    }
    if (c.action === 'comment' || c.action === 'reply' || c.action === 'preview' && c.postId) {
        return replyEditor(s, v, c, takeDetailLanding(s, d, c.postId!, c.via === 'thread'));
    }
    if (c.action === 'openReply' || c.action === 'preview') return replyEditor(s, v, c, d);
    throw new Error('当前页面不支持该操作');
}
