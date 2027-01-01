import { deletionConfirmed, statusId, type DeletionContext, type DeletionReadback } from '../pages/deletion.js';
import { sameHandle, samePost, uniquePost, type XAuthorText } from '../pages/types.js';
import { cardWindow, controlSelector, inCard, mergedRowIssue } from './iph-card.js';
import { moreActions, type IphElement as Node } from './iph-client.js';
import { proveParent, type ActionResult } from './iph-interactions.js';
import { anchor, atComment, back, continued, matchesSourceCard, openComment, verifiedSelf, type Detail } from './iph-navigation.js';
import { check, ensure, sameFrame, selectorFor, stableRow, uniqueRow, type PageSession, type View } from './iph-screen.js';
import { addedDialog, blockingNotice, byId, composerIsOpen, contained, exactText, fullNode, isVideoPlayer, menuSourceClear, moreControl, one, otherPostFromTree, sameAx, statusRows, tree, visible, type Surface } from './iph-snapshot.js';

const moreLabel = /^(?:更多操作|更多|More actions|More)$/i;
const overlay = (n: Node) => /^(?:alert|sheet|dialog|menu|popover)$/i.test(n.role)
    || /(?:ActionSheet|AlertController|Popover|Modal|ContextMenu|ContextualMenu)/i.test(n.identifier)
    || n.role === 'button' && /^(?:取消|关闭|删除|删除帖子|Cancel|Close|Delete|Delete post)$/i.test(n.label);

function idleView(v: Pick<View, 'nodes'>) {
    return !blockingNotice(v.nodes) && !composerIsOpen(v.nodes) && !isVideoPlayer(v.nodes) && !byId(v.nodes, 'CloseButton')
        && !v.nodes.some(n => visible(n) && (n.focused || overlay(n)));
}

function idle(v: View) {
    ensure(idleView(v), '有未知弹层或编辑器，未操作删除');
}

function processOf(v: View) {
    const nav = byId(v.nodes, 'NavigationBackButton');
    const pid = nav?.pid;
    ensure(nav?.id && pid && Number.isSafeInteger(pid) && pid > 0 && v.nodes.every(n => n.pid === pid), '删除来源页面或进程不明确');
    return { pid, navId: nav.id };
}

function rootVisible(d: Detail, v: View) {
    const current = continued(d, v);
    const post = otherPostFromTree(v.nodes).post;
    ensure(post && !post.truncated && !post.promoted && sameHandle(post.handle, d.target.handle)
        && post.author === d.target.author && post.text === d.target.text, '没有读到同一详情主对象');
    return current;
}

function commentRow(d: Detail, id: string, actor: string) {
    const comment = uniquePost(d.snapshot.comments, id);
    const row = uniqueRow(d.view, id);
    ensure(comment && samePost(comment, row.post) && !comment.promoted && !comment.truncated && !row.post.truncated
        && (comment.handle === undefined || sameHandle(comment.handle, actor))
        && (row.post.handle === undefined || sameHandle(row.post.handle, actor))
        && (comment.parentId === undefined || comment.parentId === d.target.id), '指定评论的记录、作者或父级不符');
    return row;
}

function sameComment(before: XAuthorText, after: XAuthorText) {
    return samePost(before, after) && before.author === after.author && before.text === after.text
        && before.media === after.media;
}

type Subject = { context: DeletionContext; detail: Detail; source?: View; comment?: XAuthorText; thread?: Detail };

function observe(subject: Subject, view: View) {
    idle(view);
    ensure(processOf(view).pid === subject.context.pid, '删除目标进程已变化');
    if (subject.context.kind === 'post') return rootVisible(subject.detail, view);
    const current = continued(subject.detail, view);
    const row = commentRow(current, subject.context.targetId, subject.context.actor);
    const stable = stableRow(subject.detail.view, view, subject.context.targetId);
    ensure(stable.element === row.element && row.element.pid === subject.context.pid && row.element.id && subject.comment
        && sameComment(subject.comment, row.post), '没有回到同一父级的同一条评论');
    return current;
}

