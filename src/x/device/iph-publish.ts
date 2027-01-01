import { createdAfterSubmit, publishedPost } from '../pages/publication.js';
import { sha256 } from '../repository.js';
import { sameHandle, type XAuthorText } from '../pages/types.js';
import { readbackMismatchReason } from './actions.js';
import { resolveCaption } from './iph-card.js';
import { attachmentNodes, readMedia, verifyAttachment, type MediaAsset } from './iph-media.js';
import { assertOther, back, continued, openOwnDetail, returnStack, selfProfile, verifiedSelf, type Detail, type Visit } from './iph-navigation.js';
import { check, ensure, hasRowAction, PageSession, selectorFor, stableRow, uniqueRow, type View } from './iph-screen.js';
import { byId, composerEvidence, composerIsOpen, fullNode, homeFromTree, isStatusElement, menuSourceClear, one, ownsStatusControl, quoteControl, repostControl, sameAx, statusRows, visible, visibleStatusElements } from './iph-snapshot.js';
import { openQuoteMenuEditor, menuOnly } from './iph-menu.js';

function postComposer(v: View, actor: string, expected: string, hasMedia: boolean, origin?: QuoteOrigin) {
    const e = composerEvidence(v.nodes);
    const { field, send } = e;
    ensure(field?.focused && field.id && send?.id && send.identifier === 'ComposeSendTweetButton'
        && sameHandle(e.actor, actor) && !e.handles.length && !v.nodes.some(n => /^(回复接收者|Replying to|Recipients)$/i.test(n.label)),
    '发帖器身份、焦点或收件对象不明确');
    ensure(e.value === expected, expected ? readbackMismatchReason(e.value, expected) : '发帖器已有草稿，未修改');
    const attachments = attachmentNodes(v);
    const removeVisible = v.nodes.some(n => n.identifier === 'ComposeAttachmentRemoveButton' && visible(n));
    // A quote can enable Send by itself. Its target must still pass the
    // independent status-ID check below before any text can be entered.
    const sendMatchesDraft = expected || hasMedia ? send.enabled : !send.enabled || !!origin;
    ensure(sendMatchesDraft && (hasMedia ? attachments.length === 1 : !attachments.length && !removeVisible),
        '发帖器附件或提交状态不明确');
    // In the editor the input placeholder can sit above the quoted preview.
    const rows = v.nodes.filter(n => visible(n) && isStatusElement(n));
    // These preview controls are not status rows and cannot prove origin by themselves.
    const unverifiedQuote = v.nodes.some(n => visible(n) && (n.identifier === 'QuotedStatusView' || n.identifier.startsWith('QuotedStatus.')));
    if (origin) {
        const quoted = origin.detail.target;
        const item = one(statusRows(v.nodes, rows));
        ensure(!unverifiedQuote && rows.length === 1 && item?.element.id && item.element.enabled && fullNode(v, item.element)
            && !origin.detail.view.nodes.some(n => n.id === item.element.id)
            && item.post.id === quoted.id && !item.post.promoted && !item.post.truncated && item.post.author === quoted.author
            && item.post.text === quoted.text && (!item.post.handle || sameHandle(item.post.handle, quoted.handle)),
        '发帖器没有指定的引用原帖');
    } else ensure(!rows.length && !unverifiedQuote, '检测到未知引用或其他帖子');
    return { field, send };
}

export async function beginPost(s: PageSession, source?: View) {
    const home = await s.view();
    ensure(homeFromTree(home.nodes).forYou, '发帖必须从 For You 主页开始');
    const previous = new Set(visibleStatusElements(home.nodes).map(n => n.identifier));
    const button = byId(home.nodes, 'FabComposeButton');
    ensure(button?.role === 'button' && /^(撰写帖子|Compose post|Post)$/i.test(button.label), '没有唯一撰写帖子控件');
    if (source) {
        const previousButton = byId(source.nodes, 'FabComposeButton');
        ensure(previousButton?.id && sameAx(previousButton, button), '撰写帖子入口已变化');
    }
    const editor = await s.tap(selectorFor(home, button), 'compose');
    postComposer(editor, s.options.expectedHandle, '', false);
    s.trace.push('post:empty');
    return { previous, editor };
}

