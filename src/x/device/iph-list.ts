import { isDeepStrictEqual } from 'node:util';
import type { PageCommand } from '../page-command.js';
import { byId, sameFrame, statusRows, viewport } from './iph-snapshot.js';
import { ensure, type PageSession, type View } from './iph-screen.js';

type Direction = 'down' | 'up';
type Speed = NonNullable<PageCommand['speed']>;

// Use only unique, parsed rows. On a scrolled detail this proves movement,
// not that a row is a child of an unseen post.
function listRows(v: View) {
    return statusRows(v.nodes).filter(({ post, element }) => !post.promoted && element.enabled
        && element.pid && byId(v.nodes, element.identifier) === element);
}

export function listMoved(before: View, after: View, direction: Direction) {
    const rows = listRows(after);
    return listRows(before).some(({ element: a, post }) => {
        const match = rows.find(r => r.post.id === post.id);
        if (!match || !isDeepStrictEqual(post, match.post)) return false;
        const b = match.element;
        const delta = direction === 'down' ? a.frame.y - b.frame.y : b.frame.y - a.frame.y;
        return a.pid === b.pid && a.role === b.role && delta > 4
            && sameFrame(a, { ...b, frame: { ...b.frame, y: a.frame.y } });
    });
}

/** One decelerating drag inside the current list. Duration, not settle time, sets speed. */
export async function dragVisibleList(s: PageSession, before: View, fresh: View, direction: Direction, speed: Speed) {
    const drag = s.phone.dragList?.bind(s.phone);
    const { width, height } = fresh.screen;
    const bounds = viewport(fresh.nodes);
    const top = Math.ceil(Math.max(bounds.top + 20, height * .18));
    const bottom = Math.floor(Math.min(bounds.bottom - 24, height * .84));
    const x = Math.round(width / 2);
    const distance = Math.min(320, Math.floor((bottom - top) * .4));
    const down = direction === 'down';
    const prior = listRows(before);
    const candidates = listRows(fresh).flatMap(({ element, post }) => {
        const { frame } = element;
        const old = prior.find(r => r.post.id === post.id);
        if (!old || !isDeepStrictEqual(old.post, post) || !sameFrame(old.element, element)
            || old.element.pid !== element.pid || old.element.role !== element.role
            || frame.x >= x || frame.x + frame.w <= x) return [];
        const lo = Math.ceil(Math.max(top, frame.y + 12));
        const hi = Math.floor(Math.min(bottom, frame.y + frame.h - 12));
        if (hi <= lo) return [];
        const from = Math.round((lo + hi) / 2);
        const to = down ? Math.max(top, from - distance) : Math.min(bottom, from + distance);
        const clear = fresh.nodes.every(n => !['button', 'slider', 'adjustable', 'link'].includes(n.role)
            || x < n.frame.x || x > n.frame.x + n.frame.w || from < n.frame.y || from > n.frame.y + n.frame.h);
        return clear ? [{ from, to, length: Math.abs(to - from) }] : [];
    });
    const best = candidates.sort((a, b) => b.length - a.length)[0];
    ensure(drag && best && best.length >= 50 && before.screen.width === width && before.screen.height === height,
        '没有可核对的列表滑动区域，未滑动');
    await s.gesture(() => drag(x, best.from, best.to, speed));
    return s.view();
}