async function subjectFor(s: PageSession, d: Detail, commentId?: string, commentHandle?: string, selfSource?: View,
    threadInput?: { commentBody: string }): Promise<Subject> {
    const actor = s.options.expectedHandle;
    const id = d.target.id;
    ensure(statusId(id) && sameHandle(actor, actor) && sameHandle(d.target.handle, d.target.handle)
        && samePost(d.target, d.snapshot.post) && !d.target.truncated && !d.target.promoted, '指定删除来源身份不明确');
    if (commentId === undefined) {
        // The caller opens d through openOwnDetail from this View and binds id
        // to the publication ledger. A visible old card is not proof of creation time.
        ensure(commentHandle === undefined && selfSource && sameHandle(d.target.handle, actor) && d.target.parentId === undefined,
            '删除本人新帖必须从核实过的本人帖子页打开');
        idle(selfSource);
        const profile = verifiedSelf(selfSource, actor);
        const card = uniquePost(profile.posts ?? [], id);
        ensure(profile.handle && card && card.parentId === undefined && matchesSourceCard(card, d.target), '本人帖子页没有同一条新帖');
        uniqueRow(selfSource, id);
        const origin = processOf(selfSource), opened = processOf(d.view);
        ensure(opened.pid === origin.pid && opened.navId !== origin.navId, '没有独立的本人帖子详情栈');
        const context: DeletionContext = { kind: 'post', actor: profile.handle, stack: origin.navId, pid: origin.pid, targetId: id };
        return { context, source: selfSource, detail: observe({ context, detail: d }, await s.view()) };
    }

    ensure(statusId(commentId) && commentId !== id && (commentHandle === undefined || sameHandle(commentHandle, actor)),
        '只能删除本账号的指定评论');
    const initial = await s.view();
    idle(initial);
    const parent = await atComment(s, continued(d, initial), commentId);
    idle(parent.view);
    const { pid } = processOf(parent.view);
    const original = commentRow(parent, commentId, actor);
    // Being below a main post is not proof of parentage: flattened AX rows
    // can be nested replies. Open the independent child and verify both facts.
    const child = await openComment(s, parent, commentId, actor);
    idle(child.view);
    const owner = child.target.handle;
    ensure(child.target.id === commentId && owner && sameHandle(owner, actor) && !child.target.truncated
        && !child.target.promoted && matchesSourceCard(original.post, child.target), '独立评论并非本账号的指定评论');
    const context: DeletionContext = { kind: 'comment', actor: owner, stack: parent.anchor, pid, targetId: commentId, parentId: id };
    if (threadInput) {
        ensure(child.target.text === threadInput.commentBody && processOf(child.view).pid === pid, '指定评论与原写入正文或进程不符');
        const proven = await proveParent(s, child, parent.target, true);
        return { context, detail: parent, comment: original.post, thread: rootVisible(proven, await s.view()) };
    }
    const proven = await proveParent(s, child, parent.target, true);
    const childView = await s.view();
    idle(childView);
    const restored = await back(s, rootVisible(proven, childView).view);
    idle(restored);
    const detail = continued(parent, restored);
    const returned = commentRow(detail, commentId, actor);
    ensure(processOf(restored).pid === pid && returned.element.pid === pid && sameComment(original.post, returned.post),
        '核对父级后未返回同一条评论');
    return { context, detail, comment: returned.post };
}