/** No text input, permission prompts, or send path, even when run by the scheduler. */
export async function previewPost(s: PageSession, source?: View) {
    const { previous, editor } = await beginPost(s, source);
    const again = await s.view('compose');
    const first = postComposer(editor, s.options.expectedHandle, '', false);
    const fresh = postComposer(again, s.options.expectedHandle, '', false);
    ensure(first.field.id === fresh.field.id && first.send.id === fresh.send.id, '发帖器已变化');
    const cancel = one(again.nodes.filter(n => n.role === 'button' && /^(取消|Cancel)$/i.test(n.label)));
    const restored = await s.tap(selectorFor(again, cancel));
    const home = homeFromTree(restored.nodes);
    ensure(home.forYou && home.posts.some(p => p.id && previous.has(p.id)), '取消后未回到原时间线');
    s.trace.push('post:cancelled');
    return { evidence: { preview: true, empty: true, cancelled: true, actorVerified: true, sendDisabled: true } };
}

function quoteAttachment(v: View, row: ReturnType<typeof uniqueRow>, quoted?: XAuthorText) {
    const children = v.nodes.filter(n => n.identifier.startsWith('QuotedStatus.') && ownsStatusControl(v.nodes, row.element, n));
    if (!quoted) {
        ensure(!children.length, '新帖包含非预期引用');
        return;
    }
    const child = one(children);
    ensure(child && child.identifier === `QuotedStatus.${quoted.id}` && (child.value || child.label) === quoted.text,
        '新帖未提供可验证的引用原帖 ID 和正文');
    return quoted.id;
}

// X 12.46 can accept the named author action without navigating when
// already on that profile. Prefer exact detail for a fully visible text row.
// Media, quotes, and clipped rows still require an independent author stack.
export async function readPublicationAuthor(s: PageSession, source: View, id: string, allowTextDetail: boolean) {
    const actor = s.options.expectedHandle;
    const nav = byId(source.nodes, 'NavigationBackButton');
    ensure(nav?.id && nav.pid && menuSourceClear(source.nodes), '本人帖子来源栈不明确');
    const original = uniqueRow(source, id);
    const entry = resolveCaption(source, original);
    if (allowTextDetail && entry.layout.kind === 'text' && !entry.layout.clippedBottom && entry.selector) {
        const detail = await openOwnDetail(s, source, id);
        const backButton = byId(detail.view.nodes, 'NavigationBackButton');
        ensure(backButton?.id && backButton.id !== nav.id && backButton.pid === nav.pid && menuSourceClear(detail.view.nodes),
            '未独立打开新帖详情');
        s.trace.push(`post:author:detail:${id}`);
        return detail.target;
    }
    const checkSource = (v: View) => {
        verifiedSelf(v, actor);
        const backButton = byId(v.nodes, 'NavigationBackButton');
        const row = stableRow(source, v, id);
        ensure(backButton?.id === nav.id && backButton.pid === nav.pid && row.element.pid === nav.pid
            && !row.post.truncated && (!row.post.handle || sameHandle(row.post.handle, actor)), '本人帖子或所在页面已变化');
    };
    const fresh = await s.view();
    checkSource(fresh);
    const opened = await s.openRowAction(source, fresh, id, 'profile');
    const self = verifiedSelf(opened, actor);
    const next = byId(opened.nodes, 'NavigationBackButton');
    ensure(self.handle && next?.id && next.pid === nav.pid && next.id !== nav.id, '未独立打开新帖作者主页');
    checkSource(await back(s, opened));
    s.trace.push(`post:author:profile:${id}`);
    return { ...original.post, handle: self.handle };
}

