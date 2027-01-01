import type { IphElement as Node, IphScreen } from './iph-client.js';
import type { XAuthorText, XCurrentPage, XFollowControl, XHomeSnapshot, XLikeState, XOtherPostSnapshot, XProfileSnapshot } from '../pages/types.js';
import { sameHandle } from '../pages/types.js';

export const clean = (s: string) => s.replace(/[\u200e\u200f\u202a-\u202e\u2066-\u2069]/g, '').trim();
export const one = <T>(items: T[]): T | undefined => items.length === 1 ? items[0] : undefined;
export const textOf = (e: Node) => clean(e.value || e.label);
export const visible = (e: Node) => e.onScreen && e.frame.w > 0 && e.frame.h > 0;
export const byId = (nodes: Node[], id: string) => one(nodes.filter(e => visible(e) && e.identifier === id));
const idPattern = /^[1-9]\d{14,19}$/;
export const isStatusElement = (e: Node) => idPattern.test(e.identifier);
const placeholder = /^(发布你的回复|有什么新鲜事\?|你有什么新鲜事\?|Post your reply|What's happening\?|Tweet your reply)$/i;
const count = /^[\d.,]+\s*[万亿KMB]?\s*(?:回复|个?转帖|个?喜欢|次查看|repl(?:ies|y)|reposts?|likes?|views?)$/i;
const time = /^(?:刚刚|\d+\s*(?:秒钟?|分钟|小时|天)前|\d{4}年\d+月\d+日|\d+月\d+日|\d+\s*(?:s|m|h|d|seconds?|minutes?|hours?|days?)(?: ago)?|just now)$/i;
const media = /^(?:视频|图片|图像|动图|GIF|\d+\s*张(?:图片|图像)|video|(?:\d+ )?(?:photos?|images?))$/i;
const promotion = /^(?:推荐|推广|广告|Promoted|Ad)(?:[,，]\s*由\s*AI\s*生成)?$/i;

// Only for profile scrolling. Keep the entire label before the trailing counters,
// including badges, media and any count-like text inside the post.
export function withoutTrailingCounts(label: string) {
    const parts = label.replace(/[。.]$/, '').split(/([。.] )/);
    let end = parts.length;
    while (end >= 3 && count.test(parts[end - 1]!.trim())) end -= 2;
    return end === parts.length ? label : parts.slice(0, end).join('');
}

/** The pin precedes the author. Strip AX suffixes from the right, not inside the body. */
export function parsePostLabel(label: string): XAuthorText | null {
    const normalized = clean(label);
    // Split only the delimiter's space. Another space may belong to a paragraph break.
    const separator = normalized.includes('。 ') ? /。\s/ : /\.\s/;
    const parts = normalized.replace(/[。.]$/, '').split(separator);
    if (parts[0] === '已置顶') parts.shift();
    const author = parts.shift()?.trim();
    // X merges both authors and both bodies into a single quote cell.
    // Keep its geometry for scrolling, but do not invent a single author.
    if (!author || !parts.length || /\S\s+引用了\s+\S/u.test(author)) return null;
    if (/^(?:已验证|已认证|Verified)$/i.test(parts[0])) parts.shift();
    const post: XAuthorText = { author, text: '' };
    const handle = parts[0]?.match(/^@(\w{1,15})$/)?.[1];
    if (handle) { post.handle = handle; parts.shift(); }
    let duration = false, hasTime = false, hasCount = false;
    while (parts.length) {
        const p = parts.at(-1)!.trim();
        if (promotion.test(p)) post.promoted = true;
        else if (media.test(p)) post.media = p;
        else if (/^(?:时长\s*\d|Duration:?\s*\d)/i.test(p)) duration = true;
        else if (count.test(p)) hasCount = true;
        else if (!hasTime && p === '这是该帖子的最新版本' && time.test(parts.at(-2)?.trim() ?? '')) {
            parts.pop(); // Strip the paired timestamp below, once.
            hasTime = true;
        } else if (!hasTime && time.test(p)) hasTime = true;
        else break;
        parts.pop();
    }
    let body = parts.join(normalized.includes('。 ') ? '。 ' : '. ').trim();
    // A Latin full stop can serve as the time delimiter in an otherwise
    // Chinese AX label. Keep the punctuation and require trailing counters.
    const mixedSuffix = body.lastIndexOf('. ');
    if (hasTime && mixedSuffix >= 0 && promotion.test(body.slice(mixedSuffix + 2).trim())) post.promoted = true;
    if (!hasTime && hasCount && normalized.includes('。 ')) {
        const end = Math.max(body.lastIndexOf('. '), body.lastIndexOf('… '));
        if (end > 0 && time.test(body.slice(end + 2).trim())) body = body.slice(0, end + 1);
    }
    if (duration && !post.media && /\s+视频$/.test(body)) {
        post.media = '视频';
        body = body.replace(/\s+视频$/, '');
    }
    const trailing = body.match(/([？！!?])\s+(视频|图片|GIF|动图|\d+\s*张图片)$/);
    if (trailing) { post.media = trailing[2]; body = body.slice(0, trailing.index! + 1); }
    if (/(?:…|\.\.\.|显示更多|展开全文|Show more)$/i.test(body)) post.truncated = true;
    post.text = body;
    return body || post.media ? post : null;
}

export const translationMarker = /(?:翻[译譯]自|由.{0,12}翻[译譯]|(?:查看|显示|顯示)原文|已翻[译譯]|translated (?:by|from)|(?:show|see|view) original)/i;

/** Adjacent rows can share a rounded edge. Overlap can veto a Press, but
 * never proves which status owns a control. Include unparseable status IDs. */
export function overlapsRow(row: Node, e: Node): boolean {
    const a = row.frame, b = e.frame;
    return Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x) > .5
        && Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y) > .5;
}
export function ownsStatusControl(nodes: Node[], row: Node, e: Node): boolean {
    const r = row.frame, { x, y, w, h } = e.frame;
    if (!visible(e) || isStatusElement(e) || (e.pid !== undefined && row.pid !== undefined && e.pid !== row.pid)
        || x < r.x - .5 || y < r.y - .5
        || x + w > r.x + r.w + .5 || y + h > r.y + r.h + .5
        || nodes.some(n => n !== row && visible(n) && isStatusElement(n) && overlapsRow(n, e))) return false;
    // X often flattens rows and their controls under the app. When a status
    // ancestor is present it must agree with the unique enclosing frame.
    let parent = e.parent;
    const seen = new Set<string>();
    while (parent) {
        if (seen.has(parent)) return false;
        seen.add(parent);
        const ancestors = nodes.filter(n => n.id === parent);
        if (ancestors.length > 1) return false;
        const ancestor = ancestors[0];
        if (!ancestor) break;
        if (isStatusElement(ancestor)) return ancestor === row;
        parent = ancestor.parent;
    }
    return true;
}

