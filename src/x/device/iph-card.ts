import type { IphElement, IphFrame, IphScreen } from './iph-client.js';
import { byId, cardTraits, containsControl, isStatusElement, one, overlapsRow, ownsStatusControl, viewport, visible, type Row } from './iph-snapshot.js';

export type CardSurface = { nodes: IphElement[]; screen: IphScreen; visualMedia?: ReadonlySet<string> };

/** Intersection with the live content viewport. A clipped row may be a scroll
 * anchor without being a valid target. No point returned here is an input. */
export function cardWindow({ nodes, screen }: CardSurface, frame: IphFrame) {
    const bounds = viewport(nodes);
    const top = Math.max(0, bounds.top), bottom = Math.min(bounds.bottom, screen.height);
    const y = Math.max(top, frame.y), end = Math.min(bottom, frame.y + frame.h);
    const height = Math.max(0, end - y);
    const clippedTop = frame.y < top, clippedBottom = frame.y + frame.h > bottom;
    const fullWidth = frame.x >= 0 && frame.x + frame.w <= screen.width + 1 && frame.w > 0;
    // Use the actual text/control band of this screen. A sliver of the next
    // row underneath the tabs is not evidence of a readable header and body.
    const band = Math.max(0, ...nodes.filter(n => visible(n) && (n.role === 'header'
        || n.identifier === 'NavigationBackButton' || n.identifier === 'Timelines_tab'
        || n.role === 'button' && n.selected && n.frame.y + n.frame.h === top))
        .map(n => n.frame.h));
    const readable = fullWidth && !clippedTop && height > 0 && (!clippedBottom || band > 0 && height >= band * 2);
    return { top, bottom, clippedTop, clippedBottom, readable, visible: { ...frame, y, h: height } };
}

/** Same selector rules for discovery and execution. No fallback to a point. */
export function controlSelector({ nodes, screen }: CardSurface, e?: IphElement): string | undefined {
    if (!e || !visible(e) || !e.enabled) return;
    const { x, y, w, h } = e.frame;
    if (x < 0 || y < 0 || x + w > screen.width + 1 || y + h > screen.height + 1
        || nodes.some(n => n !== e && visible(n) && n.role === 'button' && containsControl(n, e))) return;
    if (e.identifier && /^[\w.-]+$/.test(e.identifier) && byId(nodes, e.identifier) === e) return `id=${e.identifier}`;
    if (!e.label || /[\r\n]/.test(e.label) || one(nodes.filter(n => n.label === e.label)) !== e) return;
    return `label=${/[\s"\\]/.test(e.label) ? JSON.stringify(e.label) : e.label}`;
}

export function inCard(surface: CardSurface, row: IphElement, control: IphElement) {
    const area = cardWindow(surface, row.frame);
    return area.readable && control.frame.y >= area.top && control.frame.y + control.frame.h <= area.bottom
        && ownsStatusControl(surface.nodes, row, control);
}

export function mergedRowIssue(surface: CardSurface, element: IphElement) {
    if (element.role !== 'text' || !cardWindow(surface, element.frame).readable) return '合并行标题不可见';
    if (surface.nodes.some(n => n !== element && visible(n) && (isStatusElement(n) && overlapsRow(n, element)
        || n.role === 'button' && containsControl(n, element)))) return '合并行可能被遮挡';
}

function measurements(surface: CardSurface, element: IphElement) {
    const area = cardWindow(surface, element.frame);
    return {
        statusId: element.identifier, height: element.frame.h, visibleHeight: area.visible.h,
        clippedTop: area.clippedTop, clippedBottom: area.clippedBottom, readable: area.readable,
    };
}

// A numeric cell is still measurable if X omits a separable author or body.
// Do not infer media type, translation status or any operation from its height.
export function unknownCard(surface: CardSurface, element: IphElement) {
    return { ...measurements(surface, element), kind: 'unknown', readable: false, entry: 'none',
        unavailable: '无法解析作者或正文，仅作滚动参考' };
}

/** Determine the actual AX entry, independently of subject, length and position.
 * A present but unusable caption is never permission to Press the whole row. */
export function resolveCaption(surface: CardSurface, row: Row, allowTranslatedText: boolean | 'currentRead' = false) {
    const { nodes } = surface, { element, post } = row;
    const window = measurements(surface, element);
    const { related, video, translated } = cardTraits(nodes, row);
    const kind = post.promoted ? 'ad' : video ? 'video'
        : post.media || surface.visualMedia?.has(element.identifier)
            || related.some(n => /^(?:StatusImageView|AttachmentContainerView|StatusPhotoView)$/.test(n.identifier)) ? 'media' : 'text';
    const layout = { ...window, kind, translated, readable: !post.promoted && window.readable };
    const blocked = (unavailable: string) => ({ layout: { ...layout, entry: 'none', unavailable }, selector: undefined });
    if (post.promoted) return blocked('广告，仅滚动跳过');
    if (video) return blocked('视频卡片，不进入详情');
    if (translated && allowTranslatedText !== 'currentRead' && (!allowTranslatedText || kind !== 'text' || window.clippedBottom)) return blocked('翻译帖的正文入口未验证');
    if (!element.enabled || byId(nodes, element.identifier) !== element) return blocked('状态行不可用或不唯一');
    if (!window.readable) return blocked('标题或正文未露出');
    if (post.truncated) return blocked('正文尚未展开');
    if (!post.text.trim()) return blocked('没有可核对的正文');
    const captions = related.filter(n => n.identifier === 'StatusText');
    if (captions.length) {
        const e = one(captions);
        const selector = e && e.role === 'text' && (e.value || e.label).trim()
            && (allowTranslatedText === 'currentRead' || (e.value || e.label) === post.text) && inCard(surface, element, e)
            ? controlSelector(surface, e) : undefined;
        if (!selector) return blocked('正文控件不可用、不唯一或跨卡');
        return { layout: { ...layout, entry: 'caption', unavailable: undefined }, selector };
    }
    if (kind === 'media') return blocked('媒体卡片没有独立正文控件，不按整行');
    // A clipped lower section may hide an attachment that AX omitted. This
    // restriction applies to whole-row Press, not reading or a named action.
    if (window.clippedBottom) return blocked('卡片下方未露全，无法排除隐藏媒体');
    const issue = mergedRowIssue(surface, element);
    if (issue) return blocked(issue);
    return { layout: { ...layout, entry: 'row', unavailable: undefined }, selector: `id=${element.identifier}` };
}

// Expose measurements, not reusable selectors, in dump / browse reports.
export function describeCard(surface: CardSurface, row: Row) {
    return resolveCaption(surface, row).layout;
}
