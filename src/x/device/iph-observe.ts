import { controlSelector, inCard, mergedRowIssue, resolveCaption, unknownCard } from './iph-card.js';
import { sameHandle } from '../pages/types.js';
import { attachmentNodes } from './iph-media.js';
import { menuOnly } from './iph-menu.js';
import { cardControl, ensure, errorText, hasRowAction, rowLikeAction, type View } from './iph-screen.js';
import { byId, composerEvidence, currentPage, followControl, followState, homeFromTree, likeControl, one, otherPostFromTree,
    postAuthorControl, profileFromTree, rootControl, statusRows, visibleStatusElements, type Row } from './iph-snapshot.js';

// Observation only: return the kind of entry, never a selector or a write permission.
function entry(find: () => string | undefined) {
    try {
        const via = find();
        return via ? { via } : { unavailable: '没有可归属的可用控件' };
    } catch (error) { return { unavailable: errorText(error) }; }
}
function cardEntries(v: View, row: Row) {
    const { element, post } = row, id = element.identifier;
    if (post.promoted || byId(v.nodes, id) !== element || !element.enabled) return {};
    const action = (name: 'profile' | 'reply', kind: 'avatar' | 'comment') => entry(() => {
        if (hasRowAction(v, id, name)) {
            const issue = mergedRowIssue(v, element);
            ensure(!issue && element.pid, issue ?? '进程不明确');
            return 'named';
        }
        return cardControl(v, id, kind).selector && 'button';
    });
    const follow = one(v.nodes.filter(n => n.identifier === 'FollowButton' && inCard(v, element, n)));
    const like = entry(() => {
        const named = rowLikeAction(v, id);
        if (named) return named === '喜欢' || named === 'Like' ? 'named' : 'liked';
        return cardControl(v, id, 'like').like === 'liked' ? 'liked' : 'button';
    });
    return {
        profile: action('profile', 'avatar'), reply: action('reply', 'comment'),
        follow: entry(() => follow && !menuOnly(follow) && followState(follow, post.handle) === 'follow'
            && controlSelector(v, follow) ? 'button' : undefined),
        followState: followState(follow, post.handle),
        likeState: like.via === 'liked' ? 'liked' : like.via ? 'unliked' : 'unknown',
        like: like.via === 'liked' ? { unavailable: '已经点赞' } : like,
    };
}

export function observePage(v: View) {
    const page = currentPage(v.nodes);
    if (page.page === 'unknown' || page.page === 'blocked') throw new Error(page.reason);
    if (page.page === 'player') return { ...page, canExit: !!controlSelector(v, byId(v.nodes, 'CloseButton')) };
    if (page.page === 'drawer' || page.page === 'menu') return page;
    if (page.page === 'composer') {
        const e = composerEvidence(v.nodes);
        const quote = v.nodes.some(n => /^QuotedStatus(?:View|\.)/.test(n.identifier));
        const attached = !!attachmentNodes(v).length || !!byId(v.nodes, 'ComposeAttachmentRemoveButton');
        const kind = quote ? 'quote' : e.handles.length ? 'reply' : e.field && e.send ? 'post' : 'unknown';
        return { ...page, kind, actor: e.actor, recipients: e.handles, attached, sendEnabled: e.send?.enabled,
            draft: e.value === null ? 'unknown' : e.value || attached || quote ? 'present' : 'empty' };
    }
    const detail = page.page === 'post' ? otherPostFromTree(v.nodes) : undefined;
    const profile = page.page === 'profile' ? profileFromTree(v.nodes) : undefined;
    const rows = statusRows(v.nodes);
    const owned = (row: Row) => {
        const id = row.post.id;
        if (!id || row.post.promoted || byId(v.nodes, id) !== row.element || !row.element.enabled) return false;
        if (detail) return detail.comments.some(comment => comment.id === id);
        if (page.page === 'profile') return page.owner !== 'unknown' && page.postsSelected && !!profile?.handle
            && (!row.post.handle || sameHandle(row.post.handle, profile.handle));
        return page.page === 'home' && page.tab === 'forYou';
    };
    const parsed = new Map(rows.map(row => [row.element, row]));
    const layouts = visibleStatusElements(v.nodes).map(element => {
        const row = parsed.get(element);
        if (!row) return unknownCard(v, element);
        const caption = resolveCaption(v, row, 'currentRead').layout;
        const layout = { ...caption, truncated: !!row.post.truncated };
        return owned(row) ? { ...layout, entries: cardEntries(v, row) } : { ...layout, entry: 'none', entries: {},
            unavailable: layout.unavailable ?? '当前页面、归属或目标唯一性未确认' };
    });
    const ax = {
        buttonIds: [...new Set(v.nodes.filter(n => n.role === 'button' && n.enabled
            && /^(NavigationBarDashButton|NavigationBackButton|FabComposeButton|FollowButton|Status(?:Favorite|Reply|Avatar|Bookmark|Retweet|Quote|More)Button)$/.test(n.identifier))
            .map(n => n.identifier))],
        rows: rows.filter(owned).map(({ element }) => ({
            statusId: element.identifier, customActions: [...new Set(element.customActions)],
        })),
    };
    if (page.page === 'home') return { ...homeFromTree(v.nodes), ...page, posts: rows.map(r => r.post), ax, layouts };
    if (page.page === 'post') return { ...detail, ...page, ax, layouts, entries: {
        profile: !!controlSelector(v, postAuthorControl(v.nodes)), reply: !!controlSelector(v, rootControl(v.nodes, 'StatusReplyButton')),
        like: !!controlSelector(v, likeControl(v.nodes)), follow: !!controlSelector(v, followControl(v.nodes)),
    } };
    return { ...profileFromTree(v.nodes), ...page, ax, layouts };
}