/** Restrict only navigation into this row. Do not remove it from the timeline. */
export function cardTraits(nodes: Node[], { post, element }: Row) {
    const related = nodes.filter(n => n !== element && visible(n) && !isStatusElement(n) && n.role !== 'application'
        && (overlapsRow(element, n) || !!element.id && n.parent === element.id));
    const video = /^(视频|影片|video)$/i.test(post.media ?? '')
        || /(?:^|[。.？！!?]\s+)(?:(?:视频|影片|video)(?:[。.\s]|$)|(?:时长|時長|duration)[:：]?\s*\d)/i.test(element.label)
        || related.some(n => /^(?:VideoPlayer|VideoPlaybackButton|StatusVideoView)$/.test(n.identifier));
    const translated = [element, ...related].some(n => translationMarker.test(`${n.label} ${n.value} ${n.hint ?? ''}`)
        || /^(?:StatusTranslation|TweetTranslation|ShowOriginal)/i.test(n.identifier));
    return { video, translated, related };
}

export function containsControl(row: Node, e: Node): boolean {
    const r = row.frame, { x, y, w, h } = e.frame;
    return w > 0 && h > 0 && x + w / 2 >= r.x && x + w / 2 < r.x + r.w && y + h / 2 >= r.y && y + h / 2 < r.y + r.h;
}
export function handleOf(e: Node): string | null {
    return clean(e.label || e.value).match(/@([a-zA-Z0-9_]{1,15})(?![a-zA-Z0-9_])/)?.[1] ?? null;
}
export function accountFromDrawer(nodes: Node[]): string | null {
    const avatar = one(nodes.filter(e => visible(e) && /^TUIAvatarImageView\.\d+$/.test(e.identifier) && /^(账号菜单|Account menu)$/i.test(e.label)));
    const name = one(nodes.filter(e => visible(e) && e.role === 'button' && /^@\w{1,15}$/.test(clean(e.label))));
    if (!avatar || !name || !byId(nodes, 'ProfileHeaderFollowers') || !byId(nodes, 'ProfileHeaderFollowing')
        || !nodes.some(e => visible(e) && e.role === 'button' && /^(个人资料|Profile)$/i.test(e.label))) return null;
    return sameHandle(avatar.value, clean(name.label)) ? handleOf(name) : null;
}
export function isLocked(nodes: Node[]) {
    return nodes.some(e => /^(flashlight-orb-button|camera-orb-button|lockScreen|passcodeView)$/i.test(e.identifier));
}
export function isVideoPlayer(nodes: Node[]) {
    const close = byId(nodes, 'CloseButton');
    return !!close?.enabled && close.role === 'button' && !nodes.some(n => visible(n) && (isStatusElement(n)
        || ['Timelines_tab', 'NavigationBackButton', 'ProfileHeaderSubtitle', 'ProfileHeaderCompressedSubtitle'].includes(n.identifier)))
        && nodes.some(e => e !== close && e.pid === close.pid && visible(e) && !isStatusElement(e)
            && (e.role === 'button' || e.role === 'adjustable')
            && /^(?:视频进度控制|暂停播放|Video progress|Pause video)(?:$|[，,\s])/i.test(e.label));
}
// X 12.46 can show this first-post upsell over the actual post. Only the
// exact, otherwise empty sheet is dismissible; never accept or upgrade.
export function promotedPostDismiss(nodes: Node[]): Node | undefined {
    const shown = nodes.filter(visible);
    const app = one(shown.filter(n => n.role === 'application' && n.label === 'X'));
    if (!app?.pid || shown.length !== 5 || shown.some(n => n.pid !== app.pid || n.focused)) return;
    const has = (role: string, label: RegExp) => one(shown.filter(n => n.role === role && label.test(n.label)));
    const dismiss = has('button', /^关闭$/);
    if (has('header', /^通过 Plus 解锁\s*已推广帖子$/) && has('text', /^只有 Plus 订阅者才能访问\s*已推广帖子。升级以继续。$/)
        && has('button', /^马上升级$/) && dismiss?.enabled && !dismiss.identifier) return dismiss;
}
export function blockingNotice(nodes: Node[]): string | null {
    if (promotedPostDismiss(nodes)) return 'Plus 推广帖子提示';
    const shown = nodes.filter(visible);
    // X can put the explanation in AX value, below an English sheet title.
    const replyTitle = one(shown.filter(e => e.role === 'header' && /^(?:Who can reply\?|谁可以回复[？?])$/i.test(textOf(e))));
    if (replyTitle && shown.some(e => e.role === 'text' && !isStatusElement(e)
        && e.pid === replyTitle.pid && e.frame.y >= replyTitle.frame.y + replyTitle.frame.h
        && /^(?:只有部分账号可以回复[。.]?|Only some accounts can reply\.?)$/i.test(textOf(e)))) {
        return '此帖仅允许部分账号回复';
    }
    for (const e of shown) {
        if (isStatusElement(e)) continue;
        if (/^(alert|sheet|dialog|secure_text_field|password_field)$/.test(e.role) || /(?:Captcha|LoginView|ActionSheet|AlertController|Passcode|PermissionDialog)/i.test(e.identifier)) return '系统弹窗、登录或验证';
        if (e.role === 'button' && /^(?:收到了|知道了|同意并继续|登录|重新登录|允许|Got it|Log in|Allow|Retry|重试)$/i.test(e.label)) return e.label;
        if (/^(?:服务条款更新|请验证你的身份|输入验证码|你不能回复|只有.+可以回复|帖子不可用|出了点问题|网络错误|Verify your identity|Something went wrong|You can’t reply|Who can reply to this post is limited|Post unavailable)/i.test(e.label)) return '条款、验证、网络错误或回复限制';
    }
    return null;
}
export type Surface = { nodes: Node[]; screen: IphScreen };
export const sameFrame = (a: Node, b: Node) => (['x', 'y', 'w', 'h'] as const).every(k => Math.abs(a.frame[k] - b.frame[k]) < 1);