async function openMore(s: PageSession, subject: Subject, current: Detail) {
    const { context, detail } = subject;
    const { view } = current;
    ensure(menuSourceClear(view.nodes) && tree(view), '删除来源页的控件树不完整或有浮层');
    const checkMenu = (menu: Surface) => parseFinalDeleteConfirmation(view, menu, context.kind);
    if (context.kind === 'post') {
        const old = moreControl(detail.view.nodes), next = moreControl(view.nodes);
        ensure(old && next && old.id && next.id === old.id && sameFrame(old, next) && old.enabled && next.enabled
            && next.pid === context.pid && old.pid === next.pid && next.label === old.label && !next.selected,
        '没有稳定且归属明确的主帖更多按钮');
        const selector = selectorFor(view, next);
        ensure(selectorFor(detail.view, old) === selector, '主帖更多按钮选择器已变化');
        return s.tap(selector, 'menu', checkMenu);
    }
    const row = stableRow(detail.view, view, context.targetId).element;
    const old = uniqueRow(detail.view, context.targetId).element;
    ensure(row.id === old.id && old.pid === context.pid && row.pid === context.pid, '指定评论行或进程已变化');
    const buttons = view.nodes.filter(n => n.identifier === 'StatusMoreButton' && inCard(view, row, n));
    const actions = (node: Node) => (node.customActions ?? []).filter((name): name is typeof moreActions[number] =>
        moreActions.some(action => action === name));
    const names = actions(row), prev = actions(old);
    if (buttons.length) {
        const button = buttons[0];
        const prior = detail.view.nodes.filter(n => n.identifier === 'StatusMoreButton' && inCard(detail.view, old, n));
        ensure(buttons.length === 1 && button && button.role === 'button' && button.enabled && button.id
            && button.parent === row.id && view.nodes.filter(n => n.id === row.id).length === 1
            && button.pid === context.pid && moreLabel.test(button.label) && !button.selected
            && prior.length === 1 && prior[0]?.id === button.id && prior[0].parent === old.id && prior[0].enabled
            && prior[0].pid === button.pid && prior[0].label === button.label && sameFrame(prior[0], button)
            && !names.length && !prev.length, '评论没有稳定且唯一的更多按钮');
        return s.tap(selectorFor(view, button), 'menu', checkMenu);
    }
    const name = one(names);
    ensure(name && one(prev) === name && !mergedRowIssue(view, row)
        && !mergedRowIssue(detail.view, old), '评论没有稳定、可独立执行的更多动作');
    return s.openNamed('more', context.targetId, context.pid, name, checkMenu);
}

type Kind = DeletionContext['kind'];

const postQuestion = /^(?:Delete (?:this )?post\?|Are you sure you want to delete this post\?|删除(?:这条|此|该|这个)?帖子[？?]|(?:你确定要|确定要|确定|要)删除(?:这条|此|该|这个)?帖子吗[？?])$/i;
const replyQuestion = /^(?:Delete (?:this )?reply\?|Are you sure you want to delete this reply\?|删除(?:这条|此|该|这个)?回复[？?]|(?:你确定要|确定要|确定|要)删除(?:这条|此|该|这个)?回复吗[？?])$/i;
const deleteLabel = /^(?:删除|删除帖子|Delete|Delete post)$/;

/** Strict AX structure for replay; this does not itself calibrate a live entry. */
export function parseFinalDeleteConfirmation(before: Surface, menu: Surface, kind: Kind) {
    if (!idleView(before)) return;
    const dialog = addedDialog(before, menu);
    if (!dialog) return;
    const { container, children } = dialog;
    const prompt = one(children.filter(n => {
        const text = exactText(n);
        return /^(?:text|header)$/.test(n.role) && text !== null
            && (postQuestion.test(text) || kind === 'comment' && replyQuestion.test(text));
    }));
    const cancel = one(children.filter(n => n.role === 'button' && n.enabled && /^(?:取消|Cancel)$/.test(n.label) && !n.value));
    const confirm = one(children.filter(n => n.role === 'button' && n.enabled && !n.identifier && deleteLabel.test(n.label) && !n.value));
    if (!prompt || !cancel || !confirm) return;
    const selector = controlSelector(menu, confirm), cancelSelector = controlSelector(menu, cancel);
    if (!selector || !cancelSelector || selector === cancelSelector) return;
    return { nodes: [container, prompt, cancel, confirm], selector };
}

