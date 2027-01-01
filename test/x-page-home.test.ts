import assert from 'node:assert/strict';
import test from 'node:test';

import * as home from '../src/x/pages/home.js';
import type { XAuthorText, XHomeSnapshot } from '../src/x/pages/types.js';

function reason(result: { ok: true } | { ok: false; reason: string }): string {
    assert.equal(result.ok, false);
    return result.ok ? '' : result.reason;
}

function timeline(posts: XAuthorText[], forYou = true): XHomeSnapshot {
    return { page: 'home', forYou, posts };
}

test('主页只导出阅读和下滑', () => {
    assert.deepEqual(Object.keys(home).sort(), ['readHome', 'scrolledHome']);
});

test('主页认出 For You 并读出作者和正文', () => {
    const read = home.readHome(timeline([
        { author: 'ada', text: 'first post body' },
        { author: '  ', text: 'blank author is dropped' },
        { author: 'bea', text: '   ' },
    ]));
    assert.equal(read.ok, true);
    if (!read.ok) return;
    assert.deepEqual(read.posts, [{ author: 'ada', text: 'first post body' }]);
});

test('主页拒绝非 For You、空时间线和别的页面', () => {
    assert.equal(reason(home.readHome(timeline([], true))), '读不到可见帖子');
    assert.equal(reason(home.readHome(timeline([{ author: 'ada', text: 'x' }], false))), '不是 For You 时间线');
    assert.equal(reason(home.readHome({
        page: 'post',
        forYou: true,
        posts: [{ author: 'ada', text: 'x' }],
    })), '不是 For You 时间线');
});

test('主页保留原正文和身份，也可读有 ID 的纯媒体', () => {
    const text: XAuthorText = { id: '1000000000000000501', author: 'Fixture A', handle: 'fixture_a', text: '原文…  ', truncated: true };
    const media: XAuthorText = { id: '1000000000000000502', author: 'Fixture B', text: '', media: 'image', promoted: true };
    const read = home.readHome(timeline([text, media, { ...media, id: undefined }]));
    assert.deepEqual(read, { ok: true, posts: [text, media] });
});

test('主页下滑必须换到另一条帖并且还在 For You', () => {
    const first: XAuthorText = { id: '1000000000000000501', author: 'Fixture A', text: 'first' };
    const second: XAuthorText = { id: '1000000000000000502', author: 'Fixture B', text: 'second' };
    const third: XAuthorText = { id: '1000000000000000503', author: 'Fixture C', text: 'third' };
    const before = timeline([first, second]);
    const after = timeline([second, third]);
    assert.equal(home.scrolledHome(before, after).ok, true);
    assert.equal(home.scrolledHome(before, timeline([second, { ...third, promoted: true }])).ok, false);
    assert.equal(reason(home.scrolledHome(before, before)), '没有滑到下一条');
    assert.equal(home.scrolledHome(before, timeline([second, first])).ok, false);
    assert.equal(home.scrolledHome(before, timeline([{ ...first, text: 'changed metadata' }, third])).ok, false);
    assert.equal(home.scrolledHome(before, timeline([{ ...second, id: undefined }])).ok, false);
    assert.equal(reason(home.scrolledHome(before, timeline([second], false))), '滑走后离开了主页');
    assert.equal(reason(home.scrolledHome({ page: 'profile', forYou: false, posts: [] }, after)), '滑之前不在主页');
});