export function fullNode(v: Surface, n: Node) {
    const { x, y, w, h } = n.frame;
    return visible(n) && [x, y, w, h].every(Number.isFinite) && x >= 0 && y >= 0
        && x + w <= v.screen.width && y + h <= v.screen.height;
}

export function tree(v: Surface) {
    if (![v.screen.width, v.screen.height].every(n => Number.isFinite(n) && n > 0)) return;
    const nodes = v.nodes.filter(visible);
    const app = one(nodes.filter(n => n.role === 'application'));
    const byObject = new Map(nodes.map(n => [n.id, n]));
    if (!app?.pid || !Number.isSafeInteger(app.pid) || app.pid <= 0 || byObject.size !== nodes.length
        || nodes.some(n => !n.id || n.pid !== app.pid)) return;
    return { app, nodes, byObject };
}

export function sameAx(a: Node, b: Node) {
    return a.id === b.id && a.pid === b.pid && a.role === b.role && a.parent === b.parent && a.depth === b.depth
        && a.identifier === b.identifier && a.label === b.label && a.value === b.value && a.hint === b.hint
        && a.enabled === b.enabled && a.selected === b.selected && a.focused === b.focused && sameFrame(a, b)
        && JSON.stringify(a.traits ?? []) === JSON.stringify(b.traits ?? [])
        && JSON.stringify(a.customActions ?? []) === JSON.stringify(b.customActions ?? []);
}

export function exactText(n: Node) {
    return n.label && n.value && n.label !== n.value ? null : (n.label || n.value).trim();
}

