import assert from 'node:assert/strict';
import test from 'node:test';
import { randomUUID } from 'node:crypto';
import { publishedPost } from '../src/x/pages/publication.js';
import { isPageWrite, parsePageCommand } from '../src/x/page-command.js';

const now = Date.now();
const idAt = (time: number) => String((BigInt(time) - 1288834974657n) << 22n);
const sentence = randomUUID();
const actor = 'tester';
const proof = { actor, sentence, now, submittedAt: now - 500, previous: new Set<string>(), composerOpen: false };
const post = { handle: '@Tester', author: 'Display', id: idAt(now - 100), text: sentence };

test('new publication requires an exact, attributable status in the submission interval', () => {
    assert.ok(publishedPost(proof, post).ok);
    for (const changed of [{ handle: undefined }, { handle: 'different' }, { parentId: '1' }, { id: idAt(now - 501) },
        { id: idAt(now + 1) }, { text: ` ${sentence}` }, { truncated: true }, { promoted: true }, { media: 'image' }]) {
        assert.equal(publishedPost(proof, { ...post, ...changed }).ok, false);
    }
    assert.equal(publishedPost({ ...proof, previous: new Set([post.id]) }, post).ok, false);
    assert.equal(publishedPost({ ...proof, composerOpen: true }, post).ok, false);
    assert.equal(publishedPost({ ...proof, quotedId: '1' }, { ...post, quotedId: '2' }).ok, false);
    assert.ok(publishedPost({ ...proof, quotedId: '1' }, { ...post, quotedId: '1' }).ok);
    const media = { ...proof, sentence: '', mediaSha256: 'a'.repeat(64) };
    assert.equal(publishedPost(media, { ...post, text: '', media: 'image' }).ok, false);
    assert.ok(publishedPost(media, { ...post, text: '', media: 'image', mediaSha256: media.mediaSha256 }).ok);
});

test('empty editor rehearsal has no target or input; media requires an explicit content digest', () => {
    const base = { source: 'home', configRevision: 1 };
    const preview = { ...base, action: 'previewPost' };
    assert.equal(isPageWrite(parsePageCommand(preview)), false);
    for (const extra of [{ text: sentence }, { mediaPath: '/asset' }, { postId: '123' }, { source: 'profile' }]) {
        assert.throws(() => parsePageCommand({ ...preview, ...extra }));
    }
    const asset = { ...base, action: 'publish', mediaType: 'image', mediaPath: '/asset' };
    assert.throws(() => parsePageCommand(asset));
    assert.throws(() => parsePageCommand({ ...asset, mediaSha256: '0' }));
    assert.equal(isPageWrite(parsePageCommand({ ...asset, mediaSha256: 'a'.repeat(64) })), true);
    assert.throws(() => parsePageCommand({ ...base, action: 'bookmark', postId: '1', handle: 'other' }));
});