type QuoteOrigin = { detail: Detail; visit?: Visit };
async function readPublication(s: PageSession, previous: Set<string>, sentence: string, media?: MediaAsset, origin?: QuoteOrigin) {
    const actor = s.options.expectedHandle;
    let source: View | undefined;
    for (let i = 0; i < 4; i++) {
        if (i) await s.wait(800);
        const after = await s.view('compose');
        if (composerIsOpen(after.nodes)) continue;
        if (origin && (origin.visit || !homeFromTree(after.nodes).forYou)) {
            const same = continued(origin.detail, after);
            source = await returnStack(s, same, origin.visit);
        } else source = after;
        break;
    }
    ensure(source && homeFromTree(source.nodes).forYou, '提交后发帖器未关闭或未回推荐时间线');
    s.trace.push('post:closed');
    // X commonly omits handles on the feed. Read the bound account's own Posts tab,
    // not a toast, a repost counter, or the first other card with similar words.
    let view = await selfProfile(s, source);
    for (let i = 0; i < 4; i++) {
        if (i) { await s.wait(900); view = await s.view(); }
        verifiedSelf(view, actor);
        const candidates = statusRows(view.nodes).filter(({ post, element }) => {
            const id = element.identifier;
            return !post.truncated && !post.promoted && !previous.has(id) && createdAfterSubmit(id, s.submitTime, s.now())
                && (post.text === sentence || `${post.text}。` === sentence || `${post.text}.` === sentence);
        });
        if (!candidates.length) continue;
        const row = one(candidates);
        ensure(row && byId(view.nodes, row.element.identifier) === row.element && (!row.post.handle || sameHandle(row.post.handle, actor)),
            '新帖身份不唯一或账号不符');
        const id = row.element.identifier;
        s.trace.push(`post:candidate:${id}`);
        await s.options.recordCandidate?.(id);
        const quotedId = quoteAttachment(view, row, origin?.detail.target);
        const mediaSha256 = media ? await verifyAttachment(view, media, row.element) : undefined;
        let observed = row.post;
        if (!observed.handle && observed.text === sentence && hasRowAction(view, id, 'profile')) {
            observed = await readPublicationAuthor(s, view, id, !media && !origin);
        } else if (!media && !origin && (!observed.handle || observed.text !== sentence)) {
            // Only the exact, non-media status may be opened to disambiguate its missing AX handle.
            observed = (await openOwnDetail(s, view, id)).target;
        }
        check(publishedPost({ actor, sentence, previous, submittedAt: s.submitTime, now: s.now(),
            composerOpen: composerIsOpen(view.nodes), quotedId: origin?.detail.target.id, mediaSha256: media?.sha256 },
        { ...observed, quotedId, mediaSha256 }));
        s.trace.push(`post:verified:${id}`);
        return { evidence: { id, authorVerified: true, bodyVerified: true, ...(quotedId ? { quotedId } : {}),
            ...(mediaSha256 ? { mediaSha256, mediaVerified: true } : {}) } };
    }
    throw new Error('本人资料中没有这次提交的新帖子');
}

async function composePost(s: PageSession, editor: View, sentence: string, previous: Set<string>, media?: MediaAsset, origin?: QuoteOrigin) {
    const actor = s.options.expectedHandle;
    const empty = postComposer(editor, actor, '', false, origin);
    ensure((sentence.trim() || media) && s.options.beforeSubmit, '缺少发帖内容或任务授权');
    const inspect = async (v: View, attached: boolean) => {
        const e = postComposer(v, actor, sentence, attached, origin);
        ensure(e.field.id === empty.field.id && e.send.id === empty.send.id, '发帖器控件已经变更');
        if (media && attached) await verifyAttachment(v, media);
        return e;
    };
    let draft = editor;
    if (sentence) {
        await s.gesture(() => s.phone.type(sentence));
        draft = await s.view('compose');
        await inspect(draft, false);
        s.trace.push('post:text:verified');
    }
    if (media) {
        const { field } = await inspect(draft, false);
        const pid = field.pid;
        ensure(pid && s.phone.pasteMedia, '没有可核对的附件输入入口');
        await s.gesture(() => s.phone.pasteMedia!(media.path, media.kind, media.sha256, pid), 'media-paste');
        draft = await s.view('compose');
        await inspect(draft, true);
        s.trace.push(`post:${media.kind}:verified`);
    }
    const { send } = await inspect(draft, !!media);
    const selector = selectorFor(draft, send);
    await s.submit(selector, sentence, async () => {
        const final = await s.view('compose');
        const again = await inspect(final, !!media);
        ensure(selectorFor(final, again.send) === selector, '记录意图后提交控件已变化');
    }, !!media);
    return readPublication(s, previous, sentence, media, origin);
}

export async function publish(s: PageSession, sentence: string, path?: string, kind?: MediaAsset['kind'], digest?: string) {
    ensure(s.options.beforeSubmit && (sentence.trim() || path), '未取得发帖任务授权');
    let media: MediaAsset | undefined;
    if (path) {
        ensure(kind && digest && s.phone.pasteMedia, '缺少附件输入能力或固定摘要');
        media = await readMedia(path, kind, digest, s.options.signal);
    }
    const { previous, editor } = await beginPost(s);
    return composePost(s, editor, sentence, previous, media);
}