export function contained(outer: Node, inner: Node) {
    const a = outer.frame, b = inner.frame;
    return b.x >= a.x && b.y >= a.y && b.x + b.w <= a.x + a.w && b.y + b.h <= a.y + a.h;
}

export const menuInput = (n: Node) => n.focused || /^(?:keyboard|key|text_field|text_area|text_view)$/i.test(n.role)
    || /^(?:ComposeSendTweetButton|PersistentReplySubmitButton)$/.test(n.identifier);
export const unknownOverlay = (n: Node) => /^(?:alert|sheet|dialog|menu|popover)$/i.test(n.role)
    || n.identifier === 'CloseButton' || /(?:ActionSheet|AlertController|Popover|Modal|Context(?:ual)?Menu|Drafts?View)/i.test(n.identifier)
    || n.role === 'button' && /^(?:关闭|Close|马上升级|Upgrade now)$/i.test(n.label)
    || n.role === 'header' && /^通过 Plus 解锁\s*已推广帖子$/.test(n.label);

export function menuSourceClear(nodes: Node[]) {
    return !blockingNotice(nodes) && !composerIsOpen(nodes) && !nodes.some(n => visible(n)
        && (menuInput(n) || unknownOverlay(n) || n.role === 'button' && /^(?:取消|Cancel)$/i.test(n.label)));
}

// The only permitted AX change is a single new container with three children.
export function addedDialog(before: Surface, menu: Surface) {
    const base = tree(before), next = tree(menu);
    if (!base || !next || !sameAx(base.app, next.app) || before.screen.width !== menu.screen.width
        || before.screen.height !== menu.screen.height || !menuSourceClear(base.nodes)
        || blockingNotice(next.nodes) || composerIsOpen(next.nodes) || byId(next.nodes, 'CloseButton')
        || base.nodes.some(n => {
            const seen = next.byObject.get(n.id);
            return !seen || !sameAx(n, seen);
        })) return;
    const added = next.nodes.filter(n => !base.byObject.has(n.id));
    if (added.length !== 4 || added.some(n => !fullNode(menu, n) || menuInput(n) || unknownOverlay(n) || n.selected
        || isStatusElement(n) || n.customActions?.length || base.nodes.some(old => old.parent === n.id))) return;
    const container = one(added.filter(n => n.role === 'other' && n.parent === next.app.id && !n.label && !n.value));
    if (!container || added.some(n => n !== container && (n.parent !== container.id || !contained(container, n)))) return;
    const children = added.filter(n => n !== container);
    if (children.some(a => children.some(b => a !== b && overlapsRow(a, b)))) return;
    return { container, children };
}

export function detailPage(nodes: Node[]): boolean {
    return !!byId(nodes, 'NavigationBackButton') && !isVideoPlayer(nodes)
        && nodes.some(e => visible(e) && (e.role === 'header' && /^(帖子|Post|Thread)$/i.test(e.label)
            || e.identifier === 'T1ConversationContainerViewController' || placeholder.test(textOf(e)) && e.role === 'text'));
}
export function viewport(nodes: Node[]) {
    const height = nodes.find(e => e.role === 'application')?.frame.h ?? Infinity;
    const tabs = nodes.filter(e => visible(e) && (e.identifier.endsWith('_tab') || placeholder.test(textOf(e))));
    const headers = nodes.filter(e => visible(e) && (e.role === 'header' || e.role === 'button' && /^(为你推荐|For You|帖子|Posts)$/i.test(e.label)));
    return { top: Math.max(0, ...headers.map(e => e.frame.y + e.frame.h)), bottom: Math.min(height, ...tabs.map(e => e.frame.y)) };
}
export interface Row { element: Node; post: XAuthorText }
// A numeric row with no parseable author/body delimiter can anchor an AX
// scroll. It must never become a readable post, an ancestor or a press target.
export function visibleStatusElements(nodes: Node[]) {
    const { top, bottom } = viewport(nodes);
    return nodes.filter(e => visible(e) && isStatusElement(e) && e.frame.y < bottom && e.frame.y + e.frame.h > top)
        .sort((a, b) => a.frame.y - b.frame.y);
}
// Never classify the StatusText value itself as a badge.
function promotionBadge(nodes: Node[], e: Node) {
    return nodes.some(n => (/^(?:PromotedBadge|PromotedLabel|AdBadge|AdLabel)$/i.test(n.identifier)
        || !n.identifier && n.role === 'text' && !!e.id && n.parent === e.id)
        && promotion.test(textOf(n)) && ownsStatusControl(nodes, e, n));
}