function replacementMenu(version: string, source: Surface, first: Surface) {
    if (version !== '12.46' || !idleView(source) || !menuSourceClear(source.nodes) || !moreControl(source.nodes)) return;
    const base = tree(source), menu = tree(first);
    if (!base || !menu || base.app.label !== 'X' || !sameAx(base.app, menu.app)
        || first.screen.width !== source.screen.width || first.screen.height !== source.screen.height) return;
    const cleanNew = (n: Node, v: Surface) => n.parent === base.app.id && n.enabled && !n.value && !n.focused
        && !n.selected && !n.customActions?.length && fullNode(v, n) && !base.byObject.has(n.id);
    const labels = ['删除帖子', '推广帖子', '查看分析', '查看帖子互动', '置顶到你的个人资料', '添加到亮点', '添加/移除内容披露', '隐藏此对话'];
    const buttons = menu.nodes.filter(n => n !== menu.app);
    if (buttons.length !== labels.length + 1 || buttons.some(n => n.role !== 'button' || n.identifier || !cleanNew(n, first))) return;
    const backdrop = one(buttons.filter(n => n.label === '关闭关联菜单'));
    if (!backdrop || backdrop.frame.x !== 0 || backdrop.frame.y !== 0 || backdrop.frame.w !== first.screen.width
        || backdrop.frame.h !== first.screen.height) return;
    const entries = buttons.filter(n => n !== backdrop).sort((a, b) => a.frame.y - b.frame.y);
    if (entries.some((n, i) => {
        const prev = entries[i - 1];
        return n.label !== labels[i] || (prev ? Math.abs(prev.frame.y + prev.frame.h - n.frame.y) >= 1
            || Math.abs(prev.frame.x - n.frame.x) >= 1 || Math.abs(prev.frame.w - n.frame.w) >= 1
            || Math.abs(prev.frame.h - n.frame.h) >= 1 : n.frame.y > first.screen.height / 4);
    })) return;
    return { base, menu, cleanNew, firstDelete: entries[0]! };
}

function replacementDialog(version: string, source: Surface, first: Surface, final: Surface) {
    const entry = replacementMenu(version, source, first), prompt = tree(final);
    if (!entry || !prompt || !sameAx(entry.base.app, prompt.app)
        || final.screen.width !== source.screen.width || final.screen.height !== source.screen.height) return;
    const fields = prompt.nodes.filter(n => n !== prompt.app);
    if (fields.length !== 4 || fields.some(n => !entry.cleanNew(n, final) || entry.menu.byObject.has(n.id))) return;
    const field = (identifier: string, role: string, label: string) => one(fields.filter(n => n.identifier === identifier && n.role === role && n.label === label));
    const title = field('xds_alert_title', 'header', '删除帖子');
    const message = field('xds_alert_message', 'text', '你确定要删除这个帖子吗？');
    const cancel = field('xds_alert_action_1', 'button', '取消');
    const confirm = field('xds_alert_action_0', 'button', '删除');
    if (!title || !message || !cancel || !confirm) return;
    const a = cancel.frame, b = confirm.frame, t = title.frame, m = message.frame;
    if (Math.abs(t.x - m.x) >= 1 || Math.abs(t.w - m.w) >= 1 || t.y + t.h > m.y || m.y + m.h > a.y
        || Math.abs(a.y - b.y) >= 1 || Math.abs(a.w - b.w) >= 1 || Math.abs(a.h - b.h) >= 1
        || a.x + a.w >= b.x || m.x < a.x || m.x + m.w > b.x + b.w || Math.abs(a.x + b.x + b.w - final.screen.width) >= 2
        || a.y < final.screen.height * .4 || b.y + b.h > final.screen.height * .7) return;
    const cancelSelector = controlSelector(final, cancel);
    if (cancelSelector === 'id=xds_alert_action_1' && controlSelector(final, confirm) === 'id=xds_alert_action_0') {
        return { cancelSelector, confirm };
    }
}

/** Diagnostic inspection never exposes the destructive selector. */
export function inspectThreadDeleteConfirmation(version: string, source: Surface, first: Surface, final: Surface) {
    const dialog = replacementDialog(version, source, first, final);
    if (dialog) return { cancelSelector: dialog.cancelSelector };
}

function sameSurface(a: Surface, b: Surface) {
    return a.screen.width === b.screen.width && a.screen.height === b.screen.height && a.nodes.length === b.nodes.length
        && a.nodes.every(n => b.nodes.some(m => sameAx(n, m)));
}

function exactButton(v: Surface, node: Node, label: string) {
    ensure(node.role === 'button' && node.label === label && /^[a-f0-9]{8}$/.test(node.id)
        && v.nodes.filter(n => n.id === node.id || n.identifier === node.id).length === 1,
    '删除相关按钮不是唯一的原生对象');
    return `label=${label} id=${node.id} role=button`;
}

