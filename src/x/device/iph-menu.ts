import { sameHandle } from '../pages/types.js';
import type { IphElement as Node } from './iph-client.js';
import { controlSelector } from './iph-card.js';
import { addedDialog, exactText, fullNode, isStatusElement, menuSourceClear, one, overlapsRow, sameAx, tree, type Surface } from './iph-snapshot.js';
import { ensure, selectorFor, type PageSession, type View } from './iph-screen.js';

export { addedDialog, contained, exactText, fullNode, sameAx, tree, type Surface } from './iph-snapshot.js';

type ToggleMenu = { action: 'repost' | 'unrepost' } | { action: 'unfollow'; handle: string };
type Menu = ToggleMenu | { action: 'quote' };
const repostMenu = /^(?:显示转帖(?:选项|菜单)|Show (?:repost|retweet) (?:options|menu))$/i;
const liveRepostHint = '将此帖子转帖';
const unfollowMenu = /^(?:显示取消关注确认(?:框)?|Show unfollow confirmation)$/i;
const actionText = (text: string) => text.trim().replace(/[。.]$/, '');
export const repostForward = /^(?:将此帖子转帖|转帖此帖子|(?:Repost|Retweet) this (?:post|tweet))$/i;
export function menuOnly(n: Node) {
    return n.identifier === 'StatusRetweetButton' && actionText(n.hint ?? '') === liveRepostHint
        || [n.hint ?? '', n.label, n.value].map(actionText).some(text => repostMenu.test(text) || unfollowMenu.test(text));
}

// The 12.46 sheet hides the source AX tree entirely. Accept only the observed
// two new buttons in the same app, following a revalidated, versioned opener.
function simpleRepostDialog(before: Surface, menu: Surface) {
    const base = tree(before), next = tree(menu);
    if (!base || !next || !sameAx(base.app, next.app) || before.screen.width !== menu.screen.width
        || before.screen.height !== menu.screen.height || !menuSourceClear(base.nodes) || !menuSourceClear(next.nodes)
        || next.nodes.length !== 3) return;
    const added = next.nodes.filter(n => n !== next.app);
    if (added.length !== 2 || added.some(n => !fullNode(menu, n) || n.role !== 'button' || n.identifier
        || n.value || n.hint || !n.enabled || n.selected || n.parent !== next.app.id || n.customActions?.length
        || base.byObject.has(n.id)) || overlapsRow(added[0]!, added[1]!)) return;
    const repost = added.find(n => n.label === '转帖');
    const quote = added.find(n => n.label === '引用');
    if (!repost || !quote) return;
    const a = repost.frame, b = quote.frame;
    if (a.y < menu.screen.height / 2 || a.w < menu.screen.width * .8
        || Math.abs(a.x - b.x) >= 1 || Math.abs(a.w - b.w) >= 1 || Math.abs(a.y + a.h - b.y) >= 1) return;
    return { container: next.app, children: added };
}

function menuChoice(before: Surface, menu: Surface, spec: Menu, liveLayout: boolean) {
    const simple = liveLayout && simpleRepostDialog(before, menu);
    const dialog = simple || addedDialog(before, menu);
    ensure(dialog, '菜单未保留唯一、完整的来源页面');
    const { container, children } = dialog;
    const button = (pattern: RegExp) => one(children.filter(n => n.role === 'button' && n.enabled && !n.identifier
        && !n.value && !menuOnly(n) && pattern.test(n.label) && controlSelector(menu, n)));
    const cancel = button(/^(?:取消|Cancel)$/i);
    if (!simple) ensure(cancel, '菜单没有可确认的取消入口');
    let choice: Node | undefined;
    if (spec.action === 'unfollow') {
        const handle = spec.handle.replace(/^@/, '').toLowerCase();
        const question = one(children.filter(n => n.role === 'header' || n.role === 'text'));
        const title = question && exactText(question)?.toLowerCase();
        ensure(/^\w{1,15}$/.test(handle) && title && [`取消关注 @${handle}？`, `取消关注@${handle}？`, `unfollow @${handle}?`].includes(title),
            '取消关注确认框未指明同一账号');
        choice = button(/^(?:取消关注|Unfollow)$/i);
    } else {
        const repost = button(/^(?:转帖|Repost|Retweet)$/i);
        const undo = button(/^(?:撤销转帖|取消转帖|Undo repost|Undo retweet|Unrepost)$/i);
        const quote = button(/^(?:引用|引用帖子|Quote|Quote post)$/i);
        ensure(quote && (!!repost !== !!undo), '转帖菜单不完整或正反向冲突');
        choice = spec.action === 'quote' ? quote : spec.action === 'repost' ? repost : undo;
    }
    const selector = controlSelector(menu, choice);
    ensure(selector, '菜单缺少指定操作');
    return { nodes: [container, ...children], selector };
}