// Unknown rows are only opaque surface anchors, never readable posts or action targets.
export function opaqueStatusPeers(nodes: Node[], elements: Node[], parsed: Row[], pid: number) {
    const peers = elements.filter(e => !parsed.some(r => r.element === e));
    if (peers.length < 2 || peers.some(e => !e.enabled || e.role !== 'text' || !e.label.trim()
        || e.label.split(/[。.]/).some(part => promotion.test(part.trim())) || promotionBadge(nodes, e))) return;
    if (elements.some((e, i) => !e.id || e.pid !== pid || byId(nodes, e.identifier) !== e
        || nodes.filter(n => n.id === e.id).length !== 1 || i > 0 && (elements[i - 1]!.frame.y >= e.frame.y
            || overlapsRow(elements[i - 1]!, e)))) return;
    return peers.map(e => [e.identifier, e.id, e.frame, e.label, e.value]);
}

export function statusRows(nodes: Node[], elements = visibleStatusElements(nodes)): Row[] {
    const rows: Row[] = [];
    for (const e of elements) {
        const post = parsePostLabel(e.label);
        if (!post) continue;
        post.id = e.identifier;
        if (promotionBadge(nodes, e)) post.promoted = true;
        // A Follow target is not independent evidence of the status author.
        const author = one(nodes.filter(n => n.role === 'button' && n.identifier !== 'FollowButton'
            && !followLabel.test(clean(n.label)) && handleOf(n) && ownsStatusControl(nodes, e, n)));
        if (author) post.handle = handleOf(author)!;
        rows.push({ element: e, post });
    }
    return rows;
}
export function homeFromTree(nodes: Node[], continuous = false): XHomeSnapshot {
    const tab = one(nodes.filter(e => visible(e) && e.role === 'button' && /^(为你推荐|For You)$/i.test(e.label)));
    const home = byId(nodes, 'Timelines_tab');
    const selected = !!tab?.selected && !!home?.selected;
    const hidden = continuous && !tab && !home && !!byId(nodes, 'FabComposeButton');
    const forbidden = nodes.some(e => visible(e) && (['NavigationBackButton', 'ProfileHeaderSubtitle', 'ProfileHeaderFollowers'].includes(e.identifier)
        || e.selected && /^(正在关注|Following)$/i.test(e.label)));
    const ok = !forbidden && !isVideoPlayer(nodes) && !blockingNotice(nodes) && !composerIsOpen(nodes) && (selected || hidden);
    return { page: ok ? 'home' : 'unknown', forYou: ok, posts: ok ? statusRows(nodes).map(r => r.post) : [] };
}
const followLabel = /^(?:关注|正在关注|已关注|Follow|Following|Unfollow)(?:\s|$)/i;
export function followControl(nodes: Node[]) { return rootControl(nodes, 'FollowButton', followLabel); }

