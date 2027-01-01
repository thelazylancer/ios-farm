import { fail, pass, sameHandle, type XAuthorText, type XResult } from './types.js';

/** A row newly entering a viewport may have been published long before the input. */
export function createdAfterSubmit(id: string, submittedAt: number | undefined, now: number): boolean {
    if (submittedAt === undefined || !/^\d{15,20}$/.test(id)) return false;
    const created = Number((BigInt(id) >> 22n) + 1288834974657n);
    return created >= submittedAt && created <= now;
}

export interface NewPostProof {
    actor: string;
    sentence: string;
    submittedAt?: number;
    now: number;
    previous: ReadonlySet<string>;
    composerOpen: boolean;
    quotedId?: string;
    mediaSha256?: string;
}

export function publishedPost(proof: NewPostProof, observed: XAuthorText & {
    quotedId?: string;
    mediaSha256?: string;
}): XResult {
    if (proof.composerOpen) return fail('发帖器仍未关闭');
    if (!observed.id || proof.previous.has(observed.id) || !createdAfterSubmit(observed.id, proof.submittedAt, proof.now)) {
        return fail('不是此次提交后新建的帖子');
    }
    if (!sameHandle(proof.actor, observed.handle) || observed.truncated || observed.promoted || observed.parentId) {
        return fail('新帖作者或记录类型不符');
    }
    if ((!proof.sentence.trim() && !proof.mediaSha256) || observed.text !== proof.sentence) return fail('新帖正文不符');
    if (proof.quotedId !== observed.quotedId || observed.id === proof.quotedId) return fail('新帖引用的原帖不符');
    if (proof.mediaSha256 !== observed.mediaSha256 || observed.media && !proof.mediaSha256 && !proof.quotedId) {
        return fail('新帖附件未核实');
    }
    return pass();
}