// X 12.46 may expose a visible repost button with a forwarding hint while
// pressing it still opens the repost/quote sheet. Treat that hint as a menu
// opener; a direct write remains available only when no menu hint is present.
export async function openActionMenu(s: PageSession, before: View, trigger: Node, spec: Menu,
    recheck: (view: View) => Node | undefined) {
    s.requireSubmit();
    return inspectActionMenu(s, before, trigger, spec, recheck);
}

/** Quote is the only menu choice that just opens an editor. No write selector escapes this preview path. */
export async function openQuoteMenuEditor(s: PageSession, before: View, trigger: Node,
    recheck: (view: View) => Node | undefined) {
    const choice = await inspectActionMenu(s, before, trigger, { action: 'quote' }, recheck);
    await choice.recheck();
    return s.tap(choice.selector, 'compose');
}

async function inspectActionMenu(s: PageSession, before: View, trigger: Node, spec: Menu,
    recheck: (view: View) => Node | undefined) {
    const actor = s.options.expectedHandle;
    ensure(sameHandle(actor, actor) && (spec.action !== 'unfollow'
        || /^@?[A-Za-z0-9_]{1,15}$/.test(spec.handle) && !sameHandle(spec.handle, actor)), '菜单账号不明确或是本人');
    const hint = actionText(trigger.hint ?? '');
    const liveLayout = s.options.appVersion === '12.46' && (spec.action === 'repost' || spec.action === 'quote')
        && hint === liveRepostHint && trigger.label === '转帖' && !trigger.selected;
    const opener = spec.action === 'unfollow'
        ? trigger.identifier === 'FollowButton' && unfollowMenu.test(hint)
        : trigger.identifier === 'StatusRetweetButton' && (repostMenu.test(hint) || liveLayout)
            && ![trigger.label, trigger.value].some(text => repostForward.test(actionText(text)));
    const base = tree(before);
    ensure(opener && trigger.role === 'button' && fullNode(before, trigger) && base && menuSourceClear(before.nodes)
        && !base.nodes.some(n => isStatusElement(n) && overlapsRow(n, trigger)), '当前控件不能证明只打开菜单，未按');
    const selector = selectorFor(before, trigger);
    ensure(selector === `id=${trigger.identifier}`, '菜单入口标识不唯一');
    const fresh = await s.view();
    const current = recheck(fresh), nextTree = tree(fresh);
    ensure(current && sameAx(current, trigger) && fullNode(fresh, current) && selectorFor(fresh, current) === selector
        && before.screen.width === fresh.screen.width && before.screen.height === fresh.screen.height
        && nextTree?.nodes.length === base.nodes.length && menuSourceClear(fresh.nodes)
        && base.nodes.every(n => {
            const next = nextTree.byObject.get(n.id);
            return next && sameAx(n, next);
        }), '菜单入口或来源已变化');
    const checkMenu = (v: Surface) => menuChoice(fresh, v, spec, liveLayout);
    const first = checkMenu(await s.tap(selector, 'menu', checkMenu));
    s.trace.push(`menu:${spec.action}`);
    return { selector: first.selector, recheck: async () => {
        const next = checkMenu(await s.view('menu', checkMenu));
        ensure(next.selector === first.selector && next.nodes.every(n => first.nodes.some(old => sameAx(n, old))), '菜单或确认对象已变化');
    } };
}

export async function submitToggle(s: PageSession, before: View, trigger: Node | undefined,
    recheck: (view: View) => Node | undefined, menu?: ToggleMenu) {
    ensure(trigger?.id, '缺少可核对的操作控件');
    if (menu) {
        const choice = await openActionMenu(s, before, trigger, menu, recheck);
        return s.submit(choice.selector, '', choice.recheck);
    }
    ensure(!menuOnly(trigger), '当前是菜单入口，不能当直接操作提交');
    const selector = selectorFor(before, trigger);
    await s.submit(selector, '', async () => {
        const fresh = await s.view();
        const next = recheck(fresh);
        ensure(next && next.id === trigger.id && next.pid === trigger.pid && !menuOnly(next)
            && selectorFor(fresh, next) === selector, '记录意图后控件或状态已变化');
    });
}