export function followState(e?: Node, handle?: string | null): XFollowControl {
    if (!e || e.role !== 'button' || e.identifier && e.identifier !== 'FollowButton') return 'absent';
    const label = clean(e.label);
    const accounts = [...`${label} ${clean(e.value)}`.matchAll(/@([A-Za-z0-9_]+)/g)];
    if (accounts.some(([, account]) => !sameHandle(account, handle))) return 'absent';
    if (/^(正在关注|已关注|Following|Unfollow)(?:\s|$)/i.test(label)) return 'following';
    return !e.selected && /^(关注|Follow)(?:\s|$)/i.test(label) ? 'follow' : 'absent';
}
export function rootControl(nodes: Node[], id: string, fallback?: RegExp): Node | undefined {
    const rows = nodes.filter(isStatusElement);
    const footer = byId(nodes, 'TweetDetailsFooter');
    return one(nodes.filter(e => visible(e) && e.role === 'button' && (e.identifier === id || !e.identifier && fallback?.test(e.label))
        && !rows.some(r => containsControl(r, e)) && (!footer || (id === 'FollowButton' ? e.frame.y < footer.frame.y
            : e.frame.y >= footer.frame.y && e.frame.y < footer.frame.y + footer.frame.h + e.frame.h * 2))));
}
export function likeControl(nodes: Node[]) {
    return rootControl(nodes, 'StatusFavoriteButton', /^(喜欢|已赞|撤销喜欢|取消喜欢|Like|Unlike|Liked)$/i);
}
export function bookmarkControl(nodes: Node[]) {
    return rootControl(nodes, 'StatusBookmarkButton', /^(书签|已收藏|已添加书签|取消书签|删除书签|Bookmark|Bookmarked|Remove bookmark|Save)$/i);
}
export function repostControl(nodes: Node[]) {
    return rootControl(nodes, 'StatusRetweetButton', /^(转帖|已转帖|撤销转帖|取消转帖|Retweet|Repost|Reposted|Undo (?:repost|retweet)|Unrepost)$/i);
}
export function quoteControl(nodes: Node[]) {
    return rootControl(nodes, 'StatusQuoteButton', /^(引用帖子|引用|Quote post|Quote)$/i);
}
// The post menu is in the navigation bar, not the row of engagement counts.
// The header, Back and More must share a band on this detail; never use a
// matching button in a comment, a clipped body or an unrelated sheet.
export function moreControl(nodes: Node[]): Node | undefined {
    const back = byId(nodes, 'NavigationBackButton');
    const title = one(nodes.filter(n => visible(n) && n.role === 'header' && /^(帖子|Post|Thread)$/i.test(n.label)));
    const button = one(nodes.filter(n => visible(n) && n.role === 'button'
        && (n.identifier === 'StatusMoreButton' || !n.identifier && /^(更多操作|More actions)$/i.test(n.label))));
    if (!back || back.role !== 'button' || !back.enabled || !title || !button?.enabled || !button.id
        || !detailPage(nodes) || !postAuthorControl(nodes) || composerIsOpen(nodes) || blockingNotice(nodes)
        || button.identifier && button.label && !/^(更多操作|更多|More actions|More)$/i.test(button.label)
        || back.pid !== title.pid || title.pid !== button.pid || nodes.some(n => isStatusElement(n) && overlapsRow(n, button))) return;
    const a = back.frame, b = title.frame, c = button.frame;
    const overlap = Math.min(a.y + a.h, b.y + b.h, c.y + c.h) - Math.max(a.y, b.y, c.y);
    if (overlap < Math.min(a.h, b.h, c.h) / 2 || a.x + a.w > b.x || b.x + b.w > c.x) return;
    return button;
}
export function favoriteState(e?: Node): XLikeState {
    if (!e) return 'unknown';
    const yes = /^(已赞|已喜欢|取消赞|撤销喜欢|取消喜欢|Unlike|Undo like|Liked)$/i;
    const no = /^(喜欢|赞|Like|Favorite|Favourite)$/i;
    if ((yes.test(e.label) && no.test(e.value)) || (no.test(e.label) && yes.test(e.value))) return 'unknown';
    if (yes.test(e.label) || yes.test(e.value) || e.selected) return 'liked';
    return no.test(e.label) || no.test(e.value) ? 'unliked' : 'unknown';
}
export function postAuthorControl(nodes: Node[]) {
    return one(nodes.filter(e => visible(e) && e.role === 'button' && e.identifier !== 'FollowButton' && !/^(头像|Avatar)/i.test(e.label) && handleOf(e)
        && !nodes.some(row => isStatusElement(row) && containsControl(row, e))));
}
export function postAuthorName(author: Node) {
    return clean(author.label).split(/[。. ]+@/)[0];
}
function rootFromTree(nodes: Node[]): XAuthorText | null {
    const author = postAuthorControl(nodes);
    if (!author) return null;
    const name = postAuthorName(author);
    const attachment = byId(nodes, 'AttachmentContainerView');
    const end = Math.min(...nodes.filter(e => e === attachment || e.identifier === 'TweetDetailsFooter' || e.identifier === 'StatusReplyButton'
        || isStatusElement(e) && e.frame.y > author.frame.y).map(e => e.frame.y));
    const bodies = nodes.filter(e => visible(e) && e.role === 'text' && !e.identifier && !e.label && e.value.trim() && !placeholder.test(textOf(e))
        && e.frame.y > author.frame.y && e.frame.y < end);
    if (!bodies.length && !attachment) return null;
    let separators: string[] = [];
    if (bodies.length > 1) {
        // X 12.46: a blank line is two spaces in a merged status label, but separate
        // aligned text blocks with one line of vertical space in detail. Do not join
        // arbitrary labels, overlapping translations or unbounded text fragments.
        bodies.sort((a, b) => a.frame.y - b.frame.y);
        const gaps = bodies.slice(1).map((e, i) => e.frame.y - bodies[i]!.frame.y - bodies[i]!.frame.h);
        // Without a blank line X can expose touching paragraphs. Use the
        // shortest block as a pitch only for siblings bounded by the post footer.
        const touching = gaps.every(gap => Math.abs(gap) <= 1);
        if (touching) {
            const first = bodies[0]!, footer = byId(nodes, 'TweetDetailsFooter');
            if (!author.pid || !first.parent || footer?.pid !== author.pid || footer.frame.y !== end
                || bodies.some(e => e.pid !== author.pid || e.parent !== first.parent || e.depth !== first.depth
                    || translationMarker.test(e.value))) return null;
        }
        const line = touching ? Math.min(...bodies.map(e => e.frame.h)) : Math.max(...gaps);
        if (line <= 1 || !Number.isFinite(end) || bodies.some((e, i) => {
            const { y, x, h } = e.frame;
            const previous = bodies[i - 1]?.frame;
            return Math.abs(x - bodies[0]!.frame.x) > 1 || y + h > end + 1
                || Math.abs(h - line * Math.max(1, Math.round(h / line))) > 1
                || (previous && Math.abs(y - previous.y - previous.h) > 1
                    && Math.abs(y - previous.y - previous.h - line) > 1);
        })) return null;
        const first = bodies[0]!.frame, last = bodies.at(-1)!.frame;
        if (nodes.some(e => !bodies.includes(e) && visible(e) && e.frame.y >= first.y && e.frame.y < last.y + last.h
            && (e.role === 'button' || e.role === 'text' || e.role === 'link'))) return null;
        separators = gaps.map(gap => Math.abs(gap) <= 1 ? ' ' : '  ');
    }
    const text = bodies.map((e, i) => (separators[i - 1] ?? '') + e.value).join('');
    return { author: name, handle: handleOf(author)!, text, ...(attachment ? { media: attachment.label } : {}),
        ...(/(?:…|\.\.\.|显示更多|Show more)$/i.test(text) ? { truncated: true } : {}) };
}
export function replyField(nodes: Node[]) {
    return one(nodes.filter(e => visible(e) && e.enabled && (e.identifier === 'PersistentComposeTextView'
        || /^(text_field|text_view|text_area)$/.test(e.role))));
}
export function replySend(nodes: Node[]) {
    return one(nodes.filter(e => visible(e) && e.role === 'button' && /^(PersistentReplySubmitButton|ComposeSendTweetButton)$/.test(e.identifier)
        && /^(回复|发布|Reply|Post)$/i.test(e.label)));
}
export function composerIsOpen(nodes: Node[]) {
    return !!replySend(nodes) || nodes.some(e => visible(e) && (e.role === 'keyboard' || e.identifier === 'T1TweetComposeContainerViewController'
        || (e.identifier === 'PersistentComposeTextView' || /^(text_field|text_view|text_area)$/.test(e.role))
            && (e.focused || !!e.value && !placeholder.test(e.value))));
}
export function composerEvidence(nodes: Node[]) {
    const field = replyField(nodes);
    const recipients = one(nodes.filter(e => visible(e) && /^(回复接收者|Replying to|Recipients)$/i.test(e.label)));
    const handles = clean(recipients?.value ?? '').match(/@\w+/g) ?? [];
    const avatar = one(nodes.filter(e => visible(e) && /^TUIAvatarImageView\.\d+$/.test(e.identifier) && handleOf(e)));
    const empty = field && (!field.value && placeholder.test(field.label) || placeholder.test(field.value) && !field.label);
    const unclear = field && !field.value && field.label && !placeholder.test(field.label);
    return { field, handles, actor: avatar && handleOf(avatar), send: replySend(nodes), value: unclear ? null : empty ? '' : field?.value ?? null };
}
const editProfileLabel = /^(编辑个人资料|编辑资料|Edit Profile)$/i;
const editing = (nodes: Node[]) => nodes.some(e => visible(e) && editProfileLabel.test(e.label));
export function otherPostFromTree(nodes: Node[], context: 'standalone' | 'continued' = 'standalone'): XOtherPostSnapshot {
    const detail = detailPage(nodes);
    const boundary = byId(nodes, 'TweetDetailsFooter') ?? postAuthorControl(nodes);
    // A standalone tree without the focused post may contain its ancestors,
    // not its replies. Only continued() can establish a scrolled reply list.
    const placed = !!boundary || context === 'continued';
    const rows = detail ? statusRows(nodes).filter(r => !r.post.promoted && (!boundary || r.element.frame.y > boundary.frame.y))
        .map(r => r.post) : [];
    const marker = (re: RegExp) => nodes.some(e => visible(e) && !isStatusElement(e) && re.test(e.label));
    const commentsState = marker(/^(正在加载|载入中|Loading)[.…]*$/i) ? 'loading'
        : marker(/^(暂无回复|还没有回复|No replies yet|Be the first to reply)$/i) ? 'empty'
        : marker(/^(没有更多回复|已显示全部回复|No more replies|End of thread)$/i) ? 'end' : undefined;
    const post = detail ? rootFromTree(nodes) : null;
    return { page: detail ? 'post' : 'unknown', post,
        ...(commentsState ? { commentsState } : {}),
        like: detail ? favoriteState(likeControl(nodes)) : 'unknown', follow: detail ? followState(followControl(nodes), post?.handle) : 'absent',
        editProfile: editing(nodes), comments: placed ? rows : [], ...(!placed && rows.length ? { unplaced: rows } : {}),
        replies: [], composerOpen: composerIsOpen(nodes) };
}
// Partway through expanding a profile, X can expose neither subtitle.
// These profile-only fields establish a surface, never the owner's handle.
export function compactProfileHeader(nodes: Node[]) {
    const pid = byId(nodes, 'NavigationBackButton')?.pid;
    if (!pid || nodes.some(n => visible(n) && n.identifier === 'ProfileHeaderSubtitle')) return;
    const compact = byId(nodes, 'ProfileHeaderCompressedSubtitle');
    if (compact) return compact.pid === pid ? compact : undefined;
    const bio = byId(nodes, 'ProfileHeaderBio'), date = byId(nodes, 'ProfileHeaderCreatedDate');
    const posts = one(nodes.filter(n => visible(n) && n.role === 'button' && n.selected && /^(帖子|Posts)$/i.test(n.label)));
    if (date?.pid !== pid || posts?.pid !== pid) return;
    if (bio) return bio.pid === pid && bio.frame.y < date.frame.y && date.frame.y < posts.frame.y ? bio : undefined;
    // A profile without a bio can lose both subtitles just before reaching the top.
    // This column proves the surface for scrolling, never an account handle.
    const edit = one(nodes.filter(n => visible(n) && n.role === 'button' && editProfileLabel.test(n.label)));
    if (edit?.pid === pid && edit.enabled && date.role === 'text' && date.frame.y + date.frame.h <= edit.frame.y
        && edit.frame.y + edit.frame.h <= posts.frame.y) return date;
}

