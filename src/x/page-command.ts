import type { JsonObject } from '../types.js';

export type PageCommand = JsonObject & {
    action: string;
    source: 'home' | 'detail' | 'profile' | 'self' | 'player' | 'drawer';
    start?: 'current';
    configRevision: number;
    postId?: string;
    originId?: string;
    originCommentId?: string;
    originHandle?: string;
    commentHandle?: string;
    commentId?: string;
    handle?: string;
    author?: string;
    body?: string;
    text?: string;
    mediaPath?: string;
    mediaType?: 'image' | 'video';
    mediaSha256?: string;
    reversesExecutionId?: string;
    via?: 'menu' | 'thread' | 'reviewedDraft' | 'card';
    readback?: 'profile';
    commentBody?: string;
    dwellMs?: number;
    speed?: 'slow' | 'fast';
    limit?: number;
};

/** Every mutating page action is still one guarded, one-shot task. */
const writes = new Set([
    'follow', 'unfollow', 'profileFollow', 'profileUnfollow', 'like', 'unlike', 'comment', 'reply', 'commentLike',
    'repost', 'unrepost', 'quote', 'bookmark', 'unbookmark', 'delete', 'publish',
]);
export function isPageWrite(command: PageCommand): boolean {
    return writes.has(command.action);
}

// The only skippable noop with a confirmed business gesture is a read-only
// home open which demonstrably stayed on the original card.
export function stayedOnCard(c: PageCommand, diag: Record<string, unknown>, evidence: unknown): boolean {
    const e = evidence as Record<string, unknown> | undefined;
    return c.start === 'current' && c.source === 'home' && c.action === 'open' && !!c.postId
        && diag.page === 'home' && diag.landing === 'home' && diag.input === 'sent' && diag.sentCount === 1
        && e?.skipped === 'stayedOnCard' && e.postId === c.postId && e.page === 'home' && e.tab === 'forYou';
}

export function allowsAppleDeferral(command: PageCommand): boolean {
    // Only resume a read within an explicit action. Never touch a popup during dump.
    if (['like', 'follow', 'commentLike', 'comment', 'reply', 'preview', 'previewPost'].includes(command.action)) return true;
    const actions = command.start === 'current' ? ['next', 'previous', 'recover', 'exitProfile', 'open', 'findOpen', 'dwell', 'expand', 'back',
        'thread', 'profile', 'exitPlayer', 'verifyActor', 'selfProfile', 'openReply', 'openPost']
        : ['browse', 'open', 'dwell', 'back', 'journey', 'comments', 'thread', 'profile', 'profileFollow', 'publish'];
    return actions.includes(command.action);
}

// Legacy sources name the operation, not the starting screen.
// A queued operation establishes its own unbroken path from For You.
const sources: Record<string, readonly string[]> = {
    dump: ['home', 'profile', 'detail'], browse: ['home'],
    dwell: ['home', 'detail', 'profile'], open: ['home', 'profile'],
    back: ['detail'], journey: ['home', 'profile'],
    profile: ['detail'], comments: ['detail', 'profile'], thread: ['detail', 'profile'],
    preview: ['home', 'detail', 'profile'], previewPost: ['home'],
    like: ['home', 'detail', 'profile'], unlike: ['detail', 'profile'],
    follow: ['home', 'detail', 'profile'], unfollow: ['detail', 'profile'],
    profileFollow: ['detail'], profileUnfollow: ['detail'],
    comment: ['home', 'detail', 'profile'], reply: ['detail', 'profile'],
    commentLike: ['detail', 'profile'],
    repost: ['detail', 'profile'], unrepost: ['detail', 'profile'],
    quote: ['detail', 'profile'], bookmark: ['detail', 'profile'],
    unbookmark: ['detail', 'profile'], delete: ['detail', 'profile', 'self'],
    publish: ['home'],
};