async function submitFromThread(s: PageSession, subject: Subject, thread: Detail) {
    const current = rootVisible(thread, await s.view());
    idle(thread.view);
    idle(current.view);
    const source = current.view, old = moreControl(thread.view.nodes), more = moreControl(source.nodes);
    const priorApp = tree(thread.view)?.app, app = tree(source)?.app;
    ensure(app && priorApp && sameAx(app, priorApp) && app.label === 'X' && app.pid === subject.context.pid
        && processOf(source).navId !== processOf(subject.detail.view).navId && menuSourceClear(source.nodes)
        && old && more && sameAx(old, more) && selectorFor(source, more) === selectorFor(thread.view, old),
    '本人评论线程的更多操作已变化');
    const version = s.options.appVersion;
    const firstCheck = (v: Surface) => !!replacementMenu(version, source, v);
    const first = await s.tap(exactButton(source, more, '更多操作'), 'menu', firstCheck);
    const again = await s.view('menu', firstCheck);
    const entry = replacementMenu(version, source, again);
    ensure(entry && sameSurface(first, again), '第一层删除菜单已变化');
    const selector = exactButton(again, entry.firstDelete, '删除帖子');
    await s.submitThreadDeletion(current.target.text, async () => {
        const live = await s.view('menu', firstCheck);
        ensure(sameSurface(again, live), '记录意图后第一层删除菜单已变化');
        return selector;
    }, async () => {
        const finalCheck = (v: Surface) => !!replacementDialog(version, source, again, v);
        const prompt = await s.view('menu', finalCheck);
        const fresh = await s.view('menu', finalCheck);
        const final = replacementDialog(version, source, again, fresh);
        ensure(replacementDialog(version, source, again, prompt) && final && sameSurface(prompt, fresh), '最终删除确认已变化，未重试');
        return exactButton(fresh, final.confirm, '删除');
    });
}

const postDeletedByYou = /^(?:This post (?:was|has been) deleted by you[.]?|You (?:have )?deleted this post[.]?|(?:你已删除(?:了)?这条帖子|你删除了这条帖子|(?:这条|此|该)帖子已被你删除)[。]?)$/i;
const replyDeletedByYou = /^(?:This reply (?:was|has been) deleted by you[.]?|You (?:have )?deleted this reply[.]?|(?:你已删除(?:了)?这条回复|你删除了这条回复|(?:这条|此|该)回复已被你删除)[。]?)$/i;

/** A bare user message, generic unavailable text or an unkeyed toast is not a tombstone. */
export function parseDeleteTombstone(before: Surface, after: Surface, targetId: string, kind: Kind) {
    const prior = tree(before), next = tree(after);
    if (!prior || !next || !sameAx(prior.app, next.app) || !statusId(targetId)) return;
    const old = byId(prior.nodes, targetId), record = one(statusRows(prior.nodes).filter(r => r.element === old));
    const row = byId(next.nodes, targetId);
    if (!old || !record || !row || row.role !== 'other' || row.label || row.value || row.hint || row.customActions?.length
        || row.selected || row.focused || next.byObject.has(old.id) || prior.byObject.has(row.id) || !fullNode(after, row)) return;
    const owns = cardWindow(after, row.frame);
    if (!owns.readable || owns.clippedBottom) return;
    const seen = new Set([row.id]);
    let parent = row.parent;
    while (parent !== next.app.id) {
        if (!parent || seen.has(parent)) return;
        seen.add(parent);
        const n = next.byObject.get(parent);
        if (!n || n.role !== 'other' || statusId(n.identifier)) return;
        parent = n.parent;
    }
    const marker = one(next.nodes.filter(n => n.parent === row.id));
    if (!marker || marker.role !== 'text' || marker.identifier || marker.focused || marker.selected || marker.customActions?.length
        || !fullNode(after, marker) || !contained(row, marker) || prior.byObject.has(marker.id)
        || next.nodes.some(n => n.parent === marker.id)) return;
    const text = exactText(marker);
    if (!text || text === record.post.text || !(postDeletedByYou.test(text) || kind === 'comment' && replyDeletedByYou.test(text))) return;
    return { row, marker: { kind: 'status-tombstone', statusId: row.identifier } as const };
}