// Topmost surface wins. Never recover an identity from a collapsed header in a new session.
export function currentPage(nodes: Node[]): XCurrentPage {
    const shown = nodes.filter(visible);
    if (isLocked(shown)) return { page: 'blocked', reason: '屏幕锁着' };
    const notice = blockingNotice(shown);
    if (notice) return { page: 'blocked', reason: notice };
    if (shown.some(n => /^(menu|popover)$/.test(n.role) || /Context(?:ual)?Menu/i.test(n.identifier))) return { page: 'menu' };
    const close = byId(shown, 'CloseButton');
    if (shown.some(n => n !== close && unknownOverlay(n))) return { page: 'blocked', reason: '未知浮层' };
    if (close) return isVideoPlayer(shown) && !composerIsOpen(shown)
        ? { page: 'player' } : { page: 'blocked', reason: '无法确认媒体浮层' };
    if (composerIsOpen(shown)) return { page: 'composer' };
    if (accountFromDrawer(shown)) return { page: 'drawer' };
    if (shown.some(n => n.identifier === 'ProfileHeaderFollowers') && !byId(shown, 'NavigationBackButton')) {
        return { page: 'unknown', reason: '账号侧栏身份不明确' };
    }
    if (detailPage(shown)) return { page: 'post', kind: shown.some(n => n.role === 'header' && /^Thread$/i.test(n.label)) ? 'thread' : 'postOrThread' };
    const profile = profileFromTree(shown);
    if (profile.page === 'profile' || compactProfileHeader(shown)) {
        const tab = one(shown.filter(n => n.role === 'button' && n.selected && /^(帖子|Posts)$/i.test(n.label)));
        return { page: 'profile', owner: !profile.handle ? 'unknown' : profile.editProfile ? 'self'
            : profile.follow !== 'absent' ? 'other' : 'unknown', postsSelected: !!tab };
    }
    if (homeFromTree(shown).forYou) return { page: 'home', tab: 'forYou' };
    if (byId(shown, 'Timelines_tab')?.selected && !byId(shown, 'NavigationBackButton')
        && one(shown.filter(n => n.role === 'button' && n.selected && /^(正在关注|Following)$/i.test(n.label)))
        && !shown.some(n => n.selected && /^(为你推荐|For You)$/i.test(n.label))) return { page: 'home', tab: 'following' };
    // A vertical drag can hide both tab strips. The floating composer and
    // status list alone do not identify which timeline was selected.
    const app = one(shown.filter(n => n.role === 'application'));
    const fab = byId(shown, 'FabComposeButton');
    if (app?.pid && fab?.pid === app.pid && fab.enabled && fab.role === 'button'
        && fab.frame.y > app.frame.h * .6 && fab.frame.x > app.frame.w / 2
        && shown.every(n => n === app || n === fab || n.pid === app.pid && isStatusElement(n))
        && statusRows(shown).some(r => !r.post.promoted && byId(shown, r.element.identifier) === r.element)) {
        return { page: 'home', tab: 'collapsed' };
    }
    return { page: 'unknown', reason: '无法识别当前页面；没有点击、解锁或恢复标签' };
}

export function profileFromTree(nodes: Node[]): XProfileSnapshot {
    const handle = byId(nodes, 'ProfileHeaderSubtitle');
    const posts = nodes.some(e => visible(e) && e.role === 'button' && e.selected && /^(帖子|Posts)$/i.test(e.label));
    const profile = !!handle && !!byId(nodes, 'NavigationBackButton') && !detailPage(nodes) && !isVideoPlayer(nodes);
    const account = profile ? handleOf(handle) : null;
    return { page: profile ? 'profile' : 'unknown', handle: account,
        follow: followState(followControl(nodes), account), editProfile: editing(nodes),
        posts: profile && posts ? statusRows(nodes).map(r => r.post) : [] };
}