// Opt-in entry points never inherit the origin, loop limits or fallbacks of a route.
const currentSources: Record<string, readonly string[]> = {
    dump: ['home', 'detail', 'profile', 'self', 'player', 'drawer'], selfProfile: ['home', 'drawer'], readPost: ['detail'], comments: ['detail'],
    next: ['home', 'detail', 'profile', 'self'], open: ['home', 'profile', 'self'], expand: ['home'], dwell: ['home'],
    profile: ['home', 'detail'], thread: ['detail'], back: ['detail', 'profile', 'self'], exitPlayer: ['player'],
    openReply: ['home', 'detail', 'profile'], preview: ['home', 'detail', 'profile'],
    openPost: ['home'], previewPost: ['home'], comment: ['home', 'profile', 'detail'], reply: ['detail'],
    verifyActor: ['home'], like: ['home', 'detail'], follow: ['home', 'detail', 'profile'], commentLike: ['detail'],
    recover: ['home', 'detail'], findOpen: ['profile'], previous: ['home', 'detail', 'profile'], exitProfile: ['profile'],
};

export function parsePageCommand(input: unknown): PageCommand {
    if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('页面操作需要对象参数');
    const c = { ...input } as PageCommand;
    const { action, source } = c;
    const current = c.start === 'current';
    const entries = current ? currentSources : sources;
    if (typeof action !== 'string' || !Object.hasOwn(entries, action) || !entries[action].includes(source)) {
        throw new Error('未知页面操作或不支持的来源');
    }
    const keys = new Set(['action', 'source', 'configRevision']);
    function integer(key: string, min: number, max: number, required = false) {
        keys.add(key);
        if (!required && !Object.hasOwn(c, key)) return;
        const n = c[key];
        if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < min || n > max) throw new Error(`${key} 超出范围`);
    }
    function field(key: string, pattern: RegExp, required = false) {
        keys.add(key);
        if (!required && !Object.hasOwn(c, key)) return;
        const value = c[key];
        if (typeof value !== 'string' || !value.trim() || value.includes('\0') || !pattern.test(value)) throw new Error(`${key} 缺失或无效`);
    }
    integer('configRevision', 1, Number.MAX_SAFE_INTEGER, true);
    const id = /^[1-9]\d{0,19}$/;
    const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
    if (current) {
        keys.add('start');
        const handle = /^@?[A-Za-z0-9_]{1,15}$/;
        if ((action === 'next' || action === 'previous') && (source === 'home' || source === 'detail')) {
            field('speed', /^(slow|fast)$/);
        }
        if (action === 'dwell') integer('dwellMs', 100, 120000, true);
        if (!['dump', 'previous', 'exitProfile'].includes(action) && (source === 'profile' || source === 'self')) field('handle', handle, true);
        if (action === 'thread') {
            field('commentId', id, true);
            field('commentHandle', handle);
        }
        if (source === 'detail' && ['profile', 'preview', 'openReply'].includes(action)) {
            field('handle', handle, true);
            field('commentId', id);
            if (c.commentId) field('commentHandle', handle, true);
            if (action === 'preview') {
                field('postId', id);
                if (c.postId && c.commentId) {
                    field('via', /^thread$/);
                    if (c.postId === c.commentId) throw new Error('详情和回复目标不能是同一条');
                }
            }
        }
        if (source === 'detail' && ['like', 'follow', 'commentLike'].includes(action)) {
            field('postId', id, true);
            field('handle', handle, true);
            if (action === 'follow') field('readback', /^profile$/);
            if (action === 'commentLike') {
                field('via', /^thread$/);
                field('commentId', id);
                if (c.commentId) field('commentHandle', handle);
                if (c.commentId === c.postId) throw new Error('详情和点赞评论不能是同一条');
            }
        }
        if (action === 'findOpen') integer('limit', 1, 5, true);
        if ((['open', 'findOpen', 'expand', 'dwell', 'openReply', 'preview', 'profile', 'like', 'comment'].includes(action)
            || action === 'follow' && source === 'home') && source !== 'detail') {
            field('postId', id, true);
            if (source === 'home') field('handle', handle, !['open', 'expand', 'dwell'].includes(action));
            field('author', /^[^\r\n]{1,256}$/);
            field('body', /^[\s\S]{1,50000}$/u);
        }
        if (action === 'comment' || action === 'reply') {
            field('text', /^[\s\S]{1,280}$/u, true);
            if (source === 'detail') {
                field('postId', id, true);
                field('handle', handle, true);
                if (action === 'reply') {
                    field('commentId', id, true);
                    field('commentHandle', handle, true);
                    field('via', /^thread$/);
                    if (c.postId === c.commentId) throw new Error('详情和回复目标不能是同一条');
                }
            }
        }
        for (const key of Object.keys(c)) if (!keys.has(key)) throw new Error(`当前页操作不接受 ${key}`);
        return c;
    }
    if (action === 'browse' || action === 'comments') integer('limit', 1, 10);
    if (action === 'dwell' || action === 'browse') integer('dwellMs', 100, 120000, action === 'dwell');
    if (action === 'publish') {
        field('text', /^[\s\S]{1,280}$/u, !c.mediaPath);
        field('mediaPath', /^\/[^\r\n]+$/);
        if (c.mediaPath) {
            field('mediaType', /^(?:image|video)$/, true);
            field('mediaSha256', /^[0-9a-f]{64}$/, true);
        }
    } else if (!['dump', 'browse', 'previewPost'].includes(action)) {
        field('postId', id, true);
        const directProfileComment = action === 'comment' && source === 'profile' && c.via === 'card';
        if (action === 'comment' && source === 'profile') field('via', /^card$/);
        if (source === 'profile' && !directProfileComment) {
            field('originId', id, true);
            field('originCommentId', id);
            if (c.originCommentId) field('originHandle', /^@?[A-Za-z0-9_]{1,15}$/, true);
        }
        const commentAction = ['profile', 'profileFollow', 'profileUnfollow', 'thread', 'reply', 'preview', 'commentLike', 'delete'].includes(action);
        if (commentAction) {
            field('commentId', id, action === 'reply' || action === 'thread' || action === 'commentLike');
            if (source === 'home' && c.commentId) throw new Error('首页不能指定评论');
            if (c.commentId) field('commentHandle', /^@?[A-Za-z0-9_]{1,15}$/, true);
        }
        const ids = [c.postId, c.originId, c.commentId, c.originCommentId].filter(Boolean);
        if (new Set(ids).size !== ids.length) throw new Error('来源、主帖与评论不能是同一条');
        field('handle', /^@?[A-Za-z0-9_]{1,15}$/, !['open', 'journey', 'dwell', 'comments', 'thread'].includes(action));
        field('author', /^[^\r\n]{1,256}$/, action === 'back');
        field('body', /^[\s\S]{1,50000}$/, action === 'back');
        if (['comment', 'reply', 'quote'].includes(action)) field('text', /^[\s\S]{1,280}$/u, true);
        if (action === 'quote') field('via', source === 'detail' ? /^(?:menu|reviewedDraft)$/ : /^menu$/);
        if (['repost', 'unrepost', 'unfollow', 'profileUnfollow'].includes(action)) field('via', /^menu$/);
        if (action === 'delete' && source === 'detail' && c.commentId) {
            field('via', /^thread$/);
            if (c.via === 'thread') field('commentBody', /^[\s\S]{1,280}$/u, true);
        }
        if (['unlike', 'unfollow', 'profileUnfollow', 'unrepost', 'unbookmark', 'delete'].includes(action)) {
            field('reversesExecutionId', uuid, true);
        }
        if (source === 'self' && c.commentId) throw new Error('本人帖子页只用于自己的主帖；评论删除必须指定直接父级详情');
        if (action === 'delete' && !c.commentId && source !== 'self') throw new Error('删除本人帖子须从本人帖子页进入');
        if (action === 'commentLike' && !c.commentHandle) throw new Error('评论点赞需提供评论作者账号');
    }
    for (const key of Object.keys(c)) if (!keys.has(key)) throw new Error(`页面操作不接受 ${key}`);
    return c;
}
