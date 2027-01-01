import assert from 'node:assert/strict';
import test from 'node:test';

import type { JsonObject } from '../src/types.js';

import { createDatabaseConnection, type DatabaseConnection } from '../src/database/client.js';
import { executions } from '../src/database/schema.js';
import { defaultXStrategy } from '../src/x/config.js';
import type { XDeviceConfig } from '../src/x/contracts.js';
import { runManualPageAction } from '../src/x/manual-task.js';
import { parsePageCommand } from '../src/x/page-command.js';
import { XCommandError } from '../src/x/repository.js';
import {
    cancelXQueueItem,
    claimNextXQueueItem,
    completeXQueueItem,
    createDatabaseXSessionStore,
    enqueueXQueueItem,
    failXQueueItem,
    listXQueueItems,
    listXWorkers,
    loadDeviceAccount,
    loadDeviceConfigVersion,
    recoverStaleSessions,
    releaseXQueueItem,
    setOperatorStatus,
    upsertDeviceAccount,
} from '../src/x/store.js';

const DAY = new Date('2026-11-04T10:00:00+08:00');
const ENV_NAMES = {
    baseUrlEnvName: 'MAGPIE_BASE_URL',
    apiKeyEnvName: 'MAGPIE_API_KEY',
    modelEnvName: 'MAGPIE_MODEL',
} as const;

function deviceConfig(handle: string, strategy = defaultXStrategy('light')): XDeviceConfig {
    return {
        expectedHandle: handle,
        provider: 'magpie',
        personaText: '一个人设',
        postPromptText: '发帖提示',
        commentPromptText: '回帖提示',
        strategy,
        verification: { appVersion: '11.2', handle: { verifiedAt: '2026-11-05T01:00:00.000Z' } },
    };
}

interface Fixture {
    db: DatabaseConnection;
    udid: string;
    handle: string;
    accountId: string;
    revision: number;
}