// An operator can approve an already open quote when X exposes only an
// anonymous preview. Pin the exact editor and preview objects, not an inferred status ID.
function reviewedEditor(v: View, actor: string, expected: string) {
    const e = composerEvidence(v.nodes);
    const { field, send } = e;
    const preview = one(v.nodes.filter(n => visible(n) && n.identifier === 'QuotedStatusView'));
    ensure(field?.id && field.focused && send?.id && send.enabled && send.identifier === 'ComposeSendTweetButton'
        && sameHandle(e.actor, actor) && !e.handles.length
        && !v.nodes.some(n => /^(回复接收者|Replying to|Recipients)$/i.test(n.label))
        && preview?.id && fullNode(v, preview) && preview.pid === field.pid && send.pid === field.pid
        && !v.nodes.some(n => visible(n) && (isStatusElement(n) || n.identifier.startsWith('QuotedStatus.')))
        && !attachmentNodes(v).length, '已确认的引用编辑器或附件已变化');
    ensure(e.value === expected, expected ? readbackMismatchReason(e.value, expected) : '发帖器已有草稿，未修改');
    const fingerprint = sha256(JSON.stringify([field.pid, field.id, send.id, preview.id, preview.label, preview.value]));
    return { fingerprint, send };
}

/** Host-only capture for an explicitly user-reviewed, still-empty quote editor. */
export function reviewedQuoteEditorFingerprint(v: View, actor: string) {
    return reviewedEditor(v, actor, '').fingerprint;
}

export async function submitReviewedQuote(s: PageSession, sentence: string): Promise<never> {
    s.requireSubmit();
    const { expectedHandle, reviewedQuoteDraft } = s.options;
    ensure(reviewedQuoteDraft && sentence.trim(), '没有这次引用草稿的宿主人工确认记录');
    const inspect = async (expected: string) => {
        ensure(s.now() < reviewedQuoteDraft.expiresAt, '引用草稿的人工确认已过期');
        const v = await s.view('compose');
        const { fingerprint, send } = reviewedEditor(v, expectedHandle, expected);
        ensure(fingerprint === reviewedQuoteDraft.editorSha256, '当前不是人工确认的同一引用草稿');
        return selectorFor(v, send);
    };
    const selector = await inspect('');
    await s.gesture(() => s.phone.type(sentence));
    ensure(await inspect(sentence) === selector, '提交控件已变化');
    s.trace.push('quote:reviewed-text');
    await s.submit(selector, sentence, async () => {
        ensure(await inspect(sentence) === selector, '记录意图后提交控件已变化');
    });
    s.trace.push('quote:publish-pressed');
    // The operator approved this one draft; that is not evidence of publication.
    for (let i = 0; i < 3; i++) {
        if (i) await s.wait(800);
        if (!composerIsOpen((await s.view('compose')).nodes)) {
            s.trace.push('post:closed');
            throw new Error('发布已按一次，编辑器已关闭；待人工确认结果，未重发');
        }
    }
    throw new Error('发布已按一次，结果不明，未重发');
}

export async function quote(s: PageSession, d: Detail, sentence: string, visit?: Visit, via?: 'menu') {
    assertOther(s, d);
    s.requireSubmit();
    ensure(sentence.trim() && d.target.id && !d.target.truncated, '引用缺少明确文案或完整原帖');
    const current = continued(d, await s.view());
    ensure(menuSourceClear(current.view.nodes), '引用来源页有未知浮层或输入焦点');
    const control = (v: View) => byId(v.nodes, 'TweetDetailsFooter')
        && (via === 'menu' ? repostControl(v.nodes) : quoteControl(v.nodes));
    const trigger = control(current.view);
    ensure(trigger?.id, '当前详情没有指定的引用入口');
    let editor: View;
    if (via === 'menu') {
        editor = await openQuoteMenuEditor(s, current.view, trigger, v => control(continued(current, v).view));
    } else {
        const previous = control(d.view);
        ensure(previous && sameAx(previous, trigger) && !menuOnly(trigger)
            && /^(?:引用|引用帖子|Quote|Quote post)$/i.test(trigger.label), '独立引用入口已变化或不是引用按钮');
        editor = await s.tap(selectorFor(current.view, trigger), 'compose');
    }
    const previous = new Set(visibleStatusElements(current.view.nodes).map(n => n.identifier));
    return composePost(s, editor, sentence, previous, undefined, { detail: current, visit });
}
