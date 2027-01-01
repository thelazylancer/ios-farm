import type { JsonObject } from '../types.js';

export function isPagePostId(value: unknown): value is string {
    return typeof value === 'string' && /^[1-9]\d{0,19}$/.test(value);
}

export function isPagePublicationAction(value: unknown): value is 'publish' | 'quote' | 'comment' | 'reply' {
    return value === 'publish' || value === 'quote' || value === 'comment' || value === 'reply';
}

/** Read only the expected own data fields of the driver's JSON-shaped proof. */
function proofFields(value: unknown, keys: readonly string[]): Record<string, unknown> | undefined {
    if (value === null || typeof value !== 'object') return undefined;
    try {
        const prototype: unknown = Object.getPrototypeOf(value);
        if (Array.isArray(value) || (prototype !== Object.prototype && prototype !== null)) return undefined;
        const descriptors = Object.getOwnPropertyDescriptors(value);
        if (Reflect.ownKeys(descriptors).length !== keys.length) return undefined;

        const fields: Record<string, unknown> = {};
        for (const key of keys) {
            const descriptor = Object.hasOwn(descriptors, key) ? descriptors[key] : undefined;
            if (!descriptor?.enumerable || !Object.hasOwn(descriptor, 'value')) return undefined;
            fields[key] = descriptor.value;
        }
        return fields;
    } catch {
        return undefined;
    }
}

/** Validate a driver result against the recorded intent before storing it or authorizing deletion. */
export function verifiedPublication(intent: JsonObject, value: unknown): JsonObject | undefined {
    const { action } = intent;
    if (!isPagePublicationAction(action)) return undefined;

    const comment = action === 'comment' || action === 'reply';
    const media = action === 'publish' && ['mediaSha256', 'mediaType', 'mediaPath'].some((key) => Object.hasOwn(intent, key));
    const keys = ['id', 'authorVerified', 'bodyVerified'];
    if (comment) keys.push('parentId');
    if (action === 'quote') keys.push('quotedId');
    if (media) keys.push('mediaVerified', 'mediaSha256');

    const proof = proofFields(value, keys);
    if (!proof) return undefined;
    const { id, authorVerified, bodyVerified, parentId, quotedId, mediaVerified, mediaSha256 } = proof;
    if (authorVerified !== true || bodyVerified !== true || !isPagePostId(id)
        || [intent.postId, intent.commentId, intent.originId, intent.originCommentId].includes(id)) return undefined;

    const publication = { id, authorVerified, bodyVerified };
    if (comment) {
        const expectedParent = action === 'reply' ? intent.commentId : intent.postId;
        if (!isPagePostId(parentId) || parentId !== expectedParent || parentId !== intent.parentId) return undefined;
        return { ...publication, parentId };
    }
    if (action === 'quote') {
        if (!isPagePostId(quotedId) || quotedId !== intent.postId) return undefined;
        return { ...publication, quotedId };
    }
    if (media) {
        if (mediaVerified !== true || typeof mediaSha256 !== 'string' || !/^[0-9a-f]{64}$/.test(mediaSha256)
            || mediaSha256 !== intent.mediaSha256) return undefined;
        return { ...publication, mediaVerified, mediaSha256 };
    }
    return publication;
}