async function fixture(strategy = defaultXStrategy('light')): Promise<Fixture> {
    const db = createDatabaseConnection();
    const udid = `store-test-${crypto.randomUUID()}`;
    const handle = `h${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
    const created = await upsertDeviceAccount(db.db, {
        deviceUdid: udid,
        expectedHandle: handle,
        config: deviceConfig(handle, strategy),
        ...ENV_NAMES,
    });
    return { db, udid, handle, accountId: created.accountId, revision: created.revision };
}

async function cleanup(fixture: Fixture): Promise<void> {
    const udid = fixture.udid;
    await fixture.db.pool.query(`delete from scheduler.x_queue_items where device_udid = $1`, [udid]);
    await fixture.db.pool.query(
        `delete from scheduler.x_events where account_id in (select id from scheduler.x_accounts where device_udid = $1)`,
        [udid],
    );
    await fixture.db.pool.query(`delete from scheduler.x_ticks where device_udid = $1`, [udid]);
    await fixture.db.pool.query(
        `delete from scheduler.x_sessions where account_id in (select id from scheduler.x_accounts where device_udid = $1)`,
        [udid],
    );
    await fixture.db.pool.query(
        `delete from scheduler.x_config_versions where account_id in (select id from scheduler.x_accounts where device_udid = $1)`,
        [udid],
    );
    await fixture.db.pool.query(
        `delete from scheduler.x_workers where account_id in (select id from scheduler.x_accounts where device_udid = $1)`,
        [udid],
    );
    await fixture.db.pool.query(`delete from scheduler.x_accounts where device_udid = $1`, [udid]);
    await fixture.db.pool.query(`delete from scheduler.executions where device_udid = $1`, [udid]);
    await fixture.db.close();
}

async function withFixture(run: (fixture: Fixture) => Promise<void>, strategy?: XDeviceConfig['strategy']): Promise<void> {
    const created = await fixture(strategy);
    try {
        await run(created);
    } finally {
        await cleanup(created);
    }
}

async function startSession(fixture: Fixture, now = DAY): Promise<string> {
    const store = createDatabaseXSessionStore(fixture.db.db);
    const { sessionId } = await store.startSession({
        accountId: fixture.accountId,
        executionId: crypto.randomUUID(),
        configRevision: fixture.revision,
        now,
    });
    return sessionId;
}

async function manualExecution(fixture: Fixture): Promise<string> {
    const [execution] = await fixture.db.db.insert(executions).values({
        deviceUdid: fixture.udid,
        pluginId: 'local.x', taskType: 'x-page-action', taskVersion: 1, payload: {},
        status: 'running', scheduledFor: DAY, deadlineAt: new Date(DAY.getTime() + 60_000),
    }).returning({ id: executions.id });
    assert.ok(execution);
    return execution.id;
}

async function manualReservation(fixture: Fixture, fingerprint: string, executionId?: string) {
    executionId ??= await manualExecution(fixture);
    const store = createDatabaseXSessionStore(fixture.db.db);
    const { sessionId } = await store.startSession({
        accountId: fixture.accountId, executionId, configRevision: fixture.revision, now: DAY,
    });
    return {
        sessionId, accountId: fixture.accountId, deviceUdid: fixture.udid,
        action: 'follow' as const, cap: 1, now: DAY,
        pageAction: {
            bindingVersion: 1, executionId, targetFingerprint: fingerprint,
            evidence: { action: 'follow', source: 'detail', postId: '100', handle: 'other' },
        },
    };
}

test('page action dedupes by execution and binding-scoped target, counts follow independently', async () => {
    await withFixture(async (fixture) => {
        const store = createDatabaseXSessionStore(fixture.db.db);
        await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
        const input = await manualReservation(fixture, 'same-target');
        const reserved = await store.reserveAction(input);
        assert.ok(reserved);
        await store.commitIntent({ tickId: reserved.tickId, text: '', readback: '', now: DAY });
        await store.completeSend({ tickId: reserved.tickId, outcome: 'sent', now: DAY });
        const sameExecution = await manualReservation(fixture, 'another-target', input.pageAction.executionId);
        await assert.rejects(store.reserveAction(sameExecution), /此执行已派发/);
        const sameTarget = await manualReservation(fixture, 'same-target');
        await assert.rejects(store.reserveAction(sameTarget), /相同目标/);
        const newTarget = await manualReservation(fixture, 'new-target');
        assert.equal(await store.reserveAction(newTarget), null, 'follow quota is exhausted independently');
        const legacySessionId = await startSession(fixture);
        assert.ok(await store.reserveAction({ ...newTarget, sessionId: legacySessionId, action: 'like', pageAction: undefined }));
        assert.deepEqual(await store.dayCounts({ accountId: fixture.accountId, day: '2026-11-04' }), {
            comment: 0, like: 1, post: 0, follow: 1,
        });
    });
});

const ALL_LEDGER_ENTRIES = [
    'home:post', 'home:postImage', 'home:postVideo',
    'detail:like', 'detail:commentLike', 'detail:repost', 'detail:bookmark',
    'profile:bookmark', 'detail:follow', 'detail:profileFollow', 'detail:comment',
    'detail:reply', 'detail:quote', 'detail:delete', 'detail:deleteThread', 'profile:delete', 'self:delete',
    'detail:repostMenu', 'detail:quoteMenu', 'detail:unfollowMenu', 'detail:profileUnfollowMenu',
    'profile:repostMenu', 'profile:quoteMenu', 'profile:unfollowMenu',
];

/** A driver report for a dispatch that never awaited the one-shot submit gate. */
type DenyReport = {
    ok: boolean; step: string; reason: string;
    outcome: 'verified' | 'noop' | 'not_sent' | 'failed' | 'ambiguous';
    data?: JsonObject;
};

async function runLedgerPage(
    fixture: Fixture,
    command: JsonObject,
    pageResult?: unknown,
    entries: readonly string[] = ALL_LEDGER_ENTRIES,
    drive?: (submit: (readback: string) => Promise<void>) => Promise<DenyReport>,
) {
    const { db } = fixture.db;
    const account = await loadDeviceAccount(db, fixture.udid);
    assert.ok(account);
    const parsed = parsePageCommand({ ...command, configRevision: account.configRevision });
    const executionId = await manualExecution(fixture);
    let taps = 0;
    const result = await runManualPageAction({
        account: { ...account, strategy: account.config.strategy },
        deviceUdid: fixture.udid, executionId, now: () => DAY,
        signal: new AbortController().signal,
        store: createDatabaseXSessionStore(db),
        log: async () => {}, halt: async () => {},
        readVersion: async () => '11.2',
        readVerification: async () => [{
            deviceUdid: fixture.udid, bindingVersion: account.bindingVersion,
            expectedHandle: fixture.handle, appVersion: '11.2', followDailyCap: 10,
            entries: Object.fromEntries(entries.map((key) => [key, { verifiedAt: DAY.toISOString() }])),
        }],
        assertReadDispatchAllowed: async () => {}, assertDeviceActive: async () => {},
        async dispatch(_udid, operation, { beforeSubmit }) {
            if (drive) return await drive((readback) => beforeSubmit(readback));
            await beforeSubmit(operation.commentBody ?? operation.text ?? '');
            taps++;
            return { ok: true, step: operation.action, outcome: 'verified', reason: 'confirmed',
                data: { source: operation.source, evidence: pageResult } };
        },
    }, parsed);
    return { ...result, executionId, taps };
}

const target = { source: 'detail', postId: '100', handle: 'post_author' } as const;
const publicationProof = (id: string, parentId?: string) => ({
    id, authorVerified: true, bodyVerified: true, ...(parentId ? { parentId } : {}),
});

async function rejectLedgerPage(
    fixture: Fixture,
    command: JsonObject,
    error: RegExp,
    entries?: readonly string[],
) {
    const denied = await runLedgerPage(fixture, command, undefined, entries);
    assert.match(denied.error ?? '', error);
    assert.equal(denied.taps, 0);
}

async function assertUnresolvedAmbiguousTick(fixture: Fixture, executionId: string): Promise<void> {
    const row = await fixture.db.pool.query<{
        outcome: string | null; quota_state: string; finished_at: Date | null; evidence: JsonObject | null;
    }>('select outcome, quota_state, finished_at, evidence from scheduler.x_ticks where execution_id = $1', [executionId]);
    assert.ok(row.rows[0]);
    assert.equal(row.rows[0].outcome, 'ambiguous');
    assert.equal(row.rows[0].quota_state, 'reserved');
    assert.equal(row.rows[0].finished_at, null);
    assert.equal(row.rows[0].evidence !== null && Object.hasOwn(row.rows[0].evidence, 'sentResult'), false);
}

test('undo uses the real action and exact source object, while keeping execution and target deduplication', async () => {
    await withFixture(async (fixture) => {
        await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
        const like = await runLedgerPage(fixture, { ...target, action: 'like' });
        assert.equal(like.taps, 1);
        const undo = { ...target, action: 'unlike', reversesExecutionId: like.executionId };
        for (const action of ['unrepost', 'unbookmark']) {
            await rejectLedgerPage(fixture, { ...undo, action }, /没有对应的本轮已确认写入/);
        }
        await rejectLedgerPage(fixture, { ...undo, postId: '200' }, /目标与原写入不一致/);
        await rejectLedgerPage(fixture, { ...undo, handle: 'different' }, /目标与原写入不一致/);
        const commentLike = await runLedgerPage(fixture, { ...target, action: 'commentLike', commentId: '110', commentHandle: 'someone' });
        assert.equal(commentLike.taps, 1);
        await rejectLedgerPage(fixture, { ...undo, reversesExecutionId: commentLike.executionId }, /没有对应的本轮已确认写入/);
        assert.equal((await runLedgerPage(fixture, undo)).taps, 1);
        await rejectLedgerPage(fixture, undo, /相同目标/);
        await rejectLedgerPage(fixture, { ...target, action: 'like' }, /相同目标/);

        const profile = { ...target, source: 'profile', originId: '90', originCommentId: '91', originHandle: 'navigator' };
        const bookmark = await runLedgerPage(fixture, { ...profile, action: 'bookmark' });
        assert.equal(bookmark.taps, 1);
        const unbookmark = { ...profile, action: 'unbookmark', reversesExecutionId: bookmark.executionId };
        await rejectLedgerPage(fixture, { ...target, action: 'unbookmark', reversesExecutionId: bookmark.executionId }, /目标与原写入不一致/);
        await rejectLedgerPage(fixture, { ...unbookmark, originId: '80' }, /目标与原写入不一致/);
        assert.equal((await runLedgerPage(fixture, unbookmark)).taps, 1);

        const repost = await runLedgerPage(fixture, { ...target, action: 'repost' });
        assert.equal(repost.taps, 1);
        assert.equal((await runLedgerPage(fixture, { ...target, action: 'unrepost', reversesExecutionId: repost.executionId })).taps, 1);

        const follow = await runLedgerPage(fixture, { ...target, action: 'follow' });
        assert.equal(follow.taps, 1);
        assert.equal((await runLedgerPage(fixture, { ...target, action: 'unfollow', reversesExecutionId: follow.executionId })).taps, 1);
        const commenter = { ...target, commentId: '102', commentHandle: '@Target_Author' };
        const profileFollow = await runLedgerPage(fixture, { ...commenter, action: 'profileFollow' });
        assert.equal(profileFollow.taps, 1, 'following the commenter is distinct from following the main author');
        const profileUnfollow = { ...commenter, action: 'profileUnfollow', reversesExecutionId: profileFollow.executionId };
        await rejectLedgerPage(fixture, { ...profileUnfollow, commentId: '103' }, /目标与原写入不一致/);
        await rejectLedgerPage(fixture, { ...profileUnfollow, commentHandle: '@Someone_Else' }, /目标与原写入不一致/);
        await rejectLedgerPage(fixture, { ...target, action: 'unfollow', reversesExecutionId: profileFollow.executionId }, /没有对应的本轮已确认写入/);
        assert.equal((await runLedgerPage(fixture, profileUnfollow)).taps, 1);
        await rejectLedgerPage(fixture, profileUnfollow, /相同目标/);
    });
});

test('delete consumes a verified newly created ID and the exact parent of a comment or reply', async () => {
    await withFixture(async (fixture) => {
        const db = fixture.db.db;
        await setOperatorStatus(db, fixture.accountId, 'enabled');
        const original = { ...target, action: 'quote', text: 'New quote.' };
        const proof = { ...publicationProof('120'), quotedId: target.postId };
        const quote = await runLedgerPage(fixture, original, proof);
        assert.equal(quote.taps, 1);
        const row = await fixture.db.pool.query(
            'select outcome, quota_state, evidence from scheduler.x_ticks where execution_id = $1', [quote.executionId]);
        assert.deepEqual(row.rows[0], { outcome: 'sent', quota_state: 'counted', evidence: {
            ...target, action: 'quote', appVersion: '11.2', parentId: target.postId, sentResult: proof,
        } });
        const remove = { source: 'self', action: 'delete', postId: '120', handle: fixture.handle,
            reversesExecutionId: quote.executionId };
        await rejectLedgerPage(fixture, { ...remove, postId: '100' }, /目标与原写入不一致/);
        await rejectLedgerPage(fixture, { ...remove, handle: 'someone_else' }, /目标与原写入不一致/);
        assert.equal((await runLedgerPage(fixture, remove)).taps, 1);

        const publish = await runLedgerPage(fixture, { source: 'home', action: 'publish', text: 'New post.' }, publicationProof('130'));
        assert.equal(publish.taps, 1);
        assert.equal((await runLedgerPage(fixture, { ...remove, postId: '130', reversesExecutionId: publish.executionId })).taps, 1);

        const parent = { commentId: '101', commentHandle: 'parent_author' };
        const reply = await runLedgerPage(fixture, { ...target, ...parent, action: 'reply', text: 'New reply.' }, publicationProof('140', '101'));
        assert.equal(reply.taps, 1);
        const removeReply = { ...target, action: 'delete', postId: '101', handle: parent.commentHandle,
            commentId: '140', commentHandle: fixture.handle, reversesExecutionId: reply.executionId };
        await rejectLedgerPage(fixture, { ...removeReply, postId: '100', handle: target.handle }, /目标与原写入不一致/);
        await rejectLedgerPage(fixture, { ...removeReply, commentId: '141' }, /目标与原写入不一致/);
        await rejectLedgerPage(fixture, { ...removeReply, commentHandle: 'someone_else' }, /目标与原写入不一致/);
        assert.equal((await runLedgerPage(fixture, removeReply)).taps, 1);

        const comment = await runLedgerPage(fixture, { ...target, action: 'comment', text: 'New comment.' }, publicationProof('150', '100'));
        assert.equal(comment.taps, 1);
        assert.equal((await runLedgerPage(fixture, { ...target, action: 'delete', commentId: '150',
            commentHandle: fixture.handle, reversesExecutionId: comment.executionId })).taps, 1);
    }, defaultXStrategy('dense'));
});

test('thread deletion checks the original publication body before dispatch and cannot replay through the legacy route', async () => {
    await withFixture(async (fixture) => {
        await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
        const text = 'Original comment.';
        const comment = await runLedgerPage(fixture, { ...target, action: 'comment', text }, publicationProof('150', '100'));
        assert.equal(comment.taps, 1);
        const legacy = { ...target, action: 'delete', commentId: '150', commentHandle: fixture.handle,
            reversesExecutionId: comment.executionId };
        const command = { ...legacy, via: 'thread', commentBody: text };
        const proof = { deletedId: '150', commentId: '150', parentId: '100', ownerVerified: true };
        await rejectLedgerPage(fixture, command, /未校验/, ['detail:delete']);
        await rejectLedgerPage(fixture, { ...command, commentBody: 'Original comment' }, /目标与原写入不一致/);
        assert.equal((await runLedgerPage(fixture, command, proof, ['detail:deleteThread'])).taps, 1);
        await rejectLedgerPage(fixture, legacy, /相同目标/);

        const nextText = 'An independently verified comment.';
        const next = await runLedgerPage(fixture, { ...target, action: 'comment', text: nextText }, publicationProof('151', '100'));
        assert.equal(next.taps, 1);
        const nextDeletion = { ...command, commentId: '151', commentBody: nextText, reversesExecutionId: next.executionId };
        const unverified = await runLedgerPage(fixture, nextDeletion, { ...proof, deletedId: '151', commentId: '151', parentId: '99' });
        assert.equal(unverified.taps, 1);
        assert.match(unverified.error ?? '', /ambiguous.*直接父级/);
        await assertUnresolvedAmbiguousTick(fixture, unverified.executionId);
    }, defaultXStrategy('dense'));
});

test('own-post delete requires the self entry and self:delete, while comment delete keeps its direct parent', async () => {
    await withFixture(async (fixture) => {
        await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
        const quote = await runLedgerPage(fixture, { ...target, action: 'quote', text: 'New quote.' },
            { ...publicationProof('120'), quotedId: target.postId });
        assert.equal(quote.taps, 1);
        const remove = { source: 'self', action: 'delete', postId: '120', handle: fixture.handle,
            reversesExecutionId: quote.executionId };
        await assert.rejects(runLedgerPage(fixture, { ...remove, source: 'detail' }), /删除本人帖子须从本人帖子页进入/);
        await assert.rejects(runLedgerPage(fixture, { ...remove, source: 'profile', originId: '90' }),
            /删除本人帖子须从本人帖子页进入/);
        await assert.rejects(runLedgerPage(fixture, { ...remove, commentId: '121', commentHandle: fixture.handle }),
            /本人帖子页只用于自己的主帖/);
        await rejectLedgerPage(fixture, remove, /未校验/, ['detail:delete', 'profile:delete']);

        const comment = await runLedgerPage(fixture, { ...target, action: 'comment', text: 'New comment.' },
            publicationProof('150', '100'));
        assert.equal(comment.taps, 1);
        const removeComment = { ...target, action: 'delete', commentId: '150', commentHandle: fixture.handle,
            reversesExecutionId: comment.executionId };
        await rejectLedgerPage(fixture, removeComment, /未校验/, ['self:delete', 'profile:delete']);
        assert.equal((await runLedgerPage(fixture, removeComment)).taps, 1);

        const profileComment = await runLedgerPage(fixture, { ...target, action: 'comment', text: 'Profile comment.' },
            publicationProof('151', '100'));
        assert.equal(profileComment.taps, 1);
        const removeProfileComment = { ...target, source: 'profile', originId: '90', action: 'delete',
            commentId: '151', commentHandle: fixture.handle, reversesExecutionId: profileComment.executionId };
        await rejectLedgerPage(fixture, removeProfileComment, /未校验/, ['self:delete', 'detail:delete']);
        await rejectLedgerPage(fixture, { ...removeProfileComment, commentId: '152' }, /目标与原写入不一致/);
        assert.equal((await runLedgerPage(fixture, removeProfileComment)).taps, 1);

        const reply = await runLedgerPage(fixture, { ...target, action: 'reply', commentId: '101',
            commentHandle: 'parent_author', text: 'New reply.' }, publicationProof('140', '101'));
        assert.equal(reply.taps, 1);
        const removeReply = { ...target, action: 'delete', postId: '101', handle: 'parent_author',
            commentId: '140', commentHandle: fixture.handle, reversesExecutionId: reply.executionId };
        await rejectLedgerPage(fixture, removeReply, /未校验/, ['self:delete']);
    }, defaultXStrategy('dense'));
});

test('quote and media publication require their complete proof before deletion', async () => {
    for (const [label, proof] of [
        ['quote missing quotedId', publicationProof('120')],
        ['quote wrong quotedId', { ...publicationProof('120'), quotedId: '999' }],
    ] as const) {
        await withFixture(async (fixture) => {
            await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
            const quote = await runLedgerPage(fixture, { ...target, action: 'quote', text: 'New quote.' }, proof);
            assert.equal(quote.taps, 1, label);
            await assertUnresolvedAmbiguousTick(fixture, quote.executionId);
            await rejectLedgerPage(fixture, { source: 'self', action: 'delete', postId: '120', handle: fixture.handle,
                reversesExecutionId: quote.executionId }, /没有对应的本轮已确认写入/);
        }, defaultXStrategy('dense'));
    }

    const media = { action: 'publish', source: 'home', text: 'New media post.', mediaPath: '/tmp/test.jpg',
        mediaType: 'image', mediaSha256: 'a'.repeat(64) } as const;
    const mediaProof = { ...publicationProof('160'), mediaVerified: true, mediaSha256: media.mediaSha256 };
    for (const [label, proof] of [
        ['missing mediaVerified', { ...publicationProof('160'), mediaSha256: media.mediaSha256 }],
        ['false mediaVerified', { ...publicationProof('160'), mediaVerified: false, mediaSha256: media.mediaSha256 }],
        ['missing mediaSha256', { ...publicationProof('160'), mediaVerified: true }],
        ['wrong mediaSha256', { ...publicationProof('160'), mediaVerified: true, mediaSha256: 'b'.repeat(64) }],
    ] as const) {
        await withFixture(async (fixture) => {
            await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
            const publish = await runLedgerPage(fixture, media, proof);
            assert.equal(publish.taps, 1, label);
            await assertUnresolvedAmbiguousTick(fixture, publish.executionId);
            await rejectLedgerPage(fixture, { source: 'self', action: 'delete', postId: '160', handle: fixture.handle,
                reversesExecutionId: publish.executionId }, /没有对应的本轮已确认写入/);
        }, defaultXStrategy('dense'));
    }

    await withFixture(async (fixture) => {
        await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
        const publish = await runLedgerPage(fixture, media, mediaProof);
        assert.equal(publish.taps, 1);
        const row = await fixture.db.pool.query(
            'select outcome, quota_state, evidence from scheduler.x_ticks where execution_id = $1', [publish.executionId]);
        assert.deepEqual(row.rows[0], { outcome: 'sent', quota_state: 'counted', evidence: {
            action: 'publish', source: 'home', appVersion: '11.2', mediaSha256: media.mediaSha256,
            mediaType: 'image', sentResult: mediaProof,
        } });
        await rejectLedgerPage(fixture, { source: 'self', action: 'delete', postId: '100', handle: fixture.handle,
            reversesExecutionId: publish.executionId }, /目标与原写入不一致/);
        assert.equal((await runLedgerPage(fixture, { source: 'self', action: 'delete', postId: '160',
            handle: fixture.handle, reversesExecutionId: publish.executionId })).taps, 1);
    }, defaultXStrategy('dense'));
});

test('missing, invalid and reconciled result evidence cannot authorize deletion', async () => {
    const proofs = [undefined, { ...publicationProof('120', '100'), authorVerified: false },
        { ...publicationProof('120', '100'), bodyVerified: false }, publicationProof('120'),
        publicationProof('120', '110'), publicationProof('100', '100'),
    ];
    for (const [index, proof] of proofs.entries()) {
        await withFixture(async (fixture) => {
            await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
            const comment = await runLedgerPage(fixture, { ...target, action: 'comment', text: `Comment ${index}` }, proof);
            assert.equal(comment.taps, 1);
            await assertUnresolvedAmbiguousTick(fixture, comment.executionId);
            await rejectLedgerPage(fixture, { ...target, action: 'delete', commentId: '120',
                commentHandle: fixture.handle, reversesExecutionId: comment.executionId }, /没有对应的本轮已确认写入/);
        }, defaultXStrategy('dense'));
    }
    await withFixture(async (fixture) => {
        await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
        const comment = await runLedgerPage(fixture, { ...target, action: 'comment', text: 'Reconciled' }, publicationProof('120', '100'));
        assert.equal(comment.taps, 1);
        await fixture.db.pool.query(`update scheduler.x_ticks set outcome = 'ambiguous', resolution = 'sent_elsewhere'
            where execution_id = $1`, [comment.executionId]);
        await rejectLedgerPage(fixture, { ...target, action: 'delete', commentId: '120',
            commentHandle: fixture.handle, reversesExecutionId: comment.executionId }, /没有对应的本轮已确认写入/);
    }, defaultXStrategy('dense'));
    await withFixture(async (fixture) => {
        await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
        const comment = await runLedgerPage(fixture, { ...target, action: 'comment', text: 'Next legal' }, publicationProof('120', '100'));
        assert.equal(comment.taps, 1);
        assert.equal((await runLedgerPage(fixture, { ...target, action: 'delete', commentId: '120',
            commentHandle: fixture.handle, reversesExecutionId: comment.executionId })).taps, 1);
    }, defaultXStrategy('dense'));
});

async function assertReleasedTick(fixture: Fixture, executionId: string): Promise<void> {
    const row = await fixture.db.pool.query<{
        stage: string; outcome: string; quota_state: string; finished_at: Date | null; evidence: JsonObject | null;
    }>('select stage, outcome, quota_state, finished_at, evidence from scheduler.x_ticks where execution_id = $1', [executionId]);
    assert.ok(row.rows[0]);
    assert.deepEqual({
        stage: row.rows[0].stage, outcome: row.rows[0].outcome, quota_state: row.rows[0].quota_state,
        settled: row.rows[0].finished_at !== null,
        hasSentResult: row.rows[0].evidence !== null && Object.hasOwn(row.rows[0].evidence, 'sentResult'),
    }, { stage: 'completed', outcome: 'cancelled', quota_state: 'released', settled: true, hasSentResult: false });
}

test('a historically corrupted sent proof cannot authorize deletion', async () => {
    await withFixture(async (fixture) => {
        await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
        const comment = await runLedgerPage(fixture, { ...target, action: 'comment', text: 'Damaged proof' }, publicationProof('120', '100'));
        assert.equal(comment.taps, 1);
        for (const broken of [undefined, { ...publicationProof('120', '100'), bodyVerified: false }, publicationProof('120', '110')]) {
            if (broken === undefined) {
                await fixture.db.pool.query(`update scheduler.x_ticks set evidence = evidence - 'sentResult'
                    where execution_id = $1`, [comment.executionId]);
            } else {
                await fixture.db.pool.query(`update scheduler.x_ticks
                    set evidence = jsonb_set(evidence, '{sentResult}', $2::jsonb) where execution_id = $1`,
                [comment.executionId, JSON.stringify(broken)]);
            }
            await rejectLedgerPage(fixture, { ...target, action: 'delete', commentId: '120',
                commentHandle: fixture.handle, reversesExecutionId: comment.executionId }, /没有对应的本轮已确认写入/);
        }
    }, defaultXStrategy('dense'));
});

test('a denied submit gate releases the reservation instead of booking an attempted tap', async () => {
    const commentCommand = { ...target, action: 'comment', text: 'Denied comment.' } as const;
    const denials: { label: string; report: DenyReport }[] = [
        { label: 'claims ambiguity without ever awaiting the gate',
            report: { ok: false, step: 'comment', outcome: 'ambiguous', reason: '驱动自行中止', data: { source: 'detail' } } },
        { label: 'claims success without ever awaiting the gate',
            report: { ok: true, step: 'comment', outcome: 'verified', reason: 'confirmed',
                data: { source: 'detail', evidence: publicationProof('170', '100') } } },
    ];
    for (const denial of denials) {
        await withFixture(async (fixture) => {
            await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
            const denied = await runLedgerPage(fixture, commentCommand, undefined, ALL_LEDGER_ENTRIES,
                // The driver reports a result while the one-shot gate is still closed.
                async () => denial.report);
            assert.match(denied.error ?? '', denial.report.ok ? /^failed:/ : /^not_sent:/, denial.label);
            assert.equal(denied.taps, 0, denial.label);
            await assertReleasedTick(fixture, denied.executionId);
            // A released denial cannot authorize deleting the row it claimed to create.
            await rejectLedgerPage(fixture, { ...target, action: 'delete', commentId: '170',
                commentHandle: fixture.handle, reversesExecutionId: denied.executionId }, /没有对应的本轮已确认写入/);
            // The account must not stay blocked by a tap it never made.
            const legal = await runLedgerPage(fixture, { ...target, action: 'comment', text: 'Next legal comment.' },
                publicationProof('171', '100'));
            assert.equal(legal.taps, 1);
            assert.equal((await runLedgerPage(fixture, { ...target, action: 'delete', commentId: '171',
                commentHandle: fixture.handle, reversesExecutionId: legal.executionId })).taps, 1);
        }, defaultXStrategy('dense'));
    }
});

test('undo rejects a counted write belonging to another device or binding', async () => {
    await withFixture(async (fixture) => {
        const db = fixture.db.db;
        await setOperatorStatus(db, fixture.accountId, 'enabled');
        const like = await runLedgerPage(fixture, { ...target, action: 'like' });
        assert.equal(like.taps, 1);
        const undo = { ...target, action: 'unlike', reversesExecutionId: like.executionId };
        const setDevice = (udid: string) => fixture.db.pool.query(
            'update scheduler.x_ticks set device_udid = $1 where execution_id = $2', [udid, like.executionId]);
        await setDevice('another-device');
        try {
            await rejectLedgerPage(fixture, undo, /没有对应的本轮已确认写入/);
        } finally {
            await setDevice(fixture.udid);
        }
        fixture.handle += 'b';
        await upsertDeviceAccount(db, {
            deviceUdid: fixture.udid, expectedHandle: fixture.handle, config: deviceConfig(fixture.handle), ...ENV_NAMES,
        });
        await rejectLedgerPage(fixture, undo, /没有对应的本轮已确认写入/);
    });
});


test('page action allows a paused worker but rechecks revision, binding and pending stop before intent', async () => {
    for (const change of ['pause', 'revision', 'binding', 'cancel', 'deadline'] as const) {
        await withFixture(async (fixture) => {
            const store = createDatabaseXSessionStore(fixture.db.db);
            const input = await manualReservation(fixture, `target-${change}`);
            await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
            const reserved = await store.reserveAction(input);
            assert.ok(reserved);
            if (change === 'pause') {
                await setOperatorStatus(fixture.db.db, fixture.accountId, 'paused');
                await assert.doesNotReject(store.commitIntent({ tickId: reserved.tickId, text: '', readback: '', now: DAY }));
                await store.completeUnsent({ tickId: reserved.tickId, reason: 'proved_unsent', now: DAY });
                assert.equal((await store.dayCounts({ accountId: fixture.accountId, day: '2026-11-04' })).follow, undefined);
                return;
            }
            if (change === 'revision' || change === 'binding') {
                const handle = change === 'revision' ? fixture.handle : `${fixture.handle}b`;
                await upsertDeviceAccount(fixture.db.db, {
                    deviceUdid: fixture.udid, expectedHandle: handle, config: deviceConfig(handle), ...ENV_NAMES,
                });
            } else if (change === 'cancel') {
                await fixture.db.pool.query('update scheduler.executions set stop_requested_at = $1 where id = $2', [DAY, input.pageAction.executionId]);
            } else {
                await fixture.db.pool.query('update scheduler.executions set deadline_at = $1 where id = $2', [DAY, input.pageAction.executionId]);
            }
            await assert.rejects(store.commitIntent({ tickId: reserved.tickId, text: '', readback: '', now: DAY }), /未执行写操作|执行已请求停止/);
            await store.release({ tickId: reserved.tickId, reason: 'proved_unsent', now: DAY });
            assert.equal((await store.dayCounts({ accountId: fixture.accountId, day: '2026-11-04' })).follow, undefined);
        });
    }
});

test('page action unknown survives recovery and prevents a different later write', async () => {
    await withFixture(async (fixture) => {
        const store = createDatabaseXSessionStore(fixture.db.db);
        await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
        const input = await manualReservation(fixture, 'unknown-target');
        const reserved = await store.reserveAction(input);
        assert.ok(reserved);
        await store.commitIntent({ tickId: reserved.tickId, text: '', readback: '', now: DAY });
        await recoverStaleSessions(fixture.db.db, new Date(DAY.getTime() + 20 * 60_000), fixture.accountId);
        const tick = await fixture.db.pool.query('select outcome, quota_state, finished_at from scheduler.x_ticks where id = $1', [reserved.tickId]);
        assert.deepEqual(tick.rows[0], { outcome: 'ambiguous', quota_state: 'reserved', finished_at: null });
        const other = await manualReservation(fixture, 'other-target');
        assert.equal(await store.reserveAction({ ...other, action: 'like' }), null);
        await assert.rejects(store.completeUnsent({ tickId: reserved.tickId, reason: 'not proven', now: DAY }), /已结束/);
    });
});

test('device account upsert snapshots config and never unpauses an enabled worker', async () => {
    await withFixture(async (fixture) => {
        const account = await fixture.db.pool.query<{
            device_udid: string; expected_handle: string; verified_at: Date | null; app_version: string | null;
        }>('select device_udid, expected_handle, verified_at, app_version from scheduler.x_accounts where id = $1', [fixture.accountId]);
        assert.equal(account.rows[0]?.device_udid, fixture.udid);
        assert.equal(account.rows[0]?.expected_handle, fixture.handle);
        assert.ok(account.rows[0]?.verified_at);
        assert.equal(account.rows[0]?.app_version, '11.2');

        const config = await fixture.db.pool.query<{
            revision: number; strategy: string; strategy_config: { preset: string; session: { perDay: number } };
            persona_sha256: string; base_url_env_name: string;
        }>('select revision, strategy, strategy_config, persona_sha256, base_url_env_name '
            + 'from scheduler.x_config_versions where account_id = $1 order by revision', [fixture.accountId]);
        assert.equal(config.rowCount, 1);
        assert.equal(config.rows[0]?.revision, 1);
        assert.equal(config.rows[0]?.strategy, 'light');
        assert.equal(config.rows[0]?.strategy_config.preset, 'light');
        assert.equal(config.rows[0]?.strategy_config.session.perDay, 1);
        assert.equal(config.rows[0]?.base_url_env_name, 'MAGPIE_BASE_URL');
        assert.match(config.rows[0]?.persona_sha256 ?? '', /^[0-9a-f]{64}$/);

        const worker = await fixture.db.pool.query<{ status: string; config_revision: number }>(
            'select status, config_revision from scheduler.x_workers where account_id = $1',
            [fixture.accountId],
        );
        assert.deepEqual(worker.rows[0], { status: 'paused', config_revision: 1 });

        await setOperatorStatus(fixture.db.db, fixture.accountId, 'enabled');
        const second = await upsertDeviceAccount(fixture.db.db, {
            deviceUdid: fixture.udid,
            expectedHandle: fixture.handle,
            config: deviceConfig(fixture.handle, defaultXStrategy('dense')),
            ...ENV_NAMES,
        });
        assert.equal(second.accountId, fixture.accountId);
        assert.equal(second.revision, 2);
        const after = await fixture.db.pool.query<{ status: string; config_revision: number }>(
            'select status, config_revision from scheduler.x_workers where account_id = $1',
            [fixture.accountId],
        );
        assert.deepEqual(after.rows[0], { status: 'enabled', config_revision: 2 });

        const loaded = await loadDeviceAccount(fixture.db.db, fixture.udid);
        assert.ok(loaded);
        assert.equal(loaded.configRevision, 2);
        assert.equal(loaded.expectedHandle, fixture.handle);
        assert.equal(loaded.config.provider, 'magpie');
        assert.equal(loaded.config.strategy.preset, 'dense');
        assert.equal(loaded.config.postPromptText, '发帖提示');
        assert.equal(loaded.config.verification?.appVersion, '11.2');
        assert.equal(loaded.config.verification?.handle?.verifiedAt, '2026-11-05T01:00:00.000Z');

        assert.equal(await loadDeviceAccount(fixture.db.db, 'missing-device'), null);
    });
});

test('list and operator status expose the device view', async () => {
    await withFixture(async (fixture) => {
        const rows = await listXWorkers(fixture.db.db);
        const row = rows.find((item) => item.accountId === fixture.accountId);
        assert.deepEqual(row, {
            accountId: fixture.accountId,
            deviceUdid: fixture.udid,
            expectedHandle: fixture.handle,
            status: 'paused',
            haltReason: null,
            configRevision: 1,
            strategy: deviceConfig(fixture.handle).strategy,
            strategySummary: '轻量 · 1场 · 10:00–23:00',
        });

        await setOperatorStatus(fixture.db.db, fixture.accountId, 'halted', '账号不符');
        const halted = await fixture.db.pool.query<{ status: string; halt_reason: string; version: number }>(
            'select status, halt_reason, version from scheduler.x_workers where account_id = $1',
            [fixture.accountId],
        );
        assert.deepEqual(halted.rows[0], { status: 'halted', halt_reason: '账号不符', version: 2 });

        await assert.rejects(
            setOperatorStatus(fixture.db.db, crypto.randomUUID(), 'paused'),
            (error: unknown) => error instanceof XCommandError && error.code === 'not_found',
        );
    });
});

test('a reserved action goes intent -> sent, counts once, and then hits the cap', async () => {
    await withFixture(async (fixture) => {
        const store = createDatabaseXSessionStore(fixture.db.db);
        const sessionId = await startSession(fixture);
        assert.deepEqual(await store.dayCounts({ accountId: fixture.accountId, day: '2026-11-04' }), {
            post: 0, comment: 0, like: 0,
        });

        const reserved = await store.reserveAction({
            sessionId, accountId: fixture.accountId, deviceUdid: fixture.udid,
            action: 'post', cap: 1, now: DAY,
        });
        assert.ok(reserved);

        const tick = await fixture.db.pool.query<{
            session_id: string; strategy_id: string; quota_day: string; quota_state: string;
            stage: string; config_revision: number;
        }>('select session_id, strategy_id, quota_day, quota_state, stage, config_revision '
            + 'from scheduler.x_ticks where id = $1', [reserved.tickId]);
        assert.equal(tick.rows[0]?.session_id, sessionId);
        assert.equal(tick.rows[0]?.strategy_id, 'light');
        assert.equal(tick.rows[0]?.quota_day, '2026-11-04');
        assert.equal(tick.rows[0]?.quota_state, 'reserved');
        assert.equal(tick.rows[0]?.stage, 'prepared');
        assert.equal(tick.rows[0]?.config_revision, fixture.revision);

        await store.commitIntent({
            tickId: reserved.tickId, text: '一句话', readback: '一句话',
            targetTextHash: 'hash', now: DAY,
        });
        const intent = await fixture.db.pool.query<{
            stage: string; generated_text: string; readback_text: string; target_text_hash: string;
        }>('select stage, generated_text, readback_text, target_text_hash from scheduler.x_ticks where id = $1',
            [reserved.tickId]);
        assert.deepEqual(intent.rows[0], {
            stage: 'intent_recorded', generated_text: '一句话', readback_text: '一句话', target_text_hash: 'hash',
        });

        await store.completeSend({ tickId: reserved.tickId, outcome: 'sent', now: DAY });
        const counted = await fixture.db.pool.query<{
            stage: string; outcome: string; quota_state: string; finished_at: Date | null;
        }>('select stage, outcome, quota_state, finished_at from scheduler.x_ticks where id = $1', [reserved.tickId]);
        assert.equal(counted.rows[0]?.stage, 'completed');
        assert.equal(counted.rows[0]?.outcome, 'sent');
        assert.equal(counted.rows[0]?.quota_state, 'counted');
        assert.ok(counted.rows[0]?.finished_at);
        assert.deepEqual(await store.dayCounts({ accountId: fixture.accountId, day: '2026-11-04' }), {
            post: 1, comment: 0, like: 0,
        });

        const capped = await store.reserveAction({
            sessionId, accountId: fixture.accountId, deviceUdid: fixture.udid,
            action: 'post', cap: 1, now: DAY,
        });
        assert.equal(capped, null);

        await store.finishSession({ sessionId, outcome: 'completed', now: DAY });
        const session = await fixture.db.pool.query<{ finished_at: Date | null; outcome: string }>(
            'select finished_at, outcome from scheduler.x_sessions where id = $1', [sessionId],
        );
        assert.ok(session.rows[0]?.finished_at);
        assert.equal(session.rows[0]?.outcome, 'completed');
    });
});

test('an ambiguous send keeps the reservation open and cannot be released', async () => {
    await withFixture(async (fixture) => {
        const store = createDatabaseXSessionStore(fixture.db.db);
        const sessionId = await startSession(fixture);
        const reserved = await store.reserveAction({
            sessionId, accountId: fixture.accountId, deviceUdid: fixture.udid,
            action: 'post', cap: 5, now: DAY,
        });
        assert.ok(reserved);
        await store.commitIntent({ tickId: reserved.tickId, text: '也许发出了', readback: '也许发出了', now: DAY });
        await store.completeSend({ tickId: reserved.tickId, outcome: 'ambiguous', now: DAY });

        const row = await fixture.db.pool.query<{
            stage: string; outcome: string; quota_state: string; finished_at: Date | null;
        }>('select stage, outcome, quota_state, finished_at from scheduler.x_ticks where id = $1', [reserved.tickId]);
        assert.equal(row.rows[0]?.stage, 'intent_recorded');
        assert.equal(row.rows[0]?.outcome, 'ambiguous');
        assert.equal(row.rows[0]?.quota_state, 'reserved');
        assert.equal(row.rows[0]?.finished_at, null);

        const blocked = await store.reserveAction({
            sessionId, accountId: fixture.accountId, deviceUdid: fixture.udid,
            action: 'like', cap: 25, now: DAY,
        });
        assert.equal(blocked, null);

        await assert.rejects(
            store.release({ tickId: reserved.tickId, reason: '确认未发送', now: DAY }),
            (error: unknown) => error instanceof XCommandError && error.code === 'stale',
        );
        await assert.rejects(
            store.completeSend({ tickId: reserved.tickId, outcome: 'sent', now: DAY }),
            (error: unknown) => error instanceof XCommandError && error.code === 'stale',
        );
    });
});

test('a proven pre-tap send failure closes the intent row and frees the account', async () => {
    await withFixture(async (fixture) => {
        const store = createDatabaseXSessionStore(fixture.db.db);
        const sessionId = await startSession(fixture);
        const reserved = await store.reserveAction({
            sessionId, accountId: fixture.accountId, deviceUdid: fixture.udid,
            action: 'post', cap: 5, now: DAY,
        });
        assert.ok(reserved);
        await store.commitIntent({ tickId: reserved.tickId, text: '草稿', readback: '草稿', now: DAY });
        await assert.rejects(
            store.release({ tickId: reserved.tickId, reason: '想直接释放', now: DAY }),
            (error: unknown) => error instanceof XCommandError && error.code === 'stale',
        );
        await store.completeUnsent({ tickId: reserved.tickId, reason: '发送按钮不可用', now: DAY });

        const row = await fixture.db.pool.query<{
            stage: string; outcome: string; quota_state: string; finished_at: Date | null;
        }>('select stage, outcome, quota_state, finished_at from scheduler.x_ticks where id = $1', [reserved.tickId]);
        assert.equal(row.rows[0]?.stage, 'completed');
        assert.equal(row.rows[0]?.outcome, 'cancelled');
        assert.equal(row.rows[0]?.quota_state, 'released');
        assert.ok(row.rows[0]?.finished_at);
        assert.deepEqual(await store.dayCounts({ accountId: fixture.accountId, day: '2026-11-04' }), {
            post: 0, comment: 0, like: 0,
        });

        const next = await store.reserveAction({
            sessionId, accountId: fixture.accountId, deviceUdid: fixture.udid,
            action: 'post', cap: 5, now: DAY,
        });
        assert.ok(next, 'a proven-unsent attempt must not block the next action');
    });
});

test('a prepared reservation can be released, and a like is counted when observed', async () => {
    await withFixture(async (fixture) => {
        const store = createDatabaseXSessionStore(fixture.db.db);
        const sessionId = await startSession(fixture);

        const prepared = await store.reserveAction({
            sessionId, accountId: fixture.accountId, deviceUdid: fixture.udid,
            action: 'comment', cap: 10, now: DAY,
        });
        assert.ok(prepared);
        await store.release({ tickId: prepared.tickId, reason: '文案不一致', now: DAY });
        const released = await fixture.db.pool.query<{
            stage: string; outcome: string; quota_state: string; reason: string; finished_at: Date | null;
        }>('select stage, outcome, quota_state, reason, finished_at from scheduler.x_ticks where id = $1', [prepared.tickId]);
        assert.deepEqual({
            stage: released.rows[0]?.stage,
            outcome: released.rows[0]?.outcome,
            quota_state: released.rows[0]?.quota_state,
            reason: released.rows[0]?.reason,
        }, { stage: 'completed', outcome: 'cancelled', quota_state: 'released', reason: '文案不一致' });
        assert.ok(released.rows[0]?.finished_at);

        const like = await store.reserveAction({
            sessionId, accountId: fixture.accountId, deviceUdid: fixture.udid,
            action: 'like', cap: 10, now: DAY,
        });
        assert.ok(like);
        await store.completeObserved({ tickId: like.tickId, outcome: 'liked', now: DAY });
        const counted = await fixture.db.pool.query<{ outcome: string; quota_state: string }>(
            'select outcome, quota_state from scheduler.x_ticks where id = $1', [like.tickId],
        );
        assert.deepEqual(counted.rows[0], { outcome: 'liked', quota_state: 'counted' });
        assert.deepEqual(await store.dayCounts({ accountId: fixture.accountId, day: '2026-11-04' }), {
            post: 0, comment: 0, like: 1,
        });
    });
});

test('stale prepared rows are recovered but an intent record is never released', async () => {
    await withFixture(async (fixture) => {
        const store = createDatabaseXSessionStore(fixture.db.db);
        const sessionId = await startSession(fixture);

        const stale = await store.reserveAction({
            sessionId, accountId: fixture.accountId, deviceUdid: fixture.udid,
            action: 'post', cap: 5, now: DAY,
        });
        assert.ok(stale);
        await fixture.db.pool.query(
            `update scheduler.x_ticks set started_at = started_at - interval '20 minutes' where id = $1`,
            [stale.tickId],
        );
        const later = new Date(DAY.getTime() + 60 * 60_000);
        const recovered = await recoverStaleSessions(fixture.db.db, later, fixture.accountId);
        assert.deepEqual(recovered, { released: 1, closed: 0 });
        const releasedRow = await fixture.db.pool.query<{ quota_state: string; stage: string; outcome: string }>(
            'select quota_state, stage, outcome from scheduler.x_ticks where id = $1', [stale.tickId],
        );
        assert.deepEqual(releasedRow.rows[0], { quota_state: 'released', stage: 'completed', outcome: 'cancelled' });

        const intent = await store.reserveAction({
            sessionId, accountId: fixture.accountId, deviceUdid: fixture.udid,
            action: 'post', cap: 5, now: DAY,
        });
        assert.ok(intent);
        await store.commitIntent({ tickId: intent.tickId, text: '一句', readback: '一句', now: DAY });
        await fixture.db.pool.query(
            `update scheduler.x_ticks set started_at = started_at - interval '20 minutes',
                intent_at = intent_at - interval '20 minutes' where id = $1`,
            [intent.tickId],
        );
        const after = await recoverStaleSessions(fixture.db.db, later, fixture.accountId);
        assert.deepEqual(after, { released: 0, closed: 0 });
        const intentRow = await fixture.db.pool.query<{
            stage: string; quota_state: string; outcome: string; finished_at: Date | null;
        }>('select stage, quota_state, outcome, finished_at from scheduler.x_ticks where id = $1', [intent.tickId]);
        assert.deepEqual(intentRow.rows[0], {
            stage: 'intent_recorded', quota_state: 'reserved', outcome: 'ambiguous', finished_at: null,
        });
    });
});

test('a new session turns a stale intent row into an ambiguous operator task', async () => {
    await withFixture(async (fixture) => {
        const store = createDatabaseXSessionStore(fixture.db.db);
        const sessionId = await startSession(fixture);
        const intent = await store.reserveAction({
            sessionId, accountId: fixture.accountId, deviceUdid: fixture.udid,
            action: 'post', cap: 5, now: DAY,
        });
        assert.ok(intent);
        await store.commitIntent({ tickId: intent.tickId, text: '一句', readback: '一句', now: DAY });
        await fixture.db.pool.query(
            `update scheduler.x_ticks set intent_at = intent_at - interval '20 minutes' where id = $1`,
            [intent.tickId],
        );

        await startSession(fixture, new Date(DAY.getTime() + 60 * 60_000));

        const row = await fixture.db.pool.query<{
            stage: string; quota_state: string; outcome: string; finished_at: Date | null;
        }>('select stage, quota_state, outcome, finished_at from scheduler.x_ticks where id = $1', [intent.tickId]);
        assert.deepEqual(row.rows[0], {
            stage: 'intent_recorded', quota_state: 'reserved', outcome: 'ambiguous', finished_at: null,
        });
    });
});

test('a queued task loads its exact config revision, not the current one', async () => {
    await withFixture(async (fixture) => {
        const first = await loadDeviceConfigVersion(fixture.db.db, fixture.udid, fixture.revision);
        assert.ok(first);
        assert.equal(first.config.personaText, '一个人设');
        assert.equal(first.config.strategy.preset, 'light');

        const second = await upsertDeviceAccount(fixture.db.db, {
            deviceUdid: fixture.udid,
            expectedHandle: fixture.handle,
            config: { ...deviceConfig(fixture.handle), personaText: '新的人设' },
            ...ENV_NAMES,
        });
        assert.equal(second.revision, fixture.revision + 1);

        const pinned = await loadDeviceConfigVersion(fixture.db.db, fixture.udid, fixture.revision);
        assert.ok(pinned);
        assert.equal(pinned.config.personaText, '一个人设');
        const current = await loadDeviceAccount(fixture.db.db, fixture.udid);
        assert.ok(current);
        assert.equal(current.config.personaText, '新的人设');
        assert.equal(await loadDeviceConfigVersion(fixture.db.db, fixture.udid, 999), null);
    });
});

test('changing the bound handle invalidates old revisions and handle verification', async () => {
    await withFixture(async (fixture) => {
        const nextHandle = `h${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`;
        const rebound = await upsertDeviceAccount(fixture.db.db, {
            deviceUdid: fixture.udid,
            expectedHandle: nextHandle,
            // The runtime still carries the old handle verification; the store
            // must not let it survive a binding change.
            config: deviceConfig(nextHandle),
            ...ENV_NAMES,
        });
        assert.equal(rebound.revision, fixture.revision + 1);

        const account = await fixture.db.pool.query<{
            expected_handle: string; binding_version: number; verified_at: Date | null;
        }>('select expected_handle, binding_version, verified_at from scheduler.x_accounts where id = $1', [fixture.accountId]);
        assert.equal(account.rows[0]?.expected_handle, nextHandle);
        assert.equal(account.rows[0]?.binding_version, 2);
        assert.equal(account.rows[0]?.verified_at, null);

        // Tasks pinned to the old binding are void.
        assert.equal(await loadDeviceConfigVersion(fixture.db.db, fixture.udid, fixture.revision), null);
        const current = await loadDeviceConfigVersion(fixture.db.db, fixture.udid, rebound.revision);
        assert.ok(current);
        assert.equal(current.expectedHandle, nextHandle);
    });
});

test('saving the same handle keeps the binding and its verification', async () => {
    await withFixture(async (fixture) => {
        const saved = await upsertDeviceAccount(fixture.db.db, {
            deviceUdid: fixture.udid,
            expectedHandle: fixture.handle,
            config: deviceConfig(fixture.handle),
            ...ENV_NAMES,
        });
        const account = await fixture.db.pool.query<{
            binding_version: number; verified_at: Date | null;
        }>('select binding_version, verified_at from scheduler.x_accounts where id = $1', [fixture.accountId]);
        assert.equal(account.rows[0]?.binding_version, 1);
        assert.ok(account.rows[0]?.verified_at);
        assert.ok(await loadDeviceConfigVersion(fixture.db.db, fixture.udid, saved.revision));
        assert.ok(await loadDeviceConfigVersion(fixture.db.db, fixture.udid, fixture.revision));
    });
});

test('the overview excludes historical fake accounts', async () => {
    const db = createDatabaseConnection();
    const fakeUdid = `fake:test-${crypto.randomUUID()}`;
    try {
        await upsertDeviceAccount(db.db, {
            deviceUdid: fakeUdid,
            expectedHandle: `f${crypto.randomUUID().replace(/-/g, '').slice(0, 12)}`,
            config: deviceConfig('fake'),
            ...ENV_NAMES,
        });
        const workers = await listXWorkers(db.db);
        assert.equal(workers.some((worker) => worker.deviceUdid === fakeUdid), false);
        assert.equal(workers.every((worker) => !worker.deviceUdid.startsWith('fake:')), true);
    } finally {
        await db.pool.query(
            `delete from scheduler.x_config_versions where account_id in (select id from scheduler.x_accounts where device_udid = $1)`,
            [fakeUdid],
        );
        await db.pool.query(
            `delete from scheduler.x_workers where account_id in (select id from scheduler.x_accounts where device_udid = $1)`,
            [fakeUdid],
        );
        await db.pool.query(`delete from scheduler.x_accounts where device_udid = $1`, [fakeUdid]);
        await db.close();
    }
});

test('operator queue claims FIFO, releases unsent items, and never cancels published items', async () => {
    await withFixture(async (fixture) => {
        const db = fixture.db.db;
        const executionId = crypto.randomUUID();
        await fixture.db.pool.query(
            `insert into scheduler.executions
                (id, device_udid, plugin_id, task_type, task_version, payload, scheduled_for, deadline_at)
             values ($1, $2, 'local.x', 'x-queue-drain', 1, '{}'::jsonb, now(), now() + interval '1 hour')`,
            [executionId, fixture.udid],
        );

        const first = await enqueueXQueueItem(db, { deviceUdid: fixture.udid, text: '第一条' });
        const second = await enqueueXQueueItem(db, { deviceUdid: fixture.udid, text: '第二条' });

        const claimed = await claimNextXQueueItem(db, fixture.udid, executionId);
        assert.equal(claimed?.id, first.id);
        assert.equal(claimed?.status, 'publishing');
        assert.equal(claimed?.text, '第一条');

        // Nothing was sent: the item goes back to ready and is claimable again.
        await releaseXQueueItem(db, first.id);
        const released = await claimNextXQueueItem(db, fixture.udid, executionId);
        assert.equal(released?.id, first.id);

        await completeXQueueItem(db, first.id);
        const next = await claimNextXQueueItem(db, fixture.udid, executionId);
        assert.equal(next?.id, second.id);
        await failXQueueItem(db, second.id, '测试失败');

        const listed = await listXQueueItems(db, fixture.udid);
        assert.deepEqual(listed.map((item) => item.status).sort(), ['failed', 'published']);

        const failedRemoved = await cancelXQueueItem(db, second.id, fixture.udid);
        assert.equal(failedRemoved?.status, 'cancelled');
        // Published items are history; they are never deletable through the queue.
        assert.equal(await cancelXQueueItem(db, first.id, fixture.udid), null);
    });
});