function finalControl(subject: Subject, current: Detail, menu: View) {
    const dialog = parseFinalDeleteConfirmation(current.view, menu, subject.context.kind);
    ensure(dialog, '没有独立且归属明确的删除确认；未点第一层删除');
    const background = { ...menu, nodes: menu.nodes.filter(n => !dialog.nodes.includes(n)) };
    observe(subject, background);
    return dialog;
}

function deletionReadback(subject: Subject, after: View): DeletionReadback | undefined {
    idle(after);
    const { context, detail, source } = subject;
    const { pid, navId } = processOf(after);
    if (pid !== context.pid) return;
    const proof = parseDeleteTombstone(source ?? detail.view, after, context.targetId, context.kind);
    if (!proof) {
        if (subject.thread && context.kind === 'comment' && anchor(after) === context.stack
            && rootVisible(detail, after).target.id === context.parentId) {
            // Diagnose two distinct non-successes without turning absence
            // on the right page into deletion evidence.
            if (statusRows(after.nodes).some(({ post }) => post.id === context.targetId)) {
                throw new Error('同一父帖仍能读到指定评论，未验证删除');
            }
            throw new Error('同一父帖未提供指定评论的明确删除标记');
        }
        return;
    }
    const targetStillPresent = statusRows(after.nodes).some(({ post }) => post.id === proof.marker.statusId);
    if (context.kind === 'post') {
        const profile = verifiedSelf(after, context.actor);
        if (!profile.handle || navId !== context.stack) return;
        return { context: { kind: 'post', actor: profile.handle, stack: navId, pid, targetId: proof.marker.statusId },
            marker: proof.marker, targetStillPresent };
    }
    // The parent status ID was established on entry to this exact stack.
    // Re-read its author and body; a displaced thread or ancestor is not proof.
    const stack = anchor(after);
    const parent = rootVisible(detail, after);
    const footer = byId(after.nodes, 'TweetDetailsFooter');
    if (stack !== context.stack || !parent.target.id || !footer || proof.row.frame.y < footer.frame.y + footer.frame.h) return;
    return { context: { kind: 'comment', actor: context.actor, stack, pid, parentId: parent.target.id, targetId: proof.marker.statusId },
        marker: proof.marker, targetStillPresent };
}

export async function deleteOwn(s: PageSession, d: Detail, commentId?: string, commentHandle?: string, selfSource?: View,
    threadInput?: { commentBody: string }): Promise<ActionResult> {
    s.requireSubmit('未取得一次性删除授权');
    if (threadInput) ensure(s.options.appVersion === '12.46' && commentId && commentHandle && !selfSource
        && threadInput.commentBody.trim(), '未校准的独立评论删除入口');
    const subject = await subjectFor(s, d, commentId, commentHandle, selfSource, threadInput);
    if (subject.thread) {
        await submitFromThread(s, subject, subject.thread);
        check(deletionConfirmed(subject.context, deletionReadback(subject, await s.view())));
    } else {
        const current = observe(subject, await s.view());
        const menu = await openMore(s, subject, current);
        const selection = finalControl(subject, current, menu);
        await s.submit(selection.selector, '', async () => {
            const checkMenu = (menu: Surface) => parseFinalDeleteConfirmation(current.view, menu, subject.context.kind);
            const fresh = finalControl(subject, current, await s.view('menu', checkMenu));
            ensure(fresh.selector === selection.selector && fresh.nodes.every((n, i) => sameAx(n, selection.nodes[i]!)),
                '记录意图后删除确认或其归属已变化');
        });
    }
    // A failed proof after submission is ambiguous, not retryable.
    check(deletionConfirmed(subject.context, deletionReadback(subject, await s.view())));
    return { evidence: { deletedId: subject.context.targetId, ...(subject.context.kind === 'comment'
        ? { commentId: subject.context.targetId, parentId: subject.context.parentId } : {}), ownerVerified: true } };
}
